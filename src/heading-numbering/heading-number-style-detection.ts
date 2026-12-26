/**
 * Adaptive numbering — document style detection (pure).
 *
 * WHY: in adaptive mode the user may choose 「跟随文档已有样式」. A heading that
 * carries no source number must then be completed with the SAME visual grammar
 * the document already uses (`1.` / `一、` / `（一）` / `第一章` / `IV.` …), not with
 * the plugin preset. This module derives ONE dominant template per heading level
 * from the confirmed source numbers and formats a computed engine label with it.
 *
 * Rules that keep the result stable:
 *   - only CONFIRMED prefixes (the same scanner contract the persistence planner
 *     uses) contribute a sample;
 *   - ONE confirmed sample is enough when it is the ONLY grammar observed at
 *     that level (a lone `第二章` is strong evidence the document uses chapters);
 *     two competing grammars with equal counts fall back to the plugin style;
 *   - formatting never invents characters outside the observed delimiter set.
 *
 * Pure contract: no DOM, no host state.
 */

import {
  alphabeticSourceToken,
  isRewritableHeadingNumber,
  scanHeadingNumber,
  type DetectedHeadingNumberFormat,
  type ExistingHeadingNumber,
} from './heading-number-source-scanner'

export type AdaptiveNumberingStyle = 'plugin' | 'document'

export type AdaptiveNumberTokenStyle = 'arabic' | 'chinese' | 'roman' | 'alpha' | 'circled' | 'financial' | 'roman-lower' | 'roman-unicode' | 'roman-unicode-lower' | 'alpha-lower' | 'fullwidth'

export interface AdaptiveNumberStyleTemplate {
  token: AdaptiveNumberTokenStyle
  /** Literal before the number (`第`, `（`, `(` …). */
  prefix: string
  /** Literal after the number (`章`, `）`, `)` …). */
  suffix: string
  /** Separator between numeric parts (`.`, `-`). */
  separator: string
  /** Delimiter after the whole number (`.`, `、`, …). */
  trailing: string
  /** Number-to-title spacing copied from the source sample. */
  gap: 'space' | 'none'
  /** The detected source format (audit/debug only). */
  sourceFormat: DetectedHeadingNumberFormat
}

export interface DocumentNumberStyleProfile {
  /** Heading level → reliable dominant template. Absent ⇒ fall back to plugin. */
  byLevel: Partial<Record<number, AdaptiveNumberStyleTemplate>>
  /** Heading level → { sampleCount, dominantCount } (audit/debug). */
  samples: Record<number, { total: number; dominant: number }>
}

const EMPTY_PROFILE: DocumentNumberStyleProfile = { byLevel: {}, samples: {} }

const CHINESE_DIGITS = '零一二三四五六七八九'
const CHINESE_UNITS = '十百千'

/**
 * Build the template a single confirmed prefix implies.
 * `null` = the grammar has no safe visual equivalent (appendix/custom).
 */
export function buildNumberStyleTemplate(match: ExistingHeadingNumber): AdaptiveNumberStyleTemplate | null {
  const numberText = match.numberText
  const raw = match.raw
  const gap: 'space' | 'none' = /\s$/.test(raw) ? 'space' : 'none'
  const index = raw.indexOf(numberText)
  const after = index >= 0 ? raw.slice(index + numberText.length) : ''
  const trailing = after.replace(/\s+$/g, '')

  const base = (token: AdaptiveNumberTokenStyle, prefix = '', suffix = '', separator = '.'): AdaptiveNumberStyleTemplate => ({
    token,
    prefix,
    suffix,
    separator,
    trailing,
    gap,
    sourceFormat: match.format,
  })

  const numericStyle = (s: string): AdaptiveNumberTokenStyle => /[壹贰叁肆伍陆柒捌玖拾佰仟]/.test(s)
    ? 'financial' : hasChineseNumeral(s) ? 'chinese' : /[０-９]/.test(s) ? 'fullwidth' : 'arabic'
  switch (match.format) {
    case 'english-heading': {
      const prefix = numberText.match(/^\w+\s+/)?.[0] ?? ''
      const token = numberText.slice(prefix.length)
      return base(/^\d/.test(token) ? 'arabic' : prefix.startsWith('Appendix') ? 'alpha' : /^[IVXLCDM]+$/.test(token) ? 'roman' : 'alpha', prefix, '', token.includes('-') ? '-' : '.')
    }
    case 'chinese-chapter': {
      if (!numberText.startsWith('第') || numberText.length < 3) return null
      const suffix = numberText.endsWith('部分') ? '部分' : numberText.slice(-1)
      return base(numericStyle(numberText), '第', suffix)
    }
    case 'chinese-parenthesized': {
      const first = numberText.charAt(0)
      const last = numberText.charAt(numberText.length - 1)
      if (!/[（(]/.test(first) || !/[）)]/.test(last)) return null
      const inner = numberText.slice(1, -1)
      return base(numericStyle(inner), first, last)
    }
    case 'circled':
      return base('circled')
    case 'roman':
    case 'alpha': {
      // A single-token template cannot represent a mixed hierarchy (A.1.a).
      // A bare engine token also provides no independent style evidence:
      // C in an alphabetic sequence must not switch the level to Roman.
      if (numberText.includes('.') || (/^[A-Z]+$/.test(numberText) && trailing === '')) return null
      const wrapped = numberText.startsWith('(')
      const lower = /[a-z]/.test(numberText)
      const token = match.format === 'alpha' ? (lower ? 'alpha-lower' : 'alpha')
        : /[Ⅰ-Ⅻ]/.test(numberText) ? 'roman-unicode' : /[ⅰ-ⅻ]/.test(numberText) ? 'roman-unicode-lower'
        : lower ? 'roman-lower' : 'roman'
      return base(token, wrapped ? '(' : '', wrapped ? ')' : '')
    }
    case 'chinese-outline':
      // The scanner's character class also accepts ASCII digits (`1、`), so the
      // token has to follow the ACTUAL characters, not the format label.
      return base(numericStyle(numberText))
    case 'appendix':
      return null
    case 'arabic':
    case 'fullwidth-arabic':
    case 'decimal-multilevel':
      return base(numericStyle(numberText), '', '', numberText.includes('-') ? '-' : numberText.includes('．') ? '．' : '.')
    case 'custom':
      return null
    default:
      return null
  }
}

function templateKey(template: AdaptiveNumberStyleTemplate): string {
  return [template.token, template.prefix, template.suffix, template.separator, template.trailing, template.gap].join('\u0000')
}

export function appendixMarker(text: string) {
  return /^(附录\s*|Appendix\s+)([A-Z]+)(?=[：:\s]|$)/.exec(text.trim())
}

export function appendixExpectations(headings: readonly { level: number; text: string }[]): Map<number, string> {
  const expected = new Map<number, string>()
  let section: { level: number; ordinal: number; children: number[] } | undefined
  headings.forEach(({ level, text }, i) => {
    const marker = appendixMarker(text)
    if (marker) {
      const ordinal = section?.level === level ? section.ordinal + 1 : 1
      section = { level, ordinal, children: [] }
      expected.set(i, marker[1] + toAlpha(ordinal))
      return
    }
    if (!section || level <= section.level) { section = undefined; return }
    const depth = level - section.level
    if (depth > section.children.length + 1) return
    section.children.length = depth
    section.children[depth - 1] = (section.children[depth - 1] ?? 0) + 1
    const child = /^[A-Z]+([.-])\d+(?:[.-]\d+)*(?=[：:\s]|$)/.exec(text.trim())
    if (child) expected.set(i, [toAlpha(section.ordinal), ...section.children].join(child[1]))
  })
  return expected
}

/**
 * Detect the dominant existing number style per heading level.
 *
 * A level is reported when its observed grammars do not TIE: a single confirmed
 * sample (e.g. one `第二章`) is reliable evidence when nothing contradicts it,
 * while mixed/stray samples without a strict majority fall back to the plugin
 * style.
 */
export function detectDocumentNumberStyle(
  headings: readonly { level: number; text: string }[],
): DocumentNumberStyleProfile {
  const buckets = new Map<number, Map<string, { template: AdaptiveNumberStyleTemplate; count: number }>>()
  const totals = new Map<number, number>()

  for (const heading of headings) {
    // A.1 is one label, not evidence for appending a dot to every level.
    if (alphabeticSourceToken(heading.text.trimStart())?.label.includes('.')) continue
    const detected = scanHeadingNumber(heading.text).first
    if (!isRewritableHeadingNumber(detected) || !detected) continue
    const template = buildNumberStyleTemplate(detected)
    if (!template) continue
    totals.set(heading.level, (totals.get(heading.level) ?? 0) + 1)
    let bucket = buckets.get(heading.level)
    if (!bucket) {
      bucket = new Map()
      buckets.set(heading.level, bucket)
    }
    const key = templateKey(template)
    const entry = bucket.get(key)
    if (entry) entry.count++
    else bucket.set(key, { template, count: 1 })
  }

  const byLevel: Partial<Record<number, AdaptiveNumberStyleTemplate>> = {}
  const samples: Record<number, { total: number; dominant: number }> = {}

  for (const [level, bucket] of buckets) {
    const ranked = [...bucket.values()].sort((a, b) => b.count - a.count)
    const top = ranked[0]
    const second = ranked[1]
    const total = totals.get(level) ?? 0
    samples[level] = { total, dominant: top?.count ?? 0 }
    if (!top) continue
    // Two competing grammars with equal weight: no reliable document style.
    if (second && second.count >= top.count) continue
    byLevel[level] = top.template
  }

  return { byLevel, samples }
}

export const EMPTY_DOCUMENT_NUMBER_STYLE_PROFILE: DocumentNumberStyleProfile = EMPTY_PROFILE

/** Decode a preset hierarchy from the numbering engine, not from ambiguous
 * spellings (C can mean 3 or 100; AA is one counter, not two). */
export function documentStyleInput(label: string, counters?: readonly number[]): string {
  if (!counters || !/^[A-Z]+(?:\.(?:[a-zA-Z]+|[0-9]+))*$/.test(label)) return label
  const depth = label.split('.').length
  return counters.length >= depth ? counters.slice(-depth).join('.') : label
}

/**
 * Re-format an engine label (`1`, `1.2`, `第一章` …) with a detected template.
 * Returns the original label when no numeric part can be recovered.
 */
export function formatLabelWithDocumentStyle(
  label: string,
  template: AdaptiveNumberStyleTemplate,
): string {
  // The engine already terminates the first-level number with `.`; strip that
  // terminator before re-composing so the document style cannot double it.
  const parts = extractNumberParts(label.replace(/[.．、，,：:。]+$/g, ''))
  if (parts.length === 0) return label
  const converted = template.token === 'circled' && parts.length > 1
    ? parts.map(part => String(part))
    : parts.map(part => convertPart(part, template.token))
  const separator = parts.length > 1 ? (template.separator || '.') : ''
  return `${template.prefix}${converted.join(separator)}${template.suffix}${template.trailing}`
}

/** Extract every numeric token, in order, from an engine label. */
export function extractNumberParts(label: string): number[] {
  const parts: number[] = []
  const regex = /[0-9０-９]+|[一二三四五六七八九十百千零〇两]+|[IVXLCDM]+|[A-Za-z]/g
  const tokens = label.match(regex) ?? []
  for (const token of tokens) {
    const value = parseToken(token)
    if (value != null) parts.push(value)
  }
  return parts
}

function parseToken(token: string): number | null {
  if (/^[0-9０-９]+$/.test(token)) return toArabic(token)
  if (/^[IVXLCDM]+$/.test(token)) {
    const roman = fromRoman(token)
    if (roman != null) return roman
  }
  if (/^[A-Za-z]$/.test(token)) {
    const code = token.toUpperCase().charCodeAt(0)
    return code >= 65 && code <= 90 ? code - 64 : null
  }
  const chinese = fromChinese(token)
  return chinese
}

function toArabic(value: string): number {
  const ascii = value.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFF10 + 0x30))
  return Number.parseInt(ascii, 10)
}

export function convertPart(part: number, token: AdaptiveNumberTokenStyle): string {
  switch (token) {
    case 'arabic': return String(part)
    case 'fullwidth': return String(part).replace(/[0-9]/g, c => String.fromCharCode(c.charCodeAt(0) + 0xfee0))
    case 'financial': return toChinese(part).replace(/^十/, '一十').replace(/[一二三四五六七八九十百千]/g,
      c => '壹贰叁肆伍陆柒捌玖拾佰仟'['一二三四五六七八九十百千'.indexOf(c)])
    case 'alpha-lower': return toAlpha(part).toLowerCase()
    case 'roman-lower': return (toRoman(part) ?? String(part)).toLowerCase()
    case 'roman-unicode':
    case 'roman-unicode-lower': return part >= 1 && part <= 12
      ? String.fromCharCode((token === 'roman-unicode' ? 0x2160 : 0x2170) + part - 1) : toRoman(part) ?? String(part)
    case 'chinese': return toChinese(part)
    case 'roman': return toRoman(part) ?? String(part)
    case 'alpha': return toAlpha(part)
    case 'circled': return toCircled(part) ?? String(part)
    default: return String(part)
  }
}

function hasChineseNumeral(value: string): boolean {
  for (const ch of value) {
    if (CHINESE_DIGITS.includes(ch) || CHINESE_UNITS.includes(ch) || ch === '两' || ch === '〇') return true
  }
  return false
}

export function toChinese(value: number): string {
  if (!Number.isInteger(value) || value < 0) return String(value)
  if (value === 0) return '零'
  if (value < 10) return CHINESE_DIGITS.charAt(value)
  if (value < 20) return value === 10 ? '十' : `十${CHINESE_DIGITS.charAt(value - 10)}`
  if (value < 100) {
    const tens = Math.floor(value / 10)
    const ones = value % 10
    return `${CHINESE_DIGITS.charAt(tens)}十${ones === 0 ? '' : CHINESE_DIGITS.charAt(ones)}`
  }
  if (value < 1000) {
    const hundreds = Math.floor(value / 100)
    const rest = value % 100
    return `${CHINESE_DIGITS.charAt(hundreds)}百${rest === 0 ? '' : toChinese(rest)}`
  }
  return String(value)
}

export function fromChinese(value: string): number | null {
  const normalized = value.replace(/两/g, '二').replace(/〇/g, '零')
  if (normalized === '') return null
  let total = 0
  let section = 0
  let current = 0
  for (const ch of normalized) {
    const digit = CHINESE_DIGITS.indexOf(ch)
    if (digit >= 0) {
      current = digit
      continue
    }
    const unit = CHINESE_UNITS.indexOf(ch)
    if (unit >= 0) {
      const multiplier = unit === 0 ? 10 : unit === 1 ? 100 : 1000
      section += (current === 0 ? 1 : current) * multiplier
      current = 0
      continue
    }
    return null
  }
  total += section + current
  return total > 0 ? total : null
}

const ROMAN_VALUES: ReadonlyArray<[string, number]> = [
  ['M', 1000], ['CM', 900], ['D', 500], ['CD', 400],
  ['C', 100], ['XC', 90], ['L', 50], ['XL', 40],
  ['X', 10], ['IX', 9], ['V', 5], ['IV', 4], ['I', 1],
]

export function toRoman(value: number): string | null {
  if (!Number.isInteger(value) || value < 1 || value > 3999) return null
  let remaining = value
  let out = ''
  for (const [symbol, amount] of ROMAN_VALUES) {
    while (remaining >= amount) {
      out += symbol
      remaining -= amount
    }
  }
  return out
}

export function fromRoman(value: string): number | null {
  const upper = value.toUpperCase()
  if (!/^[IVXLCDM]+$/.test(upper)) return null
  let total = 0
  for (let i = 0; i < upper.length; i++) {
    const current = romanValue(upper.charAt(i))
    const next = i + 1 < upper.length ? romanValue(upper.charAt(i + 1)) : 0
    total += current < next ? -current : current
  }
  return total > 0 ? total : null
}

function romanValue(ch: string): number {
  switch (ch) {
    case 'I': return 1
    case 'V': return 5
    case 'X': return 10
    case 'L': return 50
    case 'C': return 100
    case 'D': return 500
    case 'M': return 1000
    default: return 0
  }
}

export function toAlpha(value: number): string {
  if (!Number.isInteger(value) || value < 1) return String(value)
  let remaining = value
  let out = ''
  while (remaining > 0) {
    const mod = (remaining - 1) % 26
    out = String.fromCharCode(65 + mod) + out
    remaining = Math.floor((remaining - 1) / 26)
  }
  return out
}

const CIRCLED_CHARS = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳㉑㉒㉓㉔㉕㉖㉗㉘㉙㉚㉛㉜㉝㉞㉟㊱㊲㊳㊴㊵㊶㊷㊸㊹㊺㊻㊼㊽㊾㊿'

export function toCircled(value: number): string | null {
  if (!Number.isInteger(value) || value < 1 || value > CIRCLED_CHARS.length) return null
  return CIRCLED_CHARS.charAt(value - 1)
}
