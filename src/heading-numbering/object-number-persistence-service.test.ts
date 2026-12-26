import { captionActions } from '../modules/numbering-actions'
import { exportNumbers, numberHtmlFragment } from './numbered-native-export'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { PluginSettings } from '@typora-community-plugin/core'
import type { InkChapterSettings } from '../settings/settings-model'
import type { HeadingNumberingSettings } from './heading-types'
import { getPresetLevels } from './presets'
import {
  ObjectNumberPersistenceService,
  type ObjectNumberPersistenceDeps,
} from './object-number-persistence-service'
import { createDefaultObjectNumberPersistenceConfig } from './object-number-persistence-settings'
import { defaultObjectNumberingSettings } from './object-numbering-settings'
import type { ObjectNumberingConfigs } from './object-number-persistence'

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

function objectConfigs(): ObjectNumberingConfigs {
  const base = defaultObjectNumberingSettings().types
  return {
    figure: { ...base.figure, preset: 'chapter-dash' },
    table: { ...base.table, preset: 'chapter-dash' },
    code: { ...base.code, preset: 'chapter-dash' },
    formula: { ...base.formula, enabled: true, preset: 'chapter-dash' },
  }
}

interface Harness {
  service: ObjectNumberPersistenceService
  writes: string[]
  markdown: () => string
  setMarkdown: (value: string) => void
  setDocumentKey: (key: string) => void
  setFilePath: (file: string | null) => void
  fireEdit: () => void
  fireSave: () => void
  fireStructure: () => void
  exported: Array<{ fileName: string; content: string }>
}

function createHarness(initial: string, fresh = false, automaticWriteRevision?: () => number | null, configs = objectConfigs()): Harness {
  const store: Record<string, unknown> = {
    objectNumberingPersistence: fresh ? createDefaultObjectNumberPersistenceConfig() : {
      schemaVersion: 1, global: { storageMode: 'render', syncTiming: 'manual', existingCaptionPolicy: 'detect-only' },
      documentOverrides: {}, ownership: {},
    },
  }
  const settings = {
    get: (key: string) => store[key],
    set: (key: string, value: unknown) => { store[key] = value },
    save: () => Promise.resolve(),
  } as unknown as PluginSettings<InkChapterSettings>

  let markdown = initial
  let documentKey = 'docs/doc.md'
  let filePath: string | null = 'D:/vault/docs/doc.md'
  const writes: string[] = []
  const exported: Array<{ fileName: string; content: string }> = []
  const editListeners: Array<() => void> = []
  const saveListeners: Array<() => void> = []
  const structureListeners: Array<() => void> = []

  const deps: ObjectNumberPersistenceDeps = {
    settings, automaticWriteRevision,
    getDocumentKey: () => documentKey,
    getMarkdown: () => markdown,
    getHeadingSettings: () => headingSettings(),
    getSourceOverrideEntries: () => ({ entries: [], counterPolicy: 'skip' }),
    getObjectNumberingConfigs: () => configs,
    getActiveFilePath: () => filePath,
    reloadContentPreservingUndo: (next: string) => {
      writes.push(next)
      markdown = next
      for (const listener of editListeners) listener()
    },
    writeExportFile: (fileName: string, content: string) => {
      exported.push({ fileName, content })
      return fileName
    },
    onEditorEdit: (listener) => {
      editListeners.push(listener)
      return () => {
        const index = editListeners.indexOf(listener)
        if (index >= 0) editListeners.splice(index, 1)
      }
    },
    onBeforeSave: (listener) => {
      saveListeners.push(listener)
      return () => {
        const index = saveListeners.indexOf(listener)
        if (index >= 0) saveListeners.splice(index, 1)
      }
    },
    onHeadingStructureChange: (listener) => {
      structureListeners.push(listener)
      return () => {
        const index = structureListeners.indexOf(listener)
        if (index >= 0) structureListeners.splice(index, 1)
      }
    },
  }

  const service = new ObjectNumberPersistenceService(deps)
  service.start()

  return {
    service,
    writes,
    markdown: () => markdown,
    setMarkdown: value => { markdown = value },
    setDocumentKey: value => { documentKey = value },
    setFilePath: value => { filePath = value },
    fireEdit: () => { for (const listener of editListeners) listener() },
    fireSave: () => { for (const listener of saveListeners) listener() },
    fireStructure: () => { for (const listener of structureListeners) listener() },
    exported,
  }
}

const BASE = ['# 文档', '## 第一章', '', '![示例图片](assets/example.png)'].join('\n')

it('resolves numbering once from the registry buffer and refuses stale text before reading settings', () => {
  const h = createHarness(BASE)
  const read = vi.spyOn(h.service['deps'],'getMarkdown')
  const rules = vi.spyOn(h.service['deps'],'getObjectNumberingConfigs')
  try {
    expect(h.service.getObjectRegistry(BASE)?.objects[0].kind).toBe('figure')
    expect(read).toHaveBeenCalledOnce()
    expect(rules).toHaveBeenCalledOnce()
    expect(rules).toHaveBeenCalledWith(BASE)
    const next = BASE.replace('示例图片','新图')
    h.setMarkdown(next)
    expect(h.service.getObjectRegistry(BASE)).toBeNull()
    expect(rules).toHaveBeenCalledOnce()
    expect(h.service.getObjectRegistry(next)?.objects[0].kind).toBe('figure')
    expect(rules).toHaveBeenLastCalledWith(next)
  } finally { h.service.dispose() }
})

describe('per-kind automatic maintenance', () => {
  const md = ['# Book','## Alpha', '[图 9-1](#fig-a "ic:ref")、[表 8-1](#tab-a "ic:ref")',
    '![说明](pic.png)','[图 9-1 结果](#fig-a "ic:figure")',
    '[表 8-1 参数](#tab-a "ic:table")','| A | B |\n| --- | --- |\n| 1 | 2 |'].join('\r\n\r\n')
  it.each([0,1,2,3,4,5,6,7])('preserves the exact inactive ranges and plans the other kind (mask %i)', mask => {
    const configs = objectConfigs()
    Object.assign(configs.figure, { maintainNumbering: !!(mask & 1), showNumbering: !!(mask & 2), checkNumbering: !!(mask & 4) })
    const h = createHarness(md, false, undefined, configs)
    h.service.setSettings({ storageMode:'source', existingCaptionPolicy:'preserve', syncTiming:'save', codeOnly:false })
    expect(h.service.getObjectRegistry()!.objects[0].proposedCaption).toContain('1-1')
    h.fireSave()
    const next = md.replaceAll('8-1','1-1')
    expect(h.writes).toEqual([mask & 1 ? next.replaceAll('9-1','1-1') : next])
    h.fireSave()
    expect(h.writes).toHaveLength(1)
    h.service.dispose()
  })
  it('does not activate a disabled kind or bypass code-only writes', () => {
    const configs = objectConfigs()
    Object.assign(configs.figure, { enabled:false, maintainNumbering:true })
    const h = createHarness(md, false, undefined, configs)
    h.service.setSettings({ storageMode:'source', existingCaptionPolicy:'preserve', syncTiming:'save', codeOnly:true })
    h.fireSave()
    expect(h.writes).toEqual([])
    h.service.setSettings({ codeOnly:false })
    h.fireSave()
    expect(h.writes).toEqual([md.replaceAll('8-1','1-1')])
    h.service.dispose()
  })
})

describe('document object registry', () => {
  it('resolves repeated resources by token, not by name, hash or line, across mixed line breaks', () => {
    const image = '![🌲](same.png "title")'
    const md = '# 标题\r\n\r\n' + image + '  ' + image + '  \r\n\n正文 ![行内](same.png)\r\n\r\n![尾图](\r\nsame.png)'
    const h = createHarness(md)
    const view = h.service.getObjectRegistry()!
    const [first, second, last] = view.objects
    expect(view.objects).toHaveLength(3)
    expect(first.runtimeKey).not.toBe(second.runtimeKey)
    expect(view.at(md.indexOf(image))).toBe(first)
    expect(view.at(first.sourceRange.end)).toBeUndefined()
    expect(view.at(md.lastIndexOf(image))).toBe(second)
    expect(view.at(md.indexOf('行内'))).toBeUndefined()
    expect(md.slice(second.sourceRange.start, second.sourceRange.end)).toBe(image)
    expect(md.slice(last.sourceRange.start, last.sourceRange.end)).toBe('![尾图](\r\nsame.png)')
    expect(last.sourceRange.endLine).toBe(last.sourceRange.startLine + 1)
    expect(h.writes).toEqual([])
    h.service.dispose()
  })

  it('keeps stale numbers bound across blank lines without crossing another paragraph', () => {
    const table = '| A |\r\n| --- |\r\n| B |'
    const md = '# Book\r\n## Intro\n\n表 9-8  名称  \r\n \r\n\n\n' + table + '\n\n表 9-9 不跨越\n\n正文\n\n' + table
    const h = createHarness(md)
    const view = h.service.getObjectRegistry()!
    const [first, second] = view.objects
    expect(first).toMatchObject({ name:'名称', binding:'candidate', headingLine:2,
      effectiveNumber:'9-8', proposedCaption:'表 1-1  名称  ', numbering:{ chapterMismatch:true } })
    expect(view.at(md.indexOf('名称'))).toBe(first)
    expect(view.at(md.indexOf(table))).toBe(first)
    expect(second.captionRange).toBeUndefined()
    expect(view.at(md.indexOf('正文'))).toBeUndefined()
    expect(h.markdown()).toBe(md)
    h.service.dispose()
  })

  it('counts a diagram once in the code sequence and keeps author math untouched', () => {
    const md = ['# Book','## Intro','~~~mermaid\ngraph TD; A-->B\n~~~','~~~js\n![example](x)\n~~~',
      '$$\nx \\tag{42}\n$$', '![实际](x)'].join('\n\n')
    const h = createHarness(md)
    const view = h.service.getObjectRegistry()!
    expect(view.objects.map(o => o.kind)).toEqual(['diagram','code','formula','figure'])
    expect(view.objects.map(o => o.numbering.expected?.numberText)).toEqual(['1-1','1-2','1-1','1-1'])
    expect(view.objects[2]).toMatchObject({ binding:'author-tag', effectiveNumber:'42' })
    expect(view.objects[2].proposedCaption).toBeUndefined()
    expect(h.service.getStatusSummary().objectsByKind).toEqual({code:2, formula:1, figure:1, table:0})
    expect(h.writes).toEqual([])
    h.service.dispose()
  })

  it('reuses only presentation data across table choices, never source offsets or edit handles', () => {
    const before='---\ninkchapter:\n  version: 1\n  typography:\n    tableStyle: grid\n---\n\n'+BASE
    const h=createHarness(before)
    const view=h.service.getObjectRegistry()!
    const next=before.replace('grid','three-line')
    h.setMarkdown(next);h.fireStructure()
    expect(h.service.getObjectPresentation()?.objects).toBe(view.objects)
    expect(view.owns(view.objects[0],next)).toBe(false)
    expect(h.service.getObjectRegistry(before)).toBeNull()
    const rebound=h.service.getObjectRegistry()!
    expect(rebound.objects[0].runtimeKey).not.toBe(view.objects[0].runtimeKey)
    expect(rebound.owns(rebound.objects[0],next)).toBe(true)
    h.setMarkdown(before+'\n\n![](second.png)')
    expect(h.service.getObjectPresentation()?.objects).toHaveLength(2)
    h.setDocumentKey('other.md')
    expect(h.service.getObjectPresentation()?.objects).not.toBe(rebound.objects)
    h.service.dispose()
    expect(h.service.getObjectPresentation()).toBeNull()
  })

  it('rejects stale lookups after edits, undo, silent buffer changes, switches and disposal', () => {
    const h = createHarness(BASE)
    const view = h.service.getObjectRegistry()!
    const [item] = view.objects
    const source = { documentKey:'docs/doc.md', sourceRevision:0, markdown:BASE }
    expect(view.resolve(item.runtimeKey, source)).toBe(item)
    expect(view.resolve(item.runtimeKey, { ...source, sourceRevision:1 })).toBeUndefined()
    expect(view.resolve(item.runtimeKey, { ...source, markdown:BASE + 'x' })).toBeUndefined()
    expect(view.resolve(item.runtimeKey, { ...source, documentKey:'other' })).toBeUndefined()
    expect(h.service.getObjectRegistry()).toBe(view)
    h.setMarkdown(BASE + 'x'); h.fireEdit(); h.setMarkdown(BASE); h.fireEdit()
    const restored = h.service.getObjectRegistry()!
    expect(restored.objects[0].runtimeKey).not.toBe(item.runtimeKey)
    h.setMarkdown(BASE + '\n\n![](b)')
    const fresh = h.service.getObjectRegistry()!
    expect(fresh.objects).toHaveLength(2)
    h.setDocumentKey('docs/other.md')
    expect(h.service.getObjectRegistry()).not.toBe(fresh)
    h.service.dispose()
    expect(h.service.getObjectRegistry()).toBeNull()
    expect(h.writes).toEqual([])
  })
})

describe('R10 object number persistence service', () => {
  it('keeps the requested caption kind separate and never writes the plan', () => {
    const h = createHarness(BASE + '\n\n~~~js\n![](ignored.png)\n~~~\n\n| Label |\n|---|\n| Value |')
    for (const kind of ['figure','table','code'] as const) {
      const [facts] = captionActions(kind,() => h.service)
      expect(facts.execute({}).items).toMatchObject([{ kind, ordinal: 0 }])
    }
    expect(h.writes).toEqual([])
    h.service.dispose()
  })
  it('a fresh save authorizes code only and does not replace user captions', () => {
    const h = createHarness('# Book\n## Body\n\n![](pic.png)\n\n```js\n1\n```\n\ntext\n\nListing 9-9 User\n\n~~~\n2\n~~~', true)
    h.fireSave()
    expect(h.markdown()).toContain('代码 1-1\n\n```js')
    expect(h.markdown()).toContain('Listing 9-9 User')
    expect(h.markdown()).not.toContain('图 1-1')
    h.fireSave()
    expect(h.writes).toHaveLength(1)
  })
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it.each(['structure', 'document-key', 'other-vault', 'unbound'] as const)('rejects a delayed write before the switch event: %s', trigger => {
    const h = createHarness('# Old\n## Section')
    h.service.setSettings({ storageMode: 'source', existingCaptionPolicy: 'adopt', syncTiming: 'edit' }, 'global')
    const enqueue = trigger === 'structure' ? h.fireStructure : h.fireEdit
    enqueue()
    const next = '# New\n## Next\n\n![Example](picture.png)'
    if (trigger === 'other-vault') h.setFilePath('D:/other/docs/doc.md')
    else if (trigger === 'unbound') h.setFilePath(null)
    else h.setDocumentKey('another/doc.md')
    h.setMarkdown(next)
    vi.advanceTimersByTime(500)
    expect(h.writes).toEqual([])
    expect(h.markdown()).toBe(next)
    if (trigger === 'unbound') h.setFilePath('D:/vault/docs/doc.md')
    enqueue()
    vi.advanceTimersByTime(500)
    expect(h.writes).toHaveLength(1)
    expect(h.markdown()).toContain('图 1-1')
  })

  it.each(['fireStructure','fireEdit'] as const)('invalidates both pre-handoff and delegated timers: %s', trigger => {
    let epoch: number | null = 0
    const h = createHarness('# Book\n## Chapter\n\n![x](x.png)',false,() => epoch)
    h.service.setSettings({ storageMode:'source',existingCaptionPolicy:'adopt',syncTiming:'edit' },'global')
    h[trigger](); epoch = 1
    vi.advanceTimersByTime(500)
    expect(h.writes).toEqual([])
    epoch = null; h[trigger](); epoch = 2
    vi.advanceTimersByTime(500)
    expect(h.writes).toEqual([])
    h[trigger]()
    vi.advanceTimersByTime(500)
    expect(h.writes).toHaveLength(1)
  })

  it('recalculates the same ordered objects moved past an unchanged chapter boundary once', () => {
    const group = ['![说明](pic.png)','[图 1-1 结果](#fig-a "ic:figure")',
      '[表 1-1 参数](#tab-a "ic:table")','| A | B |\n| --- | --- |\n| 1 | 2 |',
      '[代码 1-1 流程](#lst-a "ic:code")','~~~js\nx()\n~~~',
      '$$\nx=1\n$$','[模型](#eq-a "ic:equation")'].join('\n\n')
    const intro = '## Alpha\n\n[图 1-1](#fig-a "ic:ref")、[1-1](#tab-a "ic:number")、[代码 1-1](#lst-a "ic:ref")、[(1-1)](#eq-a "ic:eqref")、[自写](#tab-a)'
    const before = [intro,group,'## Beta','正文'].join('\n\n')
    const moved = [intro,'## Beta',group,'正文'].join('\n\n')
    const h = createHarness(before)
    h.service.setSettings({ storageMode:'source',existingCaptionPolicy:'preserve',syncTiming:'edit',codeOnly:false })
    h.service.markCommitted(before)
    h.setMarkdown(moved)
    h.fireEdit()
    vi.advanceTimersByTime(1400)
    expect(h.writes).toEqual([moved.replaceAll('1-1','2-1')])
    h.setMarkdown(h.markdown().replace('正文','新正文'))
    h.fireEdit()
    vi.advanceTimersByTime(1000)
    expect(h.writes).toHaveLength(1)
    h.service.dispose()
  })

  it.each(['changed','unchanged','handoff','document','manual','save','disposed'])('validates source-mode exit: %s', scenario => {
    const before = '## Alpha\n\n[代码 9 示例](#lst-a "ic:code")\n\n~~~js\nx()\n~~~'
    let epoch = 1
    const h = createHarness(before,false,() => epoch)
    h.service.setSettings({storageMode:'source',existingCaptionPolicy:'preserve',syncTiming:
      scenario === 'manual' || scenario === 'save' ? scenario : 'edit'},'global')
    h.service.sourceViewChanged(true)
    const moved = before.replace('[代码','## Beta\n\n[代码')
    if (scenario !== 'unchanged') h.setMarkdown(moved)
    h.fireEdit()
    vi.advanceTimersByTime(800)
    expect(h.writes).toEqual([])
    if (scenario === 'handoff') epoch++
    if (scenario === 'document') h.setDocumentKey('another.md')
    if (scenario === 'disposed') h.service.dispose()
    h.service.sourceViewChanged(false)
    vi.advanceTimersByTime(950)
    expect(h.writes).toEqual(scenario === 'changed' ? [moved.replace('代码 9','代码 2-1')] : [])
    h.service.dispose()
  })

  it('writes captions once and then reports UNCHANGED', () => {
    const harness = createHarness(BASE)
    const first = harness.service.writeObjectNumbersToSource()
    expect(first.status).toBe('APPLIED')
    expect(harness.markdown()).toContain('图 1-1')
    expect(harness.writes).toHaveLength(1)

    const second = harness.service.resynchronizeAll()
    expect(second.status).toBe('UNCHANGED')
    expect(second.patchCount).toBe(0)
    expect(harness.writes).toHaveLength(1)
  })

  it('reports SKIPPED outside source mode', () => {
    const harness = createHarness(BASE)
    const result = harness.service.resynchronizeAll()
    expect(result.status).toBe('SKIPPED')
    expect(result.detail).toContain('NOT_SOURCE_MODE')
  })

  it('writes figure + table + code in one pass and numbers math only in the copy', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '',
      '![图](a.png)',
      '',
      '| 方法 | 准确率 |',
      '|---|---|',
      '',
      '```js',
      'const a = 1',
      '```',
      '',
      '$$',
      'E=mc^2',
      '$$',
    ].join('\n')
    const harness = createHarness(md)
    const result = harness.service.writeObjectNumbersToSource()
    expect(result.status).toBe('APPLIED')
    const out = harness.markdown()
    expect(out).toContain('图 1-1')
    expect(out).toContain('表 1-1')
    expect(out).toContain('代码 1-1')
    expect(out).not.toContain('（1-1）')
    expect(out.endsWith('$$\nE=mc^2\n$$')).toBe(true)
    expect(harness.service.materializeNumberedMarkdown(out).objectPlan.nextMarkdown).toContain('（1-1）')
  })

  it('auto-syncs on edit only when the object structure changes', () => {
    const harness = createHarness(BASE)
    harness.service.setSettings({ storageMode: 'source', existingCaptionPolicy: 'adopt', syncTiming: 'edit' })
    harness.service.writeObjectNumbersToSource()
    const writesAfterManual = harness.writes.length

    // body typing: no structure change -> no write
    harness.setMarkdown(`${harness.markdown()}\n\n普通正文`)
    harness.fireEdit()
    vi.advanceTimersByTime(500)
    expect(harness.writes).toHaveLength(writesAfterManual)

    // new figure -> one write
    harness.setMarkdown(`${harness.markdown()}\n\n![](b.png)`)
    harness.fireEdit()
    vi.advanceTimersByTime(500)
    expect(harness.writes.length).toBeGreaterThan(writesAfterManual)
  })

  it('removes managed captions only', () => {
    const md = [
      '# 文档',
      '## 第一章',
      '',
      '![](a.png)',
      '',
      '图 1-1',
    ].join('\n')
    const harness = createHarness(md)
    harness.service.writeObjectNumbersToSource()
    expect(harness.markdown()).toContain('图 1-1')
    const removed = harness.service.removeManagedCaptions()
    expect(removed.status).toBe('APPLIED')
    expect(harness.markdown()).not.toContain('图 1-1')
  })

  it('reports SKIPPED for remove when the ledger is empty', () => {
    const harness = createHarness(BASE)
    const removed = harness.service.removeManagedCaptions()
    expect(removed.status).toBe('SKIPPED')
    expect(removed.detail).toContain('NO_OWNERSHIP')
  })

  it('exports a numbered copy including heading numbers without touching the document', () => {
    const harness = createHarness(BASE)
    const result = harness.service.exportNumberedMarkdown()
    expect(result.ok).toBe(true)
    expect(result.fileName).toBe('doc.numbered.md')
    expect(harness.exported).toHaveLength(1)
    const content = harness.exported[0].content
    expect(content).toContain('## 1. 第一章')
    expect(content).toContain('图 1-1')
    expect(harness.markdown()).toBe(BASE)
  })

  it.each(['\r', '\n', '\r\n'])('keeps code, reference images and table columns aligned on %j through save and export', eol => {
    const fence = ['~~~ts','one','two','~~~'].join(eol)
    const md = ['# Book','## Body','','![Sample][asset]','',fence,'','| Name | Amount |','| :--- | ---: |','| A | 3 |','','[asset]: pic.png'].join(eol)
    const h = createHarness(md, true)
    const plan = exportNumbers(md, h.service.materializeNumberedMarkdown(md))
    expect(plan.headings.some(h => h.prefix)).toBe(false)
    expect(plan.figures).toHaveLength(1)
    expect(plan.fences.map(f => f.body)).toEqual(['one\ntwo'])
    expect(plan.columns).toEqual([['left', 'right']])
    expect(h.markdown()).toBe(md)
    h.fireSave()
    expect(h.markdown()).toContain('代码 1-1' + eol + eol + fence)
    expect(h.markdown()).toContain('[asset]: pic.png')
    expect(h.markdown().split(eol).join('')).not.toMatch(/[\r\n]/)
    const saved = h.markdown()
    h.fireSave()
    expect(h.markdown()).toBe(saved)
  })

  it('restores lost object destinations only from a verified full export, keeping ordinary links intact', () => {
    const md = ['# Book','## 1. Body','[图 1-1](#fig-a "ic:ref") 和 [结果](#fig-a "ic:name")',
      '![说明](x.png)','[图 1-1 结果](#fig-a "ic:figure")', '[表 17 参数](#tab-b "ic:table:manual")',
      '| A | B |\n|---|---|\n| 1 | 2 |','[流程](#lst-c "ic:code:none")','~~~js\nx()\n~~~',
      '$$\nx=1\n$$','[模型](#eq-d "ic:equation")'].join('\n\n')
    const h = createHarness(md)
    const plan = exportNumbers(md, h.service.materializeNumberedMarkdown(md))
    const doc = new (require('jsdom').JSDOM)().window.document as Document
    const link = (title: string, text: string) => '<a href="#" title="ic:' + title + '"><span>' + text + '</span></a>'
    const html = '<p>' + link('ref','图 1-1') + ' 和 ' + link('name','结果') + '<a href="#keep">手写</a></p>' +
      '<p><img src="x.png" alt="说明"></p><p>' + link('figure','图 1-1 结果') + '</p><p>' + link('table:manual','表 17 参数') +
      '</p><figure class="table-figure"><table></table></figure><p>' + link('code:none','流程') +
      '</p><pre lang="js">x()</pre><div class="md-math-block">x=1</div><p>' + link('equation','模型') + '</p>'
    const result = doc.createElement('div')
    result.innerHTML = numberHtmlFragment(doc, html, plan)
    expect(result.querySelector('figure#fig-a > figcaption')?.textContent).toBe('图 1-1 结果')
    expect(result.querySelector('table#tab-b > caption')?.textContent).toBe('表 17 参数')
    expect(result.querySelector('figure#lst-c > figcaption + pre')?.textContent).toBe('x()')
    expect(result.querySelector('#eq-d [data-equation-number]')?.textContent).toBe('(1-1)')
    expect(result.querySelectorAll('a[href="#fig-a"]')).toHaveLength(2)
    expect(result.querySelector('a[href="#keep"]')?.textContent).toBe('手写')
    expect(result.innerHTML).not.toContain('ic:')
    expect(() => numberHtmlFragment(doc, html.replace('图 1-1 结果','不同的对象'), plan)).toThrow()
    expect(() => numberHtmlFragment(doc, '<h2 id="fig-a">冲突</h2>' + html, plan)).toThrow()
    expect(h.markdown()).toBe(md)
    expect(h.writes).toHaveLength(0)
  })

  it('refreshes all object references when only the appendix letter changes', () => {
    const before = ['# Book','## Body','## 附录 A 数据','[图 A-1](#fig-a "ic:ref") 和 [(A-1)](#eq-a "ic:eqref")',
      '![说明](x.png)','[图 A-1 结果](#fig-a "ic:figure")','[表 A-1 参数](#tab-a "ic:table")',
      '| X | Y |\n|---|---|\n| 1 | 2 |','[代码 A-1 求解](#lst-a "ic:code")','~~~js\nx()\n~~~',
      '$$\nx=1\n$$','[模型](#eq-a "ic:equation")'].join('\n\n')
    const h = createHarness(before)
    h.service.setSettings({ storageMode:'source',existingCaptionPolicy:'preserve',syncTiming:'edit',codeOnly:false })
    h.service.markCommitted(before)
    const after = before.replace('附录 A','附录 B')
    h.setMarkdown(after)
    h.fireEdit()
    vi.advanceTimersByTime(1400)
    expect(h.writes).toEqual([after.replaceAll('A-1','B-1')])
    const plan = exportNumbers(h.markdown(),h.service.materializeNumberedMarkdown(h.markdown()))
    expect(plan.formulas).toEqual(['(B-1)'])
    expect(plan.links?.definitions.map(item => item.number)).toEqual(Array(4).fill('B-1'))
    h.service.dispose()
  })

  it('restores only the matching duplicate-heading suffix emitted for numeric object ids', () => {
    const md = ['## Body','[图 1-1](#fig-2 "ic:ref")','![说明](x.png)','[图 1-1 结果](#fig-2 "ic:figure")'].join('\n\n')
    const h = createHarness(md)
    const plan = exportNumbers(md,h.service.materializeNumberedMarkdown(md))
    const doc = new (require('jsdom').JSDOM)().window.document as Document
    const html = '<p><a href="#-2" title="ic:ref">图 1-1</a><a href="#-2">普通</a></p>' +
      '<p><img src="x.png"></p><p><a href="#-2" title="ic:figure">图 1-1 结果</a></p>'
    const result = doc.createElement('div')
    result.innerHTML = numberHtmlFragment(doc,html,plan)
    expect(result.querySelector('a[href="#fig-2"]')?.textContent).toBe('图 1-1')
    expect(result.querySelector('a[href="#-2"]')?.textContent).toBe('普通')
    expect(() => numberHtmlFragment(doc,html.replace('#-2','#-3'),plan)).toThrow()
    expect(() => numberHtmlFragment(doc,html.replace('#-2','#fig-12'),plan)).toThrow()
    h.service.dispose()
  })

  it('keeps document overrides isolated per document', () => {
    const harness = createHarness(BASE)
    harness.service.setSettings({ storageMode: 'source' }, 'document')
    expect(harness.service.getSettings().storageMode).toBe('source')
    harness.setDocumentKey('docs/other.md')
    expect(harness.service.getSettings().storageMode).toBe('render')
    harness.setDocumentKey('docs/doc.md')
    expect(harness.service.getSettings().storageMode).toBe('source')
  })

  it('summarises status for the settings card', () => {
    const harness = createHarness(BASE)
    harness.service.writeObjectNumbersToSource()
    const summary = harness.service.getStatusSummary()
    expect(summary.storageMode).toBe('source')
    expect(summary.objectsByKind.figure).toBe(1)
    expect(summary.captionedCount).toBe(1)
  })
})

describe('R11 structure-change stale source number repair', () => {
  const FORMULA_DOC = [
    '# 文档',
    '',
    '## 第一章',
    '',
    '$$',
    'a = 1',
    '$$',
    '',
    '（9-9）',
    '',
  ].join('\n')

  afterEach(() => {
    vi.useRealTimers()
  })

  it('protects standalone formula labels even on explicit manual sync', () => {
    const harness = createHarness(FORMULA_DOC)
    harness.service.setSettings({ storageMode: 'source', existingCaptionPolicy: 'adopt', syncTiming: 'manual' })
    vi.useFakeTimers()
    harness.fireStructure()
    vi.advanceTimersByTime(500)
    expect(harness.writes).toEqual([])
    expect(harness.markdown()).toBe(FORMULA_DOC)
    harness.service.runSync('command-object-resync', 'source')
    expect(harness.writes).toEqual([])
    expect(harness.markdown()).toBe(FORMULA_DOC)
  })

  it('does not auto-repair under detect-only / preserve policies', () => {
    for (const policy of ['detect-only', 'preserve'] as const) {
      const harness = createHarness(FORMULA_DOC)
      harness.service.setSettings({ storageMode: 'source', existingCaptionPolicy: policy, syncTiming: 'manual' })
      vi.useFakeTimers()
      harness.fireStructure()
      vi.advanceTimersByTime(500)
      expect(harness.writes.length).toBe(0)
      expect(harness.markdown()).toBe(FORMULA_DOC)
    }
  })

  it('does not write in render mode', () => {
    const harness = createHarness(FORMULA_DOC)
    harness.service.setSettings({ storageMode: 'render', existingCaptionPolicy: 'adopt', syncTiming: 'manual' })
    vi.useFakeTimers()
    harness.fireStructure()
    vi.advanceTimersByTime(500)
    expect(harness.writes.length).toBe(0)
  })

  it('does not auto-repair a standalone formula label after repeated edits', () => {
    const harness = createHarness(FORMULA_DOC)
    harness.service.setSettings({ storageMode: 'source', existingCaptionPolicy: 'adopt', syncTiming: 'edit' })
    vi.useFakeTimers()
    harness.fireStructure()
    vi.advanceTimersByTime(500)
    expect(harness.writes).toEqual([])
    harness.fireStructure()
    vi.advanceTimersByTime(500)
    expect(harness.writes).toEqual([])
    expect(harness.markdown()).toBe(FORMULA_DOC)
  })
})

it('keeps figure ownership outside a code-only save and removal, including after an unrelated source edit', () => {
  const h = createHarness('# Doc\n\n## A\n\n![甲](a.png)\n')
  h.service.setSettings({ storageMode: 'source', existingCaptionPolicy: 'preserve', codeOnly: false })
  expect(h.service.runSync('save-object').status).toBe('APPLIED')
  const ledger = () => Object.values(h.service.getConfig().ownership['docs/doc.md']).filter(r => r.kind === 'figure')
  const initial = ledger()
  expect(initial).toHaveLength(1)
  h.service.setSettings({ codeOnly: true })
  h.setMarkdown('# Doc\n\n## B\n\n~~~ts\nx()\n~~~\n')
  expect(h.service.runSync('save-object').status).toBe('APPLIED')
  expect(ledger()).toEqual(initial)
  expect(h.service.removeManagedCaptions().status).toBe('APPLIED')
  expect(ledger()).toEqual(initial)
  expect(h.markdown()).toContain('~~~ts\nx()\n~~~')
})

it('checks the authorized kinds again before committing a combined save', () => {
  const h = createHarness('# Doc\n\n## A\n\n![甲](a.png)\n\n~~~ts\nx()\n~~~\n')
  h.service.setSettings({ storageMode: 'source', existingCaptionPolicy: 'preserve', codeOnly: false })
  const plan = h.service.runSync('save-object', 'source', { write: false })
  expect(plan.status).toBe('APPLIED')
  h.setMarkdown(plan.nextMarkdown!)
  h.service.setSettings({ codeOnly: true })
  plan.commitOwnership!(h.markdown())
  expect(Object.values(h.service.getConfig().ownership['docs/doc.md']).map(r => r.kind)).toEqual(['code'])
})

it('does not commit ownership when only planning a save', () => {
  const h = createHarness('# Doc\n## A\n\n![](x)')
  h.service.setSettings({storageMode: 'source', existingCaptionPolicy: 'preserve'})
  const before = h.service.getConfig().ownership
  expect(h.service.runSync('save-object','source',{write:false}).status).toBe('APPLIED')
  expect(h.service.getConfig().ownership).toEqual(before)
  expect(h.writes).toEqual([])
})


it('refreshes only explicit equation references on save, with no formula ownership or math edits', () => {
  const md = ['## A', '$$\nx=1\n$$', '$$\ny=2\n$$', '[模型](#eq-model "ic:equation")',
    '见 [(9)](#eq-model "ic:eqref") 和 [自写](#eq-model)。'].join('\n\n')
  const h = createHarness(md)
  h.service.setSettings({ storageMode:'source', existingCaptionPolicy:'preserve', codeOnly:true })
  expect(h.service.runSync('save-object').patchCount).toBe(0)
  h.service.setSettings({ codeOnly:false })
  expect(h.service.runSync('save-object').patchCount).toBe(1)
  expect(h.writes).toEqual([md.replace('(9)', '(1-2)')])
  expect(Object.values(h.service.getConfig().ownership['docs/doc.md'] ?? {})).toEqual([])
  expect(h.service.runSync('save-object').patchCount).toBe(0)
})

it('synchronizes a native equation label and exports only the original math with a working anchor', () => {
  const md = ['## A','见 [(9)](#eq-ic-first "ic:eqref")。','$$\nx=1\n\\label{eq-ic-first}\n$$'].join('\n\n')
  const h = createHarness(md)
  h.service.setSettings({storageMode:'source',existingCaptionPolicy:'preserve',codeOnly:false})
  expect(h.service.runSync('save-object').patchCount).toBe(1)
  expect(h.writes).toEqual([md.replace('(9)','(1-1)')])
  const plan = exportNumbers(h.markdown(),h.service.materializeNumberedMarkdown(h.markdown()))
  const doc = new (require('jsdom').JSDOM)().window.document as Document
  const html = '<p><a href="#" title="ic:eqref">(1-1)</a></p><div class="md-math-block" id="mathjax-n2">x=1</div>'
  const result = doc.createElement('div')
  result.innerHTML = numberHtmlFragment(doc,html,plan)
  expect(result.querySelector('#eq-ic-first > #mathjax-n2 [data-equation-number]')?.textContent).toBe('(1-1)')
  expect(result.querySelector('a')?.getAttribute('href')).toBe('#eq-ic-first')
  expect(result.querySelector('figcaption,caption,[role=caption]')).toBeNull()
  expect(result.innerHTML).not.toContain('ic:eqref')
  h.service.dispose()
})

it('shares missing professional prefixes between web and Word while leaving source mode and saved labels intact',()=>{
  const md='# Book\n\n## Body\n\n## 2. Existing\n'
  const h=createHarness(md)
  const snapshot=h.service.materializeNumberedMarkdown(md)
  const plan=exportNumbers(md,snapshot,'professional')
  expect(plan.headings.map(h=>h.prefix)).toEqual(['','1. ',''])
  const doc=new (require('jsdom').JSDOM)().window.document as Document
  const html='<h1>Book</h1><h2>Body</h2><h2>2. Existing</h2>'
  expect(numberHtmlFragment(doc,html,plan)).toBe('<h1>Book</h1><h2>1. Body</h2><h2>2. Existing</h2>')
  expect(numberHtmlFragment(doc,html,exportNumbers(md,snapshot))).toBe(html)
  expect(exportNumbers(md,{...snapshot,showHeadingNumbers:false},'professional').headings).toEqual([])
  expect(h.markdown()).toBe(md)
})
