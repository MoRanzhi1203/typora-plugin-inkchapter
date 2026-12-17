import { describe, it, expect } from 'vitest'
import {
  canonicalNumberLabel,
  isRewritableHeadingNumber,
  scanHeadingNumber,
  scanHeadingNumberPrefix,
  stripHeadingNumberPrefixes,
} from './heading-number-source-scanner'

describe('R08 — existing heading number scanner', () => {
  it('recognises a verified decimal prefix', () => {
    const result = scanHeadingNumber('1.2 研究背景', { expectedLabel: '1.2' })
    expect(result.first?.numberText).toBe('1.2')
    expect(result.first?.confidence).toBe('verified')
    expect(result.first?.matchesExpected).toBe(true)
    expect(result.title).toBe('研究背景')
  })

  it('recognises a structural decimal prefix that does not match the expected label', () => {
    const result = scanHeadingNumber('1.1 研究背景', { expectedLabel: '1.2' })
    expect(result.first?.confidence).toBe('structural')
    expect(result.first?.matchesExpected).toBe(false)
    expect(isRewritableHeadingNumber(result.first)).toBe(true)
    expect(result.title).toBe('研究背景')
  })

  it('recognises Chinese chapter / outline / parenthesised forms', () => {
    expect(scanHeadingNumber('第一章 绪论').first?.numberText).toBe('第一章')
    expect(scanHeadingNumber('一、研究背景').first?.format).toBe('chinese-outline')
    expect(scanHeadingNumber('（一）研究背景').first?.format).toBe('chinese-parenthesized')
    expect(scanHeadingNumber('（1）研究背景').first?.format).toBe('chinese-parenthesized')
    expect(scanHeadingNumber('附录A 补充材料').first?.format).toBe('appendix')
  })

  it('recognises roman and alphabetic forms only with a delimiter', () => {
    const roman = scanHeadingNumber('III. 方法', { expectedLabel: 'III' })
    expect(roman.first?.format).toBe('roman')
    expect(roman.first?.confidence).toBe('verified')

    const alpha = scanHeadingNumber('A. 方法', { expectedLabel: 'A' })
    expect(alpha.first?.format).toBe('alpha')
    expect(alpha.first?.confidence).toBe('verified')
  })

  it('does not treat English prose as a roman number', () => {
    const result = scanHeadingNumber('I think this is fine')
    expect(result.first).toBeNull()
  })

  it('does not recognise a year word as a source number (R40: still eligible)', () => {
    const result = scanHeadingNumber('2026 年研究报告', { expectedLabel: '1' })
    // Recognition NONE: a year is heading BODY, not an existing section number.
    // Eligibility is independent — the numbering plan may still number it.
    expect(result.first).toBeNull()
    expect(result.title).toBe('2026 年研究报告')
  })

  it('protects 3D 建模技术 and 第三代人工智能', () => {
    expect(scanHeadingNumber('3D 建模技术').first).toBeNull()
    expect(scanHeadingNumber('第三代人工智能').first).toBeNull()
  })

  it('does not recognise date-like prefixes as source numbers', () => {
    const result = scanHeadingNumber('2026.11.16 报告')
    expect(result.first).toBeNull()
    expect(result.title).toBe('2026.11.16 报告')
  })

  it('does not recognise no-space year prefixes as source numbers', () => {
    const result = scanHeadingNumber('2026年研究报告', { expectedLabel: '1' })
    expect(result.first).toBeNull()
    expect(result.title).toBe('2026年研究报告')
  })

  it('protects decimal / version / bare-number prose when it is not the expected label', () => {
    for (const text of [
      '3.14 的数学意义',
      '1.21.4 版本更新',
      '2.5D图像处理',
      '404 Not Found',
      '100 米短跑',
      '10% 增长率分析',
      '1+1 的数学证明',
    ]) {
      const result = scanHeadingNumber(text, { expectedLabel: '2' })
      expect(result.first == null || result.first.confidence === 'weak').toBe(true)
      expect(result.title).toBe(text)
    }
  })

  it('still recognises a bare number that equals the expected label', () => {
    const result = scanHeadingNumber('2 研究方法', { expectedLabel: '2' })
    expect(result.first?.confidence).toBe('verified')
    expect(result.title).toBe('研究方法')
  })

  it('never strips a heading that is only a number', () => {
    expect(scanHeadingNumber('1.1').first).toBeNull()
  })

  it('detects double numbering and strips every confirmed prefix', () => {
    const result = scanHeadingNumber('1.1 1.1 研究背景', { expectedLabel: '1.1' })
    expect(result.first?.numberText).toBe('1.1')
    expect(result.extra).toHaveLength(1)
    expect(result.title).toBe('研究背景')
  })

  it('supports a custom template prefix/suffix', () => {
    const result = scanHeadingNumber('课题2部分 研究背景', {
      expectedLabel: '课题1部分',
      templatePrefix: '课题',
      templateSuffix: '部分',
    })
    expect(result.first?.format).toBe('custom')
    expect(result.first?.confidence).toBe('structural')
    expect(result.title).toBe('研究背景')
  })

  it('canonicalises fullwidth digits and whitespace', () => {
    expect(canonicalNumberLabel('１．２ ')).toBe('1.2')
    expect(canonicalNumberLabel('第 一 章')).toBe('第一章')
  })

  it('stripHeadingNumberPrefixes leaves clean titles untouched', () => {
    expect(stripHeadingNumberPrefixes('研究背景')).toBe('研究背景')
    expect(scanHeadingNumberPrefix('研究背景')).toBeNull()
  })
})

it.each(['1.5 米安全距离','3.14 的数学意义'])('keeps semantic decimals even at matching hierarchy depth: %s', text => {
  for (const expectedLabel of ['4.1',text.split(' ')[0]]) {
    expect(scanHeadingNumber(text,{expectedLabel}).title).toBe(text)
  }
})

describe('contextual letters', () => {
  it.each(['I think', 'A study'])('preserves %s after the managed label', title => {
    const label = title[0]
    expect(scanHeadingNumber(label + ' ' + title, { expectedLabel: label }).title).toBe(title)
    expect(scanHeadingNumber(title).first).toBeNull()
  })
})
