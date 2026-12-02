import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getPresetLevels } from './presets'
import type { HeadingNumberingSettings } from './heading-types'
import {
  parseMarkdownHeadings,
  planHeadingNumberPersistence,
} from './heading-number-persistence'

function settings(): HeadingNumberingSettings {
  return {
    enabled: true,
    headingStructureMode: 'strict',
    showLevelOneNumber: false,
    preset: 'decimal-hierarchical',
    maxDepth: 6,
    levels: getPresetLevels('decimal-hierarchical'),
  }
}

function fixture(name: string): string {
  return readFileSync(
    fileURLToPath(new URL(`../../test/vault/fixtures/portability/${name}`, import.meta.url)),
    'utf8',
  )
}

function persist(markdown: string) {
  return planHeadingNumberPersistence(markdown, settings(), {
    mode: 'source',
    policy: 'adaptive',
    now: 1,
  })
}

function headingLines(markdown: string): string[] {
  return markdown.split(/\r?\n/).filter(line => /^#{1,6}\s/.test(line))
}

describe('R28/R10 — Markdown portability fixtures', () => {
  it('keeps the original invalid-numbering sample for regression reuse', () => {
    expect(fixture('03-invalid-numbering.md')).toContain('### 5. Python 环境')
    expect(fixture('03-invalid-numbering.md')).toContain('### 3.3 第三方依赖')
  })

  it('turns a plain Markdown document into portable text numbering', () => {
    const result = persist(fixture('01-plain-markdown.md'))
    expect(result.nextMarkdown).toContain('## 1. 目录结构')
    expect(result.nextMarkdown).toContain('### 2.1 Python 环境')
    expect(result.nextMarkdown).toContain('### 2.2 第三方依赖')
    expect(result.nextMarkdown).not.toContain('inkchapter')
    expect(result.nextMarkdown).not.toContain('<span')
  })

  it('repairs invalid numbering without touching body text', () => {
    const result = persist(fixture('03-invalid-numbering.md'))
    expect(result.nextMarkdown).not.toContain('### 5. Python 环境')
    expect(result.nextMarkdown).not.toContain('### 3.3 第三方依赖')
    expect(result.nextMarkdown).toContain('## 2. 环境依赖')
    expect(result.nextMarkdown).toContain('### 2.1 Python 环境')
    expect(result.nextMarkdown).toContain('### 2.2 第三方依赖')
    expect(result.nextMarkdown).toContain('## 3. 运行方法')
  })

  it('completes a partially numbered document in one tree', () => {
    const result = persist(fixture('04-partial-numbering.md'))
    expect(result.nextMarkdown).toContain('## 2. 环境依赖')
    expect(result.nextMarkdown).toContain('### 2.2 第三方依赖')
    expect(result.nextMarkdown).toContain('## 3. 运行方法')
  })

  it('re-adopts a document edited by a plain Markdown editor', () => {
    const result = persist(fixture('10-cross-editor-roundtrip.md'))
    // `1 研究背景` (no delimiter) is a confirmed number: the sync normalises it
    // to the canonical `1.` separator instead of appending a second number.
    expect(result.nextMarkdown).toContain('## 1. 研究背景')
    expect(result.nextMarkdown).toContain('## 2. 数据说明')
    expect(result.nextMarkdown).toContain('## 3. 研究方法')
    expect(result.nextMarkdown).toContain('## 4. 结果分析')
  })

  it('protects semantic number prefixes while syncing', () => {
    const before = fixture('08-semantic-number-prefix.md')
    const after = persist(before).nextMarkdown
    for (const title of [
      '2026年研究报告',
      '2026 年研究报告',
      '2026-12-01 工作记录',
      '3D 建模技术',
      '2.5D 图像处理',
      'Python 3.12',
      '1.21.4 版本更新',
      '3.14 的数学意义',
      '100 米短跑',
      '404 Not Found',
      'IPv6 网络配置',
      'ISO 9001 质量管理体系',
      '10% 增长率分析',
      '1+1 的数学证明',
      'C++ 程序设计',
      'A* 搜索算法',
      'COVID-19 研究',
      'Windows 10',
    ]) {
      // The heading BODY (including the semantic prefix) must survive verbatim.
      expect(after, title).toContain(title)
    }
  })

  it('preserves inline formatting while normalizing the prefix', () => {
    const result = persist(fixture('09-inline-formatting.md'))
    for (const title of [
      '**表格 C**',
      '*表格 C*',
      '`table_c`',
      '[表格说明](./table.md)',
      '数据处理 $x+y$',
      '中文标题与 English Title',
      '标题中的 Emoji 📄',
    ]) {
      expect(result.nextMarkdown).toContain(title)
    }
    expect(result.nextMarkdown).not.toMatch(/^\d+\.\s+\d+\.\s/m)
  })

  it('keeps code fences, table cells and formula tags byte-intact', () => {
    const result = persist(fixture('16-full-document.md'))
    expect(result.nextMarkdown).toContain('```python\nprint("ok")\n```')
    expect(result.nextMarkdown).toContain('| A | 10 |')
    expect(result.nextMarkdown).toContain('\\tag{1-1}')
    expect(result.nextMarkdown).toContain('图 1-1 数据来源')
    expect(result.nextMarkdown).toContain('表 1-1 样本分布')
    expect(result.nextMarkdown).toContain('代码 1-1 统计程序')
    expect((result.nextMarkdown.match(/^```/gm) ?? []).length).toBe(2)
  })

  it('normalizes correct, mixed, Chinese and English numbering without losing bodies', () => {
    for (const name of [
      '02-correct-numbering.md',
      '05-mixed-numbering.md',
      '06-chinese-numbering.md',
      '07-english-numbering.md',
    ]) {
      const before = fixture(name)
      const after = persist(before).nextMarkdown
      // Heading identity / structure is never merged or dropped.
      expect(parseMarkdownHeadings(after).headings.length, name)
        .toBe(parseMarkdownHeadings(before).headings.length)
      for (const line of headingLines(after)) {
        // Never stack two numeric prefixes (`1. 2. 标题`).
        expect(line, `${name}: ${line}`).not.toMatch(/^#{1,6}\s+(?:\d+(?:\.\d+)*[.、]?\s+){2}/)
      }
    }

    // Already-correct numbers are adopted in place, never duplicated.
    const correct = persist(fixture('02-correct-numbering.md')).nextMarkdown
    expect(correct).toContain('## 1. 目录结构')
    expect(correct).toContain('### 2.1 Python 环境')
    expect(correct).toContain('### 2.2 第三方依赖')

    // The heading BODY survives whatever numbering style the source used.
    const mixed = persist(fixture('05-mixed-numbering.md')).nextMarkdown
    for (const body of ['目录结构', '环境依赖', 'Python 环境', '第三方依赖', 'Data']) {
      expect(mixed, body).toContain(body)
    }
    const chinese = persist(fixture('06-chinese-numbering.md')).nextMarkdown
    for (const body of ['绪论', '研究背景', '研究意义', '方法', '基本要求']) {
      expect(chinese, body).toContain(body)
    }
    const english = persist(fixture('07-english-numbering.md')).nextMarkdown
    for (const body of ['Introduction', 'Background', 'Results', 'Detail', 'Discussion']) {
      expect(english, body).toContain(body)
    }
  })

  it('numbers the comprehensive unnumbered document while preserving every construct', () => {
    const result = persist(fixture('19-comprehensive-unnumbered.md'))
    // R43 — headings are numbered (semantic year/version bodies stay intact).
    expect(result.nextMarkdown).toContain('## 1. 研究背景')
    expect(result.nextMarkdown).toContain('## 2. 数据说明')
    expect(result.nextMarkdown).toContain('### 2.1 原始数据')
    expect(result.nextMarkdown).toContain('### 2.2 数据处理')
    expect(result.nextMarkdown).toContain('## 3. 模型建立')
    expect(result.nextMarkdown).toContain('## 4. 2026年研究结果')
    expect(result.nextMarkdown).toContain('### 4.1 3D模型分析')
    expect(result.nextMarkdown).toContain('### 4.2 Python 3.12 环境')
    // Structure / syntax is byte-intact.
    expect(result.nextMarkdown).toContain('[TOC]')
    expect(result.nextMarkdown).toContain('**加粗文本**')
    expect(result.nextMarkdown).toContain('$a+b=c$')
    expect(result.nextMarkdown).toContain('```python\ndef load():\n    return "data"\n```')
    expect(result.nextMarkdown).toContain('| value | float | 数值 |')
    expect(result.nextMarkdown).toContain('$$\ny=ax+b\n$$')
    expect(result.nextMarkdown).toContain('](../../assets/image-20261103215400185.png)')
    expect((result.nextMarkdown.match(/^```/gm) ?? []).length).toBe(2)
    // Idempotent second sync.
    expect(persist(result.nextMarkdown).changed).toBe(false)
  })

  it('keeps an already-numbered comprehensive document idempotent', () => {
    const result = persist(fixture('18-comprehensive.md'))
    expect(result.changed).toBe(false)
    expect(result.nextMarkdown).toBe(fixture('18-comprehensive.md'))
    expect(result.nextMarkdown).not.toMatch(/^\d+\.\s+\d+\.\s/m)
  })

  it('never mutates the original portability fixtures', () => {
    const dir = fileURLToPath(new URL('../../test/vault/fixtures/portability/', import.meta.url))
    const names = readdirSync(dir).filter(name => name.endsWith('.md')).sort()
    const hashOf = (name: string): string =>
      createHash('sha256').update(readFileSync(join(dir, name), 'utf8')).digest('hex')
    const before = new Map(names.map(name => [name, hashOf(name)]))
    for (const name of names) persist(fixture(name))
    for (const name of names) expect(hashOf(name), name).toBe(before.get(name))
  })

  it('handles a 221-heading document without duplicating numbers', () => {
    const result = persist(fixture('17-large-document.md'))
    expect(parseMarkdownHeadings(fixture('17-large-document.md')).headings).toHaveLength(221)
    expect(parseMarkdownHeadings(result.nextMarkdown).headings).toHaveLength(221)
    for (const line of headingLines(result.nextMarkdown)) {
      expect(line).not.toMatch(/\d+\.\s+\d+\.\s/)
    }
  })

  it('leaves captions and formulas readable without the plugin', () => {
    for (const name of [
      '11-image-captions.md',
      '12-table-captions.md',
      '13-code-captions.md',
      '14-formula-numbering.md',
      '15-internal-links.md',
    ]) {
      const text = fixture(name)
      expect(text).not.toContain('data-inkchapter')
      expect(text).not.toContain('inkchapter-')
    }
    expect(fixture('11-image-captions.md')).toContain('图 1-1 系统架构图')
    expect(fixture('12-table-captions.md')).toContain('表 1-1 模型参数')
    expect(fixture('13-code-captions.md')).toContain('代码 1-1 数据读取程序')
    expect(fixture('14-formula-numbering.md')).toContain('\\tag{1-1}')
  })
})
