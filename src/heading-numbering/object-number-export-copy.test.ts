import { describe, it, expect } from 'vitest'
import type { HeadingNumberingSettings } from './heading-types'
import { getPresetLevels } from './presets'
import { planHeadingNumberPersistence } from './heading-number-persistence'
import { planObjectNumberPersistence, type ObjectNumberingConfigs } from './object-number-persistence'
import { defaultObjectNumberingSettings } from './object-numbering-settings'
import { adaptObjectNumberingConfigsFromSource } from './object-numbering-format-adaptation'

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

const FIXTURE = [
  '# 编号格式自适应',
  '',
  '## 系统设计',
  '',
  '![系统架构图](assets/architecture.png)',
  '',
  '图 9-9 系统架构图',
  '',
  '![处理流程](assets/flow.png)',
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
  '## 第二章 实验结果',
  '',
  '![实验结果](assets/result.png)',
  '',
  '表 7-7 实验结果',
  '',
  '| 方法 | 准确率 |',
  '|---|---|',
  '| A | 95% |',
  '',
  '```js',
  'const b = 2',
  '```',
].join('\n')

describe('numbered export copy', () => {
  it('writes the document heading grammar and every caption from the same plan', () => {
    const settings = headingSettings()
    const headingPlan = planHeadingNumberPersistence(FIXTURE, settings, {
      mode: 'export',
      policy: 'preserve',
      adaptiveDocumentStyle: true,
    })
    const base = defaultObjectNumberingSettings().types
    const baseConfigs: ObjectNumberingConfigs = {
      figure: { ...base.figure },
      table: { ...base.table },
      code: { ...base.code },
      formula: { ...base.formula },
    }
    const { configs } = adaptObjectNumberingConfigsFromSource(baseConfigs, FIXTURE, {
      figure: false,
      table: false,
      code: false,
      formula: false,
    })
    const objectPlan = planObjectNumberPersistence(headingPlan.nextMarkdown, {
      mode: 'source',
      policy: 'preserve',
      configs,
      headingSettings: settings,
    })
    const out = objectPlan.nextMarkdown

    // Headings: the missing chapter number uses the document's own grammar.
    expect(out).toContain('## 第一章 系统设计')
    expect(out).toContain('## 第二章 实验结果')

    // Object numbering counts ALL objects per kind and follows the document
    // chapter format; already-correct source captions stay byte-identical.
    expect(out).toContain('图 9-9 系统架构图')
    expect(out).toContain('图 1-2 处理流程')
    expect(out).toContain('图 2-1 实验结果')
    expect(out).toContain('表 1-1 模块状态')
    expect(out).toContain('表 7-7 实验结果')
    expect(out).toContain('代码 1-1 数据读取程序')
    expect(out).toContain('代码 2-1')
  })

  it('never repairs a wrong source number inside the export copy', () => {
    const settings = headingSettings()
    const headingPlan = planHeadingNumberPersistence(FIXTURE, settings, {
      mode: 'export',
      policy: 'preserve',
      adaptiveDocumentStyle: true,
    })
    const base = defaultObjectNumberingSettings().types
    const { configs } = adaptObjectNumberingConfigsFromSource({
      figure: { ...base.figure },
      table: { ...base.table },
      code: { ...base.code },
      formula: { ...base.formula },
    }, FIXTURE, { figure: false, table: false, code: false, formula: false })
    const objectPlan = planObjectNumberPersistence(headingPlan.nextMarkdown, {
      mode: 'source',
      policy: 'preserve',
      configs,
      headingSettings: settings,
    })
    expect(objectPlan.nextMarkdown).toContain('图 9-9 系统架构图')
    expect(objectPlan.nextMarkdown).toContain('表 7-7 实验结果')
    expect(objectPlan.nextMarkdown).not.toContain('图 1-1 系统架构图')
    expect(objectPlan.nextMarkdown).not.toContain('表 2-1 实验结果')
  })
})
