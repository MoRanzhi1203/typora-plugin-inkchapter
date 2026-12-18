import { describe, it, expect } from 'vitest'
import { computeHeadingNumbering } from './numbering-engine'
import { formatNumberedHeadings, resolveTopVisibleLevel } from './numbering-formatter'
import { getPresetLevels } from './presets'
import type { HeadingDescriptor, HeadingLevel, HeadingNumberingSettings } from './heading-types'

function settings(mode: 'h2' | 'h1', preset: HeadingNumberingSettings['preset'] = 'decimal-hierarchical'): HeadingNumberingSettings {
  return {
    enabled: true,
    numberingStart: mode,
    preset,
    maxDepth: 6,
    levels: getPresetLevels(preset),
  }
}

const HEADINGS: HeadingDescriptor[] = [
  { key: 'h1', level: 1 as HeadingLevel, text: '文档' },
  { key: 'h2', level: 2 as HeadingLevel, text: '研究背景' },
  { key: 'h3', level: 3 as HeadingLevel, text: '问题提出' },
  { key: 'h4', level: 2 as HeadingLevel, text: '研究方法' },
]

function labels(mode: 'h2' | 'h1', preset?: HeadingNumberingSettings['preset']): string[] {
  const s = settings(mode, preset)
  return formatNumberedHeadings(computeHeadingNumbering(HEADINGS, s), s)
}

describe('Heading display formatter — top-level terminator', () => {
  it('strict mode renders the first visible level as `1.` and keeps children as `1.1`', () => {
    expect(labels('h2')).toEqual(['', '1.', '1.1', '2.'])
  })

  it('loose mode renders H1 as `1.` and keeps the hierarchy below', () => {
    expect(labels('h1')).toEqual(['1.', '1.1', '1.1.1', '1.2'])
  })

  it('does not touch non-numeric top-level labels', () => {
    expect(labels('h1', 'chinese-chapter')[0]).toBe('第一章')
    expect(labels('h1', 'roman-hierarchical')[0]).toBe('I')
  })

  it('resolves the top visible level from the structure mode', () => {
    expect(resolveTopVisibleLevel(settings('h2'))).toBe(2)
    expect(resolveTopVisibleLevel(settings('h1'))).toBe(1)
  })
})
