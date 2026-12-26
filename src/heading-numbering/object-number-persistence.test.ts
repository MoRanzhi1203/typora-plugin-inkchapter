import { describe, it, expect } from 'vitest'
import type { HeadingNumberingSettings } from './heading-types'
import { getPresetLevels } from './presets'
import {
  defaultObjectNumberingSettings,
} from './object-numbering-settings'
import type { ObjectNumberingConfig } from './object-numbering-engine'
import {
  buildObjectHeadingContext,
  computeObjectStructureSignature,
  parseCaptionLine,
  planObjectNumberPersistence,
  scanMarkdownNumberedObjects,
  type NumberedObjectKind,
  type ObjectNumberingConfigs,
} from './object-number-persistence'

function headingSettings(overrides: Partial<HeadingNumberingSettings> = {}): HeadingNumberingSettings {
  return {
    enabled: true,
    numberingStart: 'h2',
    preset: 'decimal-hierarchical',
    maxDepth: 6,
    levels: getPresetLevels('decimal-hierarchical'),
    ...overrides,
  }
}

function configs(overrides: Partial<Record<NumberedObjectKind, Partial<ObjectNumberingConfig>>> = {}): ObjectNumberingConfigs {
  const base = defaultObjectNumberingSettings().types
  return {
    figure: { ...base.figure, preset: 'chapter-dash', ...overrides.figure },
    table: { ...base.table, preset: 'chapter-dash', ...overrides.table },
    code: { ...base.code, preset: 'chapter-dash', ...overrides.code },
    formula: { ...base.formula, enabled: true, preset: 'chapter-dash', ...overrides.formula },
  }
}

const CHAPTER_ONE = [
  '# 文档',
  '',
  '## 第一章',
  '',
  '![示例图片](assets/example.png)',
].join('\n')

describe('R10 object scanning', () => {
  it('includes bounded single columns but excludes Setext underlines, mismatches and fenced examples', () => {
    const source = ['Title | subtitle','---','','| a | b |','|---|','','~~~','| a |','|---|','~~~',
      '','| A |','| :---: |','| 1 |'].join('\n')
    expect(scanMarkdownNumberedObjects(source).objects.filter(o => o.kind === 'table')).toMatchObject([
      { startLine: 12, endLine: 14, ordinal: 0 },
    ])
  })
  it('binds long, punctuated captions once without claiming an adjacent prose reference', () => {
    const title = '表 2-3 ' + '跨列宽度与段落排版的长表名测试。'.repeat(4)
    const table = '| A | B |\n| --- | --- |\n| 1 | 2 |'
    const md = ['# 文档','## Alpha','## Beta','表 2-1 短名',table,'表 2-2 结果：A (B)。',table,title,table,
      '表 2-3 展示了不同模型的实验结果，由此可以发现……'].join('\n\n')
    const opts = {mode:'source',policy:'preserve',configs:configs(),headingSettings:headingSettings()} as const
    const plan = planObjectNumberPersistence(md,opts)
    expect(plan.objects.filter(o=>o.kind==='table').map(o=>o.before)).toEqual(['表 2-1 短名','表 2-2 结果：A (B)。',title])
    expect(plan.nextMarkdown).toBe(md)
    expect(planObjectNumberPersistence(plan.nextMarkdown,opts).nextMarkdown).toBe(md)
    expect(parseCaptionLine('figure','Figure 1-1 shows the results.')).toBeNull()
    expect(parseCaptionLine('code','代码 1-1 计算：v2.0（示例）。')?.title).toBe('计算：v2.0（示例）。')
  })
  it('reorders owned code, preserves edited names on removal and rejects borrowed ownership', () => {
    const opts = { mode: 'source', policy: 'preserve', configs: configs(), headingSettings: headingSettings() } as const
    const fence = '````md\r\n## Example\r\n```js\r\n代码 9-9\r\n```\r\n````'
    const first = planObjectNumberPersistence('# Book\r\n## Body\r\n\r\n' + fence, opts)
    const owned = { ...opts, ownership: first.ownership }
    const named = first.nextMarkdown.replace('代码 1-1', '代码 1-1 Example')
    expect(planObjectNumberPersistence(named.replace('## Body', '## Start\r\n## Body'), owned).nextMarkdown).toContain('代码 2-1 Example\r\n\r\n' + fence)
    expect(planObjectNumberPersistence(named, { ...owned, removeManagedOnly: true }).nextMarkdown).toBe(named.replace('代码 1-1 ', ''))
    const foreign = first.nextMarkdown.replace('## Example', '## Different')
    expect(planObjectNumberPersistence(foreign, { ...owned, removeManagedOnly: true }).nextMarkdown).toBe(foreign)
    expect(parseCaptionLine('code', '    代码 9-9')).toBeNull()
    const duplicated = first.nextMarkdown + '\r\n\r\n代码 1-1\r\n\r\n' + fence
    expect(planObjectNumberPersistence(duplicated, { ...owned, removeManagedOnly: true }).nextMarkdown).toBe(duplicated)
  })
  it('protects indented, quoted, list-continuation and unclosed examples', () => {
    const md = ['# Book', '## Intro', '', '    ![](sample.png)', '', '- example', '', '  ~~~md',
      '  ## Example', '  ~~~', '', '> ```js', '> 42', '> ```', '', '````md', '```', '## Never'].join('\n')
    const plan = planObjectNumberPersistence(md, { mode: 'source', policy: 'adopt', configs: configs(), headingSettings: headingSettings() })
    expect(plan.objects).toEqual([])
    expect(plan.nextMarkdown).toBe(md)
  })
  it('detects figures, tables, code blocks and formulas in document order', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '',
      '![](a.png)',
      '',
      '表 1-1 结果',
      '',
      '| 方法 | 准确率 |',
      '|---|---|',
      '| A | 95% |',
      '',
      '```python',
      'print(1)',
      '```',
      '',
      '$$',
      'E=mc^2',
      '$$',
    ].join('\n')
    const parsed = scanMarkdownNumberedObjects(md)
    expect(parsed.objects.map(o => o.kind)).toEqual(['figure', 'table', 'code', 'formula'])
    expect(parsed.objects.map(o => o.startLine)).toEqual([4, 8, 12, 16])
  })

  it('does not treat an image inside a paragraph as a figure block', () => {
    const md = ['正文 ![x](a.png) 后续', '', '![](b.png)'].join('\n')
    const parsed = scanMarkdownNumberedObjects(md)
    expect(parsed.objects).toHaveLength(1)
    expect(parsed.objects[0].startLine).toBe(3)
  })

  it('parses compact and spaced caption formats', () => {
    expect(parseCaptionLine('figure', '图 1-1 示例图片')).toEqual({ prefix: '图', numberText: '1-1', title: '示例图片' })
    expect(parseCaptionLine('figure', '图1-1 示例图片')).toEqual({ prefix: '图', numberText: '1-1', title: '示例图片' })
    expect(parseCaptionLine('figure', '图 2.3 实验流程')).toEqual({ prefix: '图', numberText: '2.3', title: '实验流程' })
    expect(parseCaptionLine('table', '表 1-1 结果')?.numberText).toBe('1-1')
    expect(parseCaptionLine('code', '代码 1-1 数据读取')?.numberText).toBe('1-1')
    expect(parseCaptionLine('formula', '（1-1）')).toEqual({ prefix: '', numberText: '1-1', title: '' })
    expect(parseCaptionLine('formula', '(2.3)')).toEqual({ prefix: '', numberText: '2.3', title: '' })
  })
})

describe('R10 figure caption persistence', () => {
  it('stores a single numbered image expression and is idempotent', () => {
    const plan = planObjectNumberPersistence(CHAPTER_ONE, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    expect(plan.changed).toBe(true)
    expect(plan.nextMarkdown).toBe(CHAPTER_ONE.replace('![示例图片](assets/example.png)',
      '![图 1-1 示例图片](assets/example.png "ic:figure#")'))

    const second = planObjectNumberPersistence(plan.nextMarkdown, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
      ownership: plan.ownership,
    })
    expect(second.changed).toBe(false)
    expect(second.nextMarkdown).toBe(plan.nextMarkdown)
  })

  it('updates only the number field of an existing caption and keeps the name', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '',
      '![示例图片](assets/example.png)',
      '',
      '图 2-5 示例图片',
    ].join('\n')
    const plan = planObjectNumberPersistence(md, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    expect(plan.nextMarkdown).toContain('图 1-1 示例图片')
    expect(plan.nextMarkdown).not.toContain('图 2-5')
    expect(plan.nextMarkdown).toContain('![示例图片](assets/example.png)')
  })

  it('never rewrites a caption of ordinary prose that ends with a sentence mark', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '',
      '![示例图片](assets/example.png)',
      '',
      '图 9-9 展示了系统架构。',
    ].join('\n')
    const plan = planObjectNumberPersistence(md, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    expect(plan.nextMarkdown).toContain('图 9-9 展示了系统架构。')
    expect(plan.objects[0].captionLine).toBeNull()
  })

  it('preserve policy keeps an existing caption and does not stack a second one', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '',
      '![示例图片](assets/example.png)',
      '',
      '图 7-7 示例图片',
    ].join('\n')
    const plan = planObjectNumberPersistence(md, {
      mode: 'source',
      policy: 'preserve',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    expect(plan.changed).toBe(false)
    expect(plan.nextMarkdown).toBe(md)
  })

  it('does not adopt, replace or clean up competing titles even when the first number is stale', () => {
    const md = CHAPTER_ONE + '\n\n图 9-1 初稿\n\n \n\n图 9-1 对照稿'
    for (const policy of ['adopt', 'replace', 'preserve'] as const) {
      const plan = planObjectNumberPersistence(md, {
        mode:'source', policy, configs:configs(), headingSettings:headingSettings(), removeDuplicateCaptions:true,
      })
      expect(plan.stats.duplicateCaptions).toBe(1)
      expect(plan.patches).toEqual([])
      expect(plan.nextMarkdown).toBe(md)
    }
  })

  it('removes duplicate captions and reports them', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '',
      '![示例图片](assets/example.png)',
      '',
      '图 1-1 示例图片',
      '',
      '图 1-1 示例图片',
    ].join('\n')
    const plan = planObjectNumberPersistence(md, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
      removeDuplicateCaptions: true,
    })
    expect(plan.stats.duplicateCaptions).toBe(1)
    const occurrences = plan.nextMarkdown.split('\n').filter(line => line === '图 1-1 示例图片')
    expect(occurrences).toHaveLength(1)
  })

  it('keeps the caption when the figure moves to another chapter', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '## 第二章',
      '',
      '![示例图片](assets/example.png)',
      '',
      '图 1-1 示例图片',
    ].join('\n')
    const first = planObjectNumberPersistence(md, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    expect(first.nextMarkdown).toContain('图 2-1 示例图片')
    expect(first.nextMarkdown).toContain('示例图片')

    const second = planObjectNumberPersistence(first.nextMarkdown, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
      ownership: first.ownership,
    })
    expect(second.changed).toBe(false)
  })
})

describe('R10 table caption persistence', () => {
  it('writes the table caption above and preserves the table structure', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '',
      '| 方法 | 准确率 |',
      '|---|---|',
      '| A | 95% |',
    ].join('\n')
    const plan = planObjectNumberPersistence(md, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    expect(plan.nextMarkdown).toContain('表 1-1\n\n| 方法 | 准确率 |')
    expect(plan.nextMarkdown).toContain('| A | 95% |')
    expect(plan.nextMarkdown.split('\n').filter(l => l.startsWith('|')).length).toBe(3)

    const second = planObjectNumberPersistence(plan.nextMarkdown, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
      ownership: plan.ownership,
    })
    expect(second.changed).toBe(false)
  })

  it('updates an existing table caption and keeps its name', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '',
      '表 3-3 实验结果',
      '',
      '| 方法 | 准确率 |',
      '|---|---|',
    ].join('\n')
    const plan = planObjectNumberPersistence(md, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    expect(plan.nextMarkdown).toContain('表 1-1 实验结果')
    expect(plan.nextMarkdown).toContain('|---|---|')
  })
})

describe('R10 code caption persistence', () => {
  it('writes the code caption outside the fence and keeps it byte-identical', () => {
    const code = '```python\nimport pandas as pd\n\nprint("ok")\n```'
    const md = ['# 文档', '## 第一章', '', code].join('\n')
    const plan = planObjectNumberPersistence(md, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    expect(plan.nextMarkdown).toContain(code)
    expect(plan.nextMarkdown).toContain('代码 1-1\n\n```python')
    const fenceBody = plan.nextMarkdown.split('```python')[1].split('```')[0]
    expect(fenceBody).toBe('\nimport pandas as pd\n\nprint("ok")\n')

    const second = planObjectNumberPersistence(plan.nextMarkdown, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
      ownership: plan.ownership,
    })
    expect(second.changed).toBe(false)
  })

  it('never writes a caption inside the fence', () => {
    const md = ['# 文档', '## 第一章', '', '```js', 'const a = 1', '```'].join('\n')
    const plan = planObjectNumberPersistence(md, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    const beforeFence = plan.nextMarkdown.split('```js')[0]
    const afterFence = plan.nextMarkdown.split('```js')[1].split('```')[0]
    expect(beforeFence).toContain('代码 1-1')
    expect(afterFence).toBe('\nconst a = 1\n')
  })
})

describe('R10 formula number persistence', () => {
  it.each(['（1－1）', '(A-01)', '（2.1–03）'])('keeps a portable formula label through repeated exports: %s', label => {
    const md = ['# 文档', '## 第一章', '', '$$', 'x', '$$', '', label, ''].join('\r\n')
    const opts = { mode: 'export', policy: 'adopt', configs: configs(), headingSettings: headingSettings() } as const
    const once = planObjectNumberPersistence(md, opts).nextMarkdown
    expect(once).toBe(md)
    expect(planObjectNumberPersistence(once, opts).nextMarkdown).toBe(md)
  })

  it('writes a portable standalone number only in the export copy', () => {
    const md = ['# 文档', '## 第一章', '', '$$', 'E=mc^2', '$$'].join('\n')
    for (const policy of ['adopt', 'replace', 'preserve'] as const) {
      const source = planObjectNumberPersistence(md, { mode: 'source', policy, configs: configs(), headingSettings: headingSettings() })
      expect(source.edits).toEqual([])
      expect(source.nextMarkdown).toBe(md)
    }
    const plan = planObjectNumberPersistence(md, {
      mode: 'export',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    expect(plan.nextMarkdown).toContain('$$\nE=mc^2\n$$\n\n（1-1）')
    expect(plan.nextMarkdown).not.toContain('E=mc^2（')

    const second = planObjectNumberPersistence(plan.nextMarkdown, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
      ownership: plan.ownership,
    })
    expect(second.changed).toBe(false)
  })

  it('preserves unowned legacy tags even under adopt policy', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '',
      '$$',
      '\\begin{aligned}',
      'a &= b \\\\',
      'c &= d',
      '\\end{aligned}',
      '\\tag{9-9}',
      '$$',
    ].join('\n')
    const plan = planObjectNumberPersistence(md, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    expect(plan.nextMarkdown).toBe(md)
    expect(plan.nextMarkdown).toContain('a &= b \\\\')
    expect(plan.nextMarkdown).toContain('\\end{aligned}')
    expect(plan.nextMarkdown.split('（').length).toBe(1)
  })

  it('keeps an existing tag when the policy is preserve', () => {
    const md = ['$$', 'E=mc^2', '\\tag{my-tag}', '$$'].join('\n')
    const plan = planObjectNumberPersistence(md, {
      mode: 'source',
      policy: 'preserve',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    expect(plan.changed).toBe(false)
    expect(plan.nextMarkdown).toContain('\\tag{my-tag}')
  })

  it('handles cases / matrix / empty formulas without corrupting them', () => {
    for (const body of ['\\begin{cases} a & b \\end{cases}', '\\begin{matrix} 1 & 2 \\end{matrix}', '']) {
      const md = ['# 文档', '## 第一章', '', '$$', body, '$$'].join('\n')
      const plan = planObjectNumberPersistence(md, {
        mode: 'source',
        policy: 'adopt',
        configs: configs(),
        headingSettings: headingSettings(),
      })
      expect(plan.nextMarkdown).toBe(md)
    }
  })
})

describe('R10 chapter linkage and modes', () => {
  it('consumes the semantic heading result (strict H1 is the document title)', () => {
    const context = buildObjectHeadingContext(CHAPTER_ONE, headingSettings())
    const states = [...context.stateByLine.values()]
    expect(states.map(s => s.chapterOrdinal)).toEqual([null, 1])
  })

  it('renumbers objects when a chapter is inserted before them', () => {
    const before = [
      '# 文档',
      '## 第一章',
      '',
      '![](a.png)',
      '',
      '## 第二章',
      '',
      '![](b.png)',
    ].join('\n')
    const plan = planObjectNumberPersistence(before, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    expect(plan.nextMarkdown).toContain('图 1-1')
    expect(plan.nextMarkdown).toContain('图 2-1')

    const inserted = plan.nextMarkdown.replace('## 第二章', '## 新章节\n\n![](c.png)\n\n## 第二章')
    const resynced = planObjectNumberPersistence(inserted, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
      ownership: plan.ownership,
    })
    expect(resynced.nextMarkdown).toContain('图 3-1')
  })

  it('render mode never writes the source but still computes numbers', () => {
    const plan = planObjectNumberPersistence(CHAPTER_ONE, {
      mode: 'render',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    expect(plan.changed).toBe(false)
    expect(plan.objects[0].expected?.numberText).toBe('1-1')
  })

  it('detect-only never writes even in source mode', () => {
    const plan = planObjectNumberPersistence(CHAPTER_ONE, {
      mode: 'source',
      policy: 'detect-only',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    expect(plan.changed).toBe(false)
  })

  it('a disabled kind is preserved, never deleted', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '',
      '![示例图片](assets/example.png)',
      '',
      '图 1-1 示例图片',
    ].join('\n')
    const plan = planObjectNumberPersistence(md, {
      mode: 'source',
      policy: 'adopt',
      configs: configs({ figure: { enabled: false } }),
      headingSettings: headingSettings(),
    })
    expect(plan.changed).toBe(false)
    expect(plan.nextMarkdown).toContain('图 1-1 示例图片')
  })

  it('removes only plugin-managed captions', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '',
      '![a](a.png)',
      '',
      '图 1-1',
      '',
      '![b](b.png)',
      '',
      '图 4-4 用户题注',
    ].join('\n')
    const written = planObjectNumberPersistence(md, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    // Only the caption WITHOUT a user name is recorded as managed; the named
    // user caption stays outside the removal scope.
    const ownership = Object.fromEntries(
      Object.entries(written.ownership).filter(([, record]) => record.title === ''),
    )
    const removed = planObjectNumberPersistence(written.nextMarkdown, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
      ownership,
      removeManagedOnly: true,
    })
    expect(removed.nextMarkdown).not.toContain('图 1-1\n')
    expect(removed.nextMarkdown).toContain('图 1-2 用户题注')
  })

  it('binds a caption between a figure and a table to exactly ONE object', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '',
      '![架构图](a.png)',
      '',
      '图 1-1 架构图',
      '',
      '| 模块 | 状态 |',
      '|---|---|',
    ].join('\n')
    const parsed = scanMarkdownNumberedObjects(md)
    const figure = parsed.objects.find(o => o.kind === 'figure')
    const table = parsed.objects.find(o => o.kind === 'table')
    expect(figure?.caption?.title).toBe('架构图')
    expect(table?.caption).toBeNull()

    const plan = planObjectNumberPersistence(md, {
      mode: 'source',
      policy: 'adopt',
      configs: configs(),
      headingSettings: headingSettings(),
    })
    const captions = plan.nextMarkdown.split('\n').filter(line => parseCaptionLine('figure', line) != null)
    expect(captions).toHaveLength(1)
    expect(plan.nextMarkdown).toContain('表 1-1')
  })

  it('structure signature ignores body text', () => {
    const a = ['# 文档', '', '正文一', '', '![](a.png)'].join('\n')
    const b = ['# 文档', '', '正文二', '', '![](a.png)'].join('\n')
    expect(computeObjectStructureSignature(a)).toBe(computeObjectStructureSignature(b))
  })
})


describe('R02 protected source', () => {
  it.each(['E=mc^2 \\tag{1-1}', 'E=mc^2 \\tag*{1-1}', '\\begin{aligned}a&=b\\end{aligned}\n\\tag{1-1}'])('protects historical tags even during cleanup: %s', body => {
    const md = ['# 文档', '## 第一章', '', '$$', body, '$$'].join('\n')
    const options = { mode: 'source', policy: 'adopt', configs: configs(), headingSettings: headingSettings() } as const
    const plan = planObjectNumberPersistence(md, options)
    const ownership = plan.ownership
    for (const record of Object.values(ownership)) record.ownership = 'inkchapter'
    const removed = planObjectNumberPersistence(md, { ...options, ownership, removeManagedOnly: true })
    expect(removed.nextMarkdown).toBe(md)
  })
  it('ignores incomplete formulas and nested code examples', () => {
    const md = ['~~~~~', '~~~', '# sample', '~~~~~info', '', '![](x)', '', '$$', 'x', '$$', '~~~~~', '', '$$', 'y'].join('\n')
    expect(scanMarkdownNumberedObjects(md).objects.map(o => o.kind)).toEqual(['code'])
  })
})

it.each([['figure','Figure A.1 A'],['figure','Fig. 1-2 A'],['table','Tab. 2 B'],['code','Listing 1.2 C']] as const)('recognizes %s separately from heading language',(kind,line)=>{
  expect(parseCaptionLine(kind,line)?.title).toBe(line.slice(-1))
})
