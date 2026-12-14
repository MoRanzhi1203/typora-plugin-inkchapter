/**
 * R127–R138 — REAL USER RUNTIME acceptance (read-only).
 *
 * WHY: the isolated suites force a known-good settings override and replace the
 * document content before they look at the DOM, so they cannot observe what a
 * normal user actually sees after a plain open. This runner NEVER writes
 * settings and NEVER replaces the document: it observes the live run copy
 * (created from the fixture by the launcher) and records what is really painted.
 *
 * The single decisive evidence is the computed `::before` content per heading
 * together with `data-inkchapter-heading-number`. An internal empty plan is NOT
 * accepted as proof that the UI is clean.
 */
import * as fs from 'fs'
import * as path from 'path'
import {
  PASSED_GREEN_RGB,
  isPassedGreen,
  pollDomFacts,
  pollDiagnostics,
  pollStatus,
  type NumberingAcceptanceDeps,
  type NumberingAcceptanceDiagnosticsFacts,
  type NumberingAcceptanceDomFacts,
  type NumberingAcceptanceSettingsLayers,
  type NumberingAcceptanceStatusFacts,
} from './numbering-acceptance-runner'
import {
  canonicalNumberLabel,
  isRewritableHeadingNumber,
  scanHeadingNumber,
} from '../heading-numbering/heading-number-source-scanner'

export const USER_RUNTIME_ENV = 'INKCHAPTER_USER_RUNTIME_ACCEPTANCE'
export const USER_RUNTIME_DOCUMENT_IN_VAULT = 'runtime/acceptance/R105-status-error.user-runtime.md'
export const USER_RUNTIME_REQUEST_IN_VAULT = 'runtime/acceptance/user-runtime-request.json'
export const USER_RUNTIME_REPORT_IN_VAULT = 'runtime/acceptance/user-runtime-last-run.json'

/**
 * R139/R153 — the SAME read-only probe observes several document shapes so a
 * cross-document comparison never relies on one fixture. `error` expects the
 * intentional 4.1111111 heading; `clean` expects a fully valid document.
 */
export type UserRuntimeMode = 'error' | 'clean'

export interface UserRuntimeOptions {
  /** Vault-relative document actually opened for this observation. */
  document?: string
  mode?: UserRuntimeMode
}

export interface UserRuntimeHeadingAudit {
  index: number
  line: number | null
  text: string
  className: string
  gapAttr: string | null
  pseudoBefore: string
  numberAttr: string | null
  /** R159 — the REAL heading element markup (source text + any injected nodes). */
  outerHtml: string
  /** Recognised leading source number (raw token), null when none. */
  sourceNumber: string | null
  sourceNumberConfidence: string | null
  sourceTitle: string | null
  /** Present when a projection is actually painted (attr OR ::before). */
  paintedNumber: string | null
  provenance: 'SOURCE' | 'INKCHAPTER_PROJECTION' | 'UNKNOWN_PAINTED_NUMBER' | 'NONE'
  duplicateVisible: boolean
}

export interface UserRuntimeAssertion {
  id: string
  ok: boolean
  detail: string
}

export interface UserRuntimeReport {
  schema: 'inkchapter.user-runtime/v1'
  requestToken: string
  startedAt: string
  finishedAt: string
  documentPath: string | null
  /** Vault-relative document requested by the launcher (cross-document matrix). */
  document: string | null
  mode: UserRuntimeMode
  /** R157 — identity of the renderer that produced this evidence. */
  window: {
    title: string
    href: string
    initializationCount: number | null
    activeFilePath: string | null
  } | null
  settings: NumberingAcceptanceSettingsLayers | null
  presence: { state: string; hasActiveDocument: boolean; documentKey: string | null; activeFilePath: string | null } | null
  headings: UserRuntimeHeadingAudit[]
  diagnostics: {
    codes: string[]
    titlesByCode: Record<string, string>
    numberingLines: number[]
    badHeadingLine: number | null
    badHeadingTitle: string | null
    badHeadingReasons: string[]
    badHeadingFixAvailable: boolean
    fixLine: number | null
    detectedNumber: string | null
  } | null
  status: NumberingAcceptanceStatusFacts | null
  markdown: string
  gates: Record<string, number>
  assertions: UserRuntimeAssertion[]
  verdict: 'PASS' | 'FAIL'
  notes: string[]
}

const NUMBERING_CODES = [
  'HEADING_NUMBER_MISMATCH',
  'HEADING_NUMBER_MISSING',
  'HEADING_AUTO_NUMBER_CONFLICT',
  'HEADING_MANUAL_NUMBER_PREFIX',
  'HEADING_DOUBLE_NUMBER_PREFIX',
  'HEADING_NUMBER_ORDER_ANOMALY',
  'HEADING_NUMBER_FORMAT_INCONSISTENT',
  'HEADING_NUMBER_OWNERSHIP_CONFLICT',
  'MULTIPLE_SOURCE_NUMBER_PREFIXES',
  'NUMBER_RECOGNITION_AMBIGUOUS',
]

function normalizedPseudo(value: string | undefined): string {
  if (value == null) return ''
  const trimmed = value.trim()
  if (trimmed === '' || trimmed === 'none' || trimmed === 'normal' || trimmed === '""') return ''
  return trimmed.replace(/^['"]|['"]$/g, '')
}

function findNumberingLines(diagnostics: NumberingAcceptanceDiagnosticsFacts | null): number[] {
  if (diagnostics == null) return []
  const lines = new Set<number>()
  for (const code of NUMBERING_CODES) {
    for (const line of diagnostics.linesByCode?.[code] ?? []) lines.add(line)
  }
  return [...lines].sort((a, b) => a - b)
}

function auditHeadings(dom: NumberingAcceptanceDomFacts | null): UserRuntimeHeadingAudit[] {
  if (dom == null) return []
  const audits: UserRuntimeHeadingAudit[] = []
  for (let i = 0; i < dom.headingTexts.length; i++) {
    const text = dom.headingTexts[i] ?? ''
    const scan = scanHeadingNumber(text)
    const sourceNumber = scan.first?.numberText ?? null
    const numberAttr = (dom.projectedLabels[i] ?? '').trim()
    const pseudo = normalizedPseudo(dom.headingPseudoBefore?.[i])
    const paintedNumber = numberAttr !== '' ? numberAttr : (pseudo !== '' ? pseudo : null)
    const hasSource = scan.first != null && (
      isRewritableHeadingNumber(scan.first)
      || (scan.extra.length === 0 && canonicalNumberLabel(scan.first.numberText) !== '')
      || scan.first.confidence === 'weak'
    )
    const provenance: UserRuntimeHeadingAudit['provenance'] = paintedNumber == null
      ? 'NONE'
      : (numberAttr !== '' ? 'INKCHAPTER_PROJECTION' : (hasSource ? 'UNKNOWN_PAINTED_NUMBER' : 'INKCHAPTER_PROJECTION'))
    audits.push({
      index: i,
      line: dom.headingDataLines?.[i] ?? null,
      text,
      className: dom.headingClasses?.[i] ?? '',
      gapAttr: dom.headingGapAttrs?.[i] ?? null,
      pseudoBefore: pseudo,
      numberAttr: numberAttr === '' ? null : numberAttr,
      outerHtml: dom.headingOuterHtml?.[i] ?? '',
      sourceNumber,
      sourceNumberConfidence: scan.first?.confidence ?? null,
      sourceTitle: scan.first?.title ?? null,
      paintedNumber,
      provenance,
      duplicateVisible: hasSource && paintedNumber != null,
    })
  }
  return audits
}

export async function runUserRuntimeAcceptance(
  deps: NumberingAcceptanceDeps,
  token: string,
  options: UserRuntimeOptions = {},
): Promise<UserRuntimeReport> {
  const mode: UserRuntimeMode = options.mode === 'clean' ? 'clean' : 'error'
  const document = options.document ?? USER_RUNTIME_DOCUMENT_IN_VAULT
  const startedAt = new Date().toISOString()
  const notes: string[] = []
  // A plain open may paint the FIRST projection before the source text is
  // readable; observe long enough for the real settled UI, but NEVER mutate.
  const dom = await pollDomFacts(deps, facts => facts.headingCount > 0, 15000)
  const statusPredicate = mode === 'clean'
    ? (facts: NumberingAcceptanceStatusFacts) =>
      (facts.code === 'GREEN' || facts.code === 'HINT') && isPassedGreen(facts.backgroundColor)
    : (facts: NumberingAcceptanceStatusFacts) => facts.code === 'RED'
  const status = await pollStatus(deps, statusPredicate, 15000)
  const diagnostics = await pollDiagnostics(
    deps,
    facts => mode === 'clean' || (facts.diagnosticCount ?? 0) > 0,
    mode === 'clean' ? 2000 : 15000,
  )
  if (dom == null) notes.push('NO_DOM_FACTS')
  if (diagnostics == null) notes.push('NO_DIAGNOSTICS_SNAPSHOT')

  const headings = auditHeadings(dom)
  const numberingLines = findNumberingLines(diagnostics)
  const settings = deps.readSettingsLayers?.() ?? null
  const unknownPainted = headings.filter(h => h.provenance === 'UNKNOWN_PAINTED_NUMBER')
  const paintedOnAny = headings.filter(h => h.duplicateVisible)
  type FixFacts = NonNullable<NumberingAcceptanceDiagnosticsFacts['fixesByCode']>[string][number]
  let badHeadingLine: number | null = null
  let badHeadingTitle: string | null = null
  let badHeadingReasons: string[] = []
  let fixForBad: FixFacts | null = null
  const colorMatchesCode = (facts: NumberingAcceptanceStatusFacts | null): boolean => {
    if (facts == null) return false
    const color = (facts.backgroundColor ?? '').replace(/\s+/g, ' ').trim()
    if (facts.code === 'GREEN' || facts.code === 'HINT') return color === PASSED_GREEN_RGB
    if (facts.code === 'YELLOW') return color === 'rgb(212, 156, 36)'
    if (facts.code === 'RED') return color === 'rgb(199, 83, 94)'
    if (facts.code === 'CHECKING') return color === 'rgb(79, 124, 172)'
    return color === 'rgb(150, 157, 167)'
  }

  const gates: Record<string, number> = {
    // §20.3 / §20.6 — the decisive user-visible counters (both modes).
    SOURCE_NUMBER_DUPLICATE_PROJECTION_COUNT: paintedOnAny.length,
    HEADING_VISIBLE_DUPLICATE_NUMBER_COUNT: paintedOnAny.length,
    VISIBLE_DUPLICATE_NUMBER_WITHOUT_PROVENANCE_COUNT: unknownPainted.length,
    FINAL_USER_RUNTIME_DUPLICATE_NUMBER_COUNT: paintedOnAny.length,
    FINAL_USER_RUNTIME_SETTINGS_OVERRIDE_COUNT: settings?.hadDocumentOverride ? 1 : 0,
    FINAL_USER_RUNTIME_COLOR_MISMATCH_COUNT: colorMatchesCode(status) ? 0 : 1,
  }
  const assertions: UserRuntimeAssertion[] = [
    { id: 'headings-detected', ok: headings.length > 0, detail: String(headings.length) },
    {
      id: 'settings-adaptive',
      ok: settings == null ? false : settings.resolved.existingNumberPolicy === 'adaptive',
      detail: settings == null ? 'no-settings' : JSON.stringify(settings.resolved),
    },
    {
      id: 'no-user-document-override',
      ok: settings == null ? false : !settings.hadDocumentOverride,
      detail: settings == null ? 'no-settings' : JSON.stringify(settings.documentOverride),
    },
    {
      id: 'adaptive-independent-of-dedupe',
      ok: settings == null ? false : settings.resolved.existingNumberPolicy === 'adaptive',
      detail: settings == null ? 'no-settings' : `dedupe=${settings.resolved.dedupeProjectedNumbers}`,
    },
  ]

  if (mode === 'clean') {
    // R139/R153 — a fully valid document: no duplicate projection, no numbering
    // diagnostic, and a settled product colour that matches its own code.
    assertions.push(
      {
        id: 'clean-no-duplicate-projection',
        ok: paintedOnAny.length === 0,
        detail: paintedOnAny.map(h => `${h.text} +${h.paintedNumber}(${h.provenance})`).join(' | ') || 'none',
      },
      {
        id: 'clean-no-numbering-diagnostics',
        ok: numberingLines.length === 0,
        detail: numberingLines.join(',') || 'none',
      },
      {
        id: 'clean-status-settled',
        ok: status?.code != null && status.code !== 'GRAY' && status.code !== 'CHECKING',
        detail: `${status?.code ?? 'none'} ${status?.text ?? ''}`,
      },
      {
        id: 'clean-status-color-matches-code',
        ok: colorMatchesCode(status),
        detail: `code=${status?.code ?? 'none'} color=${status?.backgroundColor ?? 'none'}`,
      },
    )
    gates['HEADING_NUMBERING_DIAGNOSTIC_COUNT'] = numberingLines.length
    gates['NUMBERING_STATUS_UNSETTLED_COUNT'] = status?.code == null || status.code === 'GRAY' || status.code === 'CHECKING' ? 1 : 0
  } else {
    const badHeading = headings.find(h => (h.text ?? '').includes('3D模型分析')) ?? null
    const badNode = (diagnostics?.nodesByCode?.['HEADING_NUMBER_MISMATCH'] ?? [])
      .find(node => (node.targetText ?? '').includes('3D模型分析')) ?? null
    // The DOM `data-line` is not guaranteed on every Typora build; the diagnostic
    // binding target is the authoritative line for the SAME heading.
    badHeadingLine = badNode?.line ?? badHeading?.line ?? null
    const badHeadingCodes = diagnostics?.codes?.filter(code => NUMBERING_CODES.includes(code)) ?? []
    badHeadingTitle = badHeadingCodes.length > 0
      ? (diagnostics?.titlesByCode?.['HEADING_NUMBER_MISMATCH'] ?? null)
      : null
    badHeadingReasons = badHeadingLine != null
      ? (diagnostics?.mismatchReasonsByLine?.[badHeadingLine] ?? [])
      : []
    fixForBad = badHeadingLine == null
      ? null
      : (diagnostics?.fixesByCode?.['HEADING_NUMBER_MISMATCH'] ?? []).find(fix => fix.line === badHeadingLine) ?? null

    const correctHeadings = headings.filter(h => h !== badHeading && h.sourceNumber != null)
    const paintedOnCorrect = correctHeadings.filter(h => h.duplicateVisible)
    const paintedOnBad = badHeading?.duplicateVisible === true
    const falseConflictLines = numberingLines.filter(line => line !== badHeadingLine)

    assertions.push(
      {
        id: 'h1-title-unnumbered',
        ok: headings.length > 0 && headings[0].sourceNumber == null,
        detail: headings[0]?.text ?? 'none',
      },
      {
        id: 'numbered-headings-have-source',
        ok: headings.slice(1).every(h => h.sourceNumber != null),
        detail: headings.slice(1).map(h => `${h.text}=>${h.sourceNumber}`).join(' | '),
      },
      {
        id: 'correct-headings-paint-source-only',
        ok: paintedOnCorrect.length === 0,
        detail: paintedOnCorrect.map(h => `${h.text} +${h.paintedNumber}(${h.provenance})`).join(' | ') || 'none',
      },
      {
        id: 'invalid-heading-no-extra-projection',
        ok: !paintedOnBad,
        detail: badHeading == null ? 'no-bad-heading' : `${badHeading.text} +${badHeading.paintedNumber ?? 'none'}`,
      },
      {
        id: 'invalid-heading-diagnostic',
        ok: badHeadingLine != null && numberingLines.includes(badHeadingLine),
        detail: `line=${badHeadingLine ?? 'none'} lines=${numberingLines.join(',') || 'none'}`,
      },
      {
        id: 'invalid-heading-structured-title',
        ok: badHeadingTitle === '标题编号顺序错误',
        detail: String(badHeadingTitle ?? 'none'),
      },
      {
        id: 'invalid-heading-sequence-reason',
        ok: badHeadingReasons.includes('NUMBER_SEQUENCE_MISMATCH'),
        detail: badHeadingReasons.join(',') || 'none',
      },
      {
        id: 'invalid-heading-fix-available',
        ok: fixForBad != null,
        detail: fixForBad ? `${fixForBad.capability}/${fixForBad.label}` : 'none',
      },
      {
        id: 'no-false-conflict-on-correct-headings',
        ok: falseConflictLines.length === 0,
        detail: falseConflictLines.join(',') || 'none',
      },
      { id: 'status-red', ok: status?.code === 'RED', detail: `${status?.code ?? 'none'} ${status?.text ?? ''}` },
      { id: 'status-unchecked-free', ok: status?.code !== 'GRAY', detail: String(status?.code ?? 'none') },
    )

    Object.assign(gates, {
      ADAPTIVE_CONFIRMED_SOURCE_WITH_PROJECTION_COUNT: paintedOnCorrect.length,
      INVALID_SOURCE_NUMBER_EXTRA_PROJECTION_COUNT: paintedOnBad ? 1 : 0,
      CORRECT_SOURCE_NUMBER_FALSE_CONFLICT_COUNT: falseConflictLines.length,
      INVALID_SOURCE_NUMBER_MISSED_DIAGNOSTIC_COUNT: badHeadingLine == null
        || !numberingLines.includes(badHeadingLine) ? 1 : 0,
      SAFE_HEADING_ERROR_WITHOUT_FIX_BUTTON_COUNT: fixForBad == null ? 1 : 0,
      FINAL_USER_RUNTIME_FALSE_CONFLICT_COUNT: falseConflictLines.length,
      FINAL_USER_RUNTIME_MISSED_DIAGNOSTIC_COUNT: badHeadingLine == null
        || !numberingLines.includes(badHeadingLine) ? 1 : 0,
    })
  }

  const failures = assertions.filter(a => !a.ok)
  const gateFailures = Object.entries(gates).filter(([, value]) => value !== 0)
  const verdict = failures.length === 0 && gateFailures.length === 0 ? 'PASS' : 'FAIL'
  if (gateFailures.length > 0) notes.push(`GATE_NONZERO=${gateFailures.map(([k, v]) => `${k}:${v}`).join(',')}`)

  return {
    schema: 'inkchapter.user-runtime/v1',
    requestToken: token,
    startedAt,
    finishedAt: new Date().toISOString(),
    documentPath: deps.getActiveFilePath(),
    document,
    mode,
    window: deps.readWindowFacts?.() ?? null,
    settings,
    presence: deps.readPresence?.() ?? null,
    headings,
    diagnostics: diagnostics == null ? null : {
      codes: diagnostics.codes,
      titlesByCode: diagnostics.titlesByCode ?? {},
      numberingLines,
      badHeadingLine,
      badHeadingTitle,
      badHeadingReasons,
      badHeadingFixAvailable: fixForBad != null,
      fixLine: fixForBad?.line ?? null,
      detectedNumber: badHeadingLine == null ? null : (diagnostics.detectedByLine?.[badHeadingLine] ?? null),
    },
    status,
    markdown: deps.getMarkdown(),
    gates,
    assertions,
    verdict,
    notes,
  }
}

interface UserRuntimeRequestFile {
  token: string
  document: string | null
  mode: UserRuntimeMode
  /**
   * R157/R176 — the FIRST heading the target document must render. Several
   * Typora windows can be open at once; without this, a background window can
   * answer a probe aimed at the foreground document.
   */
  expectHeading: string | null
  requestedAt: number
}

function readRequest(file: string): UserRuntimeRequestFile | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      token?: unknown
      document?: unknown
      mode?: unknown
      requestedAt?: unknown
      expectHeading?: unknown
    }
    if (typeof parsed.token !== 'string') return null
    return {
      token: parsed.token,
      document: typeof parsed.document === 'string' && parsed.document !== ''
        ? parsed.document
        : null,
      mode: parsed.mode === 'clean' ? 'clean' : 'error',
      expectHeading: typeof parsed.expectHeading === 'string' && parsed.expectHeading !== ''
        ? parsed.expectHeading
        : null,
      requestedAt: typeof parsed.requestedAt === 'string' ? Date.parse(parsed.requestedAt) : NaN,
    }
  } catch {
    return null
  }
}

function readToken(file: string): string | null {
  try {
    const report = JSON.parse(fs.readFileSync(file, 'utf8'))
    return typeof report.requestToken === 'string' ? report.requestToken : null
  } catch { return null }
}

export function installUserRuntimeRunner(deps: NumberingAcceptanceDeps): () => void {
  const log = deps.log ?? ((message: string) => console.info(message))
  const schedule = deps.schedule ?? ((fn: () => void, delayMs: number) => { setTimeout(fn, delayMs) })
  // R157/R176 — the vault root may still be null while onload runs; resolve it
  // lazily on every tick instead of permanently disabling the probe.
  const resolveRoot = (): string | null => deps.getVaultRoot?.() ?? deps.vaultRoot
  let running = false
  let disposed = false
  let rootMissingLogged = false
  let lastCheck = ''
  let stopInteractionProbe: (() => void) | undefined
  let interactionToken = ''

  const trigger = (source: string): void => {
    if (disposed || running) return
    const vaultRoot = resolveRoot()
    if (!vaultRoot) {
      if (!rootMissingLogged) {
        rootMissingLogged = true
        log('R137-USER-RUNTIME: waiting for vault root (acceptance probe not installed yet)')
      }
      return
    }
    rootMissingLogged = false
    const requestFile = path.join(vaultRoot, USER_RUNTIME_REQUEST_IN_VAULT)
    const reportFile = path.join(vaultRoot, USER_RUNTIME_REPORT_IN_VAULT)
    const request = readRequest(requestFile)
    if (request == null) return
    const { token } = request
    if (token === readToken(reportFile)) return
    const relative = request.document ?? USER_RUNTIME_DOCUMENT_IN_VAULT
    const expected = path.resolve(vaultRoot, relative).toLowerCase()
    const active = deps.getActiveFilePath()
    const windowFacts = deps.readWindowFacts?.()
    const renderer = windowFacts?.rendererId
    // Only a fresh, explicit local fixture request can observe layout. No input,
    // document writes, arbitrary selectors, or access to non-fixture documents.
    if (token.startsWith('interaction:')) {
      if (interactionToken === token || !renderer || !windowFacts?.editorInstanceId
        || !/[/\\]test[/\\]vault$/i.test(vaultRoot) || !/^IC-[a-z0-9-]+\.md$/i.test(relative)
        || Math.abs(Date.now() - request.requestedAt) >= 120_000) return
      const matches = () => {
        const current = deps.readWindowFacts?.()
        return current?.rendererId === renderer && current.editorInstanceId === windowFacts.editorInstanceId
          && !!current.boundPath && path.resolve(current.boundPath).toLowerCase() === expected
          && path.resolve(deps.getActiveFilePath() ?? '').toLowerCase() === expected
      }
      if (!matches()) return
      interactionToken = token
      stopInteractionProbe?.()
      const file = path.join(path.dirname(requestFile), 'interaction-layout.json')
      const scrollHistory: number[][] = []
      const measureScroll = () => {
        const list = document.querySelector<HTMLElement>('.inkchapter-doc-drawer__list')
        if (!list) return
        scrollHistory.push([Date.now(), list.scrollTop, list.clientHeight, list.scrollHeight])
        if (scrollHistory.length > 24) scrollHistory.shift()
      }
      const selector = ['.inkchapter-doc-status', '.inkchapter-doc-expand__tab', '.inkchapter-doc-expand__panel',
        '.inkchapter-doc-drawer', '.inkchapter-doc-drawer__item', '.inkchapter-doc-drawer__list',
        '.inkchapter-doc-drawer__filter-tab', '.inkchapter-doc-drawer__action--close', '.inkchapter-doc-drawer__vieworder button',
        '.inkchapter-doc-expand__overview-actions button', '.inkchapter-doc-drawer__vieworder select',
        '[data-ink-badge-kind]', '#write .md-math-block', '#write .md-math-container', '#write .inkchapter-formula-number',
        '#write .md-math-block .CodeMirror', '#write > p', '.inkchapter-outline-diagnostic'].join(',')
      let timer: ReturnType<typeof setTimeout> | undefined
      const capture = () => {
        if (disposed || !matches() || readRequest(requestFile)?.token !== token) return
        const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector)).slice(0, 400).map(el => {
          const { x, y, width, height } = el.getBoundingClientRect()
          return { className: el.className, x, y, width, height, id: el.dataset.diagnosticId ?? el.dataset.inkDiagnosticId,
            target: el.dataset.targetIndex, tab: el.dataset.tab, selected: el.getAttribute('aria-selected'),
              label: el.matches('.inkchapter-formula-number') ? el.textContent : undefined,
              value: el instanceof HTMLSelectElement ? el.value : undefined,
            visible: width > 0 && height > 0 && getComputedStyle(el).visibility === 'visible' && getComputedStyle(el).opacity !== '0' }
        })
        try {
          measureScroll()
          fs.writeFileSync(file, JSON.stringify({ token, renderer, expected, scrollHistory, at: Date.now(), focused: document.hasFocus(),
            scale: window.devicePixelRatio, height: innerHeight, width: innerWidth, nodes }))
        } catch { /* local evidence only */ }
      }
      const scheduleCapture = () => { clearTimeout(timer); timer = setTimeout(capture, 420) }
      const events = ['click', 'scroll', 'keyup', 'focus', 'resize']
      window.addEventListener('scroll', measureScroll, true)
      window.addEventListener('click', measureScroll, false)
      for (const event of events) window.addEventListener(event, scheduleCapture, true)
      const expiry = setTimeout(() => stopInteractionProbe?.(), 115_000)
      stopInteractionProbe = () => {
        clearTimeout(timer)
        clearTimeout(expiry)
        window.removeEventListener('scroll', measureScroll, true)
        window.removeEventListener('click', measureScroll, false)
        for (const event of events) window.removeEventListener(event, scheduleCapture, true)
      }
      scheduleCapture()
      return
    }
    if (renderer && /^[a-z0-9-]+$/i.test(renderer) && /[\\/]test[\\/]vault[\\/]?$/i.test(vaultRoot)
      && Math.abs(Date.now() - request.requestedAt) < 120_000) {
      const result = JSON.stringify({ requestedAt: request.requestedAt, renderer,
        focused: windowFacts.focused, editorPresent: !!windowFacts.editorInstanceId,
        bound: !!windowFacts.boundPath, active: !!active,
        bindingMatches: !!windowFacts.boundPath && path.resolve(windowFacts.boundPath).toLowerCase() === expected,
        activeMatches: !!active && path.resolve(active).toLowerCase() === expected })
      if (lastCheck !== result) {
        lastCheck = result
        try { fs.writeFileSync(path.join(path.dirname(requestFile), `window-check-${renderer}.json`), result) }
        catch { /* Probe diagnostics must not affect the document. */ }
      }
    }
    const isTarget = () => {
      const current = deps.readWindowFacts?.()
      return !!current?.focused && !!current.rendererId && !!current.editorInstanceId
        && current.rendererId === windowFacts?.rendererId && current.editorInstanceId === windowFacts.editorInstanceId
        && !!current.boundPath && path.resolve(current.boundPath).toLowerCase() === expected
        && path.resolve(deps.getActiveFilePath() ?? '').toLowerCase() === expected
    }
    if (!expected.startsWith(path.resolve(vaultRoot).toLowerCase() + path.sep) || !isTarget()) return
    // R176 — never let the hidden service renderer answer: it has no editor DOM.
    // Reading the heading count is only done for a NEW request token.
    const dom = deps.readDomFacts()
    if ((dom.headingCount ?? 0) === 0) {
      if (source !== 'poll') log('R137-USER-RUNTIME: waiting for a renderer with document content')
      return
    }
    if (request.expectHeading != null && !(dom.headingTexts[0] ?? '').includes(request.expectHeading)) {
      if (source !== 'poll') log(`R137-USER-RUNTIME: waiting for target content (first=${dom.headingTexts[0] ?? 'none'})`)
      return
    }
    running = true
    log(`R137-USER-RUNTIME: start mode=${request.mode} via ${source}`)
    schedule(() => {
      if (disposed || !isTarget()) { running = false; return }
      void runUserRuntimeAcceptance(deps, token, {
        document: request.document ?? undefined,
        mode: request.mode,
      })
        .then(report => {
        if (disposed || !isTarget() || readRequest(requestFile)?.token !== token) return
          try {
            fs.mkdirSync(path.dirname(reportFile), { recursive: true })
            fs.writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
          } catch { /* report write must never crash the editor */ }
          log(`R137-USER-RUNTIME: finished verdict=${report.verdict} doc=${report.documentPath ?? 'none'}`)
        })
        .catch((error: unknown) => {
          log(`R137-USER-RUNTIME: threw ${error instanceof Error ? error.message : String(error)}`)
        })
        .finally(() => { running = false })
    }, 1500)
  }

  const disposeSubscription = deps.subscribeFileOpen(() => trigger('file:open'))
  const pollTimer = setInterval(() => trigger('poll'), 2000)
  trigger('install')
  return () => {
    disposed = true
    stopInteractionProbe?.()
    clearInterval(pollTimer)
    disposeSubscription()
  }
}
