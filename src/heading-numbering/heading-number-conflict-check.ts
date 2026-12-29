/**
 * R08 — Heading number conflict detection.
 *
 * Reuses the EXISTING diagnostic semantics (`HEADING_MANUAL_NUMBER_PREFIX`,
 * `HEADING_AUTO_NUMBER_CONFLICT`) and adds only the rules the persistence layer
 * needs. Each issue carries the exact 1-based source line (Lxx) and a fix kind
 * that maps to a real command, so the panel never offers a repair that does not
 * exist.
 *
 * Pure contract: consumes one persistence plan, no DOM, no host state.
 */

import {
  canonicalNumberLabel,
  isRewritableHeadingNumber,
} from './heading-number-source-scanner'
import { describeMismatchReasons } from './heading-number-validation'
import type {
  HeadingNumberPersistencePlan,
  HeadingNumberStorageMode,
  HeadingNumberSyncTiming,
  HeadingNumberWriteState,
  PlannedHeadingNumber,
} from './heading-number-persistence'

export const NUMBERING_CONFLICT_CODES = {
  /** Existing manual prefix while automated numbering is active (legacy rule). */
  manualNumberPrefix: 'HEADING_MANUAL_NUMBER_PREFIX',
  /** Auto number rendered on top of a manual prefix (legacy rule). */
  autoNumberConflict: 'HEADING_AUTO_NUMBER_CONFLICT',
  doubleNumberPrefix: 'HEADING_DOUBLE_NUMBER_PREFIX',
  numberMismatch: 'HEADING_NUMBER_MISMATCH',
  numberMissing: 'HEADING_NUMBER_MISSING',
  numberOrderAnomaly: 'HEADING_NUMBER_ORDER_ANOMALY',
  numberFormatInconsistent: 'HEADING_NUMBER_FORMAT_INCONSISTENT',
  numberOwnershipConflict: 'HEADING_NUMBER_OWNERSHIP_CONFLICT',
} as const

export type NumberingConflictCode =
  typeof NUMBERING_CONFLICT_CODES[keyof typeof NUMBERING_CONFLICT_CODES]

export type NumberingConflictFix =
  | 'adopt'
  | 'remove-duplicate'
  | 'renumber'
  | 'write'
  | 'preserve'
  | 'none'

export type NumberingConflictSeverity = 'error' | 'warning' | 'info'

export interface NumberingConflictIssue {
  code: NumberingConflictCode
  severity: NumberingConflictSeverity
  /** 1-based line in the Markdown source. */
  line: number
  identity: string
  level: number
  message: string
  fix: NumberingConflictFix
  /** Structured validation reasons (`NUMBER_DEPTH_INSUFFICIENT` …). */
  reasons?: readonly string[]
}

export interface NumberingConflictReport {
  issues: NumberingConflictIssue[]
  errorCount: number
  warningCount: number
  hasConflict: boolean
  /** The line number rendered in the panel: always `L<line>`. */
  formatLine(line: number): string
}

export interface NumberingConflictOptions {
  numberingEnabled: boolean
  checkPausedGaps?: boolean
  storageMode: HeadingNumberStorageMode
  policy: string
  /**
   * R239/R243 — the live source-write state. Omitted ⇒ an independent strict
   * source-number rule is asking (legacy: missing = warning). The production
   * runtime always supplies it, so a pending automatic/manual write is NOT
   * reported as a document-format defect.
   */
  writeState?: HeadingNumberWriteState
  /**
   * R239 — effective write trigger, carried for audit/explanation. The pending
   * decision itself is driven by `writeState` (it already splits AUTO/MANUAL).
   */
  syncTiming?: HeadingNumberSyncTiming
}

/**
 * R239 — states in which a source number may legitimately be absent. These are
 * NORMAL intermediate states, never a missing-number warning.
 */
export function isPendingHeadingNumberWriteState(
  state: HeadingNumberWriteState | undefined,
): boolean {
  switch (state) {
    case 'NOT_APPLICABLE':
    case 'RENDER_ONLY':
    case 'PENDING_AUTO':
    case 'PENDING_MANUAL':
    case 'WRITING':
    case 'WRITTEN':
    case 'BLOCKED_NO_WRITE_API':
    case 'CANCELLED':
      return true
    default:
      return false
  }
}

export function checkNumberingConflicts(
  plan: HeadingNumberPersistencePlan,
  options: NumberingConflictOptions,
): NumberingConflictReport {
  const issues: NumberingConflictIssue[] = []
  const add = (
    code: NumberingConflictCode,
    severity: NumberingConflictSeverity,
    heading: PlannedHeadingNumber,
    message: string,
    fix: NumberingConflictFix,
    reasons?: readonly string[],
  ) => {
    issues.push({
      code,
      severity,
      line: heading.line,
      identity: heading.identity,
      level: heading.level,
      message,
      fix,
      reasons,
    })
  }

  const seenExpected = new Set<string>()
  const seenDetected = new Set<string>()
  const families = new Map<number, Map<string, { count: number; matches: number }>>()

  for (const heading of plan.headings) {
    const detected = heading.detected
    const label = heading.label
    const writable = isRewritableHeadingNumber(detected)
    const validation = heading.validation
    const invalidSource = validation?.status === 'MISMATCH'

    if (heading.extra.length > 0) {
      add(
        NUMBERING_CONFLICT_CODES.doubleNumberPrefix,
        'error',
        heading,
        `标题出现双重编号：${detected?.numberText ?? ''} ${heading.extra.map(e => e.numberText).join(' ')}`,
        'remove-duplicate',
      )
    }

    // An orphan has no expected number. Independent double-prefix evidence
    // above remains actionable, but it cannot skew the next sibling's sequence.
    if (heading.gap) continue
    if (detected && writable) {
      const family = numberFormatFamily(detected.format)
      let level = families.get(heading.level)
      if (!level) families.set(heading.level, level = new Map())
      const tally = level.get(family) ?? { count: 0, matches: 0 }
      tally.count++
      if (detected.matchesExpected) tally.matches++
      level.set(family, tally)
    }

    if (label !== '' && detected && writable && invalidSource) {
      const reasonText = validation && validation.reasons.length > 0
        ? `（${describeMismatchReasons(validation.reasons)}）`
        : ''
      add(
        NUMBERING_CONFLICT_CODES.numberMismatch,
        options.storageMode === 'source' ? 'error' : 'warning',
        heading,
        `源码编号“${detected.numberText}”与理论编号“${label}”不一致${reasonText}`,
        'renumber',
        validation?.reasons,
      )
    }

    // R132/R134 — adaptive ADOPTS a confirmed source number: that is the product
    // contract, not a conflict. Only legacy policies (adopt/replace/preserve/
    // detect-only) may report "auto number rendered on top of a manual prefix".
    if (options.numberingEnabled && label !== '' && detected
      && options.storageMode === 'render' && options.policy !== 'adaptive') {
      add(
        NUMBERING_CONFLICT_CODES.autoNumberConflict,
        'error',
        heading,
        `自动编号“${label}”已生效，源码中仍有手工编号“${detected.numberText}”`,
        'adopt',
      )
    }

    if ((options.numberingEnabled || options.checkPausedGaps) && label !== '' && options.storageMode === 'source' && !detected) {
      // R239/R243 — a missing source number is only a DEFECT when the source
      // write actually failed (or when an independent strict source-number
      // rule—`writeState` omitted—explicitly demands it). A pending automatic
      // or manual write is a normal intermediate state and must stay silent.
      if (options.writeState === 'FAILED') {
        // A FAILED write is a real, actionable state (never a green pass), but
        // it is a persistence-operation failure, not a document-format error —
        // the message names it explicitly so it can never be mistaken for a
        // pending state or silently masked by the green status.
        add(
          NUMBERING_CONFLICT_CODES.numberMissing,
          'warning',
          heading,
          `编号保存失败：源码缺少编号“${label}”`,
          'write',
        )
      } else if (
        options.checkPausedGaps || options.writeState === undefined
        || !isPendingHeadingNumberWriteState(options.writeState)
      ) {
        add(
          NUMBERING_CONFLICT_CODES.numberMissing,
          'warning',
          heading,
          options.checkPausedGaps ? `标题缺少编号“${label}”，可刷新标题编号` : `源码持久化已开启，但该标题缺少编号“${label}”`,
          'write',
        )
      }
    }

    if (detected && writable) {
      // R226 — local counters (`第一节`) are scoped by their parent; the same
      // value in a different chapter is NOT a duplicate/order anomaly.
      const detectedKey = `${heading.level}|${heading.scopeKey ?? ''}|${canonicalNumberLabel(detected.numberText)}`
      const expectedKey = `${heading.level}|${heading.scopeKey ?? ''}|${canonicalNumberLabel(label)}`
      if (seenDetected.has(detectedKey) || (label !== '' && seenExpected.has(expectedKey) && !detected.matchesExpected)) {
        add(
          NUMBERING_CONFLICT_CODES.numberOrderAnomaly,
          'error',
          heading,
          `编号“${detected.numberText}”在文档中重复或顺序异常`,
          'renumber',
        )
      }
      seenDetected.add(detectedKey)
    }
    if (label !== '') seenExpected.add(`${heading.level}|${heading.scopeKey ?? ''}|${canonicalNumberLabel(label)}`)

    const record = plan.ownership[heading.identity]
    // A plan that WILL write this number while a write is AUTHORISED and still
    // pending is a normal persistence state, never an ownership anomaly. When
    // the caller supplies no write state (legacy independent rule) or the write
    // FAILED, the record/source disagreement stays a real conflict.
    const pendingWrite = (heading.action === 'write' || heading.action === 'update')
      && options.writeState !== undefined
      && isPendingHeadingNumberWriteState(options.writeState)
    if (record?.ownership === 'inkchapter' && label !== '' && !detected && !pendingWrite) {
      add(
        NUMBERING_CONFLICT_CODES.numberOwnershipConflict,
        'warning',
        heading,
        '编号归属记录显示墨章已写入，但源码中不存在对应编号',
        'write',
      )
    }
    if (record?.ownership === 'user-preserved' && !detected && label !== '') {
      add(
        NUMBERING_CONFLICT_CODES.numberOwnershipConflict,
        'warning',
        heading,
        '编号归属记录显示用户保留，但源码中不存在对应编号',
        'renumber',
      )
    }
  }

  // A template can intentionally use a different family at every level.
  // Resolve ties by the actual configured labels, not the first typo in the file.
  if (options.policy !== 'adaptive') {
    const dominant = new Map<number, string>()
    for (const [level, counts] of families) {
      if (counts.size > 1) dominant.set(level, [...counts].sort(([, a], [, b]) =>
        b.matches - a.matches || b.count - a.count)[0][0])
    }
    for (const heading of plan.headings) {
      if (heading.gap) continue
      const dominantFormat = dominant.get(heading.level)
      if (!dominantFormat) continue
      const detected = heading.detected
      if (!detected || !isRewritableHeadingNumber(detected)) continue
      if (numberFormatFamily(detected.format) === dominantFormat) continue
      add(
        NUMBERING_CONFLICT_CODES.numberFormatInconsistent,
        'warning',
        heading,
        `编号格式“${numberFormatFamilyLabel(detected.format)}”与同级标题主流格式“${numberFormatFamilyLabel(dominantFormat)}”不一致`,
        'renumber',
      )
    }
  }

  issues.sort((a, b) => a.line - b.line)
  const errorCount = issues.filter(i => i.severity === 'error').length
  const warningCount = issues.filter(i => i.severity === 'warning').length

  return {
    issues,
    errorCount,
    warningCount,
    hasConflict: issues.length > 0,
    formatLine: (line: number) => `L${line}`,
  }
}

/** Human-readable one-line summary for a Notice. */
export function formatNumberingConflictSummary(report: NumberingConflictReport): string {
  if (!report.hasConflict) return '未发现编号冲突'
  const head = report.issues.slice(0, 3)
    .map(i => `L${i.line} ${i.code}`)
    .join('；')
  return `发现 ${report.errorCount} 个错误、${report.warningCount} 个警告：${head}`
}

/**
 * R09 — formats that belong to the SAME visual family never conflict with each
 * other. `1` and `1.1` are both decimal numbers; comparing the raw token type
 * would flag every hierarchical document as "inconsistent".
 */
export function numberFormatFamily(format: string): string {
  switch (format) {
    case 'arabic':
    case 'fullwidth-arabic':
    case 'decimal-multilevel':
      return 'numeric'
    case 'chinese-chapter':
    case 'chinese-outline':
    case 'chinese-parenthesized':
      return 'chinese'
    default:
      return format
  }
}

function numberFormatFamilyLabel(family: string): string {
  switch (family) {
    case 'numeric': return '阿拉伯数字'
    case 'chinese': return '中文数字'
    case 'roman': return '罗马数字'
    case 'alpha': return '字母'
    case 'appendix': return '附录'
    case 'circled': return '带圈数字'
    case 'custom': return '自定义'
    default: return family
  }
}
