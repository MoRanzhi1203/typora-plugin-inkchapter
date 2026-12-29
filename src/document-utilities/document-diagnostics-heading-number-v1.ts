/**
 * R09 — Heading-number diagnostics producer (central detection panel).
 *
 * R08 computed six numbering conflict rules inside its own checker. R09 makes
 * them FIRST-CLASS diagnostics: this module converts one R08 persistence plan
 * into heading-scoped diagnostic facts that the central producer
 * (`computeDocumentDiagnostics`) pushes into the same snapshot as every other
 * rule — same registry, same line mapping, same fix pipeline.
 *
 * Dedupe contract (§4.4): a heading NEVER reports two numbering defects with
 * the same root cause. The most specific one wins:
 *   double > mismatch > missing > order > format > ownership > manual prefix.
 *
 * Pure contract: no DOM, no host state.
 */

import {
  planHeadingNumberPersistence,
  normalizeHeadingTitle,
  type HeadingNumberPersistenceFacts,
  type PlannedHeadingNumber,
} from '../heading-numbering/heading-number-persistence'
import { headingNumberingState } from '../heading-numbering/heading-numbering-state'
import { scanHeadingNumber } from '../heading-numbering/heading-number-source-scanner'
import {
  NUMBERING_CONFLICT_CODES,
  checkNumberingConflicts,
  type NumberingConflictFix,
} from '../heading-numbering/heading-number-conflict-check'
import { stripHeadingManualNumberPrefix } from './document-diagnostics-heading-manual-number-prefix-v1'

export type { HeadingNumberPersistenceFacts }

export const HEADING_NUMBER_DIAGNOSTIC_CODES = {
  double: NUMBERING_CONFLICT_CODES.doubleNumberPrefix,
  mismatch: NUMBERING_CONFLICT_CODES.numberMismatch,
  missing: NUMBERING_CONFLICT_CODES.numberMissing,
  order: NUMBERING_CONFLICT_CODES.numberOrderAnomaly,
  format: NUMBERING_CONFLICT_CODES.numberFormatInconsistent,
  ownership: NUMBERING_CONFLICT_CODES.numberOwnershipConflict,
  manual: NUMBERING_CONFLICT_CODES.manualNumberPrefix,
  autoConflict: NUMBERING_CONFLICT_CODES.autoNumberConflict,
} as const

export interface HeadingNumberDiagnosticHeading {
  level: number
  text: string
  stableIdentity?: string
  /**
   * R38 — the rendered heading's `data-line` (0-based in this runtime; some
   * Typora DOMs use 1-based). The resolver accepts both, but NEVER uses this
   * value as a bare array index.
   */
  sourceLine?: number
}

export interface HeadingNumberDiagnosticFact {
  code: string
  severity: 'error' | 'warning' | 'info'
  message: string
  /** 1-based line of the heading in the Markdown source. */
  line: number
  /** Index into the caller's heading list; -1 when it could not be mapped. */
  headingIndex: number
  fix: NumberingConflictFix
  /** The exact current heading line. */
  beforeLine: string
  /** The adopt-plan target for this line ('' = no safe automatic rewrite). */
  afterLine: string
  headingLevel: number
  expectedLabel: string
  detectedNumber: string
  /** Structured source-number validation reasons. */
  mismatchReasons: readonly string[]
}

const PRIORITY: Readonly<Record<string, number>> = {
  [NUMBERING_CONFLICT_CODES.doubleNumberPrefix]: 100,
  [NUMBERING_CONFLICT_CODES.numberMismatch]: 90,
  [NUMBERING_CONFLICT_CODES.numberMissing]: 80,
  [NUMBERING_CONFLICT_CODES.numberOrderAnomaly]: 70,
  [NUMBERING_CONFLICT_CODES.numberFormatInconsistent]: 60,
  [NUMBERING_CONFLICT_CODES.numberOwnershipConflict]: 50,
  [NUMBERING_CONFLICT_CODES.manualNumberPrefix]: 40,
  [NUMBERING_CONFLICT_CODES.autoNumberConflict]: 30,
}

const SEVERITY: Readonly<Record<string, 'error' | 'warning'>> = {
  [NUMBERING_CONFLICT_CODES.doubleNumberPrefix]: 'error',
  [NUMBERING_CONFLICT_CODES.numberMismatch]: 'error',
  [NUMBERING_CONFLICT_CODES.numberMissing]: 'warning',
  [NUMBERING_CONFLICT_CODES.numberOrderAnomaly]: 'error',
  [NUMBERING_CONFLICT_CODES.numberFormatInconsistent]: 'warning',
  [NUMBERING_CONFLICT_CODES.numberOwnershipConflict]: 'warning',
  [NUMBERING_CONFLICT_CODES.manualNumberPrefix]: 'warning',
  [NUMBERING_CONFLICT_CODES.autoNumberConflict]: 'error',
}

export function computeHeadingNumberDiagnosticFacts(input: {
  markdown: string
  headings: readonly HeadingNumberDiagnosticHeading[]
  facts: HeadingNumberPersistenceFacts
}): HeadingNumberDiagnosticFact[] {
  const { markdown, headings, facts } = input
  if (!facts?.settings || !headingNumberingState(facts.settings).canRunNumberingDiagnostics) return []

  // Detection evaluates the selected numbering rules even when writes are paused.
  const diagnosticSettings = { ...facts.settings, enabled: true }
  const plan = planHeadingNumberPersistence(markdown, diagnosticSettings, {
    mode: facts.storageMode,
    policy: facts.policy,
    ownership: facts.ownership,
    writtenAlphabeticRows: facts.writtenAlphabeticRows,
    overrideEntries: facts.overrideEntries,
    counterPolicy: facts.counterPolicy,
    adaptiveDocumentStyle: facts.adaptiveDocumentStyle ?? facts.policy === 'adaptive',
  })
  const report = checkNumberingConflicts(plan, {
    numberingEnabled: facts.enabled,
    checkPausedGaps: !facts.enabled,
    storageMode: facts.storageMode,
    policy: facts.policy,
    // R239/R243 — propagate the real write state so a pending authorised write
    // is never published as a missing-number warning.
    writeState: facts.writeState,
    syncTiming: facts.syncTiming,
  })

  // The adopt-plan is the FIX target for every reported heading. Build it only
  // when there is at least one issue — a clean document (the common case) pays
  // for ONE plan, never two, on every diagnostics recompute.
  const adoptPlan = report.issues.length > 0
    ? planHeadingNumberPersistence(markdown, diagnosticSettings, {
        mode: 'source',
        policy: 'adopt',
        ownership: facts.ownership,
        writtenAlphabeticRows: facts.writtenAlphabeticRows,
        overrideEntries: facts.overrideEntries,
        counterPolicy: facts.counterPolicy,
        adaptiveDocumentStyle: facts.adaptiveDocumentStyle ?? facts.policy === 'adaptive',
      })
    : null
  const adoptByIdentity = new Map((adoptPlan?.headings ?? []).map(h => [h.identity, h]))

  const byHeading = new Map<string, HeadingNumberDiagnosticFact>()
  const resolveIndex = createHeadingIndexResolver(headings)
  for (const issue of report.issues) {
    // R132/R134 — adaptive adopts a confirmed source number by contract; the
    // legacy "auto number on top of a manual prefix" conflict must not leak in,
    // regardless of the independent dedupe compatibility switch.
    if (issue.code === NUMBERING_CONFLICT_CODES.autoNumberConflict
      && (facts.dedupeProjectedNumbers || facts.policy === 'adaptive')) continue

    const planned = plan.headings.find(h => h.identity === issue.identity)
    if (!planned) continue
    const headingIndex = resolveIndex(planned)
    const adopt = adoptByIdentity.get(issue.identity)
    // The manual-prefix repair is a NUMBER REMOVAL, not the adopt target: the
    // user asked to clear the source prefix, so the adopt line (`1. 标题`) must
    // never be offered as the "clear" result.
    const afterLine = issue.code === NUMBERING_CONFLICT_CODES.manualNumberPrefix
      ? stripHeadingManualNumberPrefix(planned.before)
      : adopt && adopt.after !== adopt.before ? adopt.after : ''
    const fact: HeadingNumberDiagnosticFact = {
      code: issue.code,
      // R243 — the conflict checker owns the severity decision (a pending write
      // is suppressed entirely; a real failure stays an explicitly-worded
      // warning so it is never hidden behind a green "passed" state).
      severity: issue.severity ?? SEVERITY[issue.code] ?? 'warning',
      message: issue.message,
      line: planned.line,
      headingIndex,
      fix: issue.fix,
      beforeLine: planned.before,
      afterLine,
      headingLevel: planned.level,
      expectedLabel: planned.label,
      detectedNumber: planned.detected?.numberText ?? '',
      mismatchReasons: issue.reasons ?? [],
    }
    const key = `${planned.line}|${planned.identity}`
    const existing = byHeading.get(key)
    if (existing == null || (PRIORITY[fact.code] ?? 0) > (PRIORITY[existing.code] ?? 0)) {
      byHeading.set(key, fact)
    }
  }

  return [...byHeading.values()].sort((a, b) => a.line - b.line)
}

/**
 * R37/R38 — map a planned heading to the caller's heading array WITHOUT reusing
 * an array index across different heading collections.
 *
 * The old implementation used `headings[line - 1]` and then fell back to "the
 * first heading with the same level". In the reported defect that bound the
 * `6.` mismatch of `表格 C` (source L19) to `表格 A` (the first H3) because the
 * heading array has only a handful of entries. This resolver only accepts:
 *   1. an exact source line (`data-line`, 0- or 1-based) with the same level;
 *   2. an exact stable identity;
 *   3. the same level + heading body (number prefix stripped), in document
 *      order, consuming duplicate titles one by one.
 * Anything else returns -1 — the diagnostic is published against its SOURCE
 * RANGE instead of being attached to a different heading (§5.4).
 */
function createHeadingIndexResolver(
  headings: readonly HeadingNumberDiagnosticHeading[],
): (planned: PlannedHeadingNumber) => number {
  const byLine = new Map<number, number[]>()
  const byText = new Map<string, number[]>()
  const byIdentity = new Map<string, number>()
  const consumed = new Map<string, number>()

  headings.forEach((heading, index) => {
    if (
      typeof heading.sourceLine === 'number'
      && Number.isInteger(heading.sourceLine)
      && heading.sourceLine >= 0
    ) {
      const list = byLine.get(heading.sourceLine) ?? []
      list.push(index)
      byLine.set(heading.sourceLine, list)
    }
    const key = headingTextKey(heading.level, heading.text)
    const textList = byText.get(key) ?? []
    textList.push(index)
    byText.set(key, textList)
    const identity = (heading.stableIdentity ?? '').trim()
    if (identity !== '' && !byIdentity.has(identity)) byIdentity.set(identity, index)
  })

  return (planned: PlannedHeadingNumber): number => {
    // 1. exact source line. `data-line` is 0-based in the current runtime, but
    //    accept the 1-based shape too; the LEVEL must still agree.
    for (const line of [planned.line - 1, planned.line]) {
      const candidates = byLine.get(line)
      if (!candidates || candidates.length === 0) continue
      const hit = candidates.find(index => headings[index].level === planned.level)
      if (hit != null) return hit
    }
    // 2. exact structural identity.
    const byId = byIdentity.get(planned.identity)
    if (byId != null) return byId
    // 3. same level + same body text, in document order. `planned.before` is
    //    the RAW source line, so the ATX marker must be stripped before the
    //    scanner sees it (a full line never matches the prefix grammar).
    const plannedHeadingText = planned.before.replace(/^\s{0,3}#{1,6}[ \t]+/, '')
    const key = headingTextKey(planned.level, plannedHeadingText)
    const candidates = byText.get(key)
    if (candidates && candidates.length > 0) {
      const used = consumed.get(key) ?? 0
      consumed.set(key, used + 1)
      if (used < candidates.length) return candidates[used]
    }
    return -1
  }
}

/** `level|normalized title with every confirmed number prefix removed`. */
function headingTextKey(level: number, text: string): string {
  const scanned = scanHeadingNumber(text ?? '')
  return `${level}|${normalizeHeadingTitle(scanned.title)}`
}
