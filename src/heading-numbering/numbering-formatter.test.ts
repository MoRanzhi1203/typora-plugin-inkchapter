import { describe, it, expect } from 'vitest'
import { computeHeadingNumbering } from './numbering-engine'
import { formatNumberedHeadings, resolveTopVisibleLevel } from './numbering-formatter'
import { getPresetLevels } from './presets'
import type { HeadingDescriptor, HeadingLevel, HeadingNumberingSettings } from './heading-types'

function settings(mode: 'strict' | 'loose', preset: HeadingNumberingSettings['preset'] = 'decimal-hierarchical'): HeadingNumberingSettings {
  return {
    enabled: true,
    headingStructureMode: mode,
    showLevelOneNumber: mode === 'loose',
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

function labels(mode: 'strict' | 'loose', preset?: HeadingNumberingSettings['preset']): string[] {
  const s = settings(mode, preset)
  return formatNumberedHeadings(computeHeadingNumbering(HEADINGS, s), s)
}

describe('Heading display formatter — top-level terminator', () => {
  it('strict mode renders the first visible level as `1.` and keeps children as `1.1`', () => {
    expect(labels('strict')).toEqual(['', '1.', '1.1', '2.'])
  })

  it('loose mode renders H1 as `1.` and keeps the hierarchy below', () => {
    expect(labels('loose')).toEqual(['1.', '1.1', '1.1.1', '1.2'])
  })

  it('does not touch non-numeric top-level labels', () => {
    expect(labels('loose', 'chinese-chapter')[0]).toBe('第一章')
    expect(labels('loose', 'roman-hierarchical')[0]).toBe('I')
  })

  it('resolves the top visible level from the structure mode', () => {
    expect(resolveTopVisibleLevel(settings('strict'))).toBe(2)
    expect(resolveTopVisibleLevel(settings('loose'))).toBe(1)
  })
})
