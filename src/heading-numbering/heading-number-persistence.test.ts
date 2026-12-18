import { describe, it, expect } from 'vitest'
import type { HeadingNumberingSettings } from './heading-types'
import { getPresetLevels } from './presets'
import {
  parseMarkdownHeadings,
  planHeadingNumberPersistence,
  type HeadingNumberPlanOptions,
} from './heading-number-persistence'

function settings(
  mode: 'h2' | 'h1' = 'h2',
  overrides: Partial<HeadingNumberingSettings> = {},
): HeadingNumberingSettings {
  return {
    enabled: true,
    numberingStart: mode,
    preset: 'decimal-hierarchical',
    maxDepth: 6,
    levels: getPresetLevels('decimal-hierarchical'),
    ...overrides,
  }
}

const SOURCE: HeadingNumberPlanOptions = { mode: 'source', policy: 'adopt' }

function plan(markdown: string, opts: Partial<HeadingNumberPlanOptions> = {}, s = settings()) {
  return planHeadingNumberPersistence(markdown, s, { ...SOURCE, ...opts, now: 1 })
}

describe('R08 — heading number persistence planner', () => {
  it.each(['**', '__', '***'])('maintains a leading number inside %s and retains inline syntax', mark => {
    const source = '# Report\n## ' + mark + '1. Alpha' + mark + '\n## ' + mark + '1. Beta' + mark + ' [link](a__b)'
    const next = source.replace('1. Beta', '2. Beta')
    expect(plan(source).nextMarkdown).toBe(next)
    expect(plan(next).patches).toEqual([])
    expect(plan('# Title\n## ' + mark + 'Alpha' + mark).nextMarkdown).toBe('# Title\n## 1. ' + mark + 'Alpha' + mark)
  })
  it.each(['**', '__', '***'])('keeps a separately wrapped multi-level number inside %s', mark => {
    const source = '# Report\n## **1.** Intro\n### ' + mark + '1.1' + mark + '   *Details*'
    const first = plan(source)
    expect(first.patches).toEqual([])
    expect(first.headings[2].detected?.raw).toBe('1.1')
    expect(first.headings[2].validation.status).toBe('VALID')
    expect(plan(source.replace('Intro', 'Intro\n### Insert')).nextMarkdown)
      .toBe(source.replace('Intro', 'Intro\n### 1.1 Insert').replace(mark + '1.1', mark + '1.2'))
  })
  it.each(['_1. Alpha_', '*1. Alpha*', '_1._ Alpha', '*1.* Alpha'])('preserves the remaining emphasis after redundant bold repair: %s', title => {
    const doc = '# Report\n## ' + title
    const result = plan(doc, { continuity: new Set() })
    expect(result.nextMarkdown).toBe(doc)
    expect(result.headings[1].validation.status).toBe('VALID')
    expect(plan(doc.replace('## ', '## 1. Intro\n## ')).nextMarkdown).toBe('# Report\n## 1. Intro\n## ' + title.replace('1.', '2.'))
  })
  it.each(['**_1. Alpha_**', '_**1. Alpha**_', '__**1. Alpha**__', '**_1._** Alpha', '***1.*** Alpha'])('does not duplicate nested label: %s', title => {
    const doc = '# Report\r\n## ' + title + '\r\n'
    expect(plan(doc).patches).toEqual([])
    const moved = doc.replace('## ', '## 1. Before\r\n## ')
    expect(plan(moved).nextMarkdown).toBe(moved.replace('1. Alpha', '2. Alpha').replace('1._', '2._').replace('1.***', '2.***'))
  })
  it.each(['**1. unfinished', '__1. unfinished', '**1\\. literal**', '**1&#46; encoded**', '**1.**NoSpace'])('does not prepend a second number to ambiguous source: %s', title => {
    const doc = '# Report\n## ' + title
    expect(plan(doc, { policy: 'replace' }).nextMarkdown).toBe(doc)
  })
  it('moves only proven numbers during save and leaves matching user numbers unowned', () => {
    const save = { policy: 'adaptive' as const, autoRepairMismatch: false }
    const first = plan('# Report\n## 1. Intro\n## Body\n### Method\n## 9. User', save)
    expect(first.headings[1].ownership).toBe('user-preserved')
    const next = plan(first.nextMarkdown.replace('## 2.', '## Insert\n## 2.'), { ...save, ownership: first.ownership })
    expect(next.nextMarkdown).toBe('# Report\n## 1. Intro\n## 2. Insert\n## 3. Body\n### 3.1 Method\n## 9. User')
    expect(plan(next.nextMarkdown, { ...save, ownership: next.ownership }).patches).toEqual([])
  })
  it.each(['附录', 'Appendix'])('validates %s sequences inside their own subtree only', prefix => {
    const md = ['# Book', '## 1. Body', `## ${prefix} A: Examples`, '### A.1 Sample',
      `## ${prefix} B: Tables`, '### B-1 Table', '## Results', '### A.1 Ordinary title'].join('\r\n')
    const options = { mode: 'render' as const, policy: 'adaptive' as const, adaptiveDocumentStyle: true }
    const adaptive = plan(md, options)
    expect(adaptive.headings.slice(2, 6).map(item => item.validation?.status)).toEqual(Array(4).fill('VALID'))
    expect(adaptive.headings[7].detected?.format).not.toBe('appendix')
    expect(adaptive.nextMarkdown).toBe(md)
    expect(plan(md.replace('B-1', 'B-3'), options).headings[5].validation?.status).toBe('MISMATCH')
    expect(plan(md, { ...options, adaptiveDocumentStyle: false }).headings[2].validation?.status).toBe('MISMATCH')
  })
  it('writes numbers for an unnumbered strict document', () => {
    const result = plan(['# 文档', '', '## 研究背景', '', '### 问题提出'].join('\n'))
    expect(result.nextMarkdown).toBe([
      '# 文档',
      '',
      '## 1. 研究背景',
      '',
      '### 1.1 问题提出',
    ].join('\n'))
    expect(result.stats.written).toBe(2)
    expect(result.changed).toBe(true)
  })

  it('is idempotent: a second sync produces zero patches', () => {
    const first = plan(['# 文档', '## 研究背景', '### 问题提出'].join('\n'))
    const second = plan(first.nextMarkdown)
    expect(second.changed).toBe(false)
    expect(second.patches).toHaveLength(0)
    expect(second.nextMarkdown).toBe(first.nextMarkdown)
  })

  it('updates an existing managed number in place (never 1.1 1.1)', () => {
    const markdown = ['# 文档', '## 1.1 研究背景', '### 1.1.1 问题提出'].join('\n')
    const result = plan(markdown)
    expect(result.nextMarkdown).toBe(['# 文档', '## 1. 研究背景', '### 1.1 问题提出'].join('\n'))
    expect(result.nextMarkdown).not.toContain('1.1 1.1')
    const again = plan(result.nextMarkdown)
    expect(again.changed).toBe(false)
  })

  it('repairs double numbering in one transaction', () => {
    const result = plan(['# 文档', '## 1 1.1 研究背景'].join('\n'))
    expect(result.nextMarkdown).toBe(['# 文档', '## 1. 研究背景'].join('\n'))
    expect(plan(result.nextMarkdown).changed).toBe(false)
  })

  it('classifies a user-edited 4.11 as a sequence mismatch and repairs only the prefix', () => {
    const markdown = [
      '# 文档',
      '',
      '## 1. 章节一',
      '',
      '## 2. 章节二',
      '',
      '## 3. 章节三',
      '',
      '## 4. 2026年研究结果',
      '',
      '### 4.11 3D模型分析',
      '',
      '### 4.2 Python 3.12 环境',
    ].join('\n')

    // Render mode: the source defect is reported, never silently adopted.
    const render = plan(markdown, { mode: 'render', policy: 'adaptive' })
    const target = render.headings.find(h => h.title === '3D模型分析')!
    expect(target.detected?.numberText).toBe('4.11')
    expect(target.validation.status).toBe('MISMATCH')
    expect(target.validation.reasons).toEqual(['NUMBER_SEQUENCE_MISMATCH'])
    expect(target.expectedNumber).toBe('4.1')
    expect(render.nextMarkdown).toBe(markdown)

    // Source mode: only the wrong prefix is replaced; the version-like body of
    // the sibling heading (`Python 3.12 环境`) stays untouched.
    const source = plan(markdown, { policy: 'adaptive' })
    expect(source.nextMarkdown).toContain('### 4.1 3D模型分析')
    expect(source.nextMarkdown).toContain('### 4.2 Python 3.12 环境')
    expect(source.nextMarkdown).not.toContain('4.11')
    expect(plan(source.nextMarkdown, { policy: 'adaptive' }).changed).toBe(false)

    // R58 — the AUTOMATIC sync in the default adaptive flow must keep the
    // user's wrong number and let diagnostics drive the repair.
    const auto = plan(markdown, { policy: 'adaptive', autoRepairMismatch: false })
    expect(auto.nextMarkdown).toBe(markdown)
    const autoTarget = auto.headings.find(h => h.title === '3D模型分析')!
    expect(autoTarget.validation.status).toBe('MISMATCH')
    expect(autoTarget.ownership).toBe('unresolved')
    // …while a genuinely missing number is still completed automatically.
    const missing = ['# 文档', '', '## 1. 章节一', '', '## 新章节'].join('\n')
    expect(plan(missing, { policy: 'adaptive', autoRepairMismatch: false }).nextMarkdown)
      .toContain('## 2. 新章节')
  })

  it('numbers a year-prefixed heading while keeping the year in the body (R40)', () => {
    const markdown = ['# 文档', '## 2026 年研究报告'].join('\n')
    const result = plan(markdown)
    expect(result.nextMarkdown).toBe(['# 文档', '## 1. 2026 年研究报告'].join('\n'))
    // Idempotent: the new source number is recognised, the year is body text.
    expect(plan(result.nextMarkdown).changed).toBe(false)
    expect(result.headings[1].title).toBe('2026 年研究报告')
  })

  it('adds a number in front of 3D 建模技术 without deleting it', () => {
    const result = plan(['# 文档', '## 3D 建模技术'].join('\n'))
    expect(result.nextMarkdown).toContain('## 1. 3D 建模技术')
  })

  it('detect-only never edits the source', () => {
    const markdown = ['# 文档', '## 研究背景'].join('\n')
    const result = plan(markdown, { policy: 'detect-only' })
    expect(result.nextMarkdown).toBe(markdown)
    expect(result.changed).toBe(false)
    expect(result.writable).toBe(true)
  })

  it('adaptive adopts a README whose numbers are already correct (no double number)', () => {
    const markdown = [
      '# README.md',
      '',
      '## 1.目录结构',
      '',
      '## 2.环境依赖',
      '',
      '## 3.数据',
    ].join('\n')
    const source = plan(markdown, { policy: 'adaptive' })
    // Source mode is an explicit write permission: the prefix is normalised in
    // place, never appended, so `1.` can never become `1 1.`.
    expect(source.nextMarkdown).toBe([
      '# README.md',
      '',
      '## 1. 目录结构',
      '',
      '## 2. 环境依赖',
      '',
      '## 3. 数据',
    ].join('\n'))
    expect(source.headings.slice(1).map(h => h.label)).toEqual(['1.', '2.', '3.'])
    expect(source.headings.slice(1).map(h => h.detected?.matchesExpected)).toEqual([true, true, true])

    const render = plan(markdown, { mode: 'render', policy: 'adaptive' })
    expect(render.nextMarkdown).toBe(markdown)
    expect(render.changed).toBe(false)
  })

  it('adaptive repairs jump / duplicate / reversed numbers like adopt', () => {
    const jump = plan(['# 文档', '## 1. 目录结构', '## 8. 环境依赖'].join('\n'), { policy: 'adaptive' })
    expect(jump.nextMarkdown).toBe(['# 文档', '## 1. 目录结构', '## 2. 环境依赖'].join('\n'))

    const duplicate = plan(['# 文档', '## 1. 目录结构', '## 1. 环境依赖'].join('\n'), { policy: 'adaptive' })
    expect(duplicate.nextMarkdown).toBe(['# 文档', '## 1. 目录结构', '## 2. 环境依赖'].join('\n'))

    const reversed = plan(['# 文档', '## 3. 目录结构', '## 1. 环境依赖'].join('\n'), { policy: 'adaptive' })
    expect(reversed.nextMarkdown).toBe(['# 文档', '## 1. 目录结构', '## 2. 环境依赖'].join('\n'))
  })

  it('validates an insufficient source number against the structural number', () => {
    const markdown = [
      '# 对象题注 Runtime Fixture',
      '',
      '## 说明段落',
      '',
      '## 表格区',
      '',
      '## 图片区',
      '',
      '## 代码区',
      '',
      '## 公式区',
      '',
      '## 混合区',
      '',
      '### 6. 表格 C',
    ].join('\n')

    // Render mode: the wrong source prefix is never recorded as valid, and the
    // structural number stays available (projection suppressed by the dedupe
    // contract — the real defect is reported by diagnostics instead).
    const render = plan(markdown, { mode: 'render', policy: 'adaptive' })
    const target = render.headings.find(h => h.title === '表格 C')!
    expect(target.validation.status).toBe('MISMATCH')
    expect(target.validation.reasons).toEqual(['NUMBER_DEPTH_INSUFFICIENT'])
    expect(target.expectedNumber).toBe('6.1')
    expect(target.effectiveNumber).toBe('6')
    expect(target.ownership).toBe('unresolved')
    expect(target.visibleNumber).toBe('6')
    expect(render.nextMarkdown).toBe(markdown)

    // Source mode: the confirmed wrong prefix is safely replaced by 6.1.
    const source = plan(markdown, { policy: 'adaptive' })
    expect(source.nextMarkdown).toContain('### 6.1 表格 C')
    expect(source.nextMarkdown).toContain('## 6. 混合区')
    expect(source.nextMarkdown).not.toContain('6.1 6.')
  })

  it('render mode never edits the source', () => {
    const markdown = ['# 文档', '## 研究背景'].join('\n')
    const result = plan(markdown, { mode: 'render' })
    expect(result.nextMarkdown).toBe(markdown)
    expect(result.changed).toBe(false)
    expect(result.writable).toBe(false)
  })

  it('preserve keeps existing manual numbers and adds none on top', () => {
    const markdown = ['# 文档', '## 2.5 研究背景', '## 研究方法'].join('\n')
    const result = plan(markdown, { policy: 'preserve' })
    expect(result.nextMarkdown).toBe(['# 文档', '## 2.5 研究背景', '## 2. 研究方法'].join('\n'))
    expect(result.headings[1].ownership).toBe('user-preserved')
  })

  it('disabled numbering never deletes persisted numbers', () => {
    const markdown = ['# 文档', '## 1 研究背景'].join('\n')
    const result = plan(markdown, {}, settings('h2', { enabled: false }))
    expect(result.nextMarkdown).toBe(markdown)
    expect(result.changed).toBe(false)
    expect(result.writable).toBe(false)
  })

  it('removes a plugin-managed number when the heading becomes unnumbered', () => {
    const markdown = ['# 文档', '## 1 研究背景'].join('\n')
    const numbered = plan(markdown)
    const entry = Object.values(numbered.ownership).find(r => r.numberText === '1.')
    expect(entry).toBeTruthy()
    const ownership = entry ? { [entry.identity]: entry } : {}
    const result = plan(markdown, {
      overrideEntries: [{ level: 2, title: '研究背景', occurrence: 0, mode: 'unnumbered' }],
      ownership,
    })
    expect(result.nextMarkdown).toBe(['# 文档', '## 研究背景'].join('\n'))
    expect(result.stats.removed).toBe(1)
  })

  it('renumbers after heading insertion and deletion', () => {
    const markdown = ['# 文档', '## A', '## B', '## C'].join('\n')
    const first = plan(markdown)
    expect(first.nextMarkdown).toBe(['# 文档', '## 1. A', '## 2. B', '## 3. C'].join('\n'))
    const inserted = plan(['# 文档', '## 1 A', '## 新标题', '## 2 B', '## 3 C'].join('\n'))
    expect(inserted.nextMarkdown).toBe(['# 文档', '## 1. A', '## 2. 新标题', '## 3. B', '## 4. C'].join('\n'))
    const deleted = plan(['# 文档', '## 1 A', '## 2 新标题', '## 4 C'].join('\n'))
    expect(deleted.nextMarkdown).toBe(['# 文档', '## 1. A', '## 2. 新标题', '## 3. C'].join('\n'))
  })

  it('loose mode numbers H1 as well', () => {
    const result = plan(['# 第一章', '## 小节'].join('\n'), {}, settings('h1'))
    expect(result.nextMarkdown).toBe(['# 1. 第一章', '## 1.1 小节'].join('\n'))
  })

  it('ignores headings inside fenced code blocks and front matter', () => {
    const markdown = [
      '---',
      '## 1 front matter',
      '---',
      '# 文档',
      '```md',
      '## 1 代码里的标题',
      '```',
      '## 研究背景',
    ].join('\n')
    const result = plan(markdown)
    expect(result.nextMarkdown).toContain('## 1 代码里的标题')
    expect(result.nextMarkdown).toContain('## 1. 研究背景')
    expect(result.nextMarkdown).toContain('## 1 front matter')
  })

  it('preserves CRLF line endings', () => {
    const markdown = ['# 文档', '## 研究背景'].join('\r\n')
    const result = plan(markdown)
    expect(result.nextMarkdown).toBe(['# 文档', '## 1. 研究背景'].join('\r\n'))
  })

  it('removeManagedOnly strips only recorded prefixes', () => {
    const markdown = ['# 文档', '## 1 研究背景', '## 2.5 手工编号'].join('\n')
    const first = plan(markdown)
    const records = first.ownership
    const managedKey = Object.values(records).find(r => r.numberText === '1.')?.identity
    expect(managedKey).toBeTruthy()
    const ownership = managedKey ? { [managedKey]: records[managedKey] } : {}
    const removed = plan(markdown, { removeManagedOnly: true, ownership })
    expect(removed.nextMarkdown).toContain('## 研究背景')
    expect(removed.nextMarkdown).toContain('## 2.5 手工编号')
  })

  it('exposes stable identities for ownership', () => {
    const result = plan(['# 文档', '## 研究背景', '## 研究背景'].join('\n'))
    const identities = result.headings.map(h => h.identity)
    expect(new Set(identities).size).toBe(identities.length)
  })

  it('export mode produces a numbered copy without removing existing numbers', () => {
    const markdown = ['# 文档', '## 研究背景'].join('\n')
    const result = plan(markdown, { mode: 'export', policy: 'adopt' })
    expect(result.nextMarkdown).toBe(['# 文档', '## 1. 研究背景'].join('\n'))
    expect(result.writable).toBe(false)
  })

  it('parses heading levels and markers', () => {
    const parsed = parseMarkdownHeadings('text\n## 标题\n```\n## 代码\n```\n### 三级')
    expect(parsed.headings.map(h => h.level)).toEqual([2, 3])
    expect(parsed.headings[0].marker).toBe('## ')
  })

  it('parses headings and fenced literals with CR-only and mixed line endings', () => {
    const crOnly = parseMarkdownHeadings('# A\r## B\r~~~\r## literal\r~~~\r### C')
    expect(crOnly.lineCount).toBe(6)
    expect(crOnly.eol).toBe('\r')
    expect(crOnly.headings.map(heading => heading.text)).toEqual(['A', 'B', 'C'])

    const mixed = parseMarkdownHeadings('# A\r\n## B\r~~~\n## literal\r~~~\r\n### C')
    expect(mixed.lineCount).toBe(6)
    expect(mixed.headings.map(heading => heading.text)).toEqual(['A', 'B', 'C'])
  })
})

it.each([['Chapter 1','Chapter 2'],['Part I','Part II'],['Appendix A','Appendix B'],['第壹章','第贰章'],['第一部分','第二部分'],['Ⅰ.','Ⅱ.'],['(i)','(ii)'],['(a)','(b)'],['（１）','（２）']])('persists and reopens %s in its own grammar',(one,two)=>{
  const options = {adaptiveDocumentStyle:true}
  const result = plan('# Doc\n## '+one+' A\n## B',options)
  expect(result.nextMarkdown).toBe('# Doc\n## '+one+' A\n## '+two+' B')
  expect(plan(result.nextMarkdown,options).changed).toBe(false)
})

describe('alphabetic source labels through automatic saves', () => {
  it.each(['appendix-hierarchical','roman-hierarchical','roman-mixed','letter-mixed'] as const)(
    'writes %s once, preserves identity after save, moves and removes only owned prefixes', preset => {
      const config = settings('h2', { preset, levels: getPresetLevels(preset) })
      const save = { policy: 'adaptive' as const, autoRepairMismatch: false }
      const original = '# Book\n## First\n### Detail\n#### Work\n##### Subsection\n###### Notes\n## Last\n## 2.5 Manual'
      const first = plan(original, save, config)
      expect(first.changed).toBe(true)
      expect(plan(first.nextMarkdown, save, config).patches).toEqual([])
      const second = plan(first.nextMarkdown, { ...save, ownership: first.ownership }, config)
      expect(second.patches).toEqual([])
      expect(second.headings.map(h => h.identity)).toEqual(first.headings.map(h => h.identity))
      const moved = plan(second.nextMarkdown.replace('## ', '## Added\n## '), { ...save, ownership: second.ownership }, config)
      const fresh = plan(original.replace('## ', '## Added\n## '), save, config)
      expect(moved.nextMarkdown).toBe(fresh.nextMarkdown)
      const removed = plan(moved.nextMarkdown, { ...save, removeManagedOnly: true, ownership: moved.ownership }, config)
      expect(removed.nextMarkdown).toBe(original.replace('## ', '## Added\n## '))
    },
  )

  it('keeps natural English titles unowned even when their initial word matches the expected label', () => {
    for (const [preset, title] of [['roman-hierarchical', 'I think'], ['letter-mixed', 'A study']] as const) {
      const config = settings('h2', { preset, levels: getPresetLevels(preset) })
      const save = { policy: 'adaptive' as const, autoRepairMismatch: false }
      const source = '# Book\n## ' + title
      const result = plan(source, save, config)
      expect(plan(result.nextMarkdown, { ...save, ownership: result.ownership, removeManagedOnly: true }, config).nextMarkdown).toBe(source)
    }
  })
})

describe('document style after a confirmed save', () => {
  it.each(['appendix-hierarchical', 'letter-mixed', 'roman-mixed', 'roman-hierarchical'] as const)(
    'does not infer a new delimiter or a different counter from persisted %s labels', preset => {
      const config = settings('h1', { preset, levels: getPresetLevels(preset) })
      const save = { policy: 'adaptive' as const, autoRepairMismatch: false, adaptiveDocumentStyle: true }
      const original = Array.from({ length: 29 }, (_, i) =>
        '# ChapterName' + i + '\n## Method' + i + '\n### Detail' + i).join('\n') + '\n## 2.5 Manual'
      const first = plan(original, save, config)
      const next = plan(first.nextMarkdown, { ...save, ownership: first.ownership }, config)
      expect(next.patches.slice(0, 2)).toEqual([])
      expect(first.nextMarkdown).toContain('## 3.1 Method2\n')
      expect(first.nextMarkdown).toContain('## 29.1 Method28\n')
      const remove = plan(next.nextMarkdown, { ...save, ownership: next.ownership, removeManagedOnly: true }, config)
      expect(remove.nextMarkdown).toBe(original)
    },
  )
})
