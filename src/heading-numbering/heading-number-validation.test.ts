import { describe, it, expect } from 'vitest'
import { scanHeadingNumber } from './heading-number-source-scanner'
import {
  parseDecimalParts,
  resolveMismatchFullTitle,
  resolveMismatchShortLabel,
  validateHeadingSourceNumber,
  withDuplicateReason,
} from './heading-number-validation'

function validate(text: string, expectedLabel = '6.1') {
  const scan = scanHeadingNumber(text, { expectedLabel })
  return validateHeadingSourceNumber({ detected: scan.first, extra: scan.extra, expectedLabel })
}

describe('Adaptive — source number validation', () => {
  it('accepts an inferred chapter grammar instead of the plugin label', () => {
    const scan = scanHeadingNumber('第一章 研究背景', { expectedLabel: '1.' })
    const result = validateHeadingSourceNumber({
      detected: scan.first,
      extra: scan.extra,
      expectedLabel: '1.',
      expectedSourceLabel: '第一章',
    })
    expect(result.status).toBe('VALID')
    expect(result.reasons).toEqual([])
  })

  it('reports a real chapter order defect, never a version/format error', () => {
    const scan = scanHeadingNumber('第五章 结论', { expectedLabel: '3.' })
    const result = validateHeadingSourceNumber({
      detected: scan.first,
      extra: scan.extra,
      expectedLabel: '3.',
      expectedSourceLabel: '第三章',
    })
    expect(result.status).toBe('MISMATCH')
    expect(result.reasons).toEqual(['NUMBER_SEQUENCE_MISMATCH'])
  })

  it('keeps a local counter valid regardless of the engine depth', () => {
    const scan = scanHeadingNumber('第一节 数据', { expectedLabel: '2.1' })
    const result = validateHeadingSourceNumber({
      detected: scan.first,
      extra: scan.extra,
      expectedLabel: '2.1',
      expectedSourceLabel: '第一节',
    })
    expect(result.status).toBe('VALID')
  })

  it('NONE when the heading carries no number', () => {
    expect(validate('表格 C').status).toBe('NONE')
  })

  it('VALID when the source number equals the structural number', () => {
    const result = validate('6.1 表格 C')
    expect(result.status).toBe('VALID')
    expect(result.reasons).toEqual([])
  })

  it('reports insufficient depth for `6.` under `6.1`', () => {
    const result = validate('6. 表格 C')
    expect(result.status).toBe('MISMATCH')
    expect(result.reasons).toEqual(['NUMBER_DEPTH_INSUFFICIENT'])
    expect(result.sourceParts).toEqual([6])
    expect(result.expectedParts).toEqual([6, 1])
  })

  it('reports excessive depth for `6.1.1`', () => {
    expect(validate('6.1.1 表格 C').reasons).toEqual(['NUMBER_DEPTH_EXCESSIVE'])
  })

  it('reports a parent mismatch for `5.1` / `8.3`', () => {
    expect(validate('5.1 表格 C').reasons).toEqual(['NUMBER_PARENT_MISMATCH'])
    expect(validate('8.3 表格 C').reasons).toEqual(['NUMBER_PARENT_MISMATCH'])
  })

  it('reports a sequence mismatch for `6.2`', () => {
    expect(validate('6.2 表格 C').reasons).toEqual(['NUMBER_SEQUENCE_MISMATCH'])
  })

  it('classifies a user-edited `4.11` under `4.1` as a repairable sequence error (R52/R53)', () => {
    const result = validate('4.11 3D模型分析', '4.1')
    expect(result.recognition).toBe('RECOGNIZED')
    expect(result.status).toBe('MISMATCH')
    expect(result.reasons).toEqual(['NUMBER_SEQUENCE_MISMATCH'])
  })

  it('classifies the reported `4.11111` as the same sequence error', () => {
    const result = validate('4.11111 3D模型分析', '4.1')
    expect(result.recognition).toBe('RECOGNIZED')
    expect(result.status).toBe('MISMATCH')
    expect(result.reasons).toEqual(['NUMBER_SEQUENCE_MISMATCH'])
  })

  // ── R263 — historical defect samples must stay covered ────────────────
  it('R263 — the historical `4.1111111` sample is the same repairable sequence error', () => {
    const result = validate('4.1111111 3D模型分析', '4.1')
    expect(result.recognition).toBe('RECOGNIZED')
    expect(result.status).toBe('MISMATCH')
    expect(result.reasons).toEqual(['NUMBER_SEQUENCE_MISMATCH'])
  })

  it('R263 — correct sibling samples stay VALID', () => {
    expect(validate('4.1 3D模型分析', '4.1').status).toBe('VALID')
    expect(validate('4.2 Python 3.12 环境', '4.2').status).toBe('VALID')
    expect(validate('4. 2026年研究结果', '4.').status).toBe('VALID')
  })

  it('R263 — an unnumbered `3D模型分析` is NONE, never a mismatch', () => {
    expect(validate('3D模型分析', '4.1').status).toBe('NONE')
  })

  it('keeps a genuinely version-shaped title ambiguous when its depth differs', () => {
    expect(validate('3.14 的数学意义', '2').status).toBe('AMBIGUOUS')
    expect(validate('1.21.4 版本更新', '2').status).toBe('AMBIGUOUS')
  })

  it('reports a format mismatch for `06.01`', () => {
    expect(validate('06.01 表格 C').reasons).toEqual(['NUMBER_FORMAT_MISMATCH'])
  })

  it('reports multiple prefixes for `6.1 6.1`', () => {
    expect(validate('6.1 6.1 表格 C').reasons).toEqual(['MULTIPLE_SOURCE_NUMBER_PREFIXES'])
  })

  it('treats a year word as body text, not an ambiguous source number (R40)', () => {
    const result = validate('2026 年研究报告')
    expect(result.status).toBe('NONE')
    expect(result.reasons).toEqual([])
  })

  it('marks a duplicate sibling number', () => {
    const base = validate('6.1 表格 C')
    expect(withDuplicateReason(base)).toMatchObject({
      status: 'MISMATCH',
      reasons: ['NUMBER_DUPLICATE'],
    })
  })

  it('parses decimal parts and rejects non-decimal labels', () => {
    expect(parseDecimalParts('6.1')).toEqual([6, 1])
    expect(parseDecimalParts('06.01')).toEqual([6, 1])
    expect(parseDecimalParts('第一章')).toEqual([])
  })
})

describe('R88 — structured reason to user-visible names', () => {
  it('names a sequence error instead of the generic "编号不一致"', () => {
    expect(resolveMismatchShortLabel(['NUMBER_SEQUENCE_MISMATCH'])).toBe('顺序错误')
    expect(resolveMismatchFullTitle(['NUMBER_SEQUENCE_MISMATCH'])).toBe('标题编号顺序错误')
  })

  it('uses the highest-priority reason when several are present', () => {
    expect(resolveMismatchShortLabel(['NUMBER_SEQUENCE_MISMATCH', 'NUMBER_DUPLICATE'])).toBe('编号重复')
  })

  it('returns null for unknown/empty reasons so callers keep their fallback', () => {
    expect(resolveMismatchShortLabel([])).toBeNull()
    expect(resolveMismatchFullTitle(['UNKNOWN'])).toBeNull()
  })
})
