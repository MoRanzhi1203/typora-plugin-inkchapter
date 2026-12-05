import { describe, it, expect } from 'vitest'
import { defaultObjectNumberingSettings } from './object-numbering-settings'
import {
  adaptObjectNumberingConfigsFromSource,
  classifyObjectNumberText,
  collectObjectNumberingEvidence,
  inferObjectNumberingPreset,
  type ObjectNumberingFormatExplicit,
} from './object-numbering-format-adaptation'
import type { ObjectNumberingConfigs } from './object-number-persistence'

function baseConfigs(): ObjectNumberingConfigs {
  const types = defaultObjectNumberingSettings().types
  return {
    figure: { ...types.figure },
    table: { ...types.table },
    code: { ...types.code },
    formula: { ...types.formula },
  }
}

function noExplicit(): ObjectNumberingFormatExplicit {
  return { figure: false, table: false, code: false, formula: false }
}

const SAMPLE_MARKDOWN = [
  '## 系统设计',
  '',
  '![系统架构图](assets/architecture.png)',
  '',
  '图 9-9 系统架构图',
  '',
  '表 1-1 模块状态',
  '',
  '| 模块 | 状态 |',
  '|---|---|',
  '| 采集 | 完成 |',
  '',
  '代码 1-1 数据读取程序',
  '',
  '```js',
  'const a = 1',
  '```',
  '',
  '$$',
  'E = mc^2',
  '$$',
  '',
  '（9-9）',
].join('\n')

describe('object numbering format classification', () => {
  it('classifies every supported object number shape', () => {
    expect(classifyObjectNumberText('9-9')).toBe('chapter-dash')
    expect(classifyObjectNumberText('1.2')).toBe('chapter-dot')
    expect(classifyObjectNumberText('1.2-3')).toBe('section-dash')
    expect(classifyObjectNumberText('1.2.3')).toBe('section-dot')
    expect(classifyObjectNumberText('7')).toBe('global')
    expect(classifyObjectNumberText('９－９')).toBe('chapter-dash')
    expect(classifyObjectNumberText('abc')).toBeNull()
  })

  it('treats one reliable sample as enough evidence', () => {
    expect(inferObjectNumberingPreset(['9-9'])).toEqual({ preset: 'chapter-dash', samples: ['9-9'] })
    expect(inferObjectNumberingPreset([])).toBeNull()
  })

  it('refuses contradictory evidence instead of guessing', () => {
    expect(inferObjectNumberingPreset(['1-1', '2.1'])).toBeNull()
  })

  it('derives a majority only when the evidence agrees', () => {
    expect(inferObjectNumberingPreset(['1-1', '2-1', '3.1'])).toEqual({
      preset: 'chapter-dash',
      samples: ['1-1', '2-1', '3.1'],
    })
  })
})

describe('object numbering format adaptation', () => {
  it('reads per-kind evidence from the Markdown source only', () => {
    const evidence = collectObjectNumberingEvidence(SAMPLE_MARKDOWN)
    expect(evidence.figure).toEqual(['9-9'])
    expect(evidence.table).toEqual(['1-1'])
    expect(evidence.code).toEqual(['1-1'])
    expect(evidence.formula).toEqual(['9-9'])
  })

  it('follows the document format when the user has not chosen one', () => {
    const base = baseConfigs()
    const result = adaptObjectNumberingConfigsFromSource(base, SAMPLE_MARKDOWN, noExplicit())
    expect(result.configs.figure.preset).toBe('chapter-dash')
    expect(result.configs.table.preset).toBe('chapter-dash')
    expect(result.configs.code.preset).toBe('chapter-dash')
    expect(result.configs.formula.preset).toBe('chapter-dash')
    // The base config object is never mutated.
    expect(base.figure.preset).toBe('global')
  })

  it('keeps an explicit user format and only adapts the remaining kinds', () => {
    const explicit = noExplicit()
    explicit.figure = true
    const result = adaptObjectNumberingConfigsFromSource(baseConfigs(), SAMPLE_MARKDOWN, explicit)
    expect(result.configs.figure.preset).toBe('global')
    expect(result.configs.table.preset).toBe('chapter-dash')
  })

  it('keeps the configured format when the document has no usable evidence', () => {
    const result = adaptObjectNumberingConfigsFromSource(
      baseConfigs(),
      '## 系统设计\n\n正文\n',
      noExplicit(),
    )
    expect(result.configs.figure.preset).toBe('global')
    expect(result.configs.table.preset).toBe('global')
  })

  it('never derives a format from ambiguous source numbers', () => {
    const markdown = [
      '![a](a.png)',
      '',
      '图 1-1 甲',
      '',
      '![b](b.png)',
      '',
      '图 2.1 乙',
    ].join('\n')
    const result = adaptObjectNumberingConfigsFromSource(baseConfigs(), markdown, noExplicit())
    expect(result.configs.figure.preset).toBe('global')
  })
})
