/**
 * Adaptive numbering — source number validation (pure).
 *
 * WHY: recognising a leading number is not the same as PROVING it is correct.
 * `## 混合区` + `### 6. 表格 C` has a RECOGNIZED source number (`6.`) whose
 * expected structural number is `6.1`; treating it as "adopted" silently hides
 * the real defect. This module validates a recognised prefix against the
 * computed structural number and returns STRUCTURED reasons, so diagnostics can
 * report the exact defect instead of a generic "conflict".
 *
 * Validation NEVER feeds back into numbering: the expected number is computed
 * from document structure only, and the source number is only an input here.
 *
 * Pure contract: no DOM, no host state.
 */

import {
  canonicalNumberLabel,
  type DetectionConfidence,
  type ExistingHeadingNumber,
} from './heading-number-source-scanner'
import { extractNumberParts } from './heading-number-style-detection'

export type SourceNumberRecognitionStatus = 'NONE' | 'RECOGNIZED' | 'AMBIGUOUS'

export type HeadingNumberValidationStatus = 'NONE' | 'NO_EXPECTED' | 'VALID' | 'MISMATCH' | 'AMBIGUOUS'

export type NumberMismatchReason =
  | 'NUMBER_DEPTH_INSUFFICIENT'
  | 'NUMBER_DEPTH_EXCESSIVE'
  | 'NUMBER_PARENT_MISMATCH'
  | 'NUMBER_SEQUENCE_MISMATCH'
  | 'NUMBER_DUPLICATE'
  | 'NUMBER_FORMAT_MISMATCH'
  | 'MULTIPLE_SOURCE_NUMBER_PREFIXES'
  | 'NUMBER_RECOGNITION_AMBIGUOUS'

export interface HeadingSourceNumberValidation {
  status: HeadingNumberValidationStatus
  recognition: SourceNumberRecognitionStatus
  reasons: NumberMismatchReason[]
  sourceParts: number[]
  expectedParts: number[]
}

export interface ValidateSourceNumberInput {
  detected: ExistingHeadingNumber | null
  /** Additional prefixes after the first one (`6.1 6.1 表格`). */
  extra?: readonly ExistingHeadingNumber[]
  /** The structural label the numbering engine produced (`''` = not numbered). */
  expectedLabel: string
  /**
   * R221–R229 — the SAME structural number rendered in the document's own
   * (inferred or explicit) source grammar, e.g. `第三章` / `第一节`. When the
   * source uses that grammar, a canonical match is VALID even though it differs
   * from the plugin-style expected label.
   */
  expectedSourceLabel?: string | null
}

const EMPTY_RESULT: HeadingSourceNumberValidation = {
  status: 'NONE',
  recognition: 'NONE',
  reasons: [],
  sourceParts: [],
  expectedParts: [],
}

/** Validate ONE recognised source prefix against the structural label. */
export function validateHeadingSourceNumber(
  input: ValidateSourceNumberInput,
): HeadingSourceNumberValidation {
  const detected = input.detected
  const extra = input.extra ?? []
  if (!detected) return EMPTY_RESULT

  const recognition: SourceNumberRecognitionStatus = isAmbiguousConfidence(detected.confidence)
    ? 'AMBIGUOUS'
    : 'RECOGNIZED'
  const expectedLabel = input.expectedLabel ?? ''
  const sourceParts = parseDecimalParts(detected.numberText)
  const expectedParts = parseDecimalParts(expectedLabel)

  if (recognition === 'AMBIGUOUS') {
    return {
      status: 'AMBIGUOUS',
      recognition,
      reasons: ['NUMBER_RECOGNITION_AMBIGUOUS'],
      sourceParts,
      expectedParts,
    }
  }

  if (expectedLabel === '') {
    return { status: 'NO_EXPECTED', recognition, reasons: [], sourceParts, expectedParts }
  }

  const reasons: NumberMismatchReason[] = []
  if (extra.length > 0) reasons.push('MULTIPLE_SOURCE_NUMBER_PREFIXES')

  if (canonicalNumberLabel(detected.numberText) === canonicalNumberLabel(expectedLabel)) {
    return {
      status: reasons.length > 0 ? 'MISMATCH' : 'VALID',
      recognition,
      reasons,
      sourceParts,
      expectedParts,
    }
  }

  // R221–R229 — the source grammar itself is the authoritative format when it
  // was inferred (or explicitly configured) for this level.
  const expectedSourceLabel = input.expectedSourceLabel ?? ''
  if (expectedSourceLabel !== '') {
    if (canonicalNumberLabel(detected.numberText) === canonicalNumberLabel(expectedSourceLabel)) {
      return {
        status: reasons.length > 0 ? 'MISMATCH' : 'VALID',
        recognition,
        reasons,
        sourceParts,
        expectedParts,
      }
    }
    const sourceValue = ordinalValue(detected.numberText)
    const expectedSourceValue = ordinalValue(expectedSourceLabel)
    if (sourceValue != null && expectedSourceValue != null) {
      if (sourceValue === expectedSourceValue) {
        // Same value, different spelling (`第1章` vs `第一章`) — not a defect.
        return {
          status: reasons.length > 0 ? 'MISMATCH' : 'VALID',
          recognition,
          reasons,
          sourceParts,
          expectedParts,
        }
      }
      // A local counter (`第一节`) has no depth to compare: a different value is
      // a SEQUENCE defect, never "depth insufficient/excessive".
      reasons.push('NUMBER_SEQUENCE_MISMATCH')
      return { status: 'MISMATCH', recognition, reasons, sourceParts, expectedParts }
    }
  }

  // Non-decimal schemes (chapter / Chinese / roman / circled) have no numeric
  // depth to compare; a canonical difference is a format mismatch.
  if (sourceParts.length === 0 || expectedParts.length === 0) {
    reasons.push('NUMBER_FORMAT_MISMATCH')
    return { status: 'MISMATCH', recognition, reasons, sourceParts, expectedParts }
  }

  const partsEqual = sourceParts.length === expectedParts.length
    && sourceParts.every((part, index) => part === expectedParts[index])

  if (partsEqual) {
    // Numerically equal parts but a non-canonical text form (`06.01`).
    reasons.push('NUMBER_FORMAT_MISMATCH')
  } else if (sourceParts.length < expectedParts.length) {
    reasons.push('NUMBER_DEPTH_INSUFFICIENT')
  } else if (sourceParts.length > expectedParts.length) {
    reasons.push('NUMBER_DEPTH_EXCESSIVE')
  } else {
    const parentLength = Math.max(0, expectedParts.length - 1)
    const parentDiffers = sourceParts
      .slice(0, parentLength)
      .some((part, index) => part !== expectedParts[index])
    if (parentDiffers) reasons.push('NUMBER_PARENT_MISMATCH')
    else reasons.push('NUMBER_SEQUENCE_MISMATCH')
  }

  return { status: 'MISMATCH', recognition, reasons, sourceParts, expectedParts }
}

/** Mark a sibling duplicate discovered by the caller (context-dependent). */
export function withDuplicateReason(
  validation: HeadingSourceNumberValidation,
): HeadingSourceNumberValidation {
  if (validation.status === 'NONE' || validation.reasons.includes('NUMBER_DUPLICATE')) {
    return validation
  }
  return {
    ...validation,
    status: validation.status === 'VALID' ? 'MISMATCH' : validation.status,
    reasons: [...validation.reasons, 'NUMBER_DUPLICATE'],
  }
}

function isAmbiguousConfidence(confidence: DetectionConfidence): boolean {
  return confidence === 'weak'
}

/** The ordinal value of ONE source token (`第三章` → 3, `（一）` → 1, `IV` → 4). */
export function ordinalValue(value: string): number | null {
  const parts = extractNumberParts(value)
  return parts.length === 1 ? parts[0] : null
}

/**
 * `6.` → [6]; `6.1` → [6, 1]; `06.01` → [6, 1]. Returns `[]` when the value is
 * not a pure decimal path (Chinese / roman / letters).
 */
export function parseDecimalParts(value: string): number[] {
  const canonical = canonicalNumberLabel(value)
  if (canonical === '') return []
  const raw = canonical.replace(/^[.\-]+|[.\-]+$/g, '')
  if (raw === '') return []
  const chunks = raw.split(/[.\-]/)
  const parts: number[] = []
  for (const chunk of chunks) {
    if (!/^[0-9]+$/.test(chunk)) return []
    parts.push(Number.parseInt(chunk, 10))
  }
  return parts
}

export const NUMBER_MISMATCH_REASON_LABELS: Readonly<Record<NumberMismatchReason, string>> = {
  NUMBER_DEPTH_INSUFFICIENT: '编号层级不足',
  NUMBER_DEPTH_EXCESSIVE: '编号层级过多',
  NUMBER_PARENT_MISMATCH: '父级编号错误',
  NUMBER_SEQUENCE_MISMATCH: '编号顺序错误',
  NUMBER_DUPLICATE: '编号重复',
  NUMBER_FORMAT_MISMATCH: '编号格式错误',
  MULTIPLE_SOURCE_NUMBER_PREFIXES: '多重编号前缀',
  NUMBER_RECOGNITION_AMBIGUOUS: '编号识别歧义',
}

export function describeMismatchReasons(reasons: readonly NumberMismatchReason[]): string {
  return reasons.map(reason => NUMBER_MISMATCH_REASON_LABELS[reason] ?? reason).join('、')
}

/**
 * R88 — the ONE structured-reason → user-visible name mapping. The body badge /
 * inline chip use the SHORT form (≤12 chars) and the panel/tooltip use the FULL
 * title, so the same defect can never be called "编号不一致" on one surface and
 * "顺序错误" on another.
 */
export const NUMBER_MISMATCH_SHORT_LABELS: Readonly<Record<NumberMismatchReason, string>> = {
  MULTIPLE_SOURCE_NUMBER_PREFIXES: '重复编号',
  NUMBER_DUPLICATE: '编号重复',
  NUMBER_DEPTH_INSUFFICIENT: '层级不足',
  NUMBER_DEPTH_EXCESSIVE: '层级过多',
  NUMBER_PARENT_MISMATCH: '父级错误',
  NUMBER_SEQUENCE_MISMATCH: '顺序错误',
  NUMBER_FORMAT_MISMATCH: '格式错误',
  NUMBER_RECOGNITION_AMBIGUOUS: '编号歧义',
}

export const NUMBER_MISMATCH_FULL_TITLES: Readonly<Record<NumberMismatchReason, string>> = {
  MULTIPLE_SOURCE_NUMBER_PREFIXES: '标题存在重复编号前缀',
  NUMBER_DUPLICATE: '标题编号重复',
  NUMBER_DEPTH_INSUFFICIENT: '标题编号层级不足',
  NUMBER_DEPTH_EXCESSIVE: '标题编号层级过多',
  NUMBER_PARENT_MISMATCH: '标题父级编号错误',
  NUMBER_SEQUENCE_MISMATCH: '标题编号顺序错误',
  NUMBER_FORMAT_MISMATCH: '标题编号格式错误',
  NUMBER_RECOGNITION_AMBIGUOUS: '标题编号识别存在歧义',
}

/** Structured reasons arrive in priority order from the validator. */
const MISMATCH_LABEL_PRIORITY: readonly NumberMismatchReason[] = [
  'MULTIPLE_SOURCE_NUMBER_PREFIXES',
  'NUMBER_DUPLICATE',
  'NUMBER_DEPTH_INSUFFICIENT',
  'NUMBER_DEPTH_EXCESSIVE',
  'NUMBER_PARENT_MISMATCH',
  'NUMBER_SEQUENCE_MISMATCH',
  'NUMBER_FORMAT_MISMATCH',
  'NUMBER_RECOGNITION_AMBIGUOUS',
]

function firstMismatchReason(reasons: readonly unknown[]): NumberMismatchReason | null {
  const set = new Set(reasons.filter((r): r is string => typeof r === 'string'))
  for (const reason of MISMATCH_LABEL_PRIORITY) {
    if (set.has(reason)) return reason
  }
  return null
}

export function resolveMismatchShortLabel(reasons: readonly unknown[]): string | null {
  const reason = firstMismatchReason(reasons)
  return reason ? NUMBER_MISMATCH_SHORT_LABELS[reason] : null
}

export function resolveMismatchFullTitle(reasons: readonly unknown[]): string | null {
  const reason = firstMismatchReason(reasons)
  return reason ? NUMBER_MISMATCH_FULL_TITLES[reason] : null
}
