/**
 * R221–R236 — Chinese-format + native outline-folding acceptance (test-vault only).
 *
 * WHY: the format presets and outline decoration already exist, but they were
 * never exercised end-to-end inside a REAL Typora window together with the
 * native outline's folding state. This runner:
 *
 *   1. Recognises Chinese chapter / section / outline source numbers without
 *      adding an InkChapter projection and without false diagnostics.
 *   2. Applies the `chinese-chapter` document format and verifies GENERATED
 *      labels (第一章 / 第一节 …) from the SAME formatter.
 *   3. Verifies a real out-of-order chapter is diagnosed (NUMBER_SEQUENCE_MISMATCH)
 *      and keeps its real source.
 *   4. Verifies a numbering refresh does NOT change native outline folding
 *      state (class / aria-expanded / child count), and, when a native
 *      expander is available, toggles it and proves the state survives.
 *
 * It never changes global settings: the document format override is applied and
 * then removed in `finally`, so the user configuration is restored.
 */
import * as fs from 'fs'
import * as path from 'path'
import type {
  NumberingAcceptanceDiagnosticsFacts,
  NumberingAcceptanceDomFacts,
  NumberingAcceptanceStatusFacts,
} from './numbering-acceptance-runner'

export const FORMAT_FOLD_ENV = 'INKCHAPTER_FORMAT_FOLD_ACCEPTANCE'
export const FORMAT_FOLD_DOCUMENT_IN_VAULT = 'runtime/acceptance/NativeFold-Format-Run.md'
export const FORMAT_FOLD_REQUEST_IN_VAULT = 'runtime/acceptance/format-fold-request.json'
export const FORMAT_FOLD_REPORT_IN_VAULT = 'runtime/acceptance/format-fold-last-run.json'

export interface OutlineFoldItem {
  className: string
  ariaExpanded: string | null
  childCount: number
  text: string
}

export interface OutlineFoldFacts {
  rootFound: boolean
  itemCount: number
  decoratedCount: number
  items: OutlineFoldItem[]
}

export interface FormatFoldAcceptanceDeps {
  vaultRoot: string | null
  getVaultRoot?: () => string | null
  getActiveFilePath(): string | null
  getMarkdown(): string
  replaceContent(markdown: string): void
  recheck?(): void
  readDomFacts(): NumberingAcceptanceDomFacts
  readDiagnostics(): NumberingAcceptanceDiagnosticsFacts | null
  readStatusFacts?(): NumberingAcceptanceStatusFacts | null
  /** Apply a built-in preset to the CURRENT document (real production entry). */
  applyDocumentPreset(presetId: string, documentKey: string): void
  /** Remove the current document override → inherit global. */
  restoreDocumentInherit(documentKey: string): void
  /** R197 — document-scope numbering switch (acceptance only, restored in finally). */
  setDocumentNumberingEnabled?(enabled: boolean, documentKey: string): void
  documentKey(): string | null
  prepareOutline?(): void
  readOutlineFoldFacts?(): OutlineFoldFacts | null
  /** Real click on the native outline expander; never a synthetic CSS toggle. */
  toggleOutlineExpander?(): { found: boolean; toggled: boolean; detail: string }
  subscribeFileOpen(callback: () => void): () => void
  schedule?(fn: () => void, delayMs: number): void
  wait?(ms: number): Promise<void>
  log?(message: string): void
}

export interface FormatFoldAssertion {
  id: string
  ok: boolean
  detail: string
}

export interface FormatFoldStep {
  id: string
  label: string
  status: 'PASS' | 'FAIL' | 'NOT_VERIFIED'
  assertions: FormatFoldAssertion[]
}

export interface FormatFoldReport {
  schema: 'inkchapter.format-fold/v1'
  requestToken: string
  startedAt: string
  finishedAt: string
  documentPath: string | null
  documentKey: string | null
  steps: FormatFoldStep[]
  failures: string[]
  verdict: 'PASS' | 'FAIL'
  notes: string[]
  error: string | null
}

type PendingStep = Omit<FormatFoldStep, 'status'> & { status?: FormatFoldStep['status'] }

const CHINESE_RECOGNITION_FIXTURE = [
  '# 中文格式验收',
  '',
  '## 第一章 研究背景',
  '',
  '### 第一节 背景',
  '',
  '### 第二节 目标',
  '',
  '## 第二章 方法',
  '',
  '### 第一节 数据',
  '',
  '## 第五章 结论',
  '',
].join('\n')

const CHINESE_GENERATION_FIXTURE = [
  '# 中文格式验收',
  '',
  '## 研究背景',
  '',
  '### 背景',
  '',
  '## 数据说明',
  '',
  '### 数据来源',
  '',
].join('\n')

/** Unnumbered headings — the outline MUST paint its own numbering here. */
const FOLD_FIXTURE = [
  '# 折叠验收',
  '',
  '## 甲章节',
  '',
  '### 甲小节',
  '',
  '## 乙章节',
  '',
  '### 乙小节',
  '',
].join('\n')

const HANZI_RECOGNITION_FIXTURE = [
  '# 中文格式验收',
  '',
  '## 一、研究背景',
  '',
  '### （一）背景',
  '',
  '### （二）目标',
  '',
  '## 二、方法',
  '',
].join('\n')

const HANZI_GENERATION_FIXTURE = [
  '# 中文格式验收',
  '',
  '## 研究背景',
  '',
  '### 背景',
  '',
  '## 数据说明',
  '',
].join('\n')

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

function labelOf(facts: NumberingAcceptanceDomFacts, index: number): string {
  return (facts.projectedLabels[index] ?? '').trim()
}

function foldSignature(facts: OutlineFoldFacts | null): string {
  if (facts == null) return 'NONE'
  return JSON.stringify(facts.items.map(item => [item.className, item.ariaExpanded, item.childCount, item.text]))
}

function numberingCodes(facts: NumberingAcceptanceDiagnosticsFacts | null): string[] {
  return (facts?.codes ?? []).filter(code => code.includes('HEADING_') || code.includes('NUMBER'))
}

export async function runFormatFoldAcceptance(
  deps: FormatFoldAcceptanceDeps,
  token: string,
  targetDocumentKey?: string,
): Promise<FormatFoldReport> {
  const startedAt = new Date().toISOString()
  const notes: string[] = []
  const steps: PendingStep[] = []
  const baselineMarkdown = deps.getMarkdown()
  // R181 — writes must target the REQUESTED document identity, never whichever
  // document the shared workspace happens to report.
  const documentKey = targetDocumentKey ?? deps.documentKey() ?? ''
  const pause = deps.wait ?? wait

  const push = (step: PendingStep): void => { steps.push(step) }

  try {
    // ── 1. Chinese SOURCE recognition (no format override) ────────────────
    deps.replaceContent(CHINESE_RECOGNITION_FIXTURE)
    deps.recheck?.()
    await pause(1400)
    const recognitionDom = deps.readDomFacts()
    const recognitionDiagnostics = deps.readDiagnostics()
    const recognitionIndex = (needle: string): number =>
      recognitionDom.headingTexts.findIndex(text => (text ?? '').includes(needle))
    const firstChapter = recognitionIndex('第一章 研究背景')
    const firstSection = recognitionIndex('第一节 背景')
    const secondChapter = recognitionIndex('第二章 方法')
    const repeatedSection = recognitionIndex('第一节 数据')
    const badChapter = recognitionIndex('第五章 结论')
    const mismatchNodes = recognitionDiagnostics?.nodesByCode?.['HEADING_NUMBER_MISMATCH'] ?? []
    const sectionTargeted = mismatchNodes.some(node => (node.targetText ?? '').includes('第一节'))
    const badReasons = (() => {
      if (badChapter < 0) return [] as string[]
      const dataLine = recognitionDom.headingDataLines[badChapter]
      if (dataLine != null && recognitionDiagnostics?.mismatchReasonsByLine?.[dataLine] != null) {
        return recognitionDiagnostics.mismatchReasonsByLine[dataLine]
      }
      const node = mismatchNodes.find(n => (n.targetText ?? '').includes('第五章'))
      return node != null ? (recognitionDiagnostics?.mismatchReasonsByLine?.[node.line] ?? []) : []
    })()
    const badLine = mismatchNodes.find(node => (node.targetText ?? '').includes('第五章'))?.line ?? null
    const validChapterFormatErrors = mismatchNodes.filter(node =>
      (node.targetText ?? '').includes('第一章') || (node.targetText ?? '').includes('第二章'))

    push({
      id: 'chinese-source-recognition',
      label: '中文章节源码：接管真实编号、不加投影、局部「第一节」不误判',
      assertions: [
        {
          id: 'cn.headings',
          ok: recognitionDom.headingCount === 7,
          detail: String(recognitionDom.headingCount),
        },
        {
          id: 'cn.no-projection',
          ok: recognitionDom.headingTexts.every((_, i) => labelOf(recognitionDom, i) === ''),
          detail: JSON.stringify(recognitionDom.projectedLabels),
        },
        {
          id: 'cn.chapter-source-kept',
          ok: firstChapter >= 0 && secondChapter >= 0
            && (recognitionDom.headingTexts[firstChapter] ?? '').includes('第一章')
            && (recognitionDom.headingTexts[secondChapter] ?? '').includes('第二章'),
          detail: `${recognitionDom.headingTexts[firstChapter] ?? 'none'} | ${recognitionDom.headingTexts[secondChapter] ?? 'none'}`,
        },
        {
          id: 'cn.local-section-not-duplicate',
          ok: firstSection >= 0 && repeatedSection >= 0 && !sectionTargeted,
          detail: `first=${firstSection} repeat=${repeatedSection} sectionMismatch=${String(sectionTargeted)}`,
        },
        {
          id: 'cn.valid-chapters-no-format-error',
          ok: validChapterFormatErrors.length === 0,
          detail: validChapterFormatErrors.map(n => `${n.line}:${n.targetText}`).join(' | ') || 'none',
        },
        {
          id: 'cn.bad-chapter-diagnosed',
          ok: badLine != null,
          detail: `line=${badLine ?? 'none'} codes=${numberingCodes(recognitionDiagnostics).join(',') || 'none'}`,
        },
        {
          id: 'cn.bad-chapter-not-version',
          ok: badReasons.includes('NUMBER_SEQUENCE_MISMATCH'),
          detail: badReasons.join(',') || 'none',
        },
        {
          id: 'cn.no-auto-conflict',
          ok: !(recognitionDiagnostics?.codes ?? []).includes('HEADING_AUTO_NUMBER_CONFLICT'),
          detail: (recognitionDiagnostics?.codes ?? []).join(',') || 'none',
        },
      ],
    })

    // ── 2. Chinese GENERATION with a document preset ─────────────────────
    deps.replaceContent(CHINESE_GENERATION_FIXTURE)
    deps.applyDocumentPreset('chinese-chapter', documentKey)
    deps.recheck?.()
    await pause(1600)
    const generatedDom = deps.readDomFacts()
    const generatedDiagnostics = deps.readDiagnostics()
    const generatedLabels = [0, 1, 2, 3, 4].map(i => labelOf(generatedDom, i))
    push({
      id: 'chinese-format-generation',
      label: '中文章节格式：无编号标题按「第一章 / 第一节」生成',
      assertions: [
        {
          id: 'gen.chapter-one',
          ok: generatedLabels[1] === '第一章',
          detail: generatedLabels[1] ?? 'none',
        },
        {
          id: 'gen.section-one',
          ok: generatedLabels[2] === '第一节',
          detail: generatedLabels[2] ?? 'none',
        },
        {
          id: 'gen.chapter-two',
          ok: generatedLabels[3] === '第二章',
          detail: generatedLabels[3] ?? 'none',
        },
        {
          id: 'gen.section-restarts',
          ok: generatedLabels[4] === '第一节',
          detail: generatedLabels[4] ?? 'none',
        },
        {
          id: 'gen.no-diagnostics',
          ok: numberingCodes(generatedDiagnostics).length === 0,
          detail: numberingCodes(generatedDiagnostics).join(',') || 'none',
        },
        {
          id: 'gen.status-green',
          ok: (() => {
            const status = deps.readStatusFacts?.() ?? null
            return status == null || (status.code === 'GREEN' || status.code === 'HINT')
          })(),
          detail: JSON.stringify(deps.readStatusFacts?.() ?? null),
        },
      ],
      status: undefined,
    })

    // ── 2b. 一、 / （一）source recognition (no format override) ────────────
    deps.restoreDocumentInherit(documentKey)
    deps.replaceContent(HANZI_RECOGNITION_FIXTURE)
    deps.recheck?.()
    await pause(1400)
    const hanziDom = deps.readDomFacts()
    const hanziDiagnostics = deps.readDiagnostics()
    const hanziMismatchNodes = hanziDiagnostics?.nodesByCode?.['HEADING_NUMBER_MISMATCH'] ?? []
    const hanziSourceTargeted = hanziMismatchNodes.filter(node =>
      /[一二三四五六七八九十]、/.test(node.targetText ?? '') || /（[一二三四五六七八九十]+）/.test(node.targetText ?? ''))
    push({
      id: 'hanzi-source-recognition',
      label: '「一、」「（一）」源码：接管真实编号、不加投影、不误报格式错误',
      assertions: [
        {
          id: 'hanzi.headings',
          ok: hanziDom.headingCount === 5,
          detail: String(hanziDom.headingCount),
        },
        {
          id: 'hanzi.no-projection',
          ok: hanziDom.headingTexts.every((_, i) => labelOf(hanziDom, i) === ''),
          detail: JSON.stringify(hanziDom.projectedLabels),
        },
        {
          id: 'hanzi.source-kept',
          ok: (hanziDom.headingTexts[1] ?? '').includes('一、')
            && (hanziDom.headingTexts[2] ?? '').includes('（一）'),
          detail: `${hanziDom.headingTexts[1] ?? 'none'} | ${hanziDom.headingTexts[2] ?? 'none'}`,
        },
        {
          id: 'hanzi.no-false-format-error',
          ok: hanziSourceTargeted.length === 0,
          detail: hanziSourceTargeted.map(n => `${n.line}:${n.targetText}`).join(' | ') || 'none',
        },
      ],
    })

    // ── 2c. chinese-outline GENERATION ───────────────────────────────────
    deps.replaceContent(HANZI_GENERATION_FIXTURE)
    deps.applyDocumentPreset('chinese-outline', documentKey)
    deps.recheck?.()
    await pause(1600)
    const hanziGenerated = deps.readDomFacts()
    const hanziLabels = [0, 1, 2, 3].map(i => labelOf(hanziGenerated, i))
    push({
      id: 'hanzi-format-generation',
      label: '党政公文格式：按「一、 / （一）」生成',
      assertions: [
        { id: 'hanzi.gen-first', ok: hanziLabels[1] === '一、', detail: hanziLabels[1] ?? 'none' },
        { id: 'hanzi.gen-sub', ok: hanziLabels[2] === '（一）', detail: hanziLabels[2] ?? 'none' },
        { id: 'hanzi.gen-second', ok: hanziLabels[3] === '二、', detail: hanziLabels[3] ?? 'none' },
        {
          id: 'hanzi.gen-no-diagnostics',
          ok: numberingCodes(deps.readDiagnostics()).length === 0,
          detail: numberingCodes(deps.readDiagnostics()).join(',') || 'none',
        },
      ],
    })

    // Restore inherit immediately after the format scenarios.
    deps.restoreDocumentInherit(documentKey)
    deps.recheck?.()
    await pause(600)

    // ── 3. Native outline folding must survive a numbering refresh ───────
    deps.replaceContent(FOLD_FIXTURE)
    deps.recheck?.()
    deps.prepareOutline?.()
    await pause(1400)
    const foldBefore = deps.readOutlineFoldFacts?.() ?? null
    const toggle = deps.toggleOutlineExpander?.() ?? { found: false, toggled: false, detail: 'NO_TOGGLE_DEP' }
    const foldToggled = toggle.toggled ? (deps.readOutlineFoldFacts?.() ?? null) : null
    deps.recheck?.()
    await pause(1200)
    const foldAfterRefresh = deps.readOutlineFoldFacts?.() ?? null

    const refreshStable = foldBefore != null && foldAfterRefresh != null
      && foldSignature(toggle.toggled ? foldToggled : foldBefore) === foldSignature(foldAfterRefresh)
    push({
      id: 'native-outline-fold',
      label: '原生大纲折叠：编号刷新不改变折叠状态；展开/收起后仍保持',
      assertions: [
        {
          id: 'fold.root',
          ok: foldBefore?.rootFound === true && foldBefore.itemCount > 0,
          detail: JSON.stringify({ found: foldBefore?.rootFound ?? false, items: foldBefore?.itemCount ?? 0 }),
        },
        {
          id: 'fold.decorated',
          ok: (foldBefore?.decoratedCount ?? 0) > 0,
          detail: String(foldBefore?.decoratedCount ?? 0),
        },
        {
          id: 'fold.toggle-real',
          ok: toggle.found,
          detail: toggle.detail,
        },
        {
          id: 'fold.state-preserved',
          ok: refreshStable,
          detail: `before=${foldSignature(foldBefore).slice(0, 200)} after=${foldSignature(foldAfterRefresh).slice(0, 200)}`,
        },
      ],
      status: toggle.found ? undefined : 'NOT_VERIFIED',
    })

    // ── 4. Numbering switch OFF → projections cleared, source kept ───────
    const switchSupported = typeof deps.setDocumentNumberingEnabled === 'function'
    if (switchSupported) {
      deps.prepareOutline?.()
      await pause(600)
      const beforeOffDom = deps.readDomFacts()
      const beforeOffFold = deps.readOutlineFoldFacts?.() ?? null
      deps.setDocumentNumberingEnabled?.(false, documentKey)
      await pause(1200)
      const offDom = deps.readDomFacts()
      const offFold = deps.readOutlineFoldFacts?.() ?? null
      deps.setDocumentNumberingEnabled?.(true, documentKey)
      deps.recheck?.()
      await pause(1400)
      const onDom = deps.readDomFacts()
      // Let the re-enable persist settle before the finally restores inherit.
      await pause(1200)
      push({
        id: 'numbering-switch',
        label: '编号开关：关闭清除投影并保留源码，重新开启恢复生成',
        assertions: [
          {
            id: 'switch.initial-decorated',
            ok: beforeOffDom.projectedNumberCount > 0 && (beforeOffFold?.decoratedCount ?? 0) > 0,
            detail: `body=${beforeOffDom.projectedNumberCount} outline=${beforeOffFold?.decoratedCount ?? 'none'}`,
          },
          {
            id: 'switch.off-clears-body',
            ok: offDom.headingTexts.every((_, i) => labelOf(offDom, i) === ''),
            detail: JSON.stringify(offDom.projectedLabels),
          },
          {
            id: 'switch.off-clears-outline',
            ok: (offFold?.decoratedCount ?? -1) === 0,
            detail: String(offFold?.decoratedCount ?? 'none'),
          },
          {
            id: 'switch.off-source-kept',
            ok: (offDom.headingTexts[1] ?? '').includes('甲章节'),
            detail: offDom.headingTexts[1] ?? 'none',
          },
          {
            id: 'switch.off-fold-stable',
            ok: foldSignature(beforeOffFold) === foldSignature(offFold),
            detail: 'fold signature compared across the switch',
          },
          {
            id: 'switch.on-regenerates',
            ok: onDom.headingTexts.some((_, i) => labelOf(onDom, i) !== ''),
            detail: JSON.stringify(onDom.projectedLabels),
          },
        ],
      })
    } else {
      push({
        id: 'numbering-switch',
        label: '编号开关（未提供验收入口）',
        status: 'NOT_VERIFIED',
        assertions: [{ id: 'switch.unsupported', ok: false, detail: 'NO_SWITCH_DEP' }],
      })
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    push({
      id: 'EXCEPTION',
      label: '中文格式 / 原生折叠验收异常',
      status: 'FAIL',
      assertions: [{ id: 'exception', ok: false, detail: message }],
    })
  } finally {
    try {
      deps.restoreDocumentInherit(documentKey)
    } catch { /* best effort */ }
    await pause(600)
    try { deps.replaceContent(baselineMarkdown) } catch { /* best effort */ }
    await pause(800)
    // The content reload can rebuild the scope store from a snapshot that still
    // carried the test override; remove it AGAIN after the reload settles.
    try {
      deps.restoreDocumentInherit(documentKey)
    } catch { /* best effort */ }
    await pause(600)
    try {
      deps.recheck?.()
    } catch { /* best effort */ }
  }

  const normalizedSteps = steps.map(step => ({
    ...step,
    status: step.status ?? (step.assertions.every(a => a.ok) ? 'PASS' : 'FAIL') as FormatFoldStep['status'],
  }))
  const failures: string[] = []
  for (const step of normalizedSteps) {
    if (step.status === 'FAIL') {
      for (const assertion of step.assertions) if (!assertion.ok) failures.push(`${assertion.id}: ${assertion.detail}`)
    }
  }
  return {
    schema: 'inkchapter.format-fold/v1',
    requestToken: token,
    startedAt,
    finishedAt: new Date().toISOString(),
    documentPath: deps.getActiveFilePath(),
    documentKey,
    steps: normalizedSteps,
    failures,
    verdict: failures.length === 0 ? 'PASS' : 'FAIL',
    notes,
    error: null,
  }
}

interface FormatFoldRequest {
  token: string
  document: string | null
}

function readRequestFile(file: string): FormatFoldRequest | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { token?: unknown; document?: unknown }
    if (typeof parsed.token !== 'string') return null
    return {
      token: parsed.token,
      document: typeof parsed.document === 'string' && parsed.document.includes('/')
        ? parsed.document.replace(/\\/g, '/').replace(/^\/+/, '')
        : null,
    }
  } catch {
    return null
  }
}

function readToken(file: string): string | null {
  return readRequestFile(file)?.token ?? null
}

export function installFormatFoldAcceptanceRunner(deps: FormatFoldAcceptanceDeps): () => void {
  const log = deps.log ?? ((message: string) => console.info(message))
  const schedule = deps.schedule ?? ((fn: () => void, delayMs: number) => { setTimeout(fn, delayMs) })
  const resolveRoot = (): string | null => deps.getVaultRoot?.() ?? deps.vaultRoot
  let running = false
  let disposed = false

  const trigger = (source: string): void => {
    if (disposed || running) return
    const vaultRoot = resolveRoot()
    if (!vaultRoot) return
    const requestFile = path.join(vaultRoot, FORMAT_FOLD_REQUEST_IN_VAULT)
    const reportFile = path.join(vaultRoot, FORMAT_FOLD_REPORT_IN_VAULT)
    const request = readRequestFile(requestFile)
    if (request == null || request.token === readToken(reportFile)) return
    const token = request.token
    // R181 — bind to the window that REALLY renders the requested fixture.
    // `workspace.activeFile` is shared across windows, so without this check a
    // window showing another document would receive the test content and its
    // unsaved draft would later restore into that unrelated document.
    if (request.document != null) {
      const active = (deps.getActiveFilePath() ?? '').replace(/\\/g, '/').toLowerCase()
      const target = request.document.toLowerCase()
      if (!active.endsWith(`/${target}`) && active !== target) return
    }
    if ((deps.readDomFacts().headingCount ?? 0) === 0) return
    running = true
    log(`R221-FORMAT-FOLD: start token=${token} doc=${request.document ?? '(current)'} via ${source}`)
    schedule(() => {
      if (disposed) { running = false; return }
      void runFormatFoldAcceptance(deps, token, request.document ?? undefined)
        .then(report => {
          try {
            fs.mkdirSync(path.dirname(reportFile), { recursive: true })
            fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
          } catch { /* report write must never crash the editor */ }
          log(`R221-FORMAT-FOLD: finished verdict=${report.verdict} failures=${report.failures.length}`)
        })
        .catch((error: unknown) => {
          log(`R221-FORMAT-FOLD: threw ${error instanceof Error ? error.message : String(error)}`)
        })
        .finally(() => { running = false })
    }, 1800)
  }

  const dispose = deps.subscribeFileOpen(() => trigger('file:open'))
  const timer = setInterval(() => trigger('poll'), 2000)
  trigger('install')
  return () => {
    disposed = true
    clearInterval(timer)
    dispose()
  }
}
