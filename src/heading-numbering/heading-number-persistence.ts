/**
 * R08 — Heading number persistence planner (pure).
 *
 * ONE numbering calculation feeds every surface. This module takes the SAME
 * `computeHeadingNumbering()` result the body/outline renderer consumes, merges
 * it with what the Markdown SOURCE already contains, and emits line-level
 * patches that write / update / remove *only* the number prefix.
 *
 * Invariants:
 *   - Numbering is computed from heading titles with every confirmed prefix
 *     stripped, so a second sync produces zero patches (idempotent).
 *   - A managed prefix is UPDATED in place — never appended. `## 1.1 研究背景`
 *     can therefore never become `## 1.1 1.1 研究背景`.
 *   - Ambiguous prefixes (`2026 年研究报告`) are never rewritten automatically.
 *   - `mode: 'render'` and policy `detect-only` produce NO source patch.
 *   - Disabling heading numbering never deletes persisted numbers.
 *
 * Pure contract: no DOM, no host state, no I/O.
 */

import type {
  HeadingDescriptor,
  HeadingLevel,
  HeadingNumberingSettings,
  HeadingLevelStyle,
  UnnumberedCounterPolicy,
} from './heading-types'
import { computeHeadingNumbering } from './numbering-engine'
import { buildStrictEffectiveLevels } from './numbering-engine'
import { resolveHeadingStructure } from './heading-structure'
import {
  alphabeticSourceToken,
  canonicalNumberLabel,
  isRewritableHeadingNumber,
  scanHeadingNumber,
  type ExistingHeadingNumber,
} from './heading-number-source-scanner'
import {
  buildNumberStyleTemplate,
  convertPart,
  detectDocumentNumberStyle,
  documentStyleInput,
  appendixExpectations,
  extractNumberParts,
  formatLabelWithDocumentStyle,
  type AdaptiveNumberStyleTemplate,
  type DocumentNumberStyleProfile,
} from './heading-number-style-detection'
import { resolveTopVisibleLevel } from './numbering-formatter'
import {
  parseDecimalParts,
  validateHeadingSourceNumber,
  withDuplicateReason,
  type HeadingSourceNumberValidation,
} from './heading-number-validation'

// ── Settings model ───────────────────────────────────────

export type HeadingNumberStorageMode = 'render' | 'source' | 'export'

export type ExistingHeadingNumberPolicy = 'adaptive' | 'adopt' | 'replace' | 'preserve' | 'detect-only'

/** Adaptive mode: whose visual grammar completed numbers follow. */
export type AdaptiveNumberingStyle = 'plugin' | 'document'

export type HeadingNumberSyncTiming = 'manual' | 'edit' | 'save'

export type HeadingNumberOwnership =
  | 'inkchapter'
  | 'adopted'
  | 'user-preserved'
  | 'unresolved'
  | 'none'

export interface HeadingNumberOwnershipRecord {
  /** Stable structural identity (level + ancestor path + title + occurrence). */
  identity: string
  ownership: HeadingNumberOwnership
  /** Number text currently owned at this identity (`''` when unnumbered). */
  numberText: string
  updatedAt: number
}

export interface NumberingPersistenceSettings {
  storageMode: HeadingNumberStorageMode
  existingNumberPolicy: ExistingHeadingNumberPolicy
  syncTiming: HeadingNumberSyncTiming
  /** Defaults on. Applies only to a verified persisted prefix in rendered mode. */
  protectManagedNumbers?: boolean
  /** Do not project a render-layer number when the source already has one. */
  dedupeProjectedNumbers: boolean
  /**
   * Adaptive mode only: complete missing numbers in the plugin style or in the
   * dominant style already used by the document.
   */
  adaptiveNumberingStyle: AdaptiveNumberingStyle
}

/**
 * R239 — the ONE write-state model that separates "a number is not in the
 * source yet because the authorised trigger has not fired" from "the source
 * write actually failed". Diagnostics MUST NOT treat `detected == null` alone
 * as a defect: only a real failure (or an independent strict source-number
 * rule) may raise a warning.
 */
export type HeadingNumberWriteState =
  /** Heading numbering is switched off — the source is never rewritten. */
  | 'NOT_APPLICABLE'
  /** Render / export mode — the real Markdown is intentionally untouched. */
  | 'RENDER_ONLY'
  /** Automatic write (edit / save) is authorised but has not fired yet. */
  | 'PENDING_AUTO'
  /** Manual write is authorised; waiting for an explicit command. */
  | 'PENDING_MANUAL'
  /** A source write is running right now. */
  | 'WRITING'
  /** The current source already carries every managed number. */
  | 'WRITTEN'
  /** The last authorised source write threw / returned failure. */
  | 'FAILED'
  /** No editor write API is available in this host. */
  | 'BLOCKED_NO_WRITE_API'
  /** A scheduled write was cancelled (feature off / document switch / format change). */
  | 'CANCELLED'

/**
 * R09 — the snapshot the CENTRAL diagnostics panel consumes. Produced by the
 * runtime service, consumed by the document-utilities producer; it carries the
 * same settings + override + ownership inputs the source planner used.
 */
export interface HeadingNumberPersistenceFacts {
  writtenAlphabeticRows?: ReadonlySet<string>
  adaptiveDocumentStyle?: boolean
  enabled: boolean
  storageMode: HeadingNumberStorageMode
  policy: ExistingHeadingNumberPolicy
  dedupeProjectedNumbers: boolean
  settings: HeadingNumberingSettings
  overrideEntries: readonly SourceOverrideEntry[]
  counterPolicy: UnnumberedCounterPolicy
  ownership: Record<string, HeadingNumberOwnershipRecord>
  /**
   * R239/R243 — current write state. When omitted the caller is an independent
   * strict source-number rule (legacy behaviour: a missing source number is a
   * warning). The production runtime ALWAYS supplies it.
   */
  writeState?: HeadingNumberWriteState
  /** R239 — the effective write trigger (drives the pending explanation). */
  syncTiming?: HeadingNumberSyncTiming
}

export interface SourceOverrideEntry {
  level: HeadingLevel
  /** Title with confirmed number prefixes stripped. */
  title: string
  /** Occurrence index among headings with the same level + title (document order). */
  occurrence: number
  mode: 'numbered' | 'unnumbered'
}

// ── Source parsing ───────────────────────────────────────

import { fromMarkdown } from 'mdast-util-from-markdown'
import { editSourceLines } from '../infrastructure/source-patches'
import { parseMarkdownHeadings, type SourceHeadingLine } from '../infrastructure/markdown-headings'
export { parseMarkdownHeadings, type SourceHeadingLine, type ParsedMarkdownHeadings } from '../infrastructure/markdown-headings'

// ── Plan model ───────────────────────────────────────────

export type HeadingNumberAction = 'write' | 'update' | 'remove' | 'preserve' | 'skip'

export interface PlannedHeadingNumber {
  line: number
  level: HeadingLevel
  identity: string
  /** Title after every confirmed prefix was removed. */
  title: string
  gap?: import('./heading-structure').HeadingGap
  /** Unified engine label (`''` = heading is not numbered). */
  label: string
  labelGap: string
  /** First existing number prefix (outermost). */
  detected: ExistingHeadingNumber | null
  /** Additional prefixes after the first one (double numbering). */
  extra: ExistingHeadingNumber[]
  ownership: HeadingNumberOwnership
  action: HeadingNumberAction
  /** Source-number correctness state (independent of the projection). */
  validation: HeadingSourceNumberValidation
  /**
   * R226 — counting scope of a LOCAL format (`第一节` under chapter 2 → `2`).
   * Two local counters in different scopes are not duplicates.
   */
  scopeKey?: string
  /** Structural number the engine produced (`''` = not numbered). */
  expectedNumber: string
  /** Number the active policy treats as authoritative for this heading. */
  effectiveNumber: string
  /** Number the user actually sees in the stable state. */
  visibleNumber: string | null
  before: string
  after: string
}

export interface HeadingNumberPatch {
  line: number
  before: string
  after: string
}

export interface HeadingNumberPlanStats {
  scanned: number
  written: number
  updated: number
  removed: number
  preserved: number
  adopted: number
  unresolved: number
  changedLines: number
}

export interface HeadingNumberPersistencePlan {
  mode: HeadingNumberStorageMode
  policy: ExistingHeadingNumberPolicy
  headings: PlannedHeadingNumber[]
  patches: HeadingNumberPatch[]
  nextMarkdown: string
  changed: boolean
  /** Whether the caller may write the plan (feature enabled + real write mode). */
  writable: boolean
  ownership: Record<string, HeadingNumberOwnershipRecord>
  stats: HeadingNumberPlanStats
}

export interface HeadingNumberPlanOptions {
  mode: HeadingNumberStorageMode
  policy: ExistingHeadingNumberPolicy
  /** Ownership records from the previous run (identity → record). */
  ownership?: Record<string, HeadingNumberOwnershipRecord>
  overrideEntries?: readonly SourceOverrideEntry[]
  counterPolicy?: UnnumberedCounterPolicy
  /** Remove command: strip ONLY prefixes recorded as plugin-managed. */
  removeManagedOnly?: boolean
  /** Only validated prefixes from the immediately preceding live document
   * may move with a structural edit. Never trust historical ownership here. */
  continuity?: ReadonlySet<string>
  /** Exact rows written in this live session, for recognition only, never edit authorization. */
  writtenAlphabeticRows?: ReadonlySet<string>
  historicalGaps?: ReadonlySet<string>
  /** Exact source heading text → original title, verified in the current editor. */
  writtenTitles?: ReadonlyMap<string, string>
  reconcileAll?: boolean
  /** A surviving heading still carries its old level's prefix until reflow. */
  changedLevelLines?: ReadonlySet<number>
  /** Compute the complete outline but write only explicitly reviewed source lines. */
  reviewedLines?: ReadonlySet<number>
  /**
   * R58 — whether an automatic (save/edit) sync may REPLACE a confirmed wrong
   * number. The default diagnose-first flow sets this to false for `adaptive`,
   * so a user's actively edited `4.11` is diagnosed and kept until an explicit
   * repair/sync. Explicit commands and `adopt`/`replace` keep `true`.
   */
  autoRepairMismatch?: boolean
  /**
   * Export copies only: when the document already uses a reliable local
   * grammar (`第一章`, `第一节`, `一、`), write missing numbers in THAT grammar
   * instead of the plugin-style engine label. Validation/metadata still use the
   * engine label, so this never changes which numbers are considered correct.
   */
  adaptiveDocumentStyle?: boolean
  now?: number
}

/** Build the stable identity used by the ownership map. */
export function buildHeadingSourceIdentity(
  level: HeadingLevel,
  parentIdentity: string,
  title: string,
  occurrence: number,
): string {
  return `${level}|${parentIdentity}|${normalizeHeadingTitle(title)}#${occurrence}`
}

export function normalizeHeadingTitle(title: string): string {
  return title
    .replace(/[\s\u00A0\u3000]+/g, '')
    .replace(/[，。！？、；：""''（）【】《》]/g, '')
    .toLowerCase()
}

// ── Planner ──────────────────────────────────────────────

type NumberingHeading = SourceHeadingLine & { isolatedLabel?: string; ambiguousLabel?: boolean }

// Keep the original row for history/continuity, but scan and replace digits
// inside leading emphasis, including italics left after unwrapping strong.
function numberingSource(heading: SourceHeadingLine): NumberingHeading {
  if (!/^[*_]/.test(heading.text)) return heading
  // A delimiter run is not proof of ownership. If there is a plausible
  // existing number but no exact editable token, preserve the entire row.
  const uncertain = (): NumberingHeading => /^[*_]+[0-9０-９]/.test(heading.text)
    ? { ...heading, ambiguousLabel: true } : heading
  try {
    const block = fromMarkdown(heading.raw).children[0]
    if (block?.type !== 'heading') return uncertain()
    const first = block.children[0]
    let textNode = first, isolated = true
    while (textNode?.type === 'emphasis' || textNode?.type === 'strong') {
      isolated &&= textNode.children.length === 1
      textNode = textNode.children[0]
    }
    if (textNode === first) return uncertain()
    const offset = textNode?.position?.start.offset
    if (textNode?.type !== 'text' || offset == null) return uncertain()
    const marker = heading.raw.slice(0, offset), text = heading.raw.slice(offset)
    if (!/^[*_]+$/.test(marker.slice(heading.marker.length))) return uncertain()
    // Ctrl+B may wrap just the label. Its separator is outside the outer
    // node; scan the visible boundary but splice only the original label.
    const end = first.position?.end.offset
    if (end != null && isolated && text.startsWith(textNode.value)) {
      const suffix = heading.raw.slice(end)
      const visible = textNode.value + suffix
      if (/^[ \t]/.test(suffix) && scanHeadingNumber(visible).first?.raw.trimEnd() === textNode.value) {
        return { ...heading, marker, text: visible, isolatedLabel: textNode.value }
      }
    }
    const prefix = scanHeadingNumber(text).first
    if (!prefix || !textNode.value.startsWith(prefix.raw)) return uncertain()
    return { ...heading, marker, text }
  } catch { return uncertain() }
}

interface PreparedHeading {
  ownedLabel?: string
  heading: NumberingHeading
  title: string
  identity: string
  occurrenceKey: string
  occurrence: number
}

export function planHeadingNumberPersistence(
  markdown: string,
  headingSettings: HeadingNumberingSettings,
  options: HeadingNumberPlanOptions,
): HeadingNumberPersistencePlan {
  const parsed = parseMarkdownHeadings(markdown)
  const prepared = prepareHeadings(parsed.headings, options.ownership, options.writtenAlphabeticRows)
  const appendices = options.adaptiveDocumentStyle === true && options.policy === 'adaptive'
    ? appendixExpectations(parsed.headings) : new Map<number, string>()

  const overrideMap = buildOverrideMap(prepared, options.overrideEntries ?? [])
  const descriptors: HeadingDescriptor[] = prepared.map(p => ({
    key: p.identity,
    level: p.heading.level,
    text: p.title,
  }))
  const numbered = computeHeadingNumbering(
    descriptors,
    headingSettings,
    overrideMap.size > 0 ? overrideMap : undefined,
    options.counterPolicy,
  )
  const byIdentity = new Map(numbered.map(n => [n.key, n]))
  const levelSlots = resolveLevelSlots(headingSettings)
  const topVisibleLevel = resolveTopVisibleLevel(headingSettings)

  const planned: PlannedHeadingNumber[] = []
  const patches: HeadingNumberPatch[] = []
  const ownership: Record<string, HeadingNumberOwnershipRecord> = {}
  const seenSourceByScope = new Map<string, Set<string>>()
  const claimed = new Set<string>()
  const styleRows = prepared.filter(item => !byIdentity.get(item.identity)?.gap).map(item => item.heading)
  const duplicateText = new Set<string>()
  const seenText = new Set<string>()
  for (const row of parsed.headings) {
    if (seenText.has(row.text)) duplicateText.add(row.text)
    seenText.add(row.text)
  }
  const changedLevels = options.changedLevelLines
  const styleProfile: DocumentNumberStyleProfile = detectDocumentNumberStyle(
    changedLevels?.size ? styleRows.filter(row => !changedLevels.has(row.line)) : styleRows,
  )
  const now = options.now ?? Date.now()
  const stats: HeadingNumberPlanStats = {
    scanned: prepared.length,
    written: 0,
    updated: 0,
    removed: 0,
    preserved: 0,
    adopted: 0,
    unresolved: 0,
    changedLines: 0,
  }

  for (const [index, item] of prepared.entries()) {
    const result = byIdentity.get(item.identity)
    const appendix = result?.gap ? undefined : appendices.get(index)
    const engineLabel = result?.label ?? ''
    // Same display contract as body/outline: the first visible level is `1.`.
    const label = engineLabel !== '' && item.heading.level === topVisibleLevel && /^[0-9]+$/.test(engineLabel)
      ? `${engineLabel}.`
      : engineLabel
    const labelGap = result?.labelGap ?? 'none'
    const slot = levelSlots[item.heading.level]
    const scan = scanHeadingNumber(item.heading.text, {
      appendixChild: appendix != null,
      ownedLabel: item.ownedLabel,
      expectedLabel: label,
      templatePrefix: slot?.templatePrefix,
      templateSuffix: slot?.templateSuffix,
    })
    const detected = item.heading.isolatedLabel && scan.first
      ? { ...scan.first, raw: item.heading.isolatedLabel } : scan.first
    const candidate = resolveOwnershipRecord(options.ownership, item.identity, item.title, detected)
    const previous = candidate && !claimed.has(candidate.identity)
      && (candidate.identity === item.identity || !byIdentity.has(candidate.identity)) ? candidate : undefined
    if (previous && isManagedPrefix(detected, previous)) claimed.add(previous.identity)
    // R221–R229 — infer the source grammar for THIS level so a chapter/section
    // source is validated against its own format, not the plugin-style label.
    const templateForLevel = styleProfile.byLevel[item.heading.level]
      ?? (detected && !changedLevels?.has(item.heading.line) ? buildNumberStyleTemplate(detected) : null)
    const expectedSourceLabel = appendix ?? formatExpectedInSourceStyle(documentStyleInput(label, result?.counters), templateForLevel)
    // Export copies write the number in the DOCUMENT grammar the user sees
    // (`第一章`), never the plugin-style engine label (`1.`). Validation below
    // keeps using the engine label, so correctness is unchanged.
    const writeLabel = options.adaptiveDocumentStyle === true
      ? (expectedSourceLabel ?? label)
      : label
    const expectedParts = parseDecimalParts(engineLabel)
    const scopeKey = expectedParts.length > 1 ? expectedParts.slice(0, -1).join('.') : ''
    let validation = validateHeadingSourceNumber({
      detected,
      extra: scan.extra,
      expectedLabel: label,
      expectedSourceLabel,
    })
    if (detected && !result?.gap) {
      let seen = seenSourceByScope.get(`${item.heading.level}|${scopeKey}`)
      if (!seen) {
        seen = new Set()
        seenSourceByScope.set(`${item.heading.level}|${scopeKey}`, seen)
      }
      if (seen.has(canonicalNumberLabel(detected.numberText))) validation = withDuplicateReason(validation)
      else seen.add(canonicalNumberLabel(detected.numberText))
    }
    const decision = {
      gap: result?.gap,
      uniqueText: !duplicateText.has(parsed.headings[index].text),
      heading: item.heading,
      identity: item.identity,
      title: scan.title,
      label,
      writeLabel: appendix && validation.status === 'VALID' && detected ? detected.raw.trimEnd() : writeLabel,
      labelGap,
      detected,
      extra: scan.extra,
      validation,
      previous,
      options,
      featureEnabled: headingSettings.enabled === true,
    }
    let plan = decideHeadingAction(decision)
    if (options.reviewedLines && plan.after !== plan.before && !options.reviewedLines.has(plan.line)) {
      plan = decideHeadingAction({ ...decision, options: { ...options, policy: 'detect-only' } })
    }
    plan.scopeKey = scopeKey

    planned.push(plan)
    ownership[item.identity] = {
      identity: item.identity,
      ownership: plan.ownership,
      numberText: plan.ownership === 'adopted' || plan.ownership === 'inkchapter'
        ? writeLabel
        : (detected?.numberText ?? ''),
      updatedAt: now,
    }

    if (plan.after !== plan.before) {
      patches.push({ line: plan.line, before: plan.before, after: plan.after })
      if (plan.action === 'write') stats.written++
      else if (plan.action === 'update') stats.updated++
      else if (plan.action === 'remove') stats.removed++
      stats.changedLines++
    }
    if (plan.action === 'preserve') stats.preserved++
    if (plan.ownership === 'adopted') stats.adopted++
    if (plan.ownership === 'unresolved') stats.unresolved++
  }

  const nextMarkdown = patches.length === 0 ? markdown
    : editSourceLines(markdown, new Map(patches.map(p => [p.line - 1, p.after])))

  return {
    mode: options.mode,
    policy: options.policy,
    headings: planned,
    patches,
    nextMarkdown,
    changed: patches.length > 0,
    writable: options.mode === 'source' && headingSettings.enabled === true,
    ownership,
    stats,
  }
}

/**
 * R221–R229 — render an engine label in the SOURCE grammar inferred for a level.
 * A local grammar (`第一章` / `第一节` / `一、` / `（一）`) counts inside its
 * parent scope, so only the LAST engine part is formatted; a hierarchical
 * grammar reuses the full document-style formatter.
 */
function formatExpectedInSourceStyle(
  label: string,
  template: AdaptiveNumberStyleTemplate | null,
): string | null {
  if (label === '' || template == null) return null
  // A malformed lone '6.' cannot prove that a hierarchical 6.1 needs a trailing dot.
  if (template.sourceFormat === 'arabic' && template.trailing === '.' && extractNumberParts(label).length > 1) return label
  if ((template.prefix !== '' || template.suffix !== '' || template.sourceFormat === 'chinese-outline') && !template.prefix.startsWith('Section ')) {
    const parts = extractNumberParts(label)
    if (parts.length === 0) return null
    const last = parts[parts.length - 1]
    return `${template.prefix}${convertPart(last, template.token)}${template.suffix}${template.trailing}`
  }
  return formatLabelWithDocumentStyle(label, template)
}

interface DecideInput {
  gap?: PlannedHeadingNumber['gap']
  uniqueText: boolean
  heading: NumberingHeading
  identity: string
  title: string
  label: string
  /** Label written into the Markdown (document grammar in export copies). */
  writeLabel: string
  labelGap: string
  detected: ExistingHeadingNumber | null
  extra: ExistingHeadingNumber[]
  validation: HeadingSourceNumberValidation
  previous: HeadingNumberOwnershipRecord | undefined
  options: HeadingNumberPlanOptions
  featureEnabled: boolean
}

function decideHeadingAction(input: DecideInput): PlannedHeadingNumber {
  const { heading, identity, label, writeLabel, labelGap, detected, previous, options } = input
  const invalidSource = input.validation.status === 'MISMATCH'
  const base = {
    ...(input.gap && { gap: input.gap }),
    line: heading.line,
    level: heading.level,
    identity,
    title: input.title,
    label,
    labelGap,
    detected,
    extra: input.extra,
    validation: input.validation,
    expectedNumber: label,
    effectiveNumber: detected ? detected.numberText : label,
    visibleNumber: detected?.numberText ?? null,
    before: heading.raw,
    after: heading.raw,
  }

  const sourceText = heading.raw.replace(/^ {0,3}#{1,6}[ \t]+/, '')
  const continued = options.continuity?.has(sourceText) === true
  const managed = options.continuity ? continued : isManagedPrefix(detected, previous)
  const canRewrite = (detected === null || managed || isRewritableHeadingNumber(detected))
    && input.extra.every(isRewritableHeadingNumber)
  const sep = writeLabel === '' ? '' : (labelGap === 'space' ? ' ' : '')
  const withNumber = heading.isolatedLabel
    ? heading.marker + writeLabel + heading.raw.slice(heading.marker.length + heading.isolatedLabel.length)
    : `${heading.marker}${writeLabel}${sep}${input.title}`
  const withoutNumber = `${heading.marker}${input.title}`

  const keep = (ownership: HeadingNumberOwnership, action: HeadingNumberAction = 'skip') => ({
    ...base,
    ownership,
    action,
    after: heading.raw,
  })

  if (heading.ambiguousLabel) return keep('unresolved', 'preserve')

  // An emphasis span containing ONLY the number must not be emptied or acquire
  // internal trailing whitespace. Leave its boundary to an explicit format edit.
  if (heading.isolatedLabel && (options.removeManagedOnly || !writeLabel || input.extra.length ||
      !detected || !canRewrite || input.validation.status === 'VALID')) {
    return keep(invalidSource ? 'unresolved' : 'user-preserved', 'preserve')
  }

  // Explicit removal command — only plugin-managed prefixes.
  if (options.removeManagedOnly) {
    if (managed && canRewrite) {
      return { ...base, ownership: 'none', action: 'remove', after: withoutNumber }
    }
    return keep(previous?.ownership ?? (detected ? 'user-preserved' : 'none'), 'preserve')
  }

  // Feature disabled: never delete persisted numbers.
  if (!input.featureEnabled) {
    return keep(previous?.ownership ?? (detected ? 'user-preserved' : 'none'))
  }

  // Render layer / detect-only / export without a number: no source edit.
  // A WRONG source number is never recorded as "user-preserved/valid" — it is
  // `unresolved`, so the diagnostics panel keeps reporting the real mismatch.
  if (options.mode === 'render' || options.policy === 'detect-only') {
    return keep(invalidSource ? 'unresolved' : resolvePassiveOwnership(detected, previous))
  }

  if (input.gap || (!label && (options.continuity || options.reconcileAll))) {
    // Being valid in the previous outline permits renumbering, not deletion.
    // Only a verified write or an explicit ownership record permits removal.
    const originalTitle = options.writtenTitles?.get(sourceText)
    const proved = originalTitle != null && sourceText.endsWith(originalTitle)
    if (options.mode === 'source' && input.uniqueText && !heading.isolatedLabel &&
        (proved || (isManagedPrefix(detected, previous) && !input.extra.length && input.title.trim()))) {
      return { ...base, ownership: 'none', action: 'remove',
        after: proved ? heading.raw.slice(0, -sourceText.length) + originalTitle : withoutNumber }
    }
    return keep(resolvePassiveOwnership(detected, previous), 'preserve')
  }

  if (options.reconcileAll) {
    // Reflow never opts excluded/invalid levels in, or strips ambiguous numbers.
    if (!label || !input.title.trim() || !canRewrite) return keep(invalidSource ? 'unresolved' : 'none', 'preserve')
    if (detected && !input.extra.length && input.validation.status === 'VALID' &&
        (options.adaptiveDocumentStyle || detected.raw.trimEnd() === writeLabel)) {
      return keep(resolvePassiveOwnership(detected, previous))
    }
    if (withNumber === heading.raw) return keep(resolvePassiveOwnership(detected, previous))
    return { ...base, ownership: detected ? 'adopted' : 'inkchapter',
      action: detected ? 'update' : 'write', after: withNumber }
  }

  if (options.continuity) {
    // Ambiguity and historical errors require a reviewed repair, even when an
    // old ownership record claims the line or a setting used to allow replace.
    if (label === '' || input.extra.length || !heading.text.trim() ||
      options.historicalGaps?.has(sourceText)) {
      return keep('none', 'preserve')
    }
    if (detected && (!continued || input.validation.status === 'VALID')) {
      return keep(invalidSource ? 'unresolved' : 'user-preserved', 'preserve')
    }
    if (detected && continued) {
      if (heading.isolatedLabel) return { ...base, ownership: 'adopted', action: 'update', after: withNumber }
      const title = heading.text.slice(detected.raw.length)
      if (!title || !heading.text.startsWith(detected.raw)) return keep('unresolved', 'preserve')
      return { ...base, ownership: 'adopted', action: 'update', after: heading.marker + writeLabel + sep + title }
    }
  }

  if (label === '') {
    if (options.mode === 'export') return keep(resolvePassiveOwnership(detected, previous), 'preserve')
    if (managed && canRewrite) {
      return { ...base, ownership: 'none', action: 'remove', after: withoutNumber }
    }
    return keep(resolvePassiveOwnership(detected, previous), 'preserve')
  }

  if (detected && options.autoRepairMismatch === false && (!managed || input.extra.length > 0)) {
    return keep(invalidSource || input.extra.length ? 'unresolved' : 'user-preserved', 'preserve')
  }
  if (options.policy === 'preserve' && (!managed || options.autoRepairMismatch !== false)) {
    if (detected) {
      return keep(detected.confidence === 'weak' ? 'unresolved' : 'user-preserved', 'preserve')
    }
    return { ...base, ownership: 'inkchapter', action: 'write', after: withNumber }
  }

  // adopt / replace
  if (detected && detected.confidence === 'weak' && !detected.matchesExpected) {
    return keep('unresolved', 'preserve')
  }
  if (!canRewrite) {
    return keep('unresolved', 'preserve')
  }
  if (withNumber === heading.raw) {
    return { ...base, ownership: managed ? previous!.ownership : detected ? 'adopted' : 'inkchapter', action: 'skip' }
  }
  return {
    ...base,
    ownership: managed ? previous!.ownership : detected ? 'adopted' : 'inkchapter',
    action: detected ? 'update' : 'write',
    after: withNumber,
  }
}

function resolvePassiveOwnership(
  detected: ExistingHeadingNumber | null,
  previous: HeadingNumberOwnershipRecord | undefined,
): HeadingNumberOwnership {
  if (previous && previous.ownership !== 'none') return previous.ownership
  if (!detected) return 'none'
  return detected.confidence === 'weak' ? 'unresolved' : 'user-preserved'
}

/**
 * Resolve the previous ledger record for a heading.
 *
 * Exact identity first. A heading whose LEVEL or parent changed gets a new
 * identity, so a tolerant fallback matches the SAME title + SAME number text —
 * this is what lets "modify heading level" / "move heading" keep ownership
 * instead of preserving a stale number forever.
 */
export function resolveOwnershipRecord(
  ownership: Record<string, HeadingNumberOwnershipRecord> | undefined,
  identity: string,
  title: string,
  detected: ExistingHeadingNumber | null,
): HeadingNumberOwnershipRecord | undefined {
  if (!ownership) return undefined
  const exact = ownership[identity]
  if (exact) return exact
  if (!detected) return undefined
  const normalizedTitle = normalizeHeadingTitle(title)
  const numberText = canonicalNumberLabel(detected.numberText)
  let match: HeadingNumberOwnershipRecord | undefined
  for (const record of Object.values(ownership)) {
    if (record.ownership !== 'inkchapter' && record.ownership !== 'adopted') continue
    if (canonicalNumberLabel(record.numberText) !== numberText) continue
    if (recordIdentityTitle(record.identity) !== normalizedTitle) continue
    if (match) return undefined
    match = record
  }
  return match
}

/** `level|parent|title#occurrence` → normalized title. */
function recordIdentityTitle(identity: string): string {
  const withoutOccurrence = identity.replace(/#\d+$/, '')
  const parts = withoutOccurrence.split('|')
  return parts.length > 0 ? parts[parts.length - 1] : ''
}

/** A prefix is plugin-managed only when a record says so AND the text matches. */
export function isManagedPrefix(
  detected: ExistingHeadingNumber | null,
  record: HeadingNumberOwnershipRecord | undefined,
): boolean {
  if (!detected || !record) return false
  if (record.ownership !== 'inkchapter' && record.ownership !== 'adopted') return false
  return canonicalNumberLabel(record.numberText) === canonicalNumberLabel(detected.numberText)
}

// ── Internals ────────────────────────────────────────────

function prepareHeadings(headings: readonly SourceHeadingLine[], ownership: HeadingNumberPlanOptions['ownership'], written?: ReadonlySet<string>): PreparedHeading[] {
  const unique = new Set(written)
  const seen = new Set<string>()
  if (unique.size) for (const { raw } of headings) {
    if (seen.has(raw)) unique.delete(raw)
    else seen.add(raw)
  }
  // This first pass runs before counters exist. Only strip a contextual label
  // when both its spelling and the persisted title agree. The normal identity
  // and uniqueness checks below still decide whether it may be changed.
  const ownedTitles = new Set<string>()
  for (const record of Object.values(ownership ?? {})) {
    if (record.ownership === 'inkchapter' || record.ownership === 'adopted') {
      ownedTitles.add(record.numberText + '\0' + recordIdentityTitle(record.identity))
    }
  }
  const stack: Array<{ level: HeadingLevel; identity: string }> = []
  const identityOccurrences = new Map<string, number>()
  const titleOccurrences = new Map<string, number>()

  return headings.map(original => {
    const heading = numberingSource(original)
    const token = alphabeticSourceToken(heading.text)
    const ownedLabel = token && (unique.has(heading.raw) || ownedTitles.has(token.label + '\0' + normalizeHeadingTitle(token.title)))
      ? token.label : undefined
    const title = scanHeadingNumber(heading.text, { ownedLabel }).title
    while (stack.length > 0 && stack[stack.length - 1].level >= heading.level) stack.pop()
    const parentIdentity = stack.length > 0 ? stack[stack.length - 1].identity : 'root'
    const baseKey = `${heading.level}|${parentIdentity}|${normalizeHeadingTitle(title)}`
    const occ = identityOccurrences.get(baseKey) ?? 0
    identityOccurrences.set(baseKey, occ + 1)
    const identity = `${baseKey}#${occ}`
    stack.push({ level: heading.level, identity })

    const occurrenceKey = `${heading.level}|${normalizeHeadingTitle(title)}`
    const titleOcc = titleOccurrences.get(occurrenceKey) ?? 0
    titleOccurrences.set(occurrenceKey, titleOcc + 1)

    return { heading, title, identity, occurrenceKey, occurrence: titleOcc, ownedLabel }
  })
}

function buildOverrideMap(
  prepared: readonly PreparedHeading[],
  entries: readonly SourceOverrideEntry[],
): Map<string, 'numbered' | 'unnumbered'> {
  const map = new Map<string, 'numbered' | 'unnumbered'>()
  if (entries.length === 0) return map
  const index = new Map<string, PreparedHeading>()
  for (const p of prepared) {
    index.set(`${p.heading.level}|${normalizeHeadingTitle(p.title)}#${p.occurrence}`, p)
  }
  for (const entry of entries) {
    const key = `${entry.level}|${normalizeHeadingTitle(entry.title)}#${entry.occurrence}`
    const target = index.get(key)
    if (target) map.set(target.identity, entry.mode)
  }
  return map
}

interface LevelSlot {
  templatePrefix: string
  templateSuffix: string
}

/**
 * Resolve the *effective* level style (strict H1 shifts H2..H6 by one slot) and
 * read the custom prefix/suffix that the active label actually renders.
 */
function resolveLevelSlots(settings: HeadingNumberingSettings): Record<HeadingLevel, LevelSlot> {
  const structure = resolveHeadingStructure(settings)
  const effective: Record<HeadingLevel, HeadingLevelStyle> = structure.includesH1
    ? settings.levels
    : buildStrictEffectiveLevels(settings.levels)
  const showLevelOne = structure.includesH1

  const slots = {} as Record<HeadingLevel, LevelSlot>
  for (const level of [1, 2, 3, 4, 5, 6] as HeadingLevel[]) {
    const style = effective[level]
    let prefix = style?.levelTemplate?.prefix ?? style?.prefix ?? ''
    let suffix = style?.levelTemplate?.suffix ?? style?.suffix ?? ''
    const contextual = style?.contextualFormatVariants?.withLevelOne ?? []
    const own = contextual.find(seg => seg.type === 'level-reference' && seg.level === level)
    if (own && own.type === 'level-reference') {
      prefix = own.appearance.prefix
      suffix = own.appearance.suffix
    }
    if (!showLevelOne && level === 1) {
      prefix = ''
      suffix = ''
    }
    slots[level] = { templatePrefix: prefix, templateSuffix: suffix }
  }
  return slots
}
