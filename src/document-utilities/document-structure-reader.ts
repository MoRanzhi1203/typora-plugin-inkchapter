import { editor } from 'typora'
import { emitRuntimeAudit } from '../core/forensic-log-sink'

/**
 * R10 Closure §5.1 — OPT-IN structural-serialization perf evidence
 * (`INKCHAPTER_STRUCTURAL_AUDIT=1`). Off by default so the production hot path
 * never formats an audit payload per transaction.
 *
 * Resolved LAZILY: the renderer may expose `process` only after the bundle is
 * evaluated, so a module-scope read can miss the environment (forensic only).
 */
let structuralAuditEnabledCache: boolean | null = null
function isStructuralAuditEnabled(): boolean {
  if (structuralAuditEnabledCache !== null) return structuralAuditEnabledCache
  try {
    const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    structuralAuditEnabledCache = proc?.env?.INKCHAPTER_STRUCTURAL_AUDIT === '1'
      // The GUI-acceptance run already proves the env channel works and needs
      // the same per-transaction serialization cost; both are test-only flags.
      || proc?.env?.INKCHAPTER_GUI_CARET_AUDIT === '1'
  } catch {
    structuralAuditEnabledCache = false
  }
  return structuralAuditEnabledCache
}

/**
 * R10 Closure §2.2 — ONE structural-read implementation shared by the
 * ServiceContext and the Document-Utilities authority. Every degraded path
 * reports WHY and always returns `structural:false` with the fallback string;
 * the transaction builder records that fact on the diagnostics input.
 */
export function readDocumentStructure(mismatch: boolean, activeFile: string | null): {
  markdown: string | null
  structural: boolean
  reason?: 'ROOT_DISCONNECTED' | 'API_THREW' | 'EMPTY_RESULT' | 'API_UNAVAILABLE'
  /**
   * R115 — the exact editor Markdown is authoritative even though the block
   * serializer was intentionally skipped (math safety valve).
   */
  sourceVerified?: boolean
} {
  // P0 — the structural serializer walks `editor.writingArea`, which can
  // still belong to the previous tab during a switch. Pause instead of
  // attaching another document's source to this one.
  if (mismatch) {
    return { markdown: '', structural: false, reason: 'API_THREW' }
  }
  const incremental = (): string | null => {
    try { return editor.getMarkdown() } catch { return null }
  }
  let area: HTMLElement | null = null
  try {
    const writingArea = editor.writingArea as HTMLElement | null | undefined
    area = writingArea ?? null
  } catch { area = null }
  if (area == null || area.isConnected === false) {
    return { markdown: incremental(), structural: false, reason: 'ROOT_DISCONNECTED' }
  }
  // Typora 1.6.7 reverseAttrFromElem removes live MathJax during structural
  // reads, including inline-only headings and their native TOC duplicates.
  // Guard before the first render too; the editor mirror preserves the TeX.
  if (area.querySelector('.md-math-block, [md-inline="inline_math"], .md-inline-math, .math-in-toc, mjx-container')) {
    const exact = incremental()
    // The exact editor source is the SAME Markdown every source rule reads;
    // the serializer was skipped only to protect math rendering. A non-empty
    // exact source is therefore VERIFIED for diagnostics (R115/R120) — a clean
    // math document must be able to reach the normal blue state.
    return {
      markdown: exact,
      structural: false,
      reason: 'API_UNAVAILABLE',
      sourceVerified: typeof exact === 'string' && exact !== '',
    }
  }
  const userOp = (editor as unknown as { UserOp?: { getMarkdownSourceFrom?: (el: unknown) => unknown } }).UserOp
  if (userOp == null || typeof userOp.getMarkdownSourceFrom !== 'function') {
    return { markdown: incremental(), structural: false, reason: 'API_UNAVAILABLE' }
  }
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0
  try {
    const structural = userOp.getMarkdownSourceFrom($(area))
    const elapsedMs = t0 > 0 ? Math.round((performance.now() - t0) * 100) / 100 : -1
    // Perf evidence is OPT-IN (`INKCHAPTER_STRUCTURAL_AUDIT=1`): the
    // product hot path performs no audit formatting by default.
    if (isStructuralAuditEnabled()) {
      emitRuntimeAudit('R10-STRUCTURAL-SERIALIZE-AUDIT', {
        path: activeFile,
        writingAreaChildCount: area.childElementCount,
        serializeMs: elapsedMs,
        markdownLength: typeof structural === 'string' ? structural.length : null,
        decision: typeof structural === 'string' && structural !== '' ? 'STRUCTURAL' : 'EMPTY_RESULT',
      })
    }
    if (typeof structural === 'string' && structural !== '') {
      return { markdown: structural, structural: true }
    }
    return { markdown: incremental(), structural: false, reason: 'EMPTY_RESULT' }
  } catch {
    return { markdown: incremental(), structural: false, reason: 'API_THREW' }
  }
}
