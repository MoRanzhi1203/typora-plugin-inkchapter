import { describe, it, expect } from 'vitest'
import type { HeadingNumberingSettings } from '../heading-numbering/heading-types'
import { getPresetLevels } from '../heading-numbering/presets'
import { defaultObjectNumberingSettings } from '../heading-numbering/object-numbering-settings'
import type { ObjectNumberingConfigs } from '../heading-numbering/object-number-persistence'
import {
  computeObjectNumberDiagnosticFacts,
  OBJECT_DUPLICATE_CAPTION_CODE,
  OBJECT_NUMBER_CHAPTER_MISMATCH_CODE,
  OBJECT_SOURCE_RENDER_CONFLICT_CODE,
} from './document-diagnostics-object-number-v1'
import { OBJECT_NUMBER_FIXERS } from './document-diagnostic-object-number-fix-v2'
import { applySourcePatches } from '../infrastructure/source-patches'
import type { FixContext } from './document-diagnostic-fix-v1'

function headingSettings(): HeadingNumberingSettings {
  return {
    enabled: true,
    numberingStart: 'h2',
    preset: 'decimal-hierarchical',
    maxDepth: 6,
    levels: getPresetLevels('decimal-hierarchical'),
  }
}

function configs(): ObjectNumberingConfigs {
  const base = defaultObjectNumberingSettings().types
  return {
    figure: { ...base.figure, preset: 'chapter-dash' },
    table: { ...base.table, preset: 'chapter-dash' },
    code: { ...base.code, preset: 'chapter-dash' },
    formula: { ...base.formula, enabled: true, preset: 'chapter-dash' },
  }
}

function facts(storageMode: 'render' | 'source' = 'render') {
  return {
    enabled: true,
    storageMode,
    policy: 'adopt' as const,
    dedupeProjectedNumbers: true,
    headingSettings: headingSettings(),
    overrideEntries: [],
    counterPolicy: 'skip' as const,
    configs: configs(),
    ownership: {},
  }
}

function fixContext(markdown: string): FixContext {
  return { markdown, documentKey: 'doc.md', snapshot: null, locked: false }
}

describe('R10 object number diagnostics', () => {
  const table = '| A |\n|---|\n| B |'
  const named = '[表 17 名称](#tab-a "ic:table:manual")'
  const reference = '[表 3](#tab-a "ic:ref")'
  it.each([
    ['OBJECT_METADATA_INVALID', ['[表 8](#tab-../bad "ic:table")', table]],
    ['OBJECT_LINK_TYPE_MISMATCH', ['[表 8](#eq-one "ic:table")', table]],
    ['OBJECT_CAPTION_COMPETING', [named, '[表 4 二](#tab-b "ic:table")', table]],
    ['OBJECT_CAPTION_ORPHAN', [named, '中间的正文', table]],
    ['OBJECT_ID_DUPLICATE', [named, table, named, table]],
    ['OBJECT_REFERENCE_MISSING', [reference]],
    ['OBJECT_REFERENCE_AMBIGUOUS', [named, table, named, table, reference]],
    ['OBJECT_REFERENCE_UNAVAILABLE', ['[名称](#tab-a "ic:table:none")', table, reference]],
    ['OBJECT_REFERENCE_STALE', [named, table, reference]],
    ['OBJECT_FIXED_NUMBER_CONFLICT', [named, table, named.replace('tab-a', 'tab-b'), table]],
  ] as const)('classifies and locates %s without guessing a repair', async (code, parts) => {
    const md = parts.join('\r\n\r\n')
    const hit = computeObjectNumberDiagnosticFacts({ markdown: md, documentKey: 'doc.md', facts: facts() })
      .find(d => d.code === code)
    const stale = code === 'OBJECT_REFERENCE_STALE'
    const severity = stale ? 'warning' : 'error'
    expect(hit?.severity).toBe(severity)
    if (code === 'OBJECT_REFERENCE_MISSING' || code === 'OBJECT_ID_DUPLICATE') expect(hit?.metadata?.['objectLinkId']).toBe('tab-a')
    const location = hit!.location
    if (location?.kind !== 'source-range') throw new Error('Expected a source range for ' + code)
    expect(location.rawText).toBeTruthy()
    const line = md.split(/\r?\n/)[location.startLine]
    expect(line.slice(location.startColumn).startsWith(location.rawText!)).toBe(true)
    const { getRuleMeta } = await import('./document-diagnostic-location')
    const { resolveDocumentDiagnosticSeverity } = await import('./document-diagnostics')
    const { describeFixCapability } = await import('./document-diagnostic-fix-v2')
    expect(getRuleMeta(code)).toMatchObject({ scope: 'object', locationStrategy: 'source-range', internalSeverity: severity })
    expect(resolveDocumentDiagnosticSeverity(code, true)).toBe(severity)
    expect(describeFixCapability(code).capability).toBe(stale ? 'AUTO_SAFE' : 'UNAVAILABLE')
    expect(Boolean(hit!.metadata?.objectEdits)).toBe(stale)
  })

  it('uses the exact editor text for a batch of references and rejects a changed buffer', async () => {
    const { computeDocumentDiagnostics } = await import('./document-diagnostics')
    const { planAllAutoFixesV2, selectNonConflictingPlans } = await import('./document-diagnostic-fix-v2')
    const md = [named, table, reference, '[旧](#tab-a "ic:name")', '[手写](#tab-a)', '[保留](#tab-x "ic:name")']
      .join('\n\n').replaceAll('\n', '\r\n') + '\r\n'
    const computed = computeDocumentDiagnostics({
      documentKey: 'doc.md', markdown: md.trimEnd().replaceAll('\r\n', '\n'), eofMarkdown: md,
      elevateHeadingIssues: false, requireTitle: false, vaultRoot: '/vault', objectNumberPersistence: facts(),
      headings: [], figures: [], tables: [], codes: [], formulas: [], links: [],
      canonicalDuplicateIdentities: [], captionDuplicateNames: [],
    })
    const snapshot = { ...computed, revision: 1, sourceRevision: 1, generatedAt: 0, documentKey: 'doc.md' }
    const plans = (text: string) => selectNonConflictingPlans(planAllAutoFixesV2({ ...fixContext(text), snapshot }))
      .accepted.filter(p => p.code.startsWith('OBJECT_'))
    expect(plans(md).map(p => p.code)).toEqual(['OBJECT_REFERENCE_STALE', 'OBJECT_REFERENCE_STALE'])
    expect(applySourcePatches(md, plans(md).flatMap(p => p.patches))).toBe(md.replace('[表 3]', '[表 17]').replace('[旧]', '[名称]'))
    expect(plans(md + '新正文')).toEqual([])
  })

  it('reports a chapter mismatch with the exact caption line and the fix target', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '## 第二章',
      '',
      '![图片](a.png)',
      '',
      '图 1-1 用户题注',
    ].join('\n')
    const out = computeObjectNumberDiagnosticFacts({ markdown: md, documentKey: 'doc.md', facts: facts() })
    const hit = out.find(d => d.code === OBJECT_NUMBER_CHAPTER_MISMATCH_CODE)
    expect(hit).toBeDefined()
    expect(hit?.location).toEqual({ kind: 'source-range', startLine: 6, startColumn: 0, rawText: '图 1-1 用户题注' })
    expect(hit?.metadata?.['objectNumberingBefore']).toBe('图 1-1 用户题注')
    expect(hit?.metadata?.['objectNumberingAfter']).toBe('图 2-1 用户题注')
    expect(hit?.severity).toBe('error')
  })

  it('does not nag about a CORRECT but unowned source caption', () => {
    const md = ['# 文档', '## 第一章', '', '![图片](a.png)', '', '图 1-1 用户题注'].join('\n')
    const out = computeObjectNumberDiagnosticFacts({ markdown: md, documentKey: 'doc.md', facts: facts('source') })
    expect(out.filter(d => d.category === 'figure')).toHaveLength(0)
  })

  it('can mute number issues without suppressing stale names, missing targets or another kind', () => {
    const md = ['# Book','## Alpha',named,table,named.replace('tab-a','tab-b'),table,reference,
      '[旧](#tab-a "ic:name")、[未知](#tab-x "ic:ref")','![甲](pic.png)','[图 9-1 甲](#fig-a "ic:figure")'].join('\n\n')
    const input = facts()
    input.configs.table.checkNumbering = false
    input.configs.figure.maintainNumbering = input.configs.figure.showNumbering = false
    const issues = computeObjectNumberDiagnosticFacts({ markdown:md, documentKey:'a', facts:input })
    expect(issues.map(i => i.code)).toEqual(['OBJECT_REFERENCE_STALE','OBJECT_REFERENCE_MISSING',OBJECT_NUMBER_CHAPTER_MISMATCH_CODE])
    expect(issues[0].location).toMatchObject({ rawText:'[旧](#tab-a "ic:name")' })
  })

  it('locates stale and missing references individually and never flags fixed numbers as stale captions', () => {
    const md = ['[表 17 名称](#tab-fixed "ic:table:manual")', '| A |\n|---|\n| B |',
      '参见 [表 3](#tab-fixed "ic:ref")、[说明](#tab-x "ic:name") 和 [手写](#tab-fixed)'].join('\r\n\r\n')
    const issues = computeObjectNumberDiagnosticFacts({ markdown:md, documentKey:'a', facts:facts() })
    expect(issues.map(i => i.code)).toEqual(['OBJECT_REFERENCE_STALE','OBJECT_REFERENCE_MISSING'])
    expect(issues[0].location).toMatchObject({ startLine:6, startColumn:3, rawText:'[表 3](#tab-fixed "ic:ref")' })
    expect(issues[1].location).toMatchObject({ startLine:6, startColumn:md.split('\n').at(-1)!.indexOf('[说明]') })
  })

  it('repairs only the typed number and its dependent references, even before the object on the same line', () => {
    const md = ['# 文档','## 第一章','见 [表 9-1](#tab-one "ic:ref")、[4](#tab-one "ic:number") 和 [自写](#tab-one)。',
      '[表 9-1  样本 &#91;甲&#93;](#tab-one "ic:table")','| A |\n|---|\n| B |'].join('\r\n\r\n')
    const diagnose = (markdown: string) => computeObjectNumberDiagnosticFacts({ markdown, documentKey:'doc.md', facts:facts() })
    const issues = diagnose(md)
    expect(issues.map(x => x.code)).toEqual([OBJECT_NUMBER_CHAPTER_MISMATCH_CODE])
    const plan = OBJECT_NUMBER_FIXERS[issues[0].code].build(issues[0], fixContext(md))
    expect(plan.patches?.map(p => p.before)).toEqual(['表 9-1','4','9-1'])
    const next = applySourcePatches(md, plan.patches!)
    expect(next).toBe(md.replaceAll('9-1','1-1').replace('[4]', '[1-1]'))
    expect(diagnose(next)).toEqual([])
  })

  it('repairs only stale managed name labels, rejecting a changed source', () => {
    const md = ['[表 17 名称 &#91;新&#93;](#tab-fixed "ic:table:manual")','| A |\n|---|\n| B |',
      '参见 [旧](#tab-fixed "ic:name") 和 [旧](#tab-fixed)'].join('\r\n\r\n')
    const [d] = computeObjectNumberDiagnosticFacts({ markdown:md, documentKey:'doc.md', facts:facts() })
    expect(d.code).toBe('OBJECT_REFERENCE_STALE')
    const fixer = OBJECT_NUMBER_FIXERS[d.code]
    expect(applySourcePatches(md, fixer.build(d, fixContext(md)).patches!)).toBe(md.replace('[旧]', '[名称 &#91;新&#93;]'))
    expect(fixer.build(d, fixContext(md + ' ')).blockers?.[0].code).toBe('STALE_SOURCE')
  })

  it('reports a fixed number that collides with the next automatic object without proposing to overwrite it', () => {
    const table = '| A |\n|---|\n| B |'
    const md = ['[表 2 固定](#tab-fixed "ic:table:manual")',table,table].join('\n\n')
    const issues = computeObjectNumberDiagnosticFacts({ markdown:md, documentKey:'a', facts:facts() })
    expect(issues.map(i => i.code)).toEqual(['OBJECT_FIXED_NUMBER_CONFLICT'])
    expect(issues[0].metadata?.objectNumberingAfter).toBeUndefined()
  })

  it('prioritizes competing titles over a stale chapter and offers no destructive correction', () => {
    const md = ['# 书', '## 章', '![图](a.png)', '图 9-5 原名', '图 9-5 不同名称'].join('\r\n\r\n')
    const issues = computeObjectNumberDiagnosticFacts({ markdown:md, documentKey:'doc.md', facts:facts() })
    expect(issues.map(issue => issue.code)).toEqual([OBJECT_DUPLICATE_CAPTION_CODE])
    expect(issues[0].metadata?.objectNumberingAfter).toBe('')
    expect(OBJECT_NUMBER_FIXERS[OBJECT_DUPLICATE_CAPTION_CODE].build(issues[0], fixContext(md)).patches).toBeUndefined()
  })

  it('reports duplicate caption paragraphs', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '',
      '![图片](a.png)',
      '',
      '图 1-1 用户题注',
      '',
      '图 1-1 用户题注',
    ].join('\n')
    const out = computeObjectNumberDiagnosticFacts({ markdown: md, documentKey: 'doc.md', facts: facts() })
    const hit = out.find(d => d.code === OBJECT_DUPLICATE_CAPTION_CODE)
    expect(hit).toBeDefined()
    expect(hit?.metadata?.['duplicateCaptionLines']).toEqual([8])
  })

  it('fix replaces only the caption line', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '## 第二章',
      '',
      '![图片](a.png)',
      '',
      '图 1-1 用户题注',
    ].join('\n')
    const [diagnostic] = computeObjectNumberDiagnosticFacts({ markdown: md, documentKey: 'doc.md', facts: facts() })
      .filter(d => d.code === OBJECT_NUMBER_CHAPTER_MISMATCH_CODE)
    const fixer = OBJECT_NUMBER_FIXERS[OBJECT_NUMBER_CHAPTER_MISMATCH_CODE]
    const plan = fixer.build(diagnostic, fixContext(md))
    expect(plan.blockers).toBeUndefined()
    expect(plan.patches).toHaveLength(1)
    expect(plan.patches?.[0].after).toBe('图 2-1 用户题注')
    expect(plan.patches?.[0].before).toBe('图 1-1 用户题注')
  })

  it('refuses a stale caption (STALE_SOURCE)', () => {
    const md = ['# 文档', '## 第一章', '', '![图片](a.png)', '', '图 1-9 用户题注'].join('\n')
    const [diagnostic] = computeObjectNumberDiagnosticFacts({ markdown: md, documentKey: 'doc.md', facts: facts('source') })
      .filter(d => d.code === 'OBJECT_SOURCE_RENDER_CONFLICT')
    const fixer = OBJECT_NUMBER_FIXERS[OBJECT_SOURCE_RENDER_CONFLICT_CODE]
    const plan = fixer.build(diagnostic, fixContext(md.replace('用户题注', '改名题注')))
    expect(plan.blockers?.[0].code).toBe('STALE_SOURCE')
  })

  it('fix deletes duplicate caption lines', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '',
      '![图片](a.png)',
      '',
      '图 1-1 用户题注',
      '',
      '图 1-1 用户题注',
    ].join('\n')
    const [diagnostic] = computeObjectNumberDiagnosticFacts({ markdown: md, documentKey: 'doc.md', facts: facts() })
      .filter(d => d.code === OBJECT_DUPLICATE_CAPTION_CODE)
    const fixer = OBJECT_NUMBER_FIXERS[OBJECT_DUPLICATE_CAPTION_CODE]
    const plan = fixer.build(diagnostic, fixContext(md))
    expect(plan.patches).toHaveLength(1)
    expect(plan.patches?.[0].kind).toBe('delete-lines')
    expect(plan.patches?.[0].lineStart).toBe(7)
  })

  it('R10 fixture — wrong figure / table / formula numbers are ALL reported', () => {
    const md = [
      '# R10 图表代码公式编号运行时验收',
      '',
      '## 1. 系统设计',
      '',
      '![系统架构图](../../assets/a.png)',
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
      '```python',
      'print(1)',
      '```',
      '',
      '$$',
      'E = mc^2',
      '$$',
      '',
      '（9-9）',
      '',
      '## 2. 实验结果',
      '',
      '![实验结果](../../assets/b.png)',
      '',
      '表 7-7 实验结果',
      '',
      '| 方法 | 准确率 |',
      '|---|---|',
      '| A | 95% |',
      '',
      '```js',
      'const x = 1',
      '```',
      '',
      '$$',
      'a = b',
      '\\tag{9-9}',
      '$$',
      '',
    ].join('\n')
    const out = computeObjectNumberDiagnosticFacts({
      markdown: md,
      documentKey: 'doc.md',
      facts: facts('source'),
    })
    const mismatches = out.filter(d => d.code === OBJECT_NUMBER_CHAPTER_MISMATCH_CODE)
    const targets = mismatches.map(d => String(d.metadata?.['objectNumberingAfter'] ?? ''))
    expect(targets).toContain('图 1-1 系统架构图')
    expect(targets).toContain('表 2-1 实验结果')
    // Historical equations still produce diagnostics, never source replacements.
    expect(targets).not.toContain('（1-1）')
    expect(targets.filter(target => target === '')).toHaveLength(2)
    const legacy = mismatches.find(d => d.metadata?.objectNumberingBefore === '\\tag{9-9}')!
    expect(legacy.metadata?.objectNumberingAfter).toBe('')
    expect(OBJECT_NUMBER_FIXERS[legacy.code].build(legacy, fixContext(md)).patches).toBeUndefined()
    // Standalone equation labels are just as protected as authored tags.
    for (const diagnostic of mismatches.filter(d => d !== legacy)) {
      const plan = OBJECT_NUMBER_FIXERS[diagnostic.code].build(diagnostic, fixContext(md))
      if (diagnostic.metadata?.objectNumberingBefore === '（9-9）') {
        expect(plan.blockers?.[0]?.code).toBe('NOT_APPLICABLE')
        expect(plan.patches).toBeUndefined()
        continue
      }
      expect(plan.blockers, diagnostic.message).toBeUndefined()
      expect(plan.patches?.length, diagnostic.message).toBe(1)
    }
  })

  it('R10 — number repairs are labelled 修复编号', async () => {
    const { describeFixCapability } = await import('./document-diagnostic-fix-v2')
    expect(describeFixCapability(OBJECT_NUMBER_CHAPTER_MISMATCH_CODE).label).toBe('修复编号')
    expect(describeFixCapability('OBJECT_SOURCE_RENDER_CONFLICT').label).toBe('修复编号')
  })

  it('validates an existing number even in SOURCE mode with a stale adopted ledger', () => {
    const md = ['# 文档', '## 1. 系统设计', '', '![图](a.png)', '', '图 9-9 系统架构图'].join('\n')
    const globalConfigs: ObjectNumberingConfigs = {
      figure: { ...configs().figure, preset: 'global', scope: undefined },
      table: { ...configs().table, preset: 'global', scope: undefined },
      code: { ...configs().code, preset: 'global', scope: undefined },
      formula: { ...configs().formula, preset: 'global', scope: undefined },
    }
    const baseFacts = { ...facts('source'), configs: globalConfigs }
    const first = computeObjectNumberDiagnosticFacts({ markdown: md, documentKey: 'doc.md', facts: baseFacts })
    const identity = String(first.find(d => d.category === 'figure')?.metadata?.['objectSourceIdentity'] ?? '')
    expect(identity).not.toBe('')
    const out = computeObjectNumberDiagnosticFacts({
      markdown: md,
      documentKey: 'doc.md',
      facts: {
        ...baseFacts,
        // A stale ledger must never suppress the real number validation.
        ownership: {
          [identity]: {
            identity,
            kind: 'figure',
            ownership: 'adopted',
            numberText: '1',
            title: '系统架构图',
            updatedAt: 1,
          },
        },
      },
    })
    const hit = out.find(d => d.code === 'OBJECT_SOURCE_RENDER_CONFLICT')
    expect(hit).toBeDefined()
    expect(hit?.message).toContain('9-9')
    expect(hit?.message).toContain('1')
    expect(hit?.metadata?.['objectNumberingAfter']).toBe('图 1 系统架构图')
  })

  it('stays silent for an object kind whose numbering is OFF', () => {
    const md = ['# 文档', '## 第一章', '', '![图](a.png)', '', '图 9-9 系统架构图'].join('\n')
    const disabled: ObjectNumberingConfigs = {
      ...configs(),
      figure: { ...configs().figure, enabled: false },
    }
    const out = computeObjectNumberDiagnosticFacts({
      markdown: md,
      documentKey: 'doc.md',
      facts: { ...facts('source'), configs: disabled },
    })
    expect(out.filter(d => d.category === 'figure')).toHaveLength(0)
  })
})

it('rejects stale duplicate when body, document or image changed', () => {
  const md = '# Doc\n## Chapter\n\n![](a.png)\n\n图 1-1 原图\n\n图 1-1 原图'
  const d = computeObjectNumberDiagnosticFacts({markdown:md,documentKey:'doc.md',facts:facts()}).find(x=>x.code===OBJECT_DUPLICATE_CAPTION_CODE)!
  for (const ctx of [fixContext(md.replace(/图 1-1 原图$/, '不可删除的正文')), fixContext(md.replace('a.png','b.png')), {...fixContext(md), documentKey:'other.md'}]) {
    expect(OBJECT_NUMBER_FIXERS[d.code].build(d,ctx).blockers?.[0].code).toBe('STALE_SOURCE')
  }
})
