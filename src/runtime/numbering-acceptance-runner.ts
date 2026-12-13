/**
 * R08 — Numbering runtime acceptance runner (test-vault only).
 *
 * Reuses the R06 pattern: a request token in `test/vault/runtime/acceptance`
 * unlocks the run, the plugin executes its OWN business entries
 * (`NumberingPersistenceService`), and one fixed report path records the verdict.
 *
 * It proves, in the REAL Typora buffer:
 *   1. source mode actually writes numbers into the Markdown;
 *   2. a second sync is a no-op (idempotence);
 *   3. the body/outline do not project a second number on top of the source one;
 *   4. Typora Undo / Redo restore the pre-write / post-write buffer;
 *   5. the removal command deletes only plugin-managed prefixes;
 *   6. the fixture is restored at the end.
 *
 * No arbitrary JS, no arbitrary file writes.
 */
import * as fs from 'fs'
import * as path from 'path'
import type { NumberingPersistenceService, NumberingSyncResult } from '../heading-numbering/numbering-persistence-service'
import { scanHeadingNumber, canonicalNumberLabel } from '../heading-numbering/heading-number-source-scanner'
import { isRewritableHeadingNumber } from '../heading-numbering/heading-number-source-scanner'

export const NUMBERING_ACCEPTANCE_ENV = 'INKCHAPTER_NUMBERING_ACCEPTANCE'

export const NUMBERING_ACCEPTANCE_DOCUMENT_IN_VAULT = 'runtime/acceptance/Numbering-R08-Runtime-Acceptance.md'
export const NUMBERING_ACCEPTANCE_REQUEST_IN_VAULT = 'runtime/acceptance/numbering-acceptance-request.json'
export const NUMBERING_ACCEPTANCE_REPORT_IN_VAULT = 'runtime/acceptance/numbering-acceptance-last-run.json'

export interface NumberingAcceptanceDomFacts {
  headingCount: number
  /** Headings carrying a body decoration (`data-inkchapter-heading-number`). */
  projectedNumberCount: number
  headingTexts: string[]
  projectedLabels: Array<string | null>
  /** R38 — each heading element's `data-line` (null when absent). */
  headingDataLines: Array<number | null>
  /** Wrong source prefixes hidden by the reversible render-layer mask. */
  maskCount: number
  /** R09 — independent OUTLINE evidence (0 = the outline panel is not mounted). */
  outlineRootFound: boolean
  outlineItemCount: number
  outlineTexts: string[]
  outlineProjectedLabels: Array<string | null>
  /** R96 — rendered `[TOC]` evidence (never a second number calculation). */
  tocRootFound: boolean
  tocTexts: string[]
  tocHrefs: string[]
  tocNumberSpans: number
  tocAnchorCount: number
  /** Truncated outerHTML for diagnosing an unexpectedly empty TOC. */
  tocHtmlHead: string
  /**
   * R127/R129 — per-heading provenance of what is ACTUALLY PAINTED. The computed
   * `::before` content is the only proof of an extra visible number: an internal
   * empty plan is not enough.
   */
  headingClasses?: string[]
  headingGapAttrs?: Array<string | null>
  headingPseudoBefore?: string[]
  headingInnerHtml?: string[]
  headingOuterHtml?: string[]
}

export interface NumberingAcceptanceSettingsLayers {
  /** Raw persisted `numberingPersistence` object (no defaults applied). */
  raw: unknown
  /** Resolved effective settings for the ACTIVE document. */
  resolved: {
    storageMode: string
    existingNumberPolicy: string
    adaptiveNumberingStyle: string
    dedupeProjectedNumbers: boolean
    syncTiming: string
  }
  /** Raw document-level override for the ACTIVE document (null = inherited). */
  documentOverride: Record<string, unknown> | null
  hadDocumentOverride: boolean
  headingSettingsEnabled: boolean
  documentKey: string | null
  settingsRevision: number | null
}

export interface NumberingAcceptanceDiagnosticsFacts {
  codes: string[]
  /** code → 1-based heading lines reported by the central panel. */
  linesByCode: Record<string, number[]>
  /**
   * R37 — code → the diagnostic's REAL UI binding target. Proves the panel row
   * is attached to the same heading as its source line (never a neighbour).
   */
  nodesByCode?: Record<string, Array<{
    line: number
    stableIdentity: string | null
    targetText: string | null
    targetDataLine: number | null
  }>>
  /** R55 — the published diagnostic TITLE per code (badge / panel text). */
  titlesByCode?: Record<string, string>
  /** R92 — stable diagnostic ids per code (needed for a REAL panel fix click). */
  idsByCode?: Record<string, string[]>
  /**
   * R92 — the panel's REAL fix capability per code. Proves a safe heading-number
   * mismatch exposes an executable button (not just an internal plan).
   */
  fixesByCode?: Record<string, Array<{
    diagnosticId: string
    capability: string
    label: string
    line: number
    numberingAfter: string
  }>>
  /** R82/R83 — the LIVE detected source number per 1-based line. */
  detectedByLine?: Record<number, string>
  /** R88 — the structured mismatch reasons per 1-based line. */
  mismatchReasonsByLine?: Record<number, string[]>
  revision: number
  /** R115 — provenance evidence (a DEGRADED read must never look checked). */
  structuralVerified?: boolean | null
  diagnosticCount?: number
}

export interface NumberingAcceptanceStatusFacts {
  code: string | null
  text: string
  backgroundColor: string
  errorCount: number | null
  warningCount: number | null
  hintCount: number | null
}

export interface NumberingAcceptanceDeps {
  vaultRoot: string | null
  getActiveFilePath(): string | null
  getMarkdown(): string
  replaceContent(markdown: string): void
  persistence: NumberingPersistenceService
  readDomFacts(): NumberingAcceptanceDomFacts
  /** R09 — the CURRENT central diagnostics snapshot (never a second list). */
  readDiagnostics(): NumberingAcceptanceDiagnosticsFacts | null
  /** R09 — make the sidebar outline visible so its DOM can be sampled (test only). */
  prepareOutline?(): void
  /** Leave edit state so the stable (non-editing) projection can be sampled. */
  blurEditorFocus?(): void
  undo(): { ok: boolean; reason?: string }
  redo(): { ok: boolean; reason?: string }
  undoStackLength(): number | null
  /** R41 — persist the ACTIVE document to disk through Typora's own save. */
  saveDocument?(): Promise<boolean>
  /** R41 — read the active document back from DISK (never the editor mirror). */
  readDiskMarkdown?(): string | null
  /**
   * R92 — click the REAL document-detection panel fix button (same DOM button
   * the user presses), then return the observable button state. Never a direct
   * call into the fix controller.
   */
  clickPanelFixDiagnostic?(diagnosticId: string): {
    found: boolean
    visible: boolean
    clicked: boolean
    rowCount?: number
    buttonPresent?: boolean
    admittedDiagnosticCount?: number
    authorityDiagnosticCount?: number
    panelPresent?: boolean
  }
  /** R109/R112 — the REAL status square (dataset + computed background). */
  readStatusFacts?(): NumberingAcceptanceStatusFacts | null
  /** R115 — request the authoritative diagnostics recompute after a reload. */
  recheck?(): void
  /** R115 — read-only active-document presence facts (acceptance evidence). */
  readPresence?(): { state: string; hasActiveDocument: boolean; documentKey: string | null; activeFilePath: string | null }
  /** R130/R137 — read-only settings provenance for the user-runtime gate. */
  readSettingsLayers?(): NumberingAcceptanceSettingsLayers
  /**
   * R157/R176 — resolve the vault root LAZILY. The onload scope may not have a
   * resolved vault yet, in which case a captured `vaultRoot` stays null and the
   * runner silently never installs (a blind acceptance probe).
   */
  getVaultRoot?(): string | null
  /** R157/R176 — per-window read-only identity (real renderer, not one global receipt). */
  readWindowFacts?(): {
    rendererId?: string
    editorInstanceId?: string
    focused?: boolean
    boundPath?: string | null
    title: string
    href: string
    initializationCount: number | null
    activeFilePath: string | null
  }
  /** R181 — ensure the EDITOR content belongs to the active workspace document. */
  ensureTargetContent?(): Promise<void> | void
  /** R181 — `vault` or `global`; acceptance must run in the VAULT instance only. */
  pluginLoadSource?: string
  subscribeFileOpen(callback: () => void): () => void
  schedule?(fn: () => void, delayMs: number): void
  delayMs?: number
  log?(message: string): void
}

export interface NumberingAcceptanceAssertion {
  id: string
  ok: boolean
  detail: string
}

export interface NumberingAcceptanceStep {
  id: string
  label: string
  assertions: NumberingAcceptanceAssertion[]
  result: Pick<NumberingSyncResult, 'status' | 'reason' | 'patchCount'>
}

export interface NumberingAcceptanceReport {
  schema: 'inkchapter.numbering-acceptance/v1'
  requestToken: string
  startedAt: string
  finishedAt: string
  documentPath: string | null
  sourceAfterWrite: string
  sourceAfterSecondSync: string
  sourceAfterRemove: string
  domAfterWrite: NumberingAcceptanceDomFacts | null
  diagnosticsBefore: NumberingAcceptanceDiagnosticsFacts | null
  diagnosticsAfterFix: NumberingAcceptanceDiagnosticsFacts | null
  undoApi: { available: boolean; undoStackLengthStart: number | null; undoStackLengthEnd: number | null }
  steps: NumberingAcceptanceStep[]
  failures: string[]
  verdict: 'PASS' | 'FAIL' | 'UNEXECUTED'
  error: string | null
}

export function isNumberingAcceptanceRequested(): boolean {
  try {
    const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    return proc?.env?.[NUMBERING_ACCEPTANCE_ENV] === '1'
  } catch {
    return false
  }
}

function requestFilePath(vaultRoot: string): string {
  return path.join(vaultRoot, NUMBERING_ACCEPTANCE_REQUEST_IN_VAULT)
}

function reportFilePath(vaultRoot: string): string {
  return path.join(vaultRoot, NUMBERING_ACCEPTANCE_REPORT_IN_VAULT)
}

function readToken(file: string): string | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { token?: unknown; requestToken?: unknown }
    if (typeof parsed.token === 'string') return parsed.token
    if (typeof parsed.requestToken === 'string') return parsed.requestToken
    return null
  } catch {
    return null
  }
}

function writeReport(vaultRoot: string, report: NumberingAcceptanceReport | null, token: string): void {
  const target = reportFilePath(vaultRoot)
  const payload: NumberingAcceptanceReport = report ?? {
    schema: 'inkchapter.numbering-acceptance/v1',
    requestToken: token,
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    documentPath: null,
    sourceAfterWrite: '',
    sourceAfterSecondSync: '',
    sourceAfterRemove: '',
    domAfterWrite: null,
    diagnosticsBefore: null,
    diagnosticsAfterFix: null,
    undoApi: { available: false, undoStackLengthStart: null, undoStackLengthEnd: null },
    steps: [],
    failures: ['编号验收未执行：编辑器桥不可用'],
    verdict: 'UNEXECUTED',
    error: null,
  }
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  } catch { /* a failed report write must never crash the editor */ }
}

/** The acceptance gate: repository test vault + the dedicated document + a fresh token. */
export function resolveNumberingAcceptanceGate(input: {
  vaultRoot: string | null
  activeFilePath: string | null
  requestToken: string | null
  lastReportToken: string | null
}): { enabled: boolean; reason: string } {
  const vault = input.vaultRoot?.replace(/\\/g, '/').replace(/\/+$/, '') ?? ''
  if (vault === '' || !vault.endsWith('/test/vault')) return { enabled: false, reason: 'NOT_TEST_VAULT' }
  const expected = `${vault}/${NUMBERING_ACCEPTANCE_DOCUMENT_IN_VAULT}`.toLowerCase()
  const active = input.activeFilePath?.replace(/\\/g, '/').toLowerCase() ?? ''
  if (active === '' || active !== expected) return { enabled: false, reason: 'NOT_ACCEPTANCE_DOCUMENT' }
  const token = (input.requestToken ?? '').trim()
  if (token === '') return { enabled: false, reason: 'NO_REQUEST_TOKEN' }
  if (input.lastReportToken != null && input.lastReportToken.trim() === token) {
    return { enabled: false, reason: 'ALREADY_RUN' }
  }
  return { enabled: true, reason: 'ENABLED' }
}

export function installNumberingAcceptanceRunner(deps: NumberingAcceptanceDeps): () => void {
  const resolveRoot = (): string | null => deps.getVaultRoot?.() ?? deps.vaultRoot
  const log = deps.log ?? ((message: string) => console.info(message))
  const schedule = deps.schedule ?? ((fn: () => void, delayMs: number) => { setTimeout(fn, delayMs) })
  const delayMs = deps.delayMs ?? 2500
  let running = false
  let disposed = false

  const trigger = (source: string): void => {
    if (disposed || running) return
    // R181 — a GLOBAL plugin instance can share `workspace.activeFile` with the
    // vault window while rendering another document. Acceptance must bind to the
    // vault instance whose editor actually owns the fixture.
    if (deps.pluginLoadSource != null && deps.pluginLoadSource !== 'vault') return
    // R157/R176 — the vault root may resolve after onload; never disable forever.
    const vaultRoot = resolveRoot()
    if (!vaultRoot) return
    const requestToken = readToken(requestFilePath(vaultRoot))
    const activeFilePath = deps.getActiveFilePath()
    const gate = resolveNumberingAcceptanceGate({
      vaultRoot,
      activeFilePath,
      requestToken,
      lastReportToken: readToken(reportFilePath(vaultRoot)),
    })
    if (!gate.enabled) {
      if (gate.reason !== 'NO_REQUEST_TOKEN') log(`R08-ACCEPTANCE: skipped (${gate.reason}) via ${source}`)
      return
    }
    // R181 — bind to the window that REALLY renders the fixture. `activeFile`
    // is shared across Typora windows; another renderer showing a restored tab
    // must never answer this request.
    if (!deps.getMarkdown().includes('R08 / R09 编号运行时验收')) {
      if (source !== 'poll') log('R08-ACCEPTANCE: skipped (WRONG_RENDERER_CONTENT)')
      return
    }
    running = true
    log(`R08-ACCEPTANCE: start (token=${requestToken}) via ${source}`)
    schedule(() => {
      if (disposed) { running = false; return }
      void runAcceptance(deps, requestToken as string)
        .then(report => {
          writeReport(vaultRoot, report, requestToken as string)
          log(`R08-ACCEPTANCE: finished verdict=${report.verdict} failures=${report.failures.length}`)
        })
        .catch((error: unknown) => {
          writeReport(vaultRoot, null, requestToken as string)
          log(`R08-ACCEPTANCE: threw ${error instanceof Error ? error.message : String(error)}`)
        })
        .finally(() => { running = false })
    }, delayMs)
  }

  const disposeSubscription = deps.subscribeFileOpen(() => trigger('file:open'))
  trigger('install')
  return () => {
    disposed = true
    disposeSubscription()
  }
}

/** The exact README case from the adaptive numbering specification. */
const ADAPTIVE_README_FIXTURE = [
  '# README.md',
  '',
  '## 1.目录结构',
  '',
  '## 2.环境依赖',
  '',
  '## 3.数据',
  '',
].join('\n')

async function runAcceptance(deps: NumberingAcceptanceDeps, token: string): Promise<NumberingAcceptanceReport> {
  const startedAt = new Date().toISOString()
  // R181 — the workspace active file can point at the fixture while the visible
  // editor still renders a restored tab. Force the REAL editor onto the target
  // before sampling anything, otherwise every step would grade another document.
  try { await deps.ensureTargetContent?.() } catch { /* host refusal → normal steps decide */ }
  const baseline = deps.getMarkdown()
  // R131/R138 — every run starts from the SAME explicit baseline, independent of
  // any override a previously interrupted run may have left behind. The finally
  // block removes this override again (never a permanent test patch).
  try {
    deps.persistence.setSettings({
      storageMode: 'render',
      existingNumberPolicy: 'adaptive',
      adaptiveNumberingStyle: 'plugin',
      dedupeProjectedNumbers: true,
      syncTiming: 'manual',
    })
  } catch { /* fail-open: the assertions below will expose a wrong baseline */ }
  const steps: NumberingAcceptanceStep[] = []
  const failures: string[] = []
  let sourceAfterWrite = ''
  let sourceAfterSecondSync = ''
  let sourceAfterRemove = ''
  let domAfterWrite: NumberingAcceptanceDomFacts | null = null
  let diagnosticsBefore: NumberingAcceptanceDiagnosticsFacts | null = null
  let diagnosticsAfterFix: NumberingAcceptanceDiagnosticsFacts | null = null
  const undoStackLengthStart = deps.undoStackLength()

  /** Record a step and aggregate EVERY failed assertion into the verdict. */
  const pushStep = (step: NumberingAcceptanceStep): void => {
    steps.push(step)
    for (const assertion of step.assertions) {
      if (!assertion.ok) failures.push(`${assertion.id}: ${assertion.detail}`)
    }
  }

  try {
    // ── Step 0a — R96: the rendered `[TOC]` consumes the SAME label ──────
    // The acceptance document is OPENED FROM DISK with `[TOC]` + an unnumbered
    // H3, so Typora's native TOC block is really rendered (not a replaceContent
    // approximation). Render mode is forced so the number comes from the
    // plugin projection, never from a persisted source prefix.
    deps.persistence.setSettings({
      storageMode: 'render',
      existingNumberPolicy: 'adaptive',
      adaptiveNumberingStyle: 'plugin',
      syncTiming: 'manual',
    })
    // Open the sidebar outline so its native subtree settles and the shared
    // label is actually painted there (test-only UI action, never business).
    deps.prepareOutline?.()
    await wait(1500)
    const tocInitialDom = await pollDomFacts(
      deps,
      dom => dom.tocRootFound
        && dom.tocTexts.some(text => text.includes('4.1 3D模型分析'))
        && (!dom.outlineRootFound || (dom.outlineProjectedLabels ?? []).includes('4.1')),
      15000,
    )
    const tocInitialTexts = tocInitialDom?.tocTexts ?? []
    const tocInitialCount = tocInitialTexts.reduce((sum, text) => sum + (text.split('4.1').length - 1), 0)
    const tocInitialBodyIndex = (tocInitialDom?.headingTexts ?? [])
      .findIndex(text => text.includes('3D模型分析'))
    const tocInitialProjection = tocInitialBodyIndex >= 0
      ? tocInitialDom?.projectedLabels[tocInitialBodyIndex] ?? null
      : null
    pushStep({
      id: 'toc-unnumbered-heading',
      label: 'R96 — 无源码编号标题：正文/大纲/TOC 均显示 4.1（目录不重复）',
      assertions: [
        { id: 'toc.root', ok: tocInitialDom?.tocRootFound === true, detail: String(tocInitialDom?.tocRootFound ?? false) },
        { id: 'toc.body-projection', ok: tocInitialProjection === '4.1', detail: String(tocInitialProjection ?? 'null') },
        { id: 'toc.text', ok: tocInitialTexts.some(text => text.includes('4.1 3D模型分析')), detail: tocInitialTexts.join(' | ') || 'none' },
        { id: 'toc.single-number', ok: tocInitialCount === 1, detail: `count=${tocInitialCount} texts=${tocInitialTexts.join(' | ')}` },
        { id: 'toc.anchors', ok: (tocInitialDom?.tocAnchorCount ?? 0) > 0, detail: `anchors=${tocInitialDom?.tocAnchorCount ?? 0} html=${tocInitialDom?.tocHtmlHead ?? ''}` },
        {
          id: 'toc.outline',
          ok: (tocInitialDom?.outlineRootFound ?? false)
            ? (tocInitialDom?.outlineProjectedLabels ?? []).includes('4.1')
            : true,
          detail: `outline=${tocInitialDom?.outlineRootFound ?? false} labels=${(tocInitialDom?.outlineProjectedLabels ?? []).join(',') || 'none'}`,
        },
        { id: 'toc.number-spans', ok: (tocInitialDom?.tocNumberSpans ?? 0) >= 1, detail: String(tocInitialDom?.tocNumberSpans ?? 0) },
      ],
      result: { status: 'UNCHANGED', reason: 'toc-unnumbered-heading', patchCount: 0 },
    })

    // ── Step 0 — the CENTRAL panel already reports the conflicts ────────
    diagnosticsBefore = await pollDiagnostics(
      deps,
      facts => facts.codes.includes('HEADING_DOUBLE_NUMBER_PREFIX'),
    )
    pushStep({
      id: 'diagnostics-before',
      label: '中央检测面板出现编号冲突',
      assertions: [
        { id: 'diagnostics.snapshot', ok: diagnosticsBefore != null, detail: diagnosticsBefore == null ? '无诊断快照' : 'ok' },
        {
          id: 'diagnostics.double-present',
          ok: diagnosticsBefore?.codes.includes('HEADING_DOUBLE_NUMBER_PREFIX') === true,
          detail: (diagnosticsBefore?.codes ?? []).join(',') || 'none',
        },
        {
          id: 'diagnostics.double-line',
          ok: (diagnosticsBefore?.nodesByCode?.['HEADING_DOUBLE_NUMBER_PREFIX'] ?? [])
            .some(node => (node.targetText ?? '').includes('1.1 1.1')),
          detail: (diagnosticsBefore?.nodesByCode?.['HEADING_DOUBLE_NUMBER_PREFIX'] ?? [])
            .map(node => `${node.line}:${node.targetText ?? ''}`).join(',') || 'none',
        },
        {
          id: 'diagnostics.mismatch-present',
          ok: diagnosticsBefore?.codes.includes('HEADING_NUMBER_MISMATCH') === true,
          detail: (diagnosticsBefore?.codes ?? []).join(',') || 'none',
        },
      ],
      result: { status: 'UNCHANGED', reason: 'diagnostics-read', patchCount: 0 },
    })

    deps.persistence.setSettings({
      storageMode: 'source',
      existingNumberPolicy: 'adopt',
      syncTiming: 'manual',
    })

    // ── Step 1 — write numbers into the source ──────────
    const write = deps.persistence.runSync('acceptance-write')
    sourceAfterWrite = deps.getMarkdown()
    const writeAssertions: NumberingAcceptanceAssertion[] = [
      { id: 'write.applied', ok: write.status === 'APPLIED', detail: write.status },
      { id: 'write.source-has-number', ok: /^##\s+\d/im.test(sourceAfterWrite), detail: firstHeadingLine(sourceAfterWrite) },
      { id: 'write.titles-preserved', ok: baselineHeadingTitles(baseline).every(t => sourceAfterWrite.includes(t)), detail: '标题文字必须保留' },
      { id: 'write.no-double-prefix', ok: !hasDoublePrefix(sourceAfterWrite), detail: '不得出现双重编号' },
    ]
    pushStep({ id: 'write', label: '写入源码编号', assertions: writeAssertions, result: pick(write) })

    await wait(900)

    // ── Step 2 — idempotence ────────────────────────────
    const second = deps.persistence.runSync('acceptance-second-sync')
    sourceAfterSecondSync = deps.getMarkdown()
    pushStep({
      id: 'idempotence',
      label: '重复执行不再修改',
      assertions: [
        { id: 'repeat.unchanged-status', ok: second.status === 'UNCHANGED', detail: second.status },
        { id: 'repeat.byte-identical', ok: sourceAfterSecondSync === sourceAfterWrite, detail: '第二次同步不得改变任何字符' },
      ],
      result: pick(second),
    })

    // ── Step 3 — body/outline projection dedupe ─────────
    // The outline panel is sampled independently: the acceptance switches the
    // sidebar to the outline view (test-only UI action), then reads its DOM.
    deps.prepareOutline?.()
    await wait(900)
    domAfterWrite = deps.readDomFacts()
    // Only a CONFIRMED number prefix counts as "from source"; the weak year
    // prefix in `2026 年研究报告` stays eligible for a projected number.
    const isSourceNumbered = (text: string): boolean =>
      isRewritableHeadingNumber(scanHeadingNumber(text).first)
    const numberedHeadings = domAfterWrite.headingTexts.filter(isSourceNumbered)
    const stillProjected = domAfterWrite.headingTexts
      .filter((text, index) => isSourceNumbered(text) && domAfterWrite?.projectedLabels[index] != null)
    const bodyTitles = numberedHeadings.map(text => scanHeadingNumber(text).title)
    const outlineSourceNumbered = domAfterWrite.outlineTexts.filter(isSourceNumbered)
    const outlineProjected = domAfterWrite.outlineTexts
      .filter((text, index) => isSourceNumbered(text) && domAfterWrite?.outlineProjectedLabels[index] != null)
    const outlineParity = bodyTitles.every(title =>
      domAfterWrite != null && domAfterWrite.outlineTexts.some(text => text.includes(title)))
    pushStep({
      id: 'dedupe',
      label: '正文/大纲不叠加第二套编号',
      assertions: [
        { id: 'dedupe.headings-found', ok: domAfterWrite.headingCount > 0, detail: String(domAfterWrite.headingCount) },
        { id: 'dedupe.numbered-from-source', ok: numberedHeadings.length > 0, detail: String(numberedHeadings.length) },
        { id: 'dedupe.no-projected-duplicate', ok: stillProjected.length === 0, detail: `重复投影 ${stillProjected.length} 个` },
        { id: 'dedupe.no-double-prefix-in-dom', ok: domAfterWrite.headingTexts.every(text => !hasDoublePrefix(text)), detail: 'DOM 标题不得出现双重编号' },
        { id: 'outline.sampled', ok: domAfterWrite.outlineItemCount > 0, detail: domAfterWrite.outlineRootFound ? String(domAfterWrite.outlineItemCount) : 'OUTLINE_ROOT_NOT_MOUNTED' },
        {
          id: 'toc.after-persist',
          ok: (domAfterWrite.tocTexts ?? []).some(text => text.includes('4.1 3D模型分析'))
            && (domAfterWrite.tocNumberSpans ?? 0) === 0,
          detail: `texts=${(domAfterWrite.tocTexts ?? []).join(' | ') || 'none'} spans=${domAfterWrite.tocNumberSpans ?? 0}`,
        },
        { id: 'outline.source-number-visible', ok: outlineSourceNumbered.length > 0, detail: String(outlineSourceNumbered.length) },
        { id: 'outline.no-projected-duplicate', ok: outlineProjected.length === 0, detail: `大纲重复投影 ${outlineProjected.length} 个` },
        { id: 'outline.body-parity', ok: outlineParity, detail: '正文与大纲标题必须一致' },
      ],
      result: pick(second),
    })

    // ── Step 3b — the central panel retires the repaired conflicts ─────
    diagnosticsAfterFix = await pollDiagnostics(
      deps,
      facts => !facts.codes.includes('HEADING_DOUBLE_NUMBER_PREFIX')
        && !facts.codes.includes('HEADING_NUMBER_MISMATCH'),
      6000,
    )
    const remainingNumberingCodes = (diagnosticsAfterFix?.codes ?? []).filter(isNumberingDiagnosticCode)
    pushStep({
      id: 'diagnostics-after',
      label: '修复后编号诊断消失',
      assertions: [
        { id: 'diagnostics.after-snapshot', ok: diagnosticsAfterFix != null, detail: diagnosticsAfterFix == null ? '无诊断快照' : 'ok' },
        { id: 'diagnostics.double-cleared', ok: diagnosticsAfterFix?.codes.includes('HEADING_DOUBLE_NUMBER_PREFIX') === false, detail: remainingNumberingCodes.join(',') || 'none' },
        { id: 'diagnostics.mismatch-cleared', ok: diagnosticsAfterFix?.codes.includes('HEADING_NUMBER_MISMATCH') === false, detail: remainingNumberingCodes.join(',') || 'none' },
        { id: 'diagnostics.no-numbering-issues', ok: remainingNumberingCodes.length === 0, detail: remainingNumberingCodes.join(',') || 'none' },
      ],
      result: { status: 'UNCHANGED', reason: 'diagnostics-read', patchCount: 0 },
    })

    // ── Step 4 — Undo / Redo ────────────────────────────
    const undo = deps.undo()
    await wait(700)
    const afterUndo = deps.getMarkdown()
    const redo = deps.redo()
    await wait(700)
    const afterRedo = deps.getMarkdown()
    pushStep({
      id: 'undo-redo',
      label: '撤销 / 重做',
      assertions: [
        { id: 'undo.api', ok: undo.ok, detail: undo.reason ?? 'ok' },
        { id: 'undo.restores-baseline', ok: afterUndo === baseline, detail: firstHeadingLine(afterUndo) },
        { id: 'redo.calls', ok: redo.ok, detail: redo.reason ?? 'ok' },
        { id: 'redo.restores-numbered', ok: afterRedo === sourceAfterWrite, detail: firstHeadingLine(afterRedo) },
      ],
      result: pick(second),
    })

    // ── Step 5 — remove managed numbers ─────────────────
    const remove = deps.persistence.removeManagedNumbers()
    await wait(700)
    const afterRemove = deps.getMarkdown()
    sourceAfterRemove = afterRemove
    const remainingNumberedLines = afterRemove.split(/\r?\n/).filter(line => {
      const match = /^#{1,6}\s+(.*)$/.exec(line)
      if (!match) return false
      return isRewritableHeadingNumber(scanHeadingNumber(match[1]).first)
    })
    pushStep({
      id: 'remove',
      label: '移除墨章管理的编号',
      assertions: [
        { id: 'remove.applied', ok: remove.status === 'APPLIED', detail: remove.status },
        { id: 'remove.no-managed-prefix', ok: remainingNumberedLines.length === 0, detail: remainingNumberedLines.join(' | ') || 'none' },
        { id: 'remove.titles-preserved', ok: baselineHeadingTitles(baseline).every(t => afterRemove.includes(t)), detail: '标题文字必须保留' },
      ],
      result: pick(remove),
    })

    // ── Step 6 — adaptive README: one visible number, zero false conflicts ──
    deps.persistence.setSettings({
      storageMode: 'render',
      existingNumberPolicy: 'adaptive',
      adaptiveNumberingStyle: 'plugin',
      syncTiming: 'manual',
    })
    deps.replaceContent(ADAPTIVE_README_FIXTURE)
    await wait(1800)
    const adaptiveDom = deps.readDomFacts()
    const adaptiveDiagnostics = await pollDiagnostics(
      deps,
      facts => !facts.codes.some(isNumberingDiagnosticCode),
      4000,
    )
    const adaptiveHeadingTexts = adaptiveDom?.headingTexts ?? []
    const adaptiveProjected = adaptiveDom?.projectedLabels ?? []
    const adaptiveConflicts = (adaptiveDiagnostics?.codes ?? []).filter(isNumberingDiagnosticCode)
    pushStep({
      id: 'adaptive-readme',
      label: '自适应编号：README 只显示一套编号且无冲突',
      assertions: [
        { id: 'adaptive.headings', ok: adaptiveHeadingTexts.length === 4, detail: String(adaptiveHeadingTexts.length) },
        { id: 'adaptive.source-numbers-visible', ok: adaptiveHeadingTexts.slice(1).every(text => /^\d+\./.test(text)), detail: adaptiveHeadingTexts.join(' | ') },
        { id: 'adaptive.no-projected-duplicate', ok: adaptiveProjected.slice(1).every(label => label == null), detail: adaptiveProjected.join(',') },
        { id: 'adaptive.no-double-prefix', ok: adaptiveHeadingTexts.every(text => !hasDoublePrefix(text)), detail: '不得出现 1 1.目录结构' },
        { id: 'adaptive.no-conflict-diagnostics', ok: adaptiveConflicts.length === 0, detail: adaptiveConflicts.join(',') || 'none' },
      ],
      result: { status: 'UNCHANGED', reason: 'adaptive-readme', patchCount: 0 },
    })

    // ── Step 7 — adaptive document style completes a missing number ──
    const documentStyleFixture = [
      '# 文档风格',
      '',
      '## 1. 目录结构',
      '',
      '## 2. 环境依赖',
      '',
      '## 数据',
      '',
    ].join('\n')
    deps.persistence.setSettings({
      storageMode: 'render',
      existingNumberPolicy: 'adaptive',
      adaptiveNumberingStyle: 'document',
      syncTiming: 'manual',
    })
    deps.replaceContent(documentStyleFixture)
    await wait(1200)
    let documentStyleDom = deps.readDomFacts()
    const styleDeadline = Date.now() + 6000
    while (Date.now() < styleDeadline && documentStyleDom?.projectedLabels?.[3] == null) {
      await wait(300)
      documentStyleDom = deps.readDomFacts()
    }
    const styleHeadingTexts = documentStyleDom?.headingTexts ?? []
    const styleProjected = documentStyleDom?.projectedLabels ?? []
    pushStep({
      id: 'adaptive-document-style',
      label: '自适应编号：跟随文档样式补全缺失编号',
      assertions: [
        { id: 'style.headings', ok: styleHeadingTexts.length === 4, detail: String(styleHeadingTexts.length) },
        { id: 'style.source-preserved', ok: styleHeadingTexts[3] === '数据', detail: styleHeadingTexts[3] ?? 'missing' },
        { id: 'style.completed-label', ok: styleProjected[3] === '3.', detail: String(styleProjected[3] ?? 'null') },
        { id: 'style.no-projected-duplicate', ok: styleProjected.slice(1, 3).every(label => label == null), detail: styleProjected.slice(1, 3).join(',') },
      ],
      result: { status: 'UNCHANGED', reason: 'adaptive-document-style', patchCount: 0 },
    })

    // ── Step 7b — DEFAULT style (never explicitly chosen) follows the document ──
    // The reported defect: a lone `第二章` must make the missing heading render
    // `第一章`, without any explicit document-style setting. A wrong chapter
    // (第九章) keeps its source format but is still diagnosed.
    deps.persistence.resetAdaptiveNumberingStyle()
    const autoStyleFixture = [
      '# 文档',
      '',
      '## 系统设计',
      '',
      '## 第二章 实验结果',
      '',
    ].join('\n')
    deps.replaceContent(autoStyleFixture)
    await wait(1200)
    let autoStyleDom = deps.readDomFacts()
    {
      const deadline = Date.now() + 6000
      while (Date.now() < deadline && autoStyleDom?.projectedLabels?.[1] == null) {
        await wait(300)
        autoStyleDom = deps.readDomFacts()
      }
      const texts = autoStyleDom?.headingTexts ?? []
      const labels = autoStyleDom?.projectedLabels ?? []
      pushStep({
        id: 'adaptive-auto-document-style',
        label: '默认样式：文档已有「第二章」时缺失标题自动补「第一章」',
        assertions: [
          { id: 'auto.h2-label', ok: labels[1] === '第一章', detail: String(labels[1] ?? 'null') },
          { id: 'auto.body-kept', ok: texts[1] === '系统设计', detail: texts[1] ?? 'missing' },
          { id: 'auto.source-kept', ok: texts[2] === '第二章 实验结果', detail: texts[2] ?? 'missing' },
          { id: 'auto.no-duplicate', ok: labels[2] == null, detail: String(labels[2] ?? 'null') },
        ],
        result: { status: 'UNCHANGED', reason: 'adaptive-auto-document-style', patchCount: 0 },
      })
    }

    // Same auto behavior must NOT hide a wrong chapter value.
    const wrongChapterFixture = [
      '# 文档',
      '',
      '## 系统设计',
      '',
      '## 第九章 实验结果',
      '',
    ].join('\n')
    deps.replaceContent(wrongChapterFixture)
    await wait(1200)
    const wrongDiagnostics = await pollDiagnostics(
      deps,
      facts => facts.codes.some(isNumberingDiagnosticCode),
      6000,
    )
    const wrongDom = deps.readDomFacts()
    {
      const labels = wrongDom?.projectedLabels ?? []
      const texts = wrongDom?.headingTexts ?? []
      const codes = (wrongDiagnostics?.codes ?? []).filter(isNumberingDiagnosticCode)
      pushStep({
        id: 'adaptive-auto-wrong-chapter',
        label: '默认样式：识别「第九章」格式但仍报告编号错误并可修复',
        assertions: [
          { id: 'wrong.h2-label', ok: labels[1] === '第一章', detail: String(labels[1] ?? 'null') },
          { id: 'wrong.source-kept', ok: texts[2] === '第九章 实验结果', detail: texts[2] ?? 'missing' },
          { id: 'wrong.diagnosed', ok: codes.length > 0, detail: codes.join(',') || 'none' },
          { id: 'wrong.fix-available', ok: Object.keys(wrongDiagnostics?.fixesByCode ?? {}).length > 0, detail: Object.keys(wrongDiagnostics?.fixesByCode ?? {}).join(',') || 'none' },
        ],
        result: { status: 'UNCHANGED', reason: 'adaptive-auto-wrong-chapter', patchCount: 0 },
      })
    }

    // Per-level layering: chapter H2 + decimal H3 keep their own formats.
    const layeredFixture = [
      '# 文档',
      '',
      '## 系统设计',
      '',
      '### 1.1 系统架构',
      '',
      '### 功能设计',
      '',
      '## 第二章 实验结果',
      '',
    ].join('\n')
    deps.replaceContent(layeredFixture)
    await wait(1200)
    let layeredDom = deps.readDomFacts()
    {
      const deadline = Date.now() + 6000
      while (Date.now() < deadline && (layeredDom?.projectedLabels?.[1] == null || layeredDom?.projectedLabels?.[3] == null)) {
        await wait(300)
        layeredDom = deps.readDomFacts()
      }
      const labels = layeredDom?.projectedLabels ?? []
      const texts = layeredDom?.headingTexts ?? []
      pushStep({
        id: 'adaptive-auto-layered-style',
        label: '默认样式：H2 章节式与 H3 阿拉伯数字分层共存',
        assertions: [
          { id: 'layer.h2', ok: labels[1] === '第一章', detail: String(labels[1] ?? 'null') },
          { id: 'layer.h3-source-kept', ok: texts[2] === '1.1 系统架构', detail: texts[2] ?? 'missing' },
          { id: 'layer.h3-completed', ok: labels[3] === '1.2', detail: String(labels[3] ?? 'null') },
          { id: 'layer.h2-source-kept', ok: texts[4] === '第二章 实验结果', detail: texts[4] ?? 'missing' },
        ],
        result: { status: 'UNCHANGED', reason: 'adaptive-auto-layered-style', patchCount: 0 },
      })
    }

    // ── Step 8 — the first visible level renders as `1.` (not `1`) ──
    const topLevelFixture = [
      '# 文档',
      '',
      '## 研究背景',
      '',
      '### 问题提出',
      '',
      '## 研究方法',
      '',
    ].join('\n')
    deps.persistence.setSettings({
      storageMode: 'render',
      existingNumberPolicy: 'adaptive',
      adaptiveNumberingStyle: 'plugin',
      syncTiming: 'manual',
    })
    deps.replaceContent(topLevelFixture)
    await wait(1200)
    let topLevelDom = deps.readDomFacts()
    const topLevelDeadline = Date.now() + 6000
    while (Date.now() < topLevelDeadline && topLevelDom?.projectedLabels?.[1] == null) {
      await wait(300)
      topLevelDom = deps.readDomFacts()
    }
    const topLevelLabels = topLevelDom?.projectedLabels ?? []
    pushStep({
      id: 'top-level-terminator',
      label: '一级编号显示为 1.（不是 1）',
      assertions: [
        { id: 'toplevel.h2', ok: topLevelLabels[1] === '1.', detail: String(topLevelLabels[1] ?? 'null') },
        { id: 'toplevel.h3', ok: topLevelLabels[2] === '1.1', detail: String(topLevelLabels[2] ?? 'null') },
        { id: 'toplevel.h2-sibling', ok: topLevelLabels[3] === '2.', detail: String(topLevelLabels[3] ?? 'null') },
      ],
      result: { status: 'UNCHANGED', reason: 'top-level-terminator', patchCount: 0 },
    })

    // ── Step 9 — a WRONG source number (`6.` under `6.`) is never adopted silently ──
    const invalidSourceFixture = [
      '# 对象题注 Runtime Fixture',
      '',
      '## 说明段落',
      '',
      '## 表格区',
      '',
      '### 表格 A',
      '',
      '### 表格 B',
      '',
      '## 图片区',
      '',
      '## 代码区',
      '',
      '## 公式区',
      '',
      '## 混合区',
      '',
      '### 6. 表格 C',
      '',
    ].join('\n')
    const INVALID_LINE = 19
    deps.persistence.setSettings({
      storageMode: 'render',
      existingNumberPolicy: 'adaptive',
      adaptiveNumberingStyle: 'plugin',
      syncTiming: 'manual',
    })
    deps.replaceContent(invalidSourceFixture)
    deps.blurEditorFocus?.()
    await wait(1800)
    const invalidDiagnostics = await pollDiagnostics(
      deps,
      facts => (facts.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(INVALID_LINE),
      6000,
    )
    const invalidDom = deps.readDomFacts()
    const invalidIndex = (invalidDom?.headingTexts ?? []).findIndex(text => text.includes('表格 C'))
    const invalidHeading = invalidIndex >= 0 ? invalidDom?.headingTexts[invalidIndex] ?? '' : ''
    const invalidProjection = invalidIndex >= 0 ? invalidDom?.projectedLabels[invalidIndex] ?? null : null
    const invalidTitle = invalidHeading
    const invalidComposed = invalidProjection == null || invalidProjection === ''
      ? invalidTitle
      : `${invalidProjection} ${invalidTitle}`
    // R37/R38 — the mismatch at L19 must be BOUND to 表格 C, never to 表格 A.
    const mismatchNode = (invalidDiagnostics?.nodesByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])
      .find(node => node.line === INVALID_LINE) ?? null
    const tableCDataLine = invalidIndex >= 0
      ? invalidDom?.headingDataLines?.[invalidIndex] ?? null
      : null
    const tableAIndex = (invalidDom?.headingTexts ?? []).findIndex(text => text.includes('表格 A'))
    const tableADataLine = tableAIndex >= 0
      ? invalidDom?.headingDataLines?.[tableAIndex] ?? null
      : null
    const boundToTableC = mismatchNode != null && (
      (mismatchNode.targetText ?? '').includes('表格 C')
      || (tableCDataLine != null && mismatchNode.targetDataLine === tableCDataLine)
    )
    const boundToTableA = mismatchNode != null && (
      (mismatchNode.targetText ?? '').includes('表格 A')
      || (tableADataLine != null && mismatchNode.targetDataLine === tableADataLine)
    )
    pushStep({
      id: 'invalid-source-number',
      label: '错误源码编号 6. 显示真实源码编号（不遮罩、不投影）',
      assertions: [
        {
          id: 'invalid.diagnostic',
          ok: (invalidDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(INVALID_LINE),
          detail: (invalidDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).join(',') || 'none',
        },
        { id: 'invalid.source-preserved', ok: invalidHeading.startsWith('6.'), detail: invalidHeading },
        { id: 'invalid.mask-count', ok: (invalidDom?.maskCount ?? 0) === 0, detail: String(invalidDom?.maskCount ?? 0) },
        { id: 'invalid.projection-empty', ok: invalidProjection == null || invalidProjection === '', detail: String(invalidProjection ?? 'null') },
        {
          id: 'invalid.visible-single',
          ok: invalidComposed.replace(/\s+/g, ' ').trim() === '6. 表格 C',
          detail: `composed=${invalidComposed}`,
        },
        {
          id: 'invalid.no-false-positive',
          ok: !(invalidDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(7)
            && !(invalidDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(9),
          detail: (invalidDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).join(',') || 'none',
        },
        {
          id: 'invalid.binding-table-c',
          ok: boundToTableC,
          detail: `target=${mismatchNode?.targetText ?? 'null'} line=${mismatchNode?.targetDataLine ?? 'null'} identity=${mismatchNode?.stableIdentity ?? 'null'}`,
        },
        {
          id: 'invalid.no-binding-table-a',
          ok: !boundToTableA,
          detail: `表格A line=${tableADataLine ?? 'null'} bound=${boundToTableA}`,
        },
      ],
      result: { status: 'UNCHANGED', reason: 'invalid-source-number', patchCount: 0 },
    })

    // ── Step 10 — the safe repair path writes the structural number ──
    deps.persistence.setSettings({ storageMode: 'source', existingNumberPolicy: 'adaptive' })
    const repair = deps.persistence.runSync('acceptance-adaptive-invalid-repair')
    await wait(1200)
    const repairedSource = deps.getMarkdown()
    const repairedDom = deps.readDomFacts()
    const repairedHeading = repairedDom?.headingTexts.find(text => text.includes('表格 C')) ?? ''
    const repairedIndex = (repairedDom?.headingTexts ?? []).findIndex(text => text.includes('表格 C'))
    const repairedProjection = repairedIndex >= 0 ? repairedDom?.projectedLabels[repairedIndex] ?? null : null
    const composed = repairedProjection == null || repairedProjection === ''
      ? repairedHeading
      : `${repairedProjection} ${repairedHeading}`
    const count61 = (composed.match(/6\.1/g) ?? []).length
    // R39 — the repaired SOURCE must also retire the stale `6.` diagnostic.
    const repairedDiagnostics = await pollDiagnostics(
      deps,
      facts => !(facts.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(INVALID_LINE),
      6000,
    )
    pushStep({
      id: 'invalid-source-number-repair',
      label: '安全修复：6. → 6.1（只替换编号前缀）',
      assertions: [
        { id: 'repair.applied', ok: repair.status === 'APPLIED', detail: repair.status },
        { id: 'repair.source', ok: repairedSource.includes('### 6.1 表格 C'), detail: firstHeadingLine(repairedSource) },
        { id: 'repair.no-double', ok: !repairedSource.includes('6.1 6.'), detail: '不得出现 6.1 6. 表格 C' },
        { id: 'repair.visible', ok: repairedHeading.startsWith('6.1 表格 C'), detail: repairedHeading || 'none' },
        { id: 'repair.body-preserved', ok: repairedSource.includes('表格 C'), detail: '标题正文必须保留' },
        {
          id: 'repair.diagnostic-cleared',
          ok: !(repairedDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(INVALID_LINE),
          detail: (repairedDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).join(',') || 'none',
        },
        {
          id: 'repair.no-redundant-projection',
          ok: repairedProjection == null || repairedProjection === '',
          detail: String(repairedProjection ?? 'null'),
        },
        {
          id: 'repair.single-visible-number',
          ok: count61 === 1 && composed.replace(/\s+/g, ' ').trim() === '6.1 表格 C',
          detail: `composed=${composed} count=${count61}`,
        },
        { id: 'repair.mask-cleared', ok: (repairedDom?.maskCount ?? 0) === 0, detail: String(repairedDom?.maskCount ?? 0) },
      ],
      result: pick(repair),
    })

    // ── Step 10b — R41: the repaired source is REALLY persisted to disk ──
    let diskAfterRepair: string | null = null
    let diskSaved = false
    if (deps.saveDocument) {
      diskSaved = await deps.saveDocument()
      await wait(900)
      diskAfterRepair = deps.readDiskMarkdown?.() ?? null
    }
    pushStep({
      id: 'invalid-source-number-disk',
      label: 'R41 — 修复结果真实落盘（磁盘 Markdown）',
      assertions: [
        { id: 'disk.save-api', ok: deps.saveDocument != null, detail: deps.saveDocument == null ? 'SAVE_API_NOT_AVAILABLE' : 'ok' },
        { id: 'disk.saved', ok: diskSaved, detail: String(diskSaved) },
        {
          id: 'disk.source',
          ok: diskAfterRepair != null && diskAfterRepair.includes('### 6.1 表格 C'),
          detail: diskAfterRepair == null ? 'DISK_READ_FAILED' : firstHeadingLine(diskAfterRepair),
        },
        { id: 'disk.no-double', ok: diskAfterRepair == null || !diskAfterRepair.includes('6.1 6.'), detail: '磁盘不得出现双重编号' },
        { id: 'disk.body-preserved', ok: diskAfterRepair == null || diskAfterRepair.includes('表格 C'), detail: '磁盘标题正文必须保留' },
      ],
      result: pick(repair),
    })

    // The repaired state must survive a second authoritative sync / refresh.
    const resync = deps.persistence.resynchronizeAll()
    await wait(1200)
    const settledDom = deps.readDomFacts()
    const settledIndex = (settledDom?.headingTexts ?? []).findIndex(text => text.includes('表格 C'))
    const settledProjection = settledIndex >= 0 ? settledDom?.projectedLabels[settledIndex] ?? null : null
    const settledHeading = settledIndex >= 0 ? settledDom?.headingTexts[settledIndex] : ''
    pushStep({
      id: 'invalid-source-number-settled',
      label: '修复后再次刷新仍只显示一套编号',
      assertions: [
        { id: 'settled.status', ok: resync.status === 'UNCHANGED', detail: resync.status },
        { id: 'settled.projection-empty', ok: settledProjection == null || settledProjection === '', detail: String(settledProjection ?? 'null') },
        { id: 'settled.visible', ok: settledHeading === '6.1 表格 C', detail: settledHeading || 'none' },
        { id: 'settled.mask-cleared', ok: (settledDom?.maskCount ?? 0) === 0, detail: String(settledDom?.maskCount ?? 0) },
      ],
      result: pick(resync),
    })

    // ── Step 11 — the repaired state survives storage-mode switching ──
    deps.persistence.setSettings({ storageMode: 'render' })
    await wait(900)
    const renderModeDom = deps.readDomFacts()
    const renderIndex = (renderModeDom?.headingTexts ?? []).findIndex(text => text.includes('表格 C'))
    const renderProjection = renderIndex >= 0 ? renderModeDom?.projectedLabels[renderIndex] ?? null : null
    const renderHeading = renderIndex >= 0 ? renderModeDom?.headingTexts[renderIndex] : ''

    deps.persistence.setSettings({ storageMode: 'source' })
    const switchedBack = deps.persistence.resynchronizeAll()
    await wait(900)
    const backDom = deps.readDomFacts()
    const backIndex = (backDom?.headingTexts ?? []).findIndex(text => text.includes('表格 C'))
    const backProjection = backIndex >= 0 ? backDom?.projectedLabels[backIndex] ?? null : null
    const backHeading = backIndex >= 0 ? backDom?.headingTexts[backIndex] : ''

    pushStep({
      id: 'invalid-source-number-mode-switch',
      label: '修复后切换渲染/源码模式仍只显示一套编号',
      assertions: [
        { id: 'switch.render-visible', ok: renderHeading === '6.1 表格 C', detail: renderHeading || 'none' },
        { id: 'switch.render-projection-empty', ok: renderProjection == null || renderProjection === '', detail: String(renderProjection ?? 'null') },
        { id: 'switch.source-visible', ok: backHeading === '6.1 表格 C', detail: backHeading || 'none' },
        { id: 'switch.source-projection-empty', ok: backProjection == null || backProjection === '', detail: String(backProjection ?? 'null') },
        { id: 'switch.mask-cleared', ok: (backDom?.maskCount ?? 0) === 0 && (renderModeDom?.maskCount ?? 0) === 0, detail: `${renderModeDom?.maskCount ?? 0}/${backDom?.maskCount ?? 0}` },
        { id: 'switch.resync-unchanged', ok: switchedBack.status === 'UNCHANGED', detail: switchedBack.status },
      ],
      result: pick(switchedBack),
    })

    // ── Step 12 — reloading the same saved source must not re-add the number ──
    deps.replaceContent(repairedSource)
    await wait(1500)
    const reopenedDom = deps.readDomFacts()
    const reopenedIndex = (reopenedDom?.headingTexts ?? []).findIndex(text => text.includes('表格 C'))
    const reopenedProjection = reopenedIndex >= 0 ? reopenedDom?.projectedLabels[reopenedIndex] ?? null : null
    const reopenedHeading = reopenedIndex >= 0 ? reopenedDom?.headingTexts[reopenedIndex] : ''
    pushStep({
      id: 'invalid-source-number-reopen',
      label: '重新载入已修复源码仍只显示一套编号',
      assertions: [
        { id: 'reopen.source', ok: deps.getMarkdown().includes('### 6.1 表格 C'), detail: firstHeadingLine(deps.getMarkdown()) },
        { id: 'reopen.visible', ok: reopenedHeading === '6.1 表格 C', detail: reopenedHeading || 'none' },
        { id: 'reopen.projection-empty', ok: reopenedProjection == null || reopenedProjection === '', detail: String(reopenedProjection ?? 'null') },
        { id: 'reopen.mask-cleared', ok: (reopenedDom?.maskCount ?? 0) === 0, detail: String(reopenedDom?.maskCount ?? 0) },
      ],
      result: { status: 'UNCHANGED', reason: 'invalid-source-number-reopen', patchCount: 0 },
    })

    // ── Step 13 — R52/R53/R54/R55: user-edited `4.11` dynamic case ──────
    // The reported defect: `4.1` edited to `4.11` must be a SEQUENCE error
    // bound to that heading, with a single visible `4.1` (never `4.1 4.11`).
    const sequenceFixture = [
      '# 文档',
      '',
      '## 1. 章节一',
      '',
      '## 2. 章节二',
      '',
      '## 3. 章节三',
      '',
      '## 4. 2026年研究结果',
      '',
      '### 4.11 3D模型分析',
      '',
      '### 4.2 Python 3.12 环境',
      '',
    ].join('\n')
    const SEQUENCE_LINE = 11
    deps.persistence.setSettings({
      storageMode: 'render',
      existingNumberPolicy: 'adaptive',
      adaptiveNumberingStyle: 'plugin',
      syncTiming: 'manual',
    })
    deps.replaceContent(sequenceFixture)
    // R81/R89 — sample the FOCUSED (edit) state BEFORE leaving the title; it
    // must show the SAME source number as the stable state below.
    await wait(400)
    const seqFocusedDom = deps.readDomFacts()
    deps.blurEditorFocus?.()
    await wait(1800)
    const sequenceDiagnostics = await pollDiagnostics(
      deps,
      facts => (facts.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(SEQUENCE_LINE),
      6000,
    )
    const sequenceDom = deps.readDomFacts()
    const seqIndex = (sequenceDom?.headingTexts ?? []).findIndex(text => text.includes('3D模型分析'))
    const seqHeading = seqIndex >= 0 ? sequenceDom?.headingTexts[seqIndex] ?? '' : ''
    const seqProjection = seqIndex >= 0 ? sequenceDom?.projectedLabels[seqIndex] ?? null : null
    const seqComposed = seqProjection == null || seqProjection === ''
      ? seqHeading
      : `${seqProjection} ${seqHeading}`
    const seqNode = (sequenceDiagnostics?.nodesByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])
      .find(node => node.line === SEQUENCE_LINE) ?? null
    const seqFocusedIndex = (seqFocusedDom?.headingTexts ?? [])
      .findIndex(text => text.includes('3D模型分析'))
    const seqFocusedHeading = seqFocusedIndex >= 0
      ? seqFocusedDom?.headingTexts[seqFocusedIndex] ?? ''
      : ''
    const seqFocusedProjection = seqFocusedIndex >= 0
      ? seqFocusedDom?.projectedLabels[seqFocusedIndex] ?? null
      : null
    const seqFix = (sequenceDiagnostics?.fixesByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])
      .find(fix => fix.line === SEQUENCE_LINE) ?? null
    const seqFixId = seqFix?.diagnosticId
      ?? (sequenceDiagnostics?.idsByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])[0]
      ?? ''
    pushStep({
      id: 'sequence-error-4-11',
      label: '用户主动改错 4.1 → 4.11：顺序错误诊断 + 真实源码编号（无遮罩/无投影）',
      assertions: [
        {
          id: 'sequence.diagnostic',
          ok: (sequenceDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(SEQUENCE_LINE),
          detail: (sequenceDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).join(',') || 'none',
        },
        {
          id: 'sequence.title',
          ok: sequenceDiagnostics?.titlesByCode?.['HEADING_NUMBER_MISMATCH'] === '标题编号顺序错误',
          detail: sequenceDiagnostics?.titlesByCode?.['HEADING_NUMBER_MISMATCH'] ?? 'none',
        },
        {
          id: 'sequence.binding',
          ok: seqNode != null && (seqNode.targetText ?? '').includes('3D模型分析'),
          detail: `target=${seqNode?.targetText ?? 'null'} identity=${seqNode?.stableIdentity ?? 'null'}`,
        },
        { id: 'sequence.source-preserved', ok: seqHeading.startsWith('4.11'), detail: seqHeading || 'none' },
        { id: 'sequence.mask-count', ok: (sequenceDom?.maskCount ?? 0) === 0, detail: String(sequenceDom?.maskCount ?? 0) },
        {
          id: 'sequence.projection-empty',
          ok: seqProjection == null || seqProjection === '',
          detail: String(seqProjection ?? 'null'),
        },
        {
          id: 'sequence.visible-single',
          ok: seqComposed.replace(/\s+/g, ' ').trim() === '4.11 3D模型分析',
          detail: `composed=${seqComposed}`,
        },
        {
          id: 'sequence.fix-button',
          ok: seqFix != null && seqFix.capability === 'AUTO_SAFE'
            && seqFix.numberingAfter.includes('### 4.1 3D模型分析'),
          detail: seqFix == null ? 'NO_FIX_CAPABILITY' : `${seqFix.capability}/${seqFix.label}->${seqFix.numberingAfter}`,
        },
        {
          id: 'sequence.focus-consistency',
          ok: seqFocusedHeading === seqHeading
            && (seqFocusedProjection == null || seqFocusedProjection === '')
            && (seqFocusedDom?.maskCount ?? 0) === 0,
          detail: `edit="${seqFocusedHeading}" stable="${seqHeading}" projection=${String(seqFocusedProjection ?? 'null')}`,
        },
        {
          id: 'sequence.no-false-positive',
          ok: !(sequenceDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(13)
            && !(sequenceDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(9),
          detail: (sequenceDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).join(',') || 'none',
        },
      ],
      result: { status: 'UNCHANGED', reason: 'sequence-error-4-11', patchCount: 0 },
    })

    // ── Step 13a — R82/R83: continuous edit updates the LIVE number ─────
    // Keep typing the same wrong number; the panel/diagnostic content must
    // follow the latest source (never stay on 4.11/4.1) even though the stable
    // diagnostic identity and target identity do not change.
    const liveFixture = sequenceFixture.replace('### 4.11 3D模型分析', '### 4.1111111 3D模型分析')
    deps.replaceContent(liveFixture)
    const liveDiagnostics = await pollDiagnostics(
      deps,
      facts => facts.detectedByLine?.[SEQUENCE_LINE] === '4.1111111',
      8000,
    )
    const liveDom = deps.readDomFacts()
    const liveIndex = (liveDom?.headingTexts ?? []).findIndex(text => text.includes('3D模型分析'))
    const liveHeading = liveIndex >= 0 ? liveDom?.headingTexts[liveIndex] ?? '' : ''
    const liveProjection = liveIndex >= 0 ? liveDom?.projectedLabels[liveIndex] ?? null : null
    const liveReasons = liveDiagnostics?.mismatchReasonsByLine?.[SEQUENCE_LINE] ?? []
    pushStep({
      id: 'sequence-error-live-update',
      label: '连续输入 4.11 → 4.1111111：诊断内容实时跟随最新源码',
      assertions: [
        { id: 'live.diagnostic', ok: (liveDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(SEQUENCE_LINE), detail: (liveDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).join(',') || 'none' },
        { id: 'live.detected-number', ok: liveDiagnostics?.detectedByLine?.[SEQUENCE_LINE] === '4.1111111', detail: liveDiagnostics?.detectedByLine?.[SEQUENCE_LINE] ?? 'none' },
        { id: 'live.reason', ok: liveReasons.includes('NUMBER_SEQUENCE_MISMATCH'), detail: liveReasons.join(',') || 'none' },
        { id: 'live.source', ok: liveHeading.startsWith('4.1111111'), detail: liveHeading || 'none' },
        { id: 'live.projection-empty', ok: liveProjection == null || liveProjection === '', detail: String(liveProjection ?? 'null') },
        { id: 'live.mask-count', ok: (liveDom?.maskCount ?? 0) === 0, detail: String(liveDom?.maskCount ?? 0) },
      ],
      result: { status: 'UNCHANGED', reason: 'sequence-error-live-update', patchCount: 0 },
    })

    // ── Step 13b — R92: REAL panel button click repairs the Markdown ────
    const liveFix = (liveDiagnostics?.fixesByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])
      .find(fix => fix.line === SEQUENCE_LINE) ?? null
    const liveFixId = liveFix?.diagnosticId
      ?? (liveDiagnostics?.idsByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])[0]
      ?? seqFixId
    const panelClick = liveFixId !== '' && deps.clickPanelFixDiagnostic
      ? deps.clickPanelFixDiagnostic(liveFixId)
      : { found: false, visible: false, clicked: false }
    let panelRepaired = false
    for (let i = 0; i < 20; i++) {
      await wait(400)
      if (deps.getMarkdown().includes('### 4.1 3D模型分析')) { panelRepaired = true; break }
    }
    const panelSource = deps.getMarkdown()
    const panelDom = deps.readDomFacts()
    const panelIndex = (panelDom?.headingTexts ?? []).findIndex(text => text.includes('3D模型分析'))
    const panelHeading = panelIndex >= 0 ? panelDom?.headingTexts[panelIndex] : ''
    const panelDiagnostics = await pollDiagnostics(
      deps,
      facts => !(facts.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(SEQUENCE_LINE),
      6000,
    )
    pushStep({
      id: 'sequence-error-panel-fix',
      label: '文档检测面板真实按钮点击：4.11 → 4.1（源码事务 + 诊断清除）',
      assertions: [
        { id: 'panel-fix.button-found', ok: panelClick.found, detail: String(panelClick.found) },
        { id: 'panel-fix.button-visible', ok: panelClick.visible, detail: String(panelClick.visible) },
        { id: 'panel-fix.clicked', ok: panelClick.clicked, detail: String(panelClick.clicked) },
        { id: 'panel-fix.source', ok: panelRepaired && panelSource.includes('### 4.1 3D模型分析'), detail: firstHeadingLine(panelSource) },
        { id: 'panel-fix.no-4-11', ok: !panelSource.includes('4.11'), detail: '不得残留 4.11' },
        { id: 'panel-fix.sibling-intact', ok: panelSource.includes('### 4.2 Python 3.12 环境'), detail: '兄弟标题正文必须保留' },
        { id: 'panel-fix.visible', ok: panelHeading === '4.1 3D模型分析', detail: panelHeading || 'none' },
        { id: 'panel-fix.mask-count', ok: (panelDom?.maskCount ?? 0) === 0, detail: String(panelDom?.maskCount ?? 0) },
        {
          id: 'panel-fix.diagnostic-cleared',
          ok: !(panelDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(SEQUENCE_LINE),
          detail: (panelDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).join(',') || 'none',
        },
      ],
      result: { status: 'APPLIED', reason: 'acceptance-sequence-panel-fix', patchCount: 1 },
    })

    // ── Step 13c — Undo restores the wrong number + its diagnostic ──────
    const sequenceUndo = deps.undo()
    let undoSource = deps.getMarkdown()
    for (let i = 0; i < 20 && !undoSource.includes('4.11'); i++) {
      await wait(400)
      undoSource = deps.getMarkdown()
    }
    const undoDiagnostics = await pollDiagnostics(
      deps,
      facts => (facts.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(SEQUENCE_LINE),
      8000,
    )
    const sequenceRedo = deps.redo()
    let redoSource = deps.getMarkdown()
    for (let i = 0; i < 20 && !redoSource.includes('### 4.1 3D模型分析'); i++) {
      await wait(400)
      redoSource = deps.getMarkdown()
    }
    const redoDiagnostics = await pollDiagnostics(
      deps,
      facts => !(facts.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(SEQUENCE_LINE),
      8000,
    )
    pushStep({
      id: 'sequence-error-undo-redo',
      label: '原生撤销恢复错误编号与诊断，重做恢复正确编号',
      assertions: [
        { id: 'undo.ok', ok: sequenceUndo.ok, detail: sequenceUndo.reason ?? 'ok' },
        { id: 'undo.source', ok: undoSource.includes('### 4.1111111 3D模型分析'), detail: firstHeadingLine(undoSource) },
        {
          id: 'undo.diagnostic-restored',
          ok: (undoDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(SEQUENCE_LINE),
          detail: (undoDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).join(',') || 'none',
        },
        { id: 'redo.ok', ok: sequenceRedo.ok, detail: sequenceRedo.reason ?? 'ok' },
        { id: 'redo.source', ok: redoSource.includes('### 4.1 3D模型分析'), detail: firstHeadingLine(redoSource) },
        {
          id: 'redo.diagnostic-cleared',
          ok: !(redoDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).includes(SEQUENCE_LINE),
          detail: (redoDiagnostics?.linesByCode['HEADING_NUMBER_MISMATCH'] ?? []).join(',') || 'none',
        },
      ],
      result: { status: 'APPLIED', reason: 'acceptance-sequence-undo-redo', patchCount: 1 },
    })

    // ── Step 13d — a second sync is a no-op (idempotence) ───────────────
    deps.persistence.setSettings({ storageMode: 'source', existingNumberPolicy: 'adaptive' })
    const sequenceRepair = deps.persistence.resynchronizeAll()
    await wait(900)
    pushStep({
      id: 'sequence-error-repair',
      label: '修复后再次同步为 NO_OP（幂等）',
      assertions: [
        { id: 'sequence-repair.unchanged', ok: sequenceRepair.status === 'UNCHANGED', detail: sequenceRepair.status },
        { id: 'sequence-repair.source', ok: deps.getMarkdown().includes('### 4.1 3D模型分析'), detail: firstHeadingLine(deps.getMarkdown()) },
      ],
      result: pick(sequenceRepair),
    })

    // ── Step 15 — R105–R112: fix lifecycle keeps a CHECKED status ───────
    // A CHECKED+error document must transition RED → RECHECK → GREEN/HINT,
    // never RED → GRAY/UNCHECKED. All observations come from the REAL status
    // square (dataset + computed background) and the REAL panel button.
    const statusFixture = [
      '# 状态生命周期验收',
      '',
      '这是正文段落。',
      '',
      '## 1. 研究背景',
      '',
      '正文一。',
      '',
      '## 2. 数据说明',
      '',
      '正文二。',
      '',
      '## 3. 模型建立',
      '',
      '正文三。',
      '',
      '## 4. 2026年研究结果',
      '',
      '正文四。',
      '',
      '### 4.1111111 3D模型分析',
      '',
      '正文五。',
      '',
      '### 4.2 Python 3.12 环境',
      '',
      '正文六。',
      '',
    ].join('\n')
    deps.persistence.setSettings({
      storageMode: 'render',
      existingNumberPolicy: 'adaptive',
      adaptiveNumberingStyle: 'plugin',
      syncTiming: 'manual',
    })
    deps.replaceContent(statusFixture)
    deps.blurEditorFocus?.()
    const statusDiagnosticsBefore = await pollDiagnostics(
      deps,
      facts => (facts.nodesByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])
        .some(node => (node.targetText ?? '').includes('3D模型分析')),
      8000,
    )
    const statusDomBefore = await pollDomFacts(deps, facts => facts.headingCount > 0, 8000)
    const statusDuplicates = headingSourceProjectionDuplicates(statusDomBefore)
    const statusMismatchNode = (statusDiagnosticsBefore?.nodesByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])
      .find(node => (node.targetText ?? '').includes('3D模型分析')) ?? null
    const statusLine = statusMismatchNode?.line ?? -1
    const statusBefore = await pollStatus(deps, facts => facts.code === 'RED', 8000)
    const statusFalseConflicts = [
      'HEADING_AUTO_NUMBER_CONFLICT',
      'HEADING_MANUAL_NUMBER_PREFIX',
      'HEADING_NUMBER_ORDER_ANOMALY',
      'HEADING_DOUBLE_NUMBER_PREFIX',
      'HEADING_NUMBER_FORMAT_INCONSISTENT',
    ].filter(code => numberingCodeLines(statusDiagnosticsBefore, code).length > 0)
    pushStep({
      id: 'status-before-fix',
      label: 'R105/R109 — 已检查且存在编号错误：真实色块为红色',
      assertions: [
        { id: 'status.before-code', ok: statusBefore?.code === 'RED', detail: String(statusBefore?.code ?? 'none') },
        { id: 'status.before-errors', ok: (statusBefore?.errorCount ?? 0) > 0, detail: String(statusBefore?.errorCount ?? 'null') },
        { id: 'status.before-text', ok: !/未检测|未检查/.test(statusBefore?.text ?? ''), detail: statusBefore?.text ?? 'none' },
        { id: 'status.before-diagnostic', ok: statusLine > 0, detail: `line=${statusLine}` },
        { id: 'status.before-bg', ok: (statusBefore?.backgroundColor ?? '') !== '', detail: statusBefore?.backgroundColor ?? 'none' },
        // R113/R116/R117 — correct source numbers must be carried by the SOURCE
        // only: no projected number on ANY confirmable source heading.
        {
          id: 'status.dom-no-double-projection',
          ok: statusDuplicates.length === 0,
          detail: statusDuplicates.length === 0
            ? `headings=${statusDomBefore?.headingCount ?? 'none'} duplicates=0`
            : JSON.stringify(statusDuplicates),
        },
        // R118 — the single intentional error keeps its STRUCTURED name.
        {
          id: 'status.diagnostic-structured-title',
          ok: statusDiagnosticsBefore?.titlesByCode?.['HEADING_NUMBER_MISMATCH'] === '标题编号顺序错误',
          detail: statusDiagnosticsBefore?.titlesByCode?.['HEADING_NUMBER_MISMATCH'] ?? 'none',
        },
        // R117 — no false "编号冲突" on the correct headings.
        {
          id: 'status.no-false-conflict',
          ok: statusFalseConflicts.length === 0,
          detail: statusFalseConflicts.join(',') || 'none',
        },
      ],
      result: { status: 'UNCHANGED', reason: 'status-before-fix', patchCount: 0 },
    })

    // ── Step 15a — R115: whole-document reload must REBUILD, never lose, the
    // source-number takeover (same document text, not a different document).
    deps.replaceContent(statusFixture)
    deps.blurEditorFocus?.()
    const reloadDiagnostics = await pollDiagnostics(
      deps,
      facts => (facts.nodesByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])
        .some(node => (node.targetText ?? '').includes('3D模型分析')),
      10000,
    )
    const reloadDom = await pollDomFacts(
      deps,
      facts => facts.headingCount > 0 && headingSourceProjectionDuplicates(facts).length === 0,
      8000,
    )
    const reloadDuplicates = headingSourceProjectionDuplicates(reloadDom)
    const reloadStatus = await pollStatus(deps, facts => facts.code === 'RED', 8000)
    const reloadNode = (reloadDiagnostics?.nodesByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])
      .find(node => (node.targetText ?? '').includes('3D模型分析')) ?? null
    const reloadLine = reloadNode?.line ?? -1
    const reloadFix = (reloadDiagnostics?.fixesByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])
      .find(fix => fix.line === reloadLine) ?? null
    const reloadFixId = reloadFix?.diagnosticId
      ?? (reloadDiagnostics?.idsByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])[0]
      ?? ''
    pushStep({
      id: 'status-reload-rebuild',
      label: 'R115 — 同一文档整文档重载后：源码编号接管与诊断绑定仍然有效',
      assertions: [
        { id: 'reload.source-preserved', ok: deps.getMarkdown().includes('### 4.1111111 3D模型分析'), detail: firstHeadingLine(deps.getMarkdown()) },
        {
          id: 'reload.dom-no-double-projection',
          ok: reloadDuplicates.length === 0,
          detail: reloadDuplicates.length === 0
            ? `headings=${reloadDom?.headingCount ?? 'none'} duplicates=0`
            : JSON.stringify(reloadDuplicates),
        },
        { id: 'reload.diagnostic', ok: reloadLine > 0, detail: `line=${reloadLine}` },
        {
          id: 'reload.diagnostic-title',
          ok: reloadDiagnostics?.titlesByCode?.['HEADING_NUMBER_MISMATCH'] === '标题编号顺序错误',
          detail: reloadDiagnostics?.titlesByCode?.['HEADING_NUMBER_MISMATCH'] ?? 'none',
        },
        { id: 'reload.fix-button', ok: reloadFixId !== '', detail: reloadFixId || 'none' },
        { id: 'reload.status-red', ok: reloadStatus?.code === 'RED', detail: String(reloadStatus?.code ?? 'none') },
      ],
      result: { status: 'UNCHANGED', reason: 'status-reload-rebuild', patchCount: 0 },
    })

    const statusClick = reloadFixId !== '' && deps.clickPanelFixDiagnostic
      ? deps.clickPanelFixDiagnostic(reloadFixId)
      : { found: false, visible: false, clicked: false }
    // R110.5 — sample the REAL status square between click and completion. A
    // transient RED→GRAY→GREEN flicker is a defect even if the final is green.
    const statusTrace: string[] = []
    const traceTimer = setInterval(() => {
      try {
        const code = deps.readStatusFacts?.()?.code
        if (code) statusTrace.push(code)
      } catch { /* fail-open */ }
    }, 100)
    let statusSourceFixed = false
    for (let i = 0; i < 20; i++) {
      await wait(400)
      if (deps.getMarkdown().includes('### 4.1 3D模型分析')) { statusSourceFixed = true; break }
    }
    const statusDiagnosticsAfter = await pollDiagnostics(
      deps,
      facts => !(facts.nodesByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])
        .some(node => (node.targetText ?? '').includes('3D模型分析')),
      8000,
    )
    const statusAfter = await pollStatus(
      deps,
      facts => (facts.code === 'GREEN' || facts.code === 'HINT') && isPassedGreen(facts.backgroundColor),
      10000,
    )
    const statusDomAfter = await pollDomFacts(
      deps,
      facts => facts.headingCount > 0 && headingSourceProjectionDuplicates(facts).length === 0,
      8000,
    )
    const statusDuplicatesAfter = headingSourceProjectionDuplicates(statusDomAfter)
    const statusAllSourceSingle = statusDomAfter != null
      && statusDuplicatesAfter.length === 0
      && statusDomAfter.headingTexts.every(text => !hasDoublePrefix(`## ${text}`))
    clearInterval(traceTimer)
    const unexpectedUncheckedTrace = statusTrace.filter(code => code === 'GRAY').length
    pushStep({
      id: 'status-after-fix',
      label: 'R106–R110 — 修复后自动复检并保持已检查状态（不得变灰）',
      assertions: [
        { id: 'status.fix-source', ok: statusSourceFixed && deps.getMarkdown().includes('### 4.1 3D模型分析'), detail: firstHeadingLine(deps.getMarkdown()) },
        { id: 'status.fix-diagnostic-cleared', ok: !(statusDiagnosticsAfter?.codes ?? []).includes('HEADING_NUMBER_MISMATCH'), detail: (statusDiagnosticsAfter?.codes ?? []).join(',') || 'none' },
        { id: 'status.after-not-gray', ok: statusAfter?.code !== 'GRAY' && statusAfter?.code != null, detail: `code=${statusAfter?.code ?? 'none'} text=${statusAfter?.text ?? 'none'}` },
        { id: 'status.after-normal', ok: statusAfter?.code === 'GREEN' || statusAfter?.code === 'HINT', detail: `code=${statusAfter?.code ?? 'none'}` },
        { id: 'status.after-zero-errors', ok: (statusAfter?.errorCount ?? -1) === 0, detail: String(statusAfter?.errorCount ?? 'null') },
        { id: 'status.after-zero-warnings', ok: (statusAfter?.warningCount ?? -1) === 0, detail: String(statusAfter?.warningCount ?? 'null') },
        { id: 'status.after-text', ok: !/未检测|未检查/.test(statusAfter?.text ?? ''), detail: statusAfter?.text ?? 'none' },
        // R148 — the CHECKED+clean square must be the product GREEN (blue is
        // reserved for a real detection-in-progress state).
        {
          id: 'status.after-green',
          ok: isPassedGreen(statusAfter?.backgroundColor),
          detail: statusAfter?.backgroundColor ?? 'none',
        },
        // R123 — after the fix EVERY heading stays single-numbered (source only).
        {
          id: 'status.all-headings-single',
          ok: statusAllSourceSingle,
          detail: statusDomAfter == null
            ? 'no-dom'
            : `duplicates=${statusDuplicatesAfter.length} headings=${statusDomAfter.headingCount}`,
        },
        {
          id: 'status.no-unchecked-flicker',
          ok: unexpectedUncheckedTrace === 0,
          detail: `graySamples=${unexpectedUncheckedTrace} trace=${statusTrace.join('>') || 'none'}`,
        },
        { id: 'status.click', ok: statusClick.found && statusClick.visible && statusClick.clicked, detail: JSON.stringify(statusClick) },
      ],
      result: { status: 'APPLIED', reason: 'status-after-fix', patchCount: 1 },
    })

    // ── Step 15b — Undo / Redo status regression ────────────────────────
    const statusUndo = deps.undo()
    let statusUndoSource = deps.getMarkdown()
    for (let i = 0; i < 20 && !statusUndoSource.includes('4.1111111'); i++) {
      await wait(400)
      statusUndoSource = deps.getMarkdown()
    }
    const statusUndoDiag = await pollDiagnostics(
      deps,
      facts => (facts.nodesByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])
        .some(node => (node.targetText ?? '').includes('3D模型分析')),
      8000,
    )
    const statusRedAgain = await pollStatus(deps, facts => facts.code === 'RED', 8000)
    const statusRedo = deps.redo()
    let statusRedoSource = deps.getMarkdown()
    for (let i = 0; i < 20 && !statusRedoSource.includes('### 4.1 3D模型分析'); i++) {
      await wait(400)
      statusRedoSource = deps.getMarkdown()
    }
    const statusGreenAgain = await pollStatus(
      deps,
      facts => (facts.code === 'GREEN' || facts.code === 'HINT') && isPassedGreen(facts.backgroundColor),
      10000,
    )
    pushStep({
      id: 'status-undo-redo',
      label: 'R111.3 — 撤销恢复红色及诊断，重做恢复正常检测状态',
      assertions: [
        { id: 'status-undo.ok', ok: statusUndo.ok, detail: statusUndo.reason ?? 'ok' },
        { id: 'status-undo.source', ok: statusUndoSource.includes('### 4.1111111 3D模型分析'), detail: firstHeadingLine(statusUndoSource) },
        { id: 'status-undo.diagnostic', ok: (statusUndoDiag?.codes ?? []).includes('HEADING_NUMBER_MISMATCH'), detail: (statusUndoDiag?.codes ?? []).join(',') || 'none' },
        { id: 'status-undo.red', ok: statusRedAgain?.code === 'RED', detail: String(statusRedAgain?.code ?? 'none') },
        { id: 'status-redo.ok', ok: statusRedo.ok, detail: statusRedo.reason ?? 'ok' },
        { id: 'status-redo.source', ok: statusRedoSource.includes('### 4.1 3D模型分析'), detail: firstHeadingLine(statusRedoSource) },
        { id: 'status-redo.not-gray', ok: statusGreenAgain?.code !== 'GRAY' && statusGreenAgain?.code != null, detail: `code=${statusGreenAgain?.code ?? 'none'} text=${statusGreenAgain?.text ?? 'none'}` },
        { id: 'status-redo.normal', ok: statusGreenAgain?.code === 'GREEN' || statusGreenAgain?.code === 'HINT', detail: String(statusGreenAgain?.code ?? 'none') },
        { id: 'status-redo.green', ok: isPassedGreen(statusGreenAgain?.backgroundColor), detail: statusGreenAgain?.backgroundColor ?? 'none' },
      ],
      result: { status: 'APPLIED', reason: 'status-undo-redo', patchCount: 1 },
    })

    // ── Step 16 — R113/R116/R117: the NORMAL document (R105-status-normal.md).
    // Every heading carries a correct source number, so the render layer must
    // show exactly ONE number per heading, no diagnostic and a BLUE square.
    const normalFixture = [
      '# 状态生命周期验收（正常）',
      '',
      '这是正文段落。',
      '',
      '## 1. 研究背景',
      '',
      '正文一。',
      '',
      '## 2. 数据说明',
      '',
      '正文二。',
      '',
      '## 3. 模型建立',
      '',
      '正文三。',
      '',
      '## 4. 2026年研究结果',
      '',
      '正文四。',
      '',
      '### 4.1 3D模型分析',
      '',
      '正文五。',
      '',
      '### 4.2 Python 3.12 环境',
      '',
      '正文六。',
      '',
    ].join('\n')
    deps.replaceContent(normalFixture)
    deps.blurEditorFocus?.()
    await wait(800)
    const normalDom = await pollDomFacts(
      deps,
      facts => facts.headingCount > 0 && headingSourceProjectionDuplicates(facts).length === 0,
      8000,
    )
    const normalDuplicates = headingSourceProjectionDuplicates(normalDom)
    const normalDiagnostics = await pollDiagnostics(
      deps,
      facts => !facts.codes.some(isNumberingDiagnosticCode),
      8000,
    )
    const normalStatus = await pollStatus(
      deps,
      facts => (facts.code === 'GREEN' || facts.code === 'HINT') && isPassedGreen(facts.backgroundColor),
      10000,
    )
    pushStep({
      id: 'status-normal-fixture',
      label: 'R113/R116/R117/R120 — 正常源码编号文档：单一编号、零误报、绿色检测通过',
      assertions: [
        { id: 'normal.headings', ok: (normalDom?.headingCount ?? 0) === 7, detail: String(normalDom?.headingCount ?? 'none') },
        {
          id: 'normal.dom-no-double-projection',
          ok: normalDuplicates.length === 0,
          detail: normalDuplicates.length === 0 ? 'duplicates=0' : JSON.stringify(normalDuplicates),
        },
        {
          id: 'normal.no-numbering-diagnostics',
          ok: normalDiagnostics != null && !normalDiagnostics.codes.some(isNumberingDiagnosticCode),
          detail: (normalDiagnostics?.codes ?? []).join(',') || 'none',
        },
        {
          id: 'normal.no-conflict',
          ok: numberingCodeLines(normalDiagnostics, 'HEADING_AUTO_NUMBER_CONFLICT').length === 0
            && numberingCodeLines(normalDiagnostics, 'HEADING_NUMBER_MISMATCH').length === 0,
          detail: `autoConflict=${numberingCodeLines(normalDiagnostics, 'HEADING_AUTO_NUMBER_CONFLICT').length} mismatch=${numberingCodeLines(normalDiagnostics, 'HEADING_NUMBER_MISMATCH').length}`,
        },
        { id: 'normal.status-green', ok: isPassedGreen(normalStatus?.backgroundColor), detail: normalStatus?.backgroundColor ?? 'none' },
        { id: 'normal.status-zero', ok: (normalStatus?.errorCount ?? -1) === 0 && (normalStatus?.warningCount ?? -1) === 0, detail: `code=${normalStatus?.code ?? 'none'} errors=${normalStatus?.errorCount ?? 'none'} warnings=${normalStatus?.warningCount ?? 'none'}` },
      ],
      result: { status: 'UNCHANGED', reason: 'status-normal-fixture', patchCount: 0 },
    })

    // ── R138 T02/T04/T06 — adaptive takeover with the independent dedupe switch
    // OFF. This is the REAL user-runtime configuration that produced every
    // visible duplicate; it must NOT change adaptive's source adoption.
    deps.persistence.setSettings({
      storageMode: 'render',
      existingNumberPolicy: 'adaptive',
      adaptiveNumberingStyle: 'plugin',
      dedupeProjectedNumbers: false,
      syncTiming: 'manual',
    })
    deps.replaceContent(statusFixture)
    deps.recheck?.()
    deps.blurEditorFocus?.()
    await wait(900)
    const dedupeOffDom = await pollDomFacts(
      deps,
      facts => facts.headingCount > 0 && headingSourceProjectionDuplicates(facts).length === 0,
      10000,
    )
    const dedupeOffDiagnostics = await pollDiagnostics(
      deps,
      facts => (facts.nodesByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])
        .some(node => (node.targetText ?? '').includes('3D模型分析')),
      12000,
    )
    const dedupeOffDuplicates = headingSourceProjectionDuplicates(dedupeOffDom)
    const dedupeOffBadLine = (dedupeOffDiagnostics?.nodesByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])
      .find(node => (node.targetText ?? '').includes('3D模型分析'))?.line ?? -1
    const dedupeOffFalseConflicts = numberingCodeLines(dedupeOffDiagnostics, 'HEADING_NUMBER_MISMATCH')
      .filter(line => line !== dedupeOffBadLine)
    const dedupeOffAutoConflicts = numberingCodeLines(dedupeOffDiagnostics, 'HEADING_AUTO_NUMBER_CONFLICT')
    const dedupeOffManualWarnings = numberingCodeLines(dedupeOffDiagnostics, 'HEADING_MANUAL_NUMBER_PREFIX')
    const dedupeOffSettings = deps.persistence.getSettings()
    // T06 — an unnumbered heading still gets a REAL generated number with the
    // switch off (the switch must not disable generation either). Build it from
    // the NORMAL fixture (the error fixture has no `### 4.1` line to remove).
    const withoutAnySource = normalFixture.replace('### 4.1 3D模型分析', '### 3D模型分析')
    let dedupeOffGeneratedDom: NumberingAcceptanceDomFacts | null = null
    for (let attempt = 0; attempt < 4; attempt++) {
      deps.replaceContent(withoutAnySource)
      deps.recheck?.()
      deps.blurEditorFocus?.()
      await wait(900)
      dedupeOffGeneratedDom = deps.readDomFacts()
      const index = headingIndexByText(dedupeOffGeneratedDom, '3D模型分析')
      if (index >= 0 && canonicalNumberLabel(dedupeOffGeneratedDom.projectedLabels[index] ?? '') === '4.1') break
      // Force the numbering listener to re-evaluate (same explicit values).
      try { deps.persistence.setSettings({ dedupeProjectedNumbers: false }) } catch { /* fail-open */ }
    }
    const generatedOffIndex = headingIndexByText(dedupeOffGeneratedDom, '3D模型分析')
    const generatedOffLabel = generatedOffIndex >= 0
      ? (dedupeOffGeneratedDom?.projectedLabels[generatedOffIndex] ?? '')
      : null
    pushStep({
      id: 'adaptive-dedupe-off',
      label: 'R132/R138 — adaptive 在去重关闭时仍接管正确源码编号、不误报、并能生成无编号标题',
      assertions: [
        { id: 'off.setting-applied', ok: dedupeOffSettings.dedupeProjectedNumbers === false, detail: String(dedupeOffSettings.dedupeProjectedNumbers) },
        {
          id: 'off.source-no-duplicate-projection',
          ok: dedupeOffDuplicates.length === 0,
          detail: dedupeOffDuplicates.length === 0 ? 'duplicates=0' : JSON.stringify(dedupeOffDuplicates),
        },
        { id: 'off.no-auto-conflict', ok: dedupeOffAutoConflicts.length === 0, detail: dedupeOffAutoConflicts.join(',') || 'none' },
        { id: 'off.no-manual-warning', ok: dedupeOffManualWarnings.length === 0, detail: dedupeOffManualWarnings.join(',') || 'none' },
        { id: 'off.no-false-mismatch', ok: dedupeOffFalseConflicts.length === 0, detail: dedupeOffFalseConflicts.join(',') || 'none' },
        { id: 'off.invalid-still-diagnosed', ok: dedupeOffBadLine > 0, detail: `line=${dedupeOffBadLine}` },
        {
          id: 'off.invalid-no-extra-projection',
          ok: headingSourceProjectionDuplicates(dedupeOffDom).every(item => !item.text.includes('3D模型分析')),
          detail: JSON.stringify(dedupeOffDuplicates),
        },
        {
          id: 'off.generated-unnumbered',
          ok: generatedOffIndex >= 0 && canonicalNumberLabel(generatedOffLabel ?? '') === '4.1',
          detail: generatedOffIndex >= 0
            ? `label=${generatedOffLabel ?? 'null'} labels=${JSON.stringify(dedupeOffGeneratedDom?.projectedLabels ?? [])}`
            : 'heading-missing',
        },
      ],
      result: { status: 'UNCHANGED', reason: 'adaptive-dedupe-off', patchCount: 0 },
    })
    // Restore the compatibility switch for the remaining (restore) flow.
    deps.persistence.setSettings({ dedupeProjectedNumbers: true })
  } catch (error) {
    return {
      schema: 'inkchapter.numbering-acceptance/v1',
      requestToken: token,
      startedAt,
      finishedAt: new Date().toISOString(),
      documentPath: deps.getActiveFilePath(),
      sourceAfterWrite,
      sourceAfterSecondSync,
      sourceAfterRemove,
      domAfterWrite,
      diagnosticsBefore,
      diagnosticsAfterFix,
      undoApi: { available: undoStackLengthStart != null, undoStackLengthStart, undoStackLengthEnd: deps.undoStackLength() },
      steps,
      failures: [`exception: ${error instanceof Error ? error.message : String(error)}`],
      verdict: 'FAIL',
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    // ALWAYS leave the fixture and the persistence settings exactly as found.
    try { deps.replaceContent(baseline) } catch { /* restore is best effort */ }
    // R114/R124 — the acceptance document is a TEST artifact: never keep a
    // document-level override behind (writing the resolved values back would
    // CREATE one and permanently pollute the test vault).
    try { deps.persistence.clearDocumentOverride() } catch { /* restore is best effort */ }
  }

  return {
    schema: 'inkchapter.numbering-acceptance/v1',
    requestToken: token,
    startedAt,
    finishedAt: new Date().toISOString(),
    documentPath: deps.getActiveFilePath(),
    sourceAfterWrite,
    sourceAfterSecondSync,
    sourceAfterRemove,
    domAfterWrite,
    diagnosticsBefore,
    diagnosticsAfterFix,
    undoApi: { available: undoStackLengthStart != null, undoStackLengthStart, undoStackLengthEnd: deps.undoStackLength() },
    steps,
    failures,
    verdict: failures.length === 0 ? 'PASS' : 'FAIL',
    error: null,
  }
}

function pick(result: NumberingSyncResult): NumberingAcceptanceStep['result'] {
  return { status: result.status, reason: result.reason, patchCount: result.patchCount }
}

const NUMBERING_DIAGNOSTIC_CODES: ReadonlySet<string> = new Set([
  'HEADING_DOUBLE_NUMBER_PREFIX',
  'HEADING_NUMBER_MISMATCH',
  'HEADING_NUMBER_MISSING',
  'HEADING_NUMBER_ORDER_ANOMALY',
  'HEADING_NUMBER_FORMAT_INCONSISTENT',
  'HEADING_NUMBER_OWNERSHIP_CONFLICT',
  'HEADING_MANUAL_NUMBER_PREFIX',
  'HEADING_AUTO_NUMBER_CONFLICT',
])

function isNumberingDiagnosticCode(code: string): boolean {
  return NUMBERING_DIAGNOSTIC_CODES.has(code)
}

/** R125 — shared with the release-regression continuous gate. */
export { isNumberingDiagnosticCode }

/**
 * Poll the CENTRAL snapshot (never a second list). Returns the last observed
 * facts even on timeout so the report can show what the panel actually held.
 */
export async function pollDiagnostics(
  deps: NumberingAcceptanceDeps,
  predicate: (facts: NumberingAcceptanceDiagnosticsFacts) => boolean,
  timeoutMs = 5000,
): Promise<NumberingAcceptanceDiagnosticsFacts | null> {
  const deadline = Date.now() + timeoutMs
  let last: NumberingAcceptanceDiagnosticsFacts | null = null
  for (;;) {
    const facts = deps.readDiagnostics()
    if (facts) last = facts
    if (facts && predicate(facts)) return facts
    if (Date.now() >= deadline) return last
    await wait(400)
  }
}

/** R96 — poll the LIVE DOM (body projection + outline + rendered TOC). */
export async function pollDomFacts(
  deps: NumberingAcceptanceDeps,
  predicate: (facts: NumberingAcceptanceDomFacts) => boolean,
  timeoutMs = 6000,
): Promise<NumberingAcceptanceDomFacts | null> {
  const deadline = Date.now() + timeoutMs
  let last: NumberingAcceptanceDomFacts | null = null
  for (;;) {
    const facts = deps.readDomFacts()
    last = facts
    if (predicate(facts)) return facts
    if (Date.now() >= deadline) return last
    await wait(400)
  }
}

/** R109/R112 — poll the REAL status square until its lifecycle settles. */
export async function pollStatus(
  deps: NumberingAcceptanceDeps,
  predicate: (facts: NumberingAcceptanceStatusFacts) => boolean,
  timeoutMs = 8000,
): Promise<NumberingAcceptanceStatusFacts | null> {
  const deadline = Date.now() + timeoutMs
  let last: NumberingAcceptanceStatusFacts | null = null
  for (;;) {
    const facts = deps.readStatusFacts?.() ?? null
    if (facts) last = facts
    if (facts && predicate(facts)) return facts
    if (Date.now() >= deadline) return last
    await wait(300)
  }
}

function hasDoublePrefix(markdown: string): boolean {
  return markdown.split(/\r?\n/).some(line => {
    const match = /^#{1,6}\s+(.*)$/.exec(line)
    if (!match) return false
    const scan = scanHeadingNumber(match[1])
    return scan.extra.length > 0
  })
}

/**
 * R113/R117 — the forbidden render-layer duplicate: a heading that ALREADY has a
 * confirmable SOURCE number must never also carry a plugin projection. Returns
 * the offending headings (empty = PASS). This reads the real DOM facts
 * (textContent + `data-inkchapter-heading-number`), never a plan.
 */
export function headingSourceProjectionDuplicates(  facts: NumberingAcceptanceDomFacts | null,
): Array<{ text: string; label: string }> {
  if (!facts) return []
  const offenders: Array<{ text: string; label: string }> = []
  for (let i = 0; i < facts.headingTexts.length; i++) {
    const label = (facts.projectedLabels[i] ?? '').trim()
    if (label === '') continue
    const text = facts.headingTexts[i] ?? ''
    if (!isRewritableHeadingNumber(scanHeadingNumber(text).first)) continue
    offenders.push({ text, label })
  }
  return offenders
}

/** Index of the heading whose text contains `needle` (-1 when absent). */
export function headingIndexByText(
  facts: NumberingAcceptanceDomFacts | null,
  needle: string,
): number {
  if (facts == null) return -1
  return facts.headingTexts.findIndex(text => (text ?? '').includes(needle))
}

/** R148 — the product PASSED colour (green). Blue is reserved for checking. */
export const PASSED_GREEN_RGB = 'rgb(64, 144, 107)'

export function isPassedGreen(backgroundColor: string | null | undefined): boolean {
  return (backgroundColor ?? '').replace(/\s+/g, ' ').trim() === PASSED_GREEN_RGB
}

export function numberingCodeLines(
  facts: NumberingAcceptanceDiagnosticsFacts | null,
  code: string,
): number[] {
  return facts?.linesByCode?.[code] ?? []
}

export function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function baselineHeadingTitles(markdown: string): string[] {
  const titles: string[] = []
  for (const line of markdown.split(/\r?\n/)) {
    const match = /^#{1,6}\s+(.*)$/.exec(line)
    if (!match) continue
    const title = scanHeadingNumber(match[1]).title.trim()
    if (title !== '') titles.push(title)
  }
  return titles
}

function firstHeadingLine(markdown: string): string {
  return markdown.split(/\r?\n/).find(line => /^#{1,6}\s/.test(line)) ?? '(none)'
}
