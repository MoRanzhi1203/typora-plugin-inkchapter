import { describe, it, expect } from 'vitest'
import type { HeadingNumberingSettings } from './heading-types'
import { getPresetLevels } from './presets'
import { planHeadingNumberPersistence } from './heading-number-persistence'

function headingSettings(): HeadingNumberingSettings {
  return {
    enabled: true,
    headingStructureMode: 'strict',
    showLevelOneNumber: false,
    preset: 'decimal-hierarchical',
    maxDepth: 6,
    levels: getPresetLevels('decimal-hierarchical'),
  }
}

const DOCUMENT = [
  '## 系统设计',
  '',
  '正文。',
  '',
  '## 第二章 实验结果',
  '',
  '更多正文。',
].join('\n')

describe('heading export copies follow the document grammar', () => {
  it('writes a missing chapter number as 第一章 in the export copy', () => {
    const plan = planHeadingNumberPersistence(DOCUMENT, headingSettings(), {
      mode: 'export',
      policy: 'adopt',
      adaptiveDocumentStyle: true,
    })
    expect(plan.nextMarkdown).toContain('## 第一章 系统设计')
    // The existing, correct source number is preserved byte-for-byte.
    expect(plan.nextMarkdown).toContain('## 第二章 实验结果')
    expect(plan.nextMarkdown).not.toContain('## 1. 系统设计')
  })

  it('keeps the plugin-style label when adaptive export is off', () => {
    const plan = planHeadingNumberPersistence(DOCUMENT, headingSettings(), {
      mode: 'export',
      policy: 'adopt',
    })
    expect(plan.nextMarkdown).toContain('## 1. 系统设计')
  })
})
