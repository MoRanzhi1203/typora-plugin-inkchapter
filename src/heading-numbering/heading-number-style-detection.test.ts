import { describe, it, expect } from 'vitest'
import {
  detectDocumentNumberStyle,
  extractNumberParts,
  formatLabelWithDocumentStyle,
  fromChinese,
  fromRoman,
  toAlpha,
  toChinese,
  toRoman,
} from './heading-number-style-detection'

describe('Adaptive — document number style detection', () => {
  it('detects a numeric `1.` style and completes a missing number', () => {
    const profile = detectDocumentNumberStyle([
      { level: 2, text: '1. 目录结构' },
      { level: 2, text: '2. 环境依赖' },
      { level: 2, text: '数据' },
    ])
    const template = profile.byLevel[2]
    expect(template).toBeTruthy()
    expect(formatLabelWithDocumentStyle('3', template!)).toBe('3.')
  })

  it('keeps the source spacing (`1.` without a space stays compact)', () => {
    const profile = detectDocumentNumberStyle([
      { level: 2, text: '1.目录结构' },
      { level: 2, text: '2.环境依赖' },
    ])
    expect(profile.byLevel[2]?.gap).toBe('none')
    expect(formatLabelWithDocumentStyle('3', profile.byLevel[2]!)).toBe('3.')
  })

  it('detects a Chinese outline style', () => {
    const profile = detectDocumentNumberStyle([
      { level: 2, text: '一、目录结构' },
      { level: 2, text: '二、环境依赖' },
    ])
    expect(formatLabelWithDocumentStyle('3', profile.byLevel[2]!)).toBe('三、')
  })

  it('detects parenthesised and chapter styles', () => {
    const parenthesised = detectDocumentNumberStyle([
      { level: 3, text: '（一）研究背景' },
      { level: 3, text: '（二）研究意义' },
    ])
    expect(formatLabelWithDocumentStyle('3', parenthesised.byLevel[3]!)).toBe('（三）')

    const chapter = detectDocumentNumberStyle([
      { level: 1, text: '第一章 绪论' },
      { level: 1, text: '第二章 方法' },
    ])
    expect(formatLabelWithDocumentStyle('3', chapter.byLevel[1]!)).toBe('第三章')
  })

  it('detects hierarchical decimal and roman styles', () => {
    const decimal = detectDocumentNumberStyle([
      { level: 3, text: '1.1 背景' },
      { level: 3, text: '1.2 方法' },
    ])
    expect(formatLabelWithDocumentStyle('2.3', decimal.byLevel[3]!)).toBe('2.3')

    const roman = detectDocumentNumberStyle([
      { level: 2, text: 'I. 背景' },
      { level: 2, text: 'II. 方法' },
    ])
    expect(formatLabelWithDocumentStyle('4', roman.byLevel[2]!)).toBe('IV.')
  })

  it('adopts a SINGLE confirmed sample when nothing contradicts it', () => {
    const single = detectDocumentNumberStyle([{ level: 2, text: '1. 背景' }])
    expect(formatLabelWithDocumentStyle('2', single.byLevel[2]!)).toBe('2.')

    // The reported defect: one lone `第二章` must drive `第一章` for the
    // missing heading instead of the plugin/decimal default.
    const chapter = detectDocumentNumberStyle([
      { level: 2, text: '系统设计' },
      { level: 2, text: '第二章 实验结果' },
    ])
    expect(formatLabelWithDocumentStyle('1', chapter.byLevel[2]!)).toBe('第一章')

    const mixed = detectDocumentNumberStyle([
      { level: 2, text: '1. 背景' },
      { level: 2, text: '一、方法' },
    ])
    expect(mixed.byLevel[2]).toBeUndefined()
  })

  it('ignores semantic numbers and weak prefixes', () => {
    const profile = detectDocumentNumberStyle([
      { level: 2, text: '2026 年研究报告' },
      { level: 2, text: '3D 建模技术' },
    ])
    expect(profile.byLevel[2]).toBeUndefined()
  })

  it('converts numbers in every token style', () => {
    expect(toChinese(1)).toBe('一')
    expect(toChinese(10)).toBe('十')
    expect(toChinese(21)).toBe('二十一')
    expect(fromChinese('二十一')).toBe(21)
    expect(toRoman(4)).toBe('IV')
    expect(fromRoman('IV')).toBe(4)
    expect(toAlpha(3)).toBe('C')
    expect(extractNumberParts('1.2.3')).toEqual([1, 2, 3])
    expect(extractNumberParts('第三章')).toEqual([3])
  })
})
