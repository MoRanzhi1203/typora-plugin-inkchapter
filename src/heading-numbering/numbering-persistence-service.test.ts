import { headingFactActions } from '../modules/heading-source-actions'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { PluginSettings } from '@typora-community-plugin/core'
import type { InkChapterSettings } from '../settings/settings-model'
import type { HeadingNumberingSettings } from './heading-types'
import { getPresetLevels, PRESET_LIST } from './presets'
import {
  NumberingPersistenceService,
  computeHeadingStructureSignature,
  hashMarkdown,
  type NumberingPersistenceDeps,
} from './numbering-persistence-service'
import { createDefaultNumberingPersistenceConfig } from './numbering-persistence-settings'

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

interface Harness {
  service: NumberingPersistenceService
  settings: PluginSettings<InkChapterSettings>
  writes: string[]
  sourceWriteInvalidations: () => number
  markdown: () => string
  setMarkdown: (value: string) => void
  setDocumentKey: (key: string) => void
  setFilePath: (file: string | null) => void
  fireEdit: () => void
  fireSave: () => void
  fireSwitch: () => void
  exported: Array<{ fileName: string; content: string }>
}

function createHarness(
  initial: string,
  options: { editorRevision?: () => number | null; automaticWriteRevision?: () => number | null; documentStyle?: boolean; beforeOverrides?: () => void; heading?: Partial<HeadingNumberingSettings>; failWrite?: boolean; onWritten?: () => void; history?: { index: number; commandStack: object[]; generation: number } } = {},
): Harness {
  const store: Record<string, unknown> = {
    numberingPersistence: createDefaultNumberingPersistenceConfig(),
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
  let sourceWriteInvalidations = 0
  const exported: Array<{ fileName: string; content: string }> = []
  const editListeners: Array<() => void> = []
  const saveListeners: Array<() => void> = []
  const switchListeners: Array<() => void> = []

  const deps: NumberingPersistenceDeps = {
    prefixStorage: () => localStorage,
    settings,
    automaticWriteRevision: options.automaticWriteRevision,
    editorRevision: options.editorRevision,
    getDocumentKey: () => documentKey,
    history: () => options.history,
    getMarkdown: () => markdown,
    getHeadingSettings: () => headingSettings(options.heading),
    shouldUseAdaptiveDocumentStyle: () => options.documentStyle === true,
    getSourceOverrideEntries: () => { options.beforeOverrides?.(); return { entries: [], counterPolicy: 'skip' } },
    getActiveFilePath: () => filePath,
    reloadContentPreservingUndo: (next: string) => {
      if (options.failWrite) throw new Error('EDITOR_WRITE_UNAVAILABLE')
      if (options.history) options.history.commandStack[++options.history.index] = {}
      writes.push(next)
      markdown = next
      options.onWritten?.()
      // Typora fires the edit event for our own write — prove the guard holds.
      for (const listener of editListeners) listener()
    },
    onSourceNumberWritten: () => { sourceWriteInvalidations++ },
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
    onDocumentSwitch: (listener) => {
      switchListeners.push(listener)
      return () => {
        const index = switchListeners.indexOf(listener)
        if (index >= 0) switchListeners.splice(index, 1)
      }
    },
  }

  const service = new NumberingPersistenceService(deps)
  service.start()

  return {
    service,
    settings,
    writes,
    sourceWriteInvalidations: () => sourceWriteInvalidations,
    markdown: () => markdown,
    setMarkdown: value => { markdown = value },
    setDocumentKey: value => { documentKey = value },
    setFilePath: value => { filePath = value },
    fireEdit: () => { for (const listener of editListeners) listener() },
    fireSave: () => { for (const listener of saveListeners) listener() },
    fireSwitch: () => { for (const listener of switchListeners) listener() },
    exported,
  }
}

describe('R-new — ownership ledger repair', () => {
  function seedOwnership(
    harness: Harness,
    identity: string,
    record: { ownership: 'inkchapter' | 'adopted' | 'user-preserved' | 'unresolved'; numberText: string },
  ): void {
    const config = harness.settings.get('numberingPersistence' as keyof InkChapterSettings) as unknown as {
      ownership?: Record<string, Record<string, unknown>>
    }
    config.ownership = {
      'docs/doc.md': { [identity]: { identity, updatedAt: 1, ...record } },
    }
    harness.settings.set('numberingPersistence' as keyof InkChapterSettings, config as never)
  }

  it('drops a stale inkchapter record without touching the source (render mode)', () => {
    const harness = createHarness(['# 文档', '## 系统设计'].join('\n'))
    harness.service.setSettings({ storageMode: 'render', existingNumberPolicy: 'adaptive' })
    const identity = harness.service.planCurrent()!.headings.find(h => h.level === 2)!.identity
    seedOwnership(harness, identity, { ownership: 'inkchapter', numberText: '1.' })
    expect(harness.service.getDiagnosticsFacts().ownership[identity]?.ownership).toBe('inkchapter')

    expect(harness.service.repairHeadingOwnership()).toBe(true)
    expect(harness.writes).toHaveLength(0)
    expect(harness.markdown()).toBe(['# 文档', '## 系统设计'].join('\n'))
    expect(harness.service.getDiagnosticsFacts().ownership[identity]).toBeUndefined()
  })

  it('keeps an ownership record that the live source still proves', () => {
    const harness = createHarness(['# 文档', '## 1. 系统设计'].join('\n'))
    harness.service.setSettings({ storageMode: 'render', existingNumberPolicy: 'adaptive' })
    const plan = harness.service.planCurrent()!
    const heading = plan.headings.find(h => h.level === 2)!
    seedOwnership(harness, heading.identity, {
      ownership: 'inkchapter',
      numberText: heading.detected?.numberText ?? '1.',
    })

    expect(harness.service.repairHeadingOwnership()).toBe(true)
    expect(harness.writes).toHaveLength(0)
    const record = harness.service.getDiagnosticsFacts().ownership[heading.identity]
    expect(record?.ownership).toBe('inkchapter')
    expect(record?.numberText).toBe(heading.detected?.numberText)
  })

  it('never re-claims an unproven source number as inkchapter', () => {
    const harness = createHarness(['# 文档', '## 1. 系统设计'].join('\n'))
    harness.service.setSettings({ storageMode: 'render', existingNumberPolicy: 'adaptive' })
    const plan = harness.service.planCurrent()!
    const heading = plan.headings.find(h => h.level === 2)!
    seedOwnership(harness, heading.identity, { ownership: 'inkchapter', numberText: '9.' })

    expect(harness.service.repairHeadingOwnership()).toBe(true)
    const record = harness.service.getDiagnosticsFacts().ownership[heading.identity]
    expect(record?.ownership).toBe('user-preserved')
  })

  it('preserves mixed line endings and refuses ambiguous neighbour matches when clearing a prefix', () => {
    const raw = '# 文稿\r\n正文\n## 2. 甲\r说明\r\n结尾\n'
    const h = createHarness(raw)
    expect(h.service.clearHeadingManualNumberAtLine(3, '甲').status).toBe('APPLIED')
    expect(h.markdown()).toBe(raw.replace('2. 甲', '甲'))
    const twins = createHarness('# 文稿\n## 1. 甲\n正文\n## 2. 甲')
    expect(twins.service.clearHeadingManualNumberAtLine(3, '甲').status).toBe('SKIPPED')
    expect(twins.writes).toHaveLength(0)
  })

  it('keeps the prior write policy when explicit adoption or writing fails', () => {
    const h = createHarness('# 文档\n## 甲', { failWrite: true })
    h.service.setSettings({ storageMode: 'render', existingNumberPolicy: 'detect-only' })
    const before = h.service.getConfig()
    expect(h.service.adoptExistingNumbers().status).toBe('FAILED')
    expect(h.service.getConfig()).toEqual(before)
    expect(h.service.writeNumbersToSource().status).toBe('FAILED')
    expect(h.service.getConfig()).toEqual(before)
  })

  it('never clears another document ledger when the editor changes during removal', () => {
    let switchFile = false
    const h = createHarness('# 文档\n## 甲', { onWritten: () => {
      if (switchFile) { h.setDocumentKey('other.md'); h.setFilePath('D:/vault/other.md') }
    } })
    h.service.writeNumbersToSource()
    h.setDocumentKey('other.md'); h.setFilePath('D:/vault/other.md'); h.setMarkdown('# 文档\n## 甲')
    h.service.writeNumbersToSource()
    const before = h.service.getConfig().ownership['other.md']
    expect(Object.keys(before).length).toBeGreaterThan(0)
    h.setDocumentKey('docs/doc.md'); h.setFilePath('D:/vault/docs/doc.md'); switchFile = true
    const result = h.service.removeManagedNumbers()
    expect(h.service.getConfig().ownership['other.md']).toEqual(before)
    expect(result.ok).toBe(false)
  })

  it('clears ONE confirmed manual prefix in the source and keeps the body', () => {
    const harness = createHarness(['# 文档', '', '## 2. 新插入章节', '', '## 系统设计', ''].join('\n'))
    harness.service.setSettings({ storageMode: 'render' })
    const result = harness.service.clearHeadingManualNumberAtLine(3, '2. 新插入章节')
    expect(result.status).toBe('APPLIED')
    expect(harness.markdown()).toContain('## 新插入章节')
    expect(harness.markdown()).not.toContain('2. 新插入章节')
    expect(harness.markdown()).toContain('## 系统设计')
    expect(harness.markdown().startsWith('# 文档')).toBe(true)
  })

  it('refuses a semantic / ambiguous heading and an unknown line', () => {
    const harness = createHarness(['# 文档', '', '## 3D模型分析', ''].join('\n'))
    harness.service.setSettings({ storageMode: 'render' })
    expect(harness.service.clearHeadingManualNumberAtLine(3, '3D模型分析').status).toBe('SKIPPED')
    expect(harness.service.clearHeadingManualNumberAtLine(9, '不存在').status).toBe('SKIPPED')
    expect(harness.writes).toHaveLength(0)
  })
})

describe('R08 — number persistence runtime service', () => {
  it('pages the same effective heading numbers as the UI and rejects mixed snapshots', () => {
    const h = createHarness('# Title\n' + Array.from({ length: 103 },(_,i) => '## Section ' + i).join('\n'))
    const [facts, conflicts] = headingFactActions(() => h.service)
    const page = facts.execute({})
    expect(page).toMatchObject({ more: true, total: 104, next: 100 })
    expect(page.items).toMatchObject(h.service.planCurrent()!.headings.slice(0,100).map(row => ({
      line: row.line, source: row.detected?.numberText ?? '', expected: row.expectedNumber, effective: row.effectiveNumber,
    })))
    expect(facts.execute({ offset: page.next, snapshot: page.snapshot }).items).toHaveLength(4)
    expect(conflicts.execute({}).total).toBe(h.service.checkConflicts()!.issues.length)
    h.setMarkdown('# Title\n## Different')
    expect(() => facts.execute({ offset: page.next, snapshot: page.snapshot })).toThrow('STALE_PLAN')
    expect(h.writes).toEqual([])
    h.service.dispose()
  })
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it.each(['document-key', 'other-vault', 'unbound', 'reopen'] as const)('rejects a delayed write before the switch event: %s', trigger => {
    const history = { index: -1, generation: 1, commandStack: [] }
    const h = createHarness('# Old\n## Section', { history })
    h.service.setSettings({ storageMode: 'source', existingNumberPolicy: 'adopt', syncTiming: 'edit' }, 'global')
    const enqueue = h.fireEdit
    enqueue()
    const next = '# New\n## Next\n\n![Example](picture.png)'
    if (trigger === 'other-vault') h.setFilePath('D:/other/docs/doc.md')
    else if (trigger === 'unbound') h.setFilePath(null)
    else if (trigger === 'reopen') history.generation++
    else h.setDocumentKey('another/doc.md')
    h.setMarkdown(next)
    vi.advanceTimersByTime(500)
    expect(h.writes).toEqual([])
    expect(h.markdown()).toBe(next)
    if (trigger === 'unbound') h.setFilePath('D:/vault/docs/doc.md')
    enqueue()
    vi.advanceTimersByTime(500)
    expect(h.writes).toHaveLength(1)
    expect(h.markdown()).toContain('## 1. Next')
  })

  it('fills only gaps in the detected grammar while explicit adoption uses the selected preset', () => {
    const h = createHarness('# 文档\n## 第一章 甲\n## 第二章 乙\n## 丙', { documentStyle: true })
    expect(h.service.fillMissingNumbers().ok).toBe(true)
    expect(h.markdown()).toBe('# 文档\n## 第一章 甲\n## 第二章 乙\n## 第三章 丙')
    expect(h.service.adoptExistingNumbers().ok).toBe(true)
    expect(h.markdown()).toBe('# 文档\n## 1. 甲\n## 2. 乙\n## 3. 丙')
  })

  it.each(['other vault', 'reopened file'])('rejects late ownership for identical text in a different session: %s', change => {
    const history = { generation: 1, index: -1, commandStack: [] }
    const h = createHarness('# 文稿\n## 方法', { history })
    const planned = h.service.runSync('save', 'source', undefined, { write: false })
    expect(planned.nextMarkdown).toBe('# 文稿\n## 1. 方法')
    h.setMarkdown(planned.nextMarkdown!)
    if (change === 'other vault') h.setFilePath('D:/elsewhere/docs/doc.md')
    else history.generation++
    planned.commitOwnership!(h.markdown())
    expect(h.service.getDiagnosticsFacts().ownership).toEqual({})
  })

  it('previews the same document grammar that the save transaction writes', () => {
    const harness = createHarness('# 文档\n## 第一章 甲\n## 第二章 乙\n## 丙', { documentStyle: true })
    const preview = harness.service.getPreview().before.at(-1)!
    expect(preview.after).toBe('## 第三章 丙')
    harness.fireSave()
    expect(harness.markdown().split('\n').at(-1)).toBe(preview.after)
  })

  it('writes numbers once and then reports UNCHANGED (idempotent)', () => {
    const harness = createHarness(['# 文档', '## 研究背景'].join('\n'))
    const first = harness.service.writeNumbersToSource()
    expect(first.status).toBe('APPLIED')
    expect(harness.markdown()).toBe(['# 文档', '## 1. 研究背景'].join('\n'))
    expect(harness.writes).toHaveLength(1)

    const second = harness.service.resynchronizeAll()
    expect(second.status).toBe('UNCHANGED')
    expect(harness.writes).toHaveLength(1)
  })

  it('invalidates stale heading projections after an authoritative write', () => {
    const harness = createHarness(['# 文档', '## 研究背景'].join('\n'))
    expect(harness.sourceWriteInvalidations()).toBe(0)
    harness.service.writeNumbersToSource()
    expect(harness.sourceWriteInvalidations()).toBe(1)

    // Idempotent second sync writes nothing → no extra invalidation.
    harness.service.resynchronizeAll()
    expect(harness.sourceWriteInvalidations()).toBe(1)

    // A real repair (wrong source → 6.1-style correction) invalidates again.
    harness.setMarkdown(['# 文档', '## 3.5 研究背景'].join('\n'))
    harness.service.resynchronizeAll()
    expect(harness.sourceWriteInvalidations()).toBe(2)
  })

  it('reports SKIPPED when source mode is not selected', () => {
    const harness = createHarness(['# 文档', '## 研究背景'].join('\n'))
    harness.service.setSettings({ storageMode: 'render' })
    const result = harness.service.resynchronizeAll()
    expect(result.status).toBe('SKIPPED')
    expect(result.detail).toContain('NOT_SOURCE_MODE')
    expect(harness.writes).toHaveLength(0)
  })

  it('adopts existing numbers and never stacks two prefixes', () => {
    const harness = createHarness(['# 文档', '## 1.1 研究背景'].join('\n'))
    const result = harness.service.adoptExistingNumbers()
    expect(result.status).toBe('APPLIED')
    expect(harness.markdown()).toBe(['# 文档', '## 1. 研究背景'].join('\n'))
    harness.service.adoptExistingNumbers()
    expect(harness.markdown()).not.toMatch(/1\.1\s+1\.1/)
  })

  it('does not write when numbering is disabled', () => {
    const harness = createHarness(['# 文档', '## 1 研究背景'].join('\n'), { heading: { enabled: false } })
    harness.service.setSettings({ storageMode: 'source' })
    const result = harness.service.resynchronizeAll()
    expect(result.status).toBe('SKIPPED')
    expect(result.detail).toContain('NUMBERING_DISABLED')
    expect(harness.writes).toHaveLength(0)
  })

  it('removes only plugin-managed numbers', () => {
    const harness = createHarness(['# 文档', '## 研究背景', '## 2.5 手工编号'].join('\n'))
    harness.service.setSettings({ storageMode: 'source', existingNumberPolicy: 'preserve' })
    harness.service.resynchronizeAll()
    expect(harness.markdown()).toContain('## 1. 研究背景')
    expect(harness.markdown()).toContain('## 2.5 手工编号')

    const removed = harness.service.removeManagedNumbers()
    expect(removed.status).toBe('APPLIED')
    expect(harness.markdown()).toContain('## 研究背景')
    expect(harness.markdown()).toContain('## 2.5 手工编号')
  })

  it('restores only the ownership of the verified heading command on native undo and redo', () => {
    const history = { generation: 1, index: -1, commandStack: [] as object[] }
    const original = '# 文稿\n## 1. 甲\n## 乙'
    const h = createHarness(original,{ history })
    const plan = h.service.prepareSourceCommand('fill',original)!
    expect(plan.current()).toBe(true)
    expect(plan.verified(original)).toBe(false)
    expect(h.service.getDiagnosticsFacts().ownership).toEqual({})
    history.commandStack[++history.index] = {}; h.setMarkdown(plan.next)
    expect(plan.verified(plan.next)).toBe(true)
    expect(plan.verified(plan.next)).toBe(false)
    const saved = h.service.getDiagnosticsFacts().ownership
    expect(Object.values(saved).filter(row => row.ownership === 'inkchapter')).toHaveLength(1)
    history.index = -1; h.setMarkdown(original); h.service.reconcileClearHistory()
    expect(h.service.getDiagnosticsFacts().ownership).toEqual({})
    history.index = 0; h.setMarkdown(plan.next); h.service.reconcileClearHistory()
    expect(h.service.getDiagnosticsFacts().ownership).toEqual(saved)
    expect(h.writes).toEqual([])
  })
  it('replays adoption and clear separately, without claiming the previous manual prefix', () => {
    const history = { generation: 1, index: -1, commandStack: [] as object[] }
    const original = '# 文稿\n## 1. 甲\n## 乙'
    const h = createHarness(original, { history })
    h.service.adoptExistingNumbers()
    const adopted = h.markdown(), owned = h.service.getDiagnosticsFacts().ownership
    h.service.removeManagedNumbers()
    const cleared = h.markdown()
    const replay = (text: string, index: number) => {
      h.setMarkdown(text); history.index = index
      h.service.reconcileClearHistory()
      return h.service.getDiagnosticsFacts().ownership
    }
    expect(replay(adopted, 0)).toEqual(owned)
    expect(replay(original, -1)).toEqual({})
    expect(replay(adopted, 0)).toEqual(owned)
    expect(replay(cleared, 1)).toEqual({})
    expect(h.writes).toEqual([adopted, cleared])
  })

  it('follows the exact native clear command through undo and redo, never a typed replica', () => {
    const cursor = { index: -1, commandStack: [] as object[], generation: 1 }
    const h = createHarness('# 文档\n## 研究背景\n## 2.5 手工编号', { history: cursor })
    h.service.setSettings({ storageMode: 'source', existingNumberPolicy: 'preserve' })
    h.service.resynchronizeAll()
    const managed = h.markdown()
    const owners = h.service.getConfig().ownership
    expect(h.service.removeManagedNumbers().status).toBe('APPLIED')
    const clean = h.markdown()
    const replay = (text: string, index: number) => {
      h.setMarkdown(text)
      cursor.index = index
      h.service.reconcileClearHistory()
      return h.service.getStatusSummary().managedCount
    }
    expect(replay(managed + '!', 0)).toBe(0)
    expect(replay(managed, 0)).toBe(1)
    expect(h.service.getConfig().ownership).toEqual(owners)
    expect(replay(clean, 1)).toBe(0)
    cursor.commandStack[1] = {}
    expect(replay(managed, 0)).toBe(0)
    expect(h.writes).toHaveLength(2)
  })

  it('does not restore cleared ownership after the same document is reopened', () => {
    const cursor = { index: -1, commandStack: [] as object[], generation: 1 }
    const h = createHarness('# 文档\n## 研究背景', { history: cursor })
    h.service.setSettings({ storageMode: 'source' })
    h.service.resynchronizeAll()
    const managed = h.markdown()
    expect(h.service.removeManagedNumbers().status).toBe('APPLIED')
    cursor.index--
    cursor.generation++
    h.setMarkdown(managed)
    h.service.reconcileClearHistory()
    expect(h.service.getStatusSummary().managedCount).toBe(0)
  })

  it('reports SKIPPED for remove when there is no ledger', () => {
    const harness = createHarness(['# 文档', '## 1 研究背景'].join('\n'))
    const result = harness.service.removeManagedNumbers()
    expect(result.status).toBe('SKIPPED')
    expect(result.detail).toContain('NO_OWNERSHIP')
  })

  it('exports a numbered copy without touching the original document', () => {
    const original = ['# 文档', '## 研究背景'].join('\n')
    const harness = createHarness(original)
    const result = harness.service.exportNumberedMarkdown()
    expect(result.ok).toBe(true)
    expect(harness.exported).toHaveLength(1)
    expect(harness.exported[0].fileName).toBe('doc.numbered.md')
    expect(harness.exported[0].content).toContain('## 1. 研究背景')
    expect(harness.markdown()).toBe(original)
  })

  it('drops pending and delegated numbering even when control returns before the debounce expires', () => {
    let revision: number | null = 1
    const heading = headingSettings()
    const h = createHarness('# Book\n## First', { heading, automaticWriteRevision: () => revision })
    h.service.bindEditor()
    h.setMarkdown(h.markdown() + '\n## Pending'); h.fireEdit()
    revision = 2 // a complete handoff occurred during the timer
    vi.advanceTimersByTime(1200)
    expect(h.writes).toEqual([])
    revision = null
    heading.numberingStart = 'h1'
    h.service.refreshEditor()
    h.fireEdit()
    revision = 3
    vi.advanceTimersByTime(1200)
    expect(h.writes).toEqual([])
    h.setMarkdown(h.markdown() + '\n## Second'); h.fireEdit()
    vi.advanceTimersByTime(1200)
    expect(h.writes).toHaveLength(1)
    expect(h.markdown()).toContain('Second')
  })

  it.each(['save', 'edit'] as const)('keeps an unnumbered draft clean on open, remount and switch (%s)', syncTiming => {
    const draft = '# Title\r\n\r\n## First\r\n\r\n~~~md\r\n## Example\r\n~~~\r\n'
    const h = createHarness(draft)
    h.service.setSettings({ syncTiming }, 'global')
    h.service.bindEditor()
    vi.advanceTimersByTime(1200)
    expect(h.writes).toEqual([])
    h.service.refreshStructure([])
    h.service.sourceViewChanged(true); h.service.sourceViewChanged(false)
    h.fireEdit() // host notification without a change to Markdown
    vi.advanceTimersByTime(1200)
    expect(h.markdown()).toBe(draft)
    h.setDocumentKey('next.md'); h.setFilePath('D:/vault/next.md')
    h.setMarkdown('# Next\n## Other'); h.fireSwitch(); h.service.refreshEditor()
    vi.advanceTimersByTime(1200)
    expect(h.writes).toEqual([])
    expect(h.sourceWriteInvalidations()).toBe(0)
    h.setMarkdown(h.markdown() + '\n## Added'); h.fireEdit()
    vi.advanceTimersByTime(600)
    expect(h.writes).toEqual(['# Next\n## 1. Other\n## 2. Added'])
  })

  const modes = [
    { enabled:false, headingNumberingVisible:false },
    { enabled:false, headingNumberingVisible:true },
    { enabled:true, headingNumberingVisible:false },
    { enabled:true, headingNumberingVisible:true },
  ]
  const transitions = modes.flatMap((from, i) => modes.flatMap((to, j) => {
    const keys = (['enabled','headingNumberingVisible'] as const).filter(k => from[k] !== to[k])
    return (keys.length === 2 ? [keys, [...keys].reverse(), []] : [keys]).map(order => ({
      name: 'S' + i.toString(2).padStart(2,'0') + ' to S' + j.toString(2).padStart(2,'0') + ' ' + (order.join(',') || 'atomic'), from, to, order,
    }))
  }))

  it.each(transitions)('keeps actual numbers and gates maintenance with $name', ({ from, to, order }) => {
    const original = '# Book\r\n\r\n## 1. Existing\r\n\r\n~~~md\r\n## Example\r\n~~~'
    const heading = { ...from }
    const h = createHarness(original, { heading })
    h.service.bindEditor()
    if (order.length) {
      for (const key of order) { heading[key] = to[key]; h.service.refreshEditor() }
    } else { Object.assign(heading,to); h.service.refreshEditor() }
    vi.advanceTimersByTime(1200)
    expect(h.markdown()).toBe(original)
    expect(h.writes).toEqual([])
    expect(h.service.planCurrent()?.headings[1].detected?.raw).toBe('1. ')
    const next = original + '\r\n\r\n## Added'
    h.setMarkdown(next); h.fireEdit(); vi.advanceTimersByTime(1200)
    expect(h.markdown()).toBe(to.enabled && to.headingNumberingVisible ? next.replace('## Added','## 2. Added') : next)
    expect(h.writes).toHaveLength(to.enabled && to.headingNumberingVisible ? 1 : 0)
    h.service.dispose()
  })

  it.each(['hide', 'module', 'edit-undo', 'composition', 'change-rule', 'switch', 'hide-show'])(
    'rejects a stale manual refresh and combined save after %s', change => {
      const heading = headingSettings({ headingNumberingVisible: true })
      let revision: number | null = 0
      let interrupt: (() => void) | undefined
      const h = createHarness('# Book\n## Added', { heading, editorRevision: () => revision,
        beforeOverrides: () => { const fn = interrupt; interrupt = undefined; fn?.() } })
      h.service.bindEditor()
      const plan = h.service.runSync('save', 'source', undefined, { write: false })
      expect(plan.status).toBe('APPLIED')
      interrupt = () => {
        if (change === 'module') h.service.dispose()
        if (change === 'edit-undo') revision = 2
        if (change === 'composition') revision = null
        if (change === 'change-rule') heading.levels[2]!.suffix = ')'
        if (change === 'switch') h.setDocumentKey('peer.md')
        if (change.startsWith('hide')) {
          heading.headingNumberingVisible = false; h.service.refreshEditor()
          if (change === 'hide-show') { heading.headingNumberingVisible = true; h.service.refreshEditor() }
        }
      }
      expect(h.service.refreshNumbering().status).toBe('SKIPPED')
      expect(plan.current?.()).toBe(false)
      if (change === 'module') expect(h.service.runSync('save').status).toBe('SKIPPED')
      expect(h.writes).toEqual([])
      h.service.dispose()
    })

  it.each([true, false])('only reconciles an enabled module on reactivation, visible=%s', headingNumberingVisible => {
    const h = createHarness('# Book\n## 8. A\n## B', { heading: { enabled: true, headingNumberingVisible } })
    h.service.bindEditor(true)
    vi.advanceTimersByTime(800)
    expect(h.writes).toEqual(headingNumberingVisible ? ['# Book\n## 1. A\n## 2. B'] : [])
    h.service.dispose()
  })

  it('separates pending maintenance and composition in two windows with the same document key', () => {
    let composing = true
    const a = createHarness('# One\n## A', { editorRevision: () => composing ? null : 1 })
    const b = createHarness('# Two\n## B')
    a.service.bindEditor(); b.service.bindEditor()
    expect(a.service.refreshNumbering().status).toBe('SKIPPED')
    expect(b.service.refreshNumbering().status).toBe('APPLIED')
    composing = false
    a.setMarkdown('# One\n## A\n## 输入完成'); a.fireEdit()
    vi.advanceTimersByTime(800)
    expect(a.writes).toEqual(['# One\n## 1. A\n## 2. 输入完成'])
    expect(b.writes).toEqual(['# Two\n## 1. B'])
    a.service.dispose(); b.service.dispose()
  })

  it('coalesces nested refresh and automatic attempts into one undo entry', () => {
    let interrupt = false
    const h = createHarness('# Book\n## First', { beforeOverrides: () => {
      if (!interrupt) return
      interrupt = false
      expect(h.service.refreshNumbering().status).toBe('SKIPPED')
      expect(h.service.runSync('save').status).toBe('SKIPPED')
    } })
    h.service.bindEditor()
    interrupt = true
    expect(h.service.refreshNumbering().status).toBe('APPLIED')
    expect(h.writes).toEqual(['# Book\n## 1. First'])
  })

  it('invalidates the calculated write if maintenance closes while the task reads its rules', () => {
    const heading = { enabled:true }
    let disableDuringPlanning = false
    const original = '# Book\n## 1. Existing'
    const h = createHarness(original, { heading, beforeOverrides: () => {
      if (disableDuringPlanning) heading.enabled = false
    } })
    h.service.bindEditor()
    const next = original + '\n## Added'
    h.setMarkdown(next); h.fireEdit()
    disableDuringPlanning = true
    vi.advanceTimersByTime(1200)
    expect(h.markdown()).toBe(next)
    expect(h.writes).toEqual([])
  })

  it('never commits an old plan after maintenance closes and immediately reopens', () => {
    const heading = { enabled:true }
    let toggleDuringPlanning = false
    const original = '# Book\n## 1. Existing'
    const h = createHarness(original, { heading, beforeOverrides: () => {
      if (!toggleDuringPlanning) return
      toggleDuringPlanning = false
      heading.enabled = false; h.service.refreshEditor()
      heading.enabled = true; h.service.refreshEditor()
    } })
    h.service.bindEditor()
    const next = original + '\n## Added'
    h.setMarkdown(next)
    toggleDuringPlanning = true
    expect(h.service.runSync('auto-edit').status).toBe('SKIPPED')
    expect(h.markdown()).toBe(next)
    expect(h.writes).toEqual([])
    h.service.dispose()
  })

  it('keeps uncommitted numbering out of the actual-number model in all four modes', () => {
    for (const enabled of [false, true]) for (const headingNumberingVisible of [false, true]) {
      const h = createHarness('# Book\n## First\n### Nested', { heading: { enabled, headingNumberingVisible } })
      h.service.bindEditor()
      expect(h.service.planCurrent()?.headings.map(row => row.detected)).toEqual([null, null, null])
      expect(h.writes).toEqual([])
      h.fireSave()
      expect(h.writes).toEqual(enabled && headingNumberingVisible ? ['# Book\n## 1. First\n### 1.1 Nested'] : [])
    }
  })

  it('numbers an unnumbered draft on save, respecting opt-outs and abandoned sessions', () => {
    const draft = '# Title\n## First'
    const h = createHarness(draft)
    h.service.bindEditor()
    expect(h.service.planCurrent()?.headings[1].visibleNumber).toBeNull()
    vi.advanceTimersByTime(1200)
    expect(h.writes).toEqual([])
    h.fireSave()
    expect(h.writes).toEqual(['# Title\n## 1. First'])
    const abandoned = createHarness(draft)
    abandoned.service.bindEditor()
    abandoned.setMarkdown(draft + '\n## Pending'); abandoned.fireEdit(); abandoned.setDocumentKey('other')
    vi.advanceTimersByTime(600)
    expect(abandoned.writes).toEqual([])
    for (const storageMode of ['render','source'] as const) {
      const old = createHarness(draft)
      old.service.setSettings({ storageMode, syncTiming: 'manual' })
      old.service.bindEditor(); vi.advanceTimersByTime(600); old.service.runSync('save')
      expect(old.writes).toEqual([])
    }
  })

  it('uses the whole previously written Roman label when replacing the preset, even after a save', () => {
    const heading = headingSettings({ preset: 'roman-hierarchical', levels: getPresetLevels('roman-hierarchical') })
    const h = createHarness('# Book\n## Intro\n### Detail\n## Method', { heading })
    h.service.setSettings({ existingNumberPolicy: 'replace' })
    h.service.bindEditor()
    h.fireSave()
    expect(h.markdown()).toBe('# Book\n## I Intro\n### I.I Detail\n## II Method')
    heading.preset = 'appendix-hierarchical'
    heading.levels = getPresetLevels(heading.preset)
    const expected = '# Book\n## 附录A Intro\n### A.1 Detail\n## 附录B Method'
    expect(h.service.planCurrent()?.nextMarkdown).toBe(expected)
    h.service.resynchronizeAll()
    expect(h.markdown()).toBe(expected)
    expect(h.service.resynchronizeAll().status).toBe('UNCHANGED')
    expect(h.writes).toHaveLength(2)
  })

  it.each(['rename', 'switch', 'disable'])('never reuses ambiguous initial words after %s', kind => {
    const heading = headingSettings({ preset: 'roman-hierarchical', levels: getPresetLevels('roman-hierarchical') })
    const h = createHarness('# Book\n## think', { heading })
    h.service.bindEditor()
    h.fireSave()
    expect(h.markdown()).toBe('# Book\n## I think')
    if (kind === 'switch') { h.setDocumentKey('other'); h.fireSwitch() }
    if (kind === 'disable') { heading.enabled = false; h.service.refreshEditor(); heading.enabled = true }
    const title = kind === 'rename' ? 'I agree' : 'I think'
    h.setMarkdown('# Book\n## ' + title + '\n## A study')
    heading.preset = 'appendix-hierarchical'
    heading.levels = getPresetLevels(heading.preset)
    expect(h.service.planCurrent()?.nextMarkdown).toBe('# Book\n## 附录A ' + title + '\n## 附录B A study')
  })

  it('never converts explicit detection-only into write permission at save or after edits', () => {
    const h = createHarness('# Title\n## First')
    h.service.setSettings({ existingNumberPolicy: 'detect-only' })
    h.service.bindEditor()
    h.setMarkdown('# Title\n## First\n## Second'); h.fireEdit(); vi.advanceTimersByTime(600)
    h.service.runSync('save')
    expect(h.writes).toEqual([])
    expect(h.service.canProtectPrefix()).toBe(false)
  })

  it('does not treat a renamed historical gap as a new title, including an immediate save', () => {
    const h = createHarness('# Title\n## 1. A\n## Missing')
    h.service.bindEditor()
    h.setMarkdown('# Title\n## 1. A\n## Renamed'); h.fireEdit(); h.fireSave()
    vi.advanceTimersByTime(650)
    expect(h.writes).toEqual([])
  })

  it('accepts a native structure change without an edit event and ignores repeated frames', () => {
    const h = createHarness('# Book\n## 1. A\n## 2. B')
    const row = (tagName: string, cid: string) => ({ element: { tagName, getAttribute: () => cid } as unknown as Element })
    const initial = [row('H1','a'), row('H2','b'), row('H2','c')]
    h.service.bindEditor(); h.service.refreshStructure(initial)
    h.setMarkdown('# Book\n## 1. A\n### 2. B')
    const next = [...initial.slice(0,2), row('H3','c')]
    h.service.refreshStructure(next); vi.advanceTimersByTime(300)
    h.service.refreshStructure(next); vi.advanceTimersByTime(200)
    expect(h.writes).toEqual(['# Book\n## 1. A\n### 1.1 B'])
    h.service.refreshStructure(next); vi.advanceTimersByTime(600)
    expect(h.writes).toHaveLength(1)
  })

  it('maintains valid external prefixes through insert, delete, move and level changes in the live editor', () => {
    const h = createHarness('# Title\n## 1. First\n## 2. Last')
    h.service.bindEditor()
    const edit = (md: string) => { h.setMarkdown(md); h.fireEdit(); vi.advanceTimersByTime(600); return h.markdown() }
    expect(edit('# Title\n## New\n## 1. First\n## 2. Last')).toBe('# Title\n## 1. New\n## 2. First\n## 3. Last')
    expect(edit('# Title\n## 3. Last\n## 2. First')).toBe('# Title\n## 1. Last\n## 2. First')
    expect(edit('# Title\n## 1. Last\n### 2. First')).toBe('# Title\n## 1. Last\n### 1.1 First')
    expect(edit('# Title\n## 1. Last\n### 1.1 Renamed\nbody')).toContain('1.1 Renamed')
    expect(h.writes).toHaveLength(3)
  })

  it.each([true, false])('reconciles a paragraph promoted while paused with visibility %s', visible => {
    const initial = '# Book\n\n[toc]\n\n## 1. a\n\nb\n\n### 1.1 c\n\nd\n'
    const paused = initial.replace('\nb\n', '\n### b\n')
    const expected = paused.replace('### b', '### 1.1 b').replace('### 1.1 c', '### 1.2 c')
    const heading = { enabled: true, headingNumberingVisible: visible }
    const h = createHarness(initial, { heading })
    h.service.bindEditor()
    heading.enabled = false; h.service.refreshEditor()
    h.setMarkdown(paused); h.fireEdit(); h.fireSave(); vi.advanceTimersByTime(600)
    expect(h.writes).toEqual([])
    heading.enabled = true; h.service.refreshEditor(); vi.advanceTimersByTime(600)
    if (!visible) {
      vi.advanceTimersByTime(600); h.fireSave()
      expect(h.writes).toEqual([])
      expect(heading.enabled).toBe(true)
      heading.headingNumberingVisible = true; h.service.refreshEditor(); vi.advanceTimersByTime(600)
    }
    expect(h.writes).toEqual([expected])
    h.fireSave(); vi.advanceTimersByTime(600)
    expect(h.markdown()).toBe(expected)
    expect(h.writes).toHaveLength(1)
  })

  it('blocks a skipped level and its descendants while numbering legal siblings on resume', () => {
    const initial = '# Book\n\n## 1. a\n\nb\n\n### 1.1 c\n'
    const paused = initial.replace('\nb\n', '\n#### b\n\n##### blocked child\n') + '\n### legal sibling\n'
    const expected = paused.replace('### legal sibling', '### 1.2 legal sibling')
    const heading = { enabled: true }
    const h = createHarness(initial, { heading })
    h.service.bindEditor()
    heading.enabled = false; h.service.refreshEditor()
    h.setMarkdown(paused); h.fireEdit(); h.fireSave(); vi.advanceTimersByTime(600)
    expect(h.writes).toEqual([])
    heading.enabled = true; h.service.refreshEditor(); vi.advanceTimersByTime(600)
    expect(h.writes).toEqual([expected])
    const corrected = expected.replace('#### b', '### b')
    h.setMarkdown(corrected); h.fireEdit(); vi.advanceTimersByTime(600)
    expect(h.writes).toEqual([expected, corrected
      .replace('### b', '### 1.1 b')
      .replace('### 1.1 c', '### 1.2 c')
      .replace('### 1.2 legal sibling', '### 1.3 legal sibling')])
  })

  const levels = [0, 1, 2, 3, 4, 5, 6]
  const levelChanges = levels.flatMap(from => levels.filter(to => to !== from).map(to => ({ from, to })))
  const marker = (level: number) => level ? '#'.repeat(level) + ' ' : ''
  const protectedTail = [
    '3.14 是圆周率的近似值。', '1.1 GB 是数据大小。', '2026 年记录。', '1.1 来源不明的数字正文。',
    '1. 用户创建的有序列表\n2. 第二个列表项\n   - 子项', '> ## 1. 引用', '~~~markdown\n## 1. Fence\n~~~',
    '`1. code`', '$$\n1. x\n$$', '| x |\n| --- |\n| 1. row |', '![1. Illustration](x.png)',
    '<div>\n## 1. Literal\n</div>',
  ].join('\n\n')

  it.each(levelChanges)('coordinates level $from → $to across roots, ancestry, permissions and provenance', ({ from, to }) => {
    for (const numberingStart of ['h1', 'h2'] as const) {
      const root = numberingStart === 'h1' ? 1 : 2
      for (const gap of to > root ? [false, true] : [false]) {
        // A paragraph, excluded H1 or orphan cannot originate a generated number.
        const depth = gap ? to - 2 : Math.max(from, to) - 1
        const parents = levels.slice(1, depth + 1).map(n => marker(n) + 'Parent' + n)
        const origins = from >= root && from <= depth + 1 ? ['managed', 'bare', 'unknown'] : ['bare', 'unknown']
        for (const origin of origins) for (const mode of ['auto', 'paused', 'hidden', 'hidden-paused']) {
          const heading = { enabled: true, headingNumberingVisible: true, numberingStart, s6Configured: true }
          const title = (origin === 'unknown' ? '97. ' : '') + 'Target'
          const initial = [...parents, marker(from) + title, '## Following', protectedTail].join('\n\n')
          const h = createHarness(initial, { heading })
          h.service.bindEditor()
          if (origin === 'managed') h.service.refreshNumbering()
          const before = h.markdown()
          const line = before.split('\n').find(s => s.endsWith('Target'))!
          const converted = before.replace(line, marker(to) + line.slice(marker(from).length))
          const context = [numberingStart, from, to, gap, origin, mode].join('/')
          heading.enabled = !mode.includes('paused')
          heading.headingNumberingVisible = !mode.startsWith('hidden')
          h.service.refreshEditor()
          h.setMarkdown(converted); h.fireEdit(); vi.advanceTimersByTime(650); h.fireSave()
          if (mode !== 'auto') {
            expect(h.markdown(), context).toBe(converted)
            if (!heading.headingNumberingVisible) expect(h.service.refreshNumbering().status).toBe('SKIPPED')
          }
          if (mode === 'hidden') {
            heading.headingNumberingVisible = true
            h.service.refreshEditor(); vi.advanceTimersByTime(650)
          }
          if (mode === 'auto' || mode === 'hidden') {
            const digits = Array<string>(Math.max(0, to - root)).fill('1')
            const ordinal = [...digits, to <= depth ? '2' : '1'].join('.') + (to === root ? '.' : '')
            const prefix = gap || to < root ? (origin === 'unknown' ? '97. ' : '')
              : origin === 'unknown' && mode === 'auto' ? '97. ' : ordinal + ' '
            expect(h.markdown().split('\n').find(s => s.endsWith('Target')), context).toBe(marker(to) + prefix + 'Target')
          }
          expect(h.markdown().endsWith(protectedTail), context).toBe(true)
          h.service.dispose()
        }
      }
    }
  })

  it.each(['auto', 'resume', 'refresh'])('removes only a proved top-level ordinal after native conversion (%s)', mode => {
    const heading = { enabled: true }
    const h = createHarness('# Book\r\n\r\n## **Alpha**\r\n\r\n## Next\r\n\r\n' + protectedTail, { heading })
    h.service.bindEditor(); h.service.refreshNumbering()
    heading.enabled = mode === 'auto'; h.service.refreshEditor()
    const changed = h.markdown().replace('## 1. **Alpha**', '1. **Alpha**')
    h.setMarkdown(changed); h.fireEdit(); vi.advanceTimersByTime(700)
    if (mode !== 'auto') expect(h.markdown()).toBe(changed)
    if (mode === 'resume') { heading.enabled = true; h.service.refreshEditor(); vi.advanceTimersByTime(700) }
    if (mode === 'refresh') expect(h.service.refreshNumbering().status).toBe('APPLIED')
    expect(h.markdown()).toBe('# Book\r\n\r\n**Alpha**\r\n\r\n## 1. Next\r\n\r\n' + protectedTail)
    expect(h.service.refreshNumbering().status).toBe('UNCHANGED')
    expect(heading.enabled).toBe(mode !== 'refresh')
  })

  it.each(['renamed', 'moved', 'edited number', 'duplicate', 'different file', 'different bytes', 'failed save'])(
    'binds saved evidence to the actual document and version after %s', change => {
      let data = ''
      vi.stubGlobal('localStorage', { getItem: () => data || null, setItem: (_: string, v: string) => { data = v } })
      try {
        const h = createHarness('# Book\n\n## Target\n\n## Other\n\nTail')
        h.service.bindEditor(); expect(h.service.refreshNumbering().status).toBe('APPLIED')
        const source = h.markdown()
        if (change !== 'failed save') {
          h.service.recordVerifiedSave(source)
          expect(data).not.toContain('Target')
          expect(data).not.toContain('doc.md')
          expect(data).toContain('positions')
        }
        h.service.dispose()
        const opened = createHarness(source + (change === 'different bytes' ? '\n' : ''))
        if (change === 'different file') opened.setFilePath('D:/vault/other.md')
        opened.service.bindEditor()
        const update = (value: string) => { opened.setMarkdown(value); opened.fireEdit(); vi.advanceTimersByTime(600) }
        if (change === 'renamed') update(source.replace('Target', 'Renamed'))
        if (change === 'moved') update(source.replace('## 1. Target\n\n## 2. Other', '## 2. Other\n\n## 1. Target'))
        if (change === 'edited number') update(source.replace('1. Target', '7. Target'))
        if (change === 'duplicate') update(source + '\n\n## 1. Target')
        const before = opened.markdown()
        const text = before.split('\n').find(l => /(?:Target|Renamed)$/.test(l))!.slice(3)
        update(before.replace('## ' + text, text))
        const expected = change === 'renamed' ? 'Renamed' : change === 'moved' ? 'Target' : text
        expect(opened.markdown().split('\n')).toContain(expected)
        opened.service.dispose()
      } finally { vi.unstubAllGlobals() }
    })

  it.each(['1. Target\n2. Other', '1. Target\n   - nested', '> 1. Target', '1. Edited', '3.14 is pi'])(
    'does not unwrap an unproved list or unrelated body after conversion to %s', value => {
      const h = createHarness('# Book\n\n## Target\n\nTail')
      h.service.bindEditor(); expect(h.service.refreshNumbering().status).toBe('APPLIED')
      const next = h.markdown().replace('## 1. Target', value)
      h.setMarkdown(next); h.fireEdit(); vi.advanceTimersByTime(600)
      h.service.refreshNumbering(); h.fireSave()
      expect(h.markdown()).toBe(next)
    })

  it('carries an explicitly adopted ordinal through native undo, redo and a second demotion', () => {
    const history = { index: -1, generation: 1, commandStack: [] as object[] }
    const source = '# Book\n\n## 1. Target\n\n## 2. Other'
    const h = createHarness(source, { history })
    h.service.bindEditor()
    expect(h.service.adoptExistingNumbers().ok).toBe(true)
    const paused = source.replace('## 1. Target', '1. Target')
    const clean = '# Book\n\nTarget\n\n## 1. Other'
    h.setMarkdown(paused); h.fireEdit(); vi.advanceTimersByTime(650)
    expect(h.markdown()).toBe(clean)
    history.index--; h.setMarkdown(paused); h.service.reconcileClearHistory()
    history.index++; h.setMarkdown(clean); h.service.reconcileClearHistory()
    history.index--; h.setMarkdown(paused); h.service.reconcileClearHistory()
    expect(h.service.refreshNumbering().status).toBe('APPLIED')
    expect(h.markdown()).toBe(clean)
  })

  it('restores an exact paused conversion for manual refresh after verified save and restart', () => {
    let data: string | null = null
    vi.stubGlobal('localStorage', { getItem: () => data, setItem: (_: string, v: string) => { data = v } })
    try {
      const heading = { enabled: true }
      const h = createHarness('# Book\n\n## Target\n\n## Other', { heading })
      h.service.bindEditor(); h.service.refreshNumbering()
      heading.enabled = false; h.service.refreshEditor()
      const pending = h.markdown().replace('## 1. Target', '1. Target')
      h.setMarkdown(pending); h.service.recordVerifiedSave(pending); h.service.dispose()
      const opened = createHarness(pending, { heading })
      opened.service.bindEditor(); vi.advanceTimersByTime(650)
      expect(opened.writes).toEqual([])
      expect(opened.service.refreshNumbering().status).toBe('APPLIED')
      expect(opened.markdown()).toBe('# Book\n\nTarget\n\n## 1. Other')
      expect(opened.service.refreshNumbering().status).toBe('UNCHANGED')
      expect(heading.enabled).toBe(false)
    } finally { vi.unstubAllGlobals() }
  })

  it('clears a session-written heading prefix after conversion without changing body numbers', () => {
    const initial = '# Book\r\n\r\n## 1. a\r\n\r\n3.14 is pi\r\n\r\n2.0 version update\r\n\r\n~~~md\r\n### 9.9 example\r\n~~~\r\n'
    const heading = { enabled: true }
    const h = createHarness(initial, { heading })
    h.service.bindEditor()
    h.setMarkdown(initial.replace('3.14 is pi', '### c\r\n\r\n3.14 is pi')); h.fireEdit(); vi.advanceTimersByTime(600)
    const numbered = initial.replace('3.14 is pi', '### 1.1 c\r\n\r\n3.14 is pi')
    expect(h.writes).toEqual([numbered])
    heading.enabled = false; h.service.refreshEditor()
    const paused = numbered.replace('### 1.1 c', '1.1 c')
    h.setMarkdown(paused); h.fireEdit(); h.fireSave(); vi.advanceTimersByTime(600)
    expect(h.markdown()).toBe(paused)
    expect(h.writes).toHaveLength(1)
    heading.enabled = true; h.service.refreshEditor(); vi.advanceTimersByTime(600)
    expect(h.writes).toEqual([numbered, paused.replace('1.1 c', 'c')])
  })

  it('keeps body numbers after the originating write is replaced in native history', () => {
    const initial = '# Book\n\n## 1. a\n\nc\n\n1.1 GB data\n'
    const heading = { enabled: true }
    const history = { generation: 1, index: -1, commandStack: [] as object[] }
    const h = createHarness(initial, { heading, history })
    const edit = (text: string) => { h.setMarkdown(text); h.fireEdit(); vi.advanceTimersByTime(600) }
    h.service.bindEditor()
    edit(initial.replace('\nc\n', '\n### c\n'))
    const numbered = initial.replace('\nc\n', '\n### 1.1 c\n')
    expect(h.writes).toEqual([numbered])
    expect(history.index).toBe(0)
    heading.enabled = false; h.service.refreshEditor()
    history.index = -1
    h.setMarkdown(initial)
    history.commandStack[++history.index] = {}
    const replacement = initial.replace('\nc\n', '\n1.1 c\n')
    edit(replacement)
    heading.enabled = true; h.service.refreshEditor(); vi.advanceTimersByTime(600)
    expect(h.writes).toEqual([numbered])
    expect(h.markdown()).toBe(replacement)
  })

  it('keeps verified heading prefix evidence across sequential numbering writes', () => {
    const initial = '# Book\n\n## 1. a\n\nc\n\n## 2. b\n\nd\n\n1.1 GB data\n'
    const heading = { enabled: true }
    const h = createHarness(initial, { heading })
    const edit = (text: string) => { h.setMarkdown(text); h.fireEdit(); vi.advanceTimersByTime(600) }
    h.service.bindEditor()
    edit(initial.replace('\nc\n', '\n### c\n'))
    const first = initial.replace('\nc\n', '\n### 1.1 c\n')
    expect(h.writes).toEqual([first])
    edit(first.replace('\nd\n', '\n### d\n'))
    const second = first.replace('\nd\n', '\n### 2.1 d\n')
    expect(h.writes).toEqual([first, second])
    heading.enabled = false; h.service.refreshEditor()
    const paused = second.replace('### 1.1 c', '1.1 c')
    edit(paused); h.fireSave()
    expect(h.writes).toEqual([first, second])
    expect(h.markdown()).toBe(paused)
    heading.enabled = true; h.service.refreshEditor(); vi.advanceTimersByTime(600)
    const expected = second.replace('### 1.1 c', 'c')
    expect(h.writes).toEqual([first, second, expected])
    expect(h.markdown()).toBe(expected)
  })

  it.each(['# Example', '> Example', '- Example'])('keeps the prefix if cleanup would create a block from %s', title => {
    const initial = '# Book\n\n## 1. a\n\nBody\n'
    const heading = { enabled: true }
    const h = createHarness(initial, { heading })
    h.service.bindEditor()
    h.setMarkdown(initial.replace('Body', '### ' + title)); h.fireEdit(); vi.advanceTimersByTime(600)
    const numbered = initial.replace('Body', '### 1.1 ' + title)
    expect(h.writes).toEqual([numbered])
    heading.enabled = false; h.service.refreshEditor()
    const paused = numbered.replace('### 1.1 ', '1.1 ')
    h.setMarkdown(paused); h.fireEdit(); vi.advanceTimersByTime(600)
    heading.enabled = true; h.service.refreshEditor(); vi.advanceTimersByTime(600)
    expect(h.markdown()).toBe(paused)
    expect(h.writes).toEqual([numbered])
  })

  it('preserves a matching body prefix without current-session write evidence', () => {
    const initial = '# Book\n\n## 1. a\n\n### 1.1 c\n\n1.2 GB data\n'
    const heading = { enabled: true }
    const h = createHarness(initial, { heading })
    h.service.bindEditor()
    heading.enabled = false; h.service.refreshEditor()
    const paused = initial.replace('### 1.1 c', '1.1 c')
    h.setMarkdown(paused); h.fireEdit(); h.fireSave(); vi.advanceTimersByTime(600)
    heading.enabled = true; h.service.refreshEditor(); vi.advanceTimersByTime(600)
    expect(h.markdown()).toBe(paused)
    expect(h.writes).toEqual([])
  })

  it('preserves historical errors on ordinary edits and corrects them on full resume', () => {
    const previous = '# Title\n## 1. First\n## Missing\n## 9. Wrong'
    const heading = { enabled: true }
    const h = createHarness(previous, { heading })
    h.service.bindEditor()
    h.setMarkdown(previous + '\n## New'); h.fireEdit(); vi.advanceTimersByTime(600)
    expect(h.markdown()).toBe(previous + '\n## 4. New')
    heading.enabled = false; h.service.refreshEditor()
    h.setMarkdown(h.markdown().replace('1. First','7. First')); h.fireEdit(); h.fireSave()
    heading.enabled = true; h.service.refreshEditor(); vi.advanceTimersByTime(600); h.fireSave()
    expect(h.markdown()).toBe('# Title\n## 1. First\n## 2. Missing\n## 3. Wrong\n## 4. New')
  })

  it.each([true, false])('resumes numbering surviving chapters and incomplete deeper levels with visibility %s', visible => {
    const join = (...lines: string[]) => lines.join('\r\n')
    const tail = join('', '~~~md', '#### Not a heading', '~~~', '')
    const survivor = join('## 2. Chapter', '', '### 2.1 Section', '#### Detail', '##### Example', '###### Note')
    const paused = join('# Book', '', survivor) + tail
    const heading = { enabled: true, headingNumberingVisible: visible }
    const h = createHarness(join('# Book', '', '## 1. Removed chapter', '', survivor) + tail, { heading })
    h.service.bindEditor(); h.fireSave(); vi.advanceTimersByTime(600)
    expect(h.writes).toEqual([])
    heading.enabled = false; h.service.refreshEditor()
    h.setMarkdown(paused); h.fireEdit(); h.fireSave(); vi.advanceTimersByTime(600)
    expect(h.writes).toEqual([])
    for (const enabled of [true, false, true]) {
      heading.enabled = enabled; h.service.refreshEditor(); vi.advanceTimersByTime(100)
    }
    expect(h.writes).toEqual([])
    if (!visible) {
      vi.advanceTimersByTime(600); h.fireSave()
      expect(h.writes).toEqual([])
      expect(heading.enabled).toBe(true)
      heading.headingNumberingVisible = true; h.service.refreshEditor(); vi.advanceTimersByTime(600)
    }
    vi.advanceTimersByTime(600); h.fireSave()
    expect(h.writes).toEqual([
      join('# Book', '', '## 1. Chapter', '', '### 1.1 Section', '#### 1.1.1 Detail', '##### 1.1.1.1 Example', '###### 1.1.1.1.1 Note') + tail,
    ])
  })

  it.each([true, false])('reconciles a paused move, deletion, insertion and level changes in a single write (visible=%s)', visible => {
    const heading = { enabled: true, headingNumberingVisible: visible }
    const tail = '\r\n\r\n3.14 data\r\n\r\n~~~md\r\n## 7. example\r\n~~~\r\n'
    const h = createHarness('# Book\r\n## 1. A\r\n### 1.1 B\r\n## 2. C\r\n## 3. D\r\n## 4. E' + tail, { heading })
    h.service.bindEditor()
    heading.enabled = false; h.service.refreshEditor()
    const paused = '# Book\r\n## 4. E\r\n## 1.1 B\r\n### 2. C\r\n### New\r\n## 1. A' + tail
    h.setMarkdown(paused); h.fireEdit(); h.fireSave(); vi.advanceTimersByTime(600)
    expect(h.writes).toEqual([])
    heading.enabled = true; h.service.refreshEditor(); vi.advanceTimersByTime(600); h.fireSave()
    if (!visible) {
      vi.advanceTimersByTime(600); h.fireSave()
      expect(h.writes).toEqual([])
      expect(heading.enabled).toBe(true)
      heading.headingNumberingVisible = true; h.service.refreshEditor(); vi.advanceTimersByTime(600)
    }
    expect(h.writes).toEqual(['# Book\r\n## 1. E\r\n## 2. B\r\n### 2.1 C\r\n### 2.2 New\r\n## 3. A' + tail])
  })

  it.each([false, true])('uses the destination grammar for live and resumed level changes (paused=%s)', paused => {
    const initial = '# Book\n\n## 1. Alpha\n\n### 1.1 Bravo\n\n### 1.2 Charlie\n'
    const heading = { enabled: true }
    const h = createHarness(initial, { heading, documentStyle: true })
    h.service.bindEditor()
    const resume = (source: string) => {
      if (paused) { heading.enabled = false; h.service.refreshEditor() }
      h.setMarkdown(source); h.fireEdit(); vi.advanceTimersByTime(600)
      heading.enabled = true; h.service.refreshEditor(); vi.advanceTimersByTime(600)
    }
    resume(initial.replace('### 1.1 Bravo', '## 1.1 Bravo'))
    const promoted = initial.replace('### 1.1 Bravo', '## 2. Bravo').replace('1.2 Charlie', '2.1 Charlie')
    expect(h.writes).toEqual([promoted])
    resume(promoted.replace('## 2. Bravo', '### 2. Bravo'))
    expect(h.writes).toEqual([promoted, initial])
  })

  it('fills an incomplete deeper level on resume without a structural edit', () => {
    const initial = '# Book\n## 1. Chapter\n### 1.1 Section\n#### Detail'
    const heading = { enabled: false }
    const h = createHarness(initial, { heading })
    h.service.bindEditor(); h.fireSave(); vi.advanceTimersByTime(600)
    expect(h.writes).toEqual([])
    heading.enabled = true; h.service.refreshEditor(); vi.advanceTimersByTime(600)
    expect(h.writes).toEqual([initial.replace('#### Detail', '#### 1.1.1 Detail')])
  })

  it('defers resuming while the native editor owns focus and retries for the same document after focus leaves', async () => {
    const { JSDOM } = require('jsdom')
    const { window } = new JSDOM('<main id="write" tabindex="0"><input></main><button></button>')
    vi.stubGlobal('document', window.document)
    vi.stubGlobal('MutationObserver', window.MutationObserver)
    const heading = { enabled: true }
    const h = createHarness('# Book\n## 1. Removed\n## 2. Survivor', { heading })
    try {
      h.service.bindEditor()
      heading.enabled = false; h.service.refreshEditor()
      h.setMarkdown('# Book\n## 2. Survivor')
      window.document.getElementById('write').focus()
      heading.enabled = true; h.service.refreshEditor()
      h.fireSave(); vi.advanceTimersByTime(600)
      expect(h.writes).toEqual([])

      window.document.querySelector('input').focus()
      vi.runAllTicks(); h.fireEdit(); vi.advanceTimersByTime(600)
      expect(h.writes).toEqual([])

      window.document.querySelector('button').focus()
      await Promise.resolve()
      vi.advanceTimersByTime(600)
      expect(h.writes).toEqual(['# Book\n## 1. Survivor'])
    } finally {
      h.service.dispose(); window.close(); vi.unstubAllGlobals()
    }
  })

  it('corrects recognizable edited, missing and duplicate heading numbers on resume', () => {
    const heading = { enabled: true }
    const h = createHarness('# Book\n## 1. Removed\n## 2. Edited\n## 3. Duplicate\n## 3. Duplicate\n## 5. Stripped\n## 9. Wrong\n## 7. Survives', { heading })
    h.service.bindEditor()
    heading.enabled = false; h.service.refreshEditor()
    const paused = '# Book\n## 8. Edited\n## 3. Duplicate\n## Stripped\n## 9. Wrong\n## 7. Survives'
    h.setMarkdown(paused); h.fireSave(); vi.advanceTimersByTime(600)
    expect(h.writes).toEqual([])
    heading.enabled = true; h.service.refreshEditor(); h.fireSave(); vi.advanceTimersByTime(600)
    expect(h.writes).toEqual(['# Book\n## 1. Edited\n## 2. Duplicate\n## 3. Stripped\n## 4. Wrong\n## 5. Survives'])
  })

  it.each(['document', 'history', 'rules'])('replans new rules but never transfers pending work across sessions (%s)', change => {
    const heading: Partial<HeadingNumberingSettings> = { enabled: true }
    const history = { generation: 0, index: -1, commandStack: [] }
    const h = createHarness('# Book\n## 1. Removed\n## 2. Survivor', { heading, history })
    h.service.bindEditor()
    heading.enabled = false; h.service.refreshEditor()
    h.setMarkdown('# Book\n## 2. Survivor')
    if (change === 'document') { h.setDocumentKey('docs/other.md'); h.fireSwitch() }
    else if (change === 'history') history.generation++
    else heading.maxDepth = 5
    heading.enabled = true; h.service.refreshEditor(); vi.advanceTimersByTime(600); h.fireSave()
    expect(h.writes).toEqual(change === 'rules' ? ['# Book\n## 1. Survivor'] : [])
  })

  it.each(PRESET_LIST.flatMap(({ key }) => (['h1', 'h2'] as const).map(start => ({ key, start }))))(
    'refreshes $key from $start once, retaining all heading text and markup', ({ key, start }) => {
      const heading = { enabled: false, preset: key, levels: getPresetLevels(key), numberingStart: start }
      const initial = '# Book\n## Alpha\n### Bravo\n#### Charlie\n##### Delta\n###### Echo\n\n3.14 is pi\n'
      const h = createHarness(initial, { heading })
      h.service.bindEditor()
      expect(h.service.refreshNumbering().status).toBe('APPLIED')
      expect(h.service.refreshNumbering().status).toBe('UNCHANGED')
      expect(h.service.refreshNumbering().status).toBe('UNCHANGED')
      expect(h.writes).toHaveLength(1)
      expect(h.markdown().split('\n').map(line => line.split(' ').at(-1))).toEqual(initial.split('\n').map(line => line.split(' ').at(-1)))
      expect(heading.enabled).toBe(false)
    })

  it('refreshes gaps, repeated labels and wrong parents in one reversible edit, without inventing a level', () => {
    const tail = '\r\n\r\n1.1 unknown\r\n\r\n~~~md\r\n## 3. Literal\r\n~~~\r\n'
    const h = createHarness('# Book\r\n## 9. [Alpha](#a)\r\n#### Gap\r\n### 8.1 $x$\r\n### 8.1 **Test**\r\n## Last' + tail,
      { heading: { enabled: false } })
    h.service.bindEditor()
    expect(h.service.refreshNumbering().status).toBe('APPLIED')
    expect(h.writes).toEqual(['# Book\r\n## 1. [Alpha](#a)\r\n#### Gap\r\n### 1.1 $x$\r\n### 1.2 **Test**\r\n## 2. Last' + tail])
    expect(h.service.refreshNumbering().status).toBe('UNCHANGED')
    expect(h.writes).toHaveLength(1)
  })

  it.each(['', '# Book', '# Book\n## 1. Done', '3.14 data\n\n~~~\n## Test\n~~~'])('does not write a clean or empty buffer %s', source => {
    const h = createHarness(source, { heading: { enabled: false } })
    h.service.bindEditor()
    expect(h.service.refreshNumbering().status).toBe('UNCHANGED')
    expect(h.writes).toEqual([])
  })

  it('respects undo until an explicit refresh and does not write when hidden', () => {
    const initial = '# Book\n## Chapter\n### Body'
    const history = { generation: 1, index: -1, commandStack: [] as object[] }
    const heading = { enabled: true, headingNumberingVisible: true }
    const h = createHarness(initial, { history, heading })
    h.service.bindEditor()
    expect(h.service.refreshNumbering().status).toBe('APPLIED')
    expect(history.index).toBe(0)
    history.index = -1; h.setMarkdown(initial); h.fireEdit(); vi.advanceTimersByTime(800); h.fireSave()
    expect(h.writes).toHaveLength(1)
    heading.headingNumberingVisible = false; h.service.refreshEditor()
    expect(h.service.refreshNumbering().status).toBe('SKIPPED')
    expect(h.service.prepareSourceCommand('renumber', initial)).toBeNull()
    expect(h.service.prepareSourceCommand('sync', initial)).toBeNull()
    expect(h.service.repairAll().status).toBe('SKIPPED')
    expect(h.markdown()).toBe(initial)
    heading.headingNumberingVisible = true; h.service.refreshEditor()
    expect(h.service.refreshNumbering().status).toBe('APPLIED')
    vi.advanceTimersByTime(800)
    expect(h.writes).toEqual(['# Book\n## 1. Chapter\n### 1.1 Body', h.writes[0]])
  })

  it('keeps automatic maintenance off when explicitly refreshing a demoted heading', () => {
    const heading = { enabled: false }
    const h = createHarness('# Book\n\n## First\n\n### B\n\n### C\n\n1.1 Unknown\n', { heading })
    h.service.bindEditor()
    h.service.refreshNumbering()
    h.setMarkdown(h.markdown().replace('### 1.1 B', '1.1 B')); h.fireEdit(); vi.advanceTimersByTime(800)
    expect(h.writes).toHaveLength(1)
    h.service.refreshNumbering()
    expect(h.markdown()).toBe('# Book\n\n## 1. First\n\nB\n\n### 1.1 C\n\n1.1 Unknown\n')
    expect(heading.enabled).toBe(false)
  })

  it.each(['before', 'after', 'changed', 'duplicated'])('verifies heading provenance across combined caption saves: %s', mode => {
    const initial = '# Book\n\n## A\n\n![chart](chart.png)\n\n## B\n\n### Section'
    const h = createHarness(initial)
    h.service.bindEditor()
    const plan = h.service.runSync('save', 'source', undefined, { markdown: initial, write: false })
    const next = plan.nextMarkdown!
    expect(next).toContain('## 2. B')
    const combined = mode === 'before' ? next.replace('## 2. B', '图 1-1 chart\n\n## 2. B')
      : mode === 'changed' ? next.replace('## 1. A', '## 1. Edited')
      : mode === 'duplicated' ? next + '\n\n## 2. B' : next + '\n\n代码 2-1'
    h.setMarkdown(combined)
    plan.commitOwnership!(combined)
    h.setMarkdown(combined.replace('## 2. B', '#### 2. B'))
    h.fireEdit(); vi.advanceTimersByTime(800)
    h.service.refreshNumbering()
    expect(h.markdown()).toContain(mode === 'changed' || mode === 'duplicated' ? '#### 2. B' : '#### B')
    expect(h.markdown()).toContain('### 1.1 Section')
  })

  it.each([2, 3, 4])('NUM-01..03 drops a generated H%i prefix across a gap and restores legal siblings', level => {
    const path = ['# Book', '## Root', '### Branch', '#### Leaf'].slice(0, level)
    const marker = '#'.repeat(level)
    const h = createHarness([...path, marker + ' **Target**', marker + '# Next'].join('\n'))
    h.service.bindEditor()
    h.service.refreshNumbering()
    const generated = h.markdown().split('\n')
    expect(generated[level]).toMatch(/2\.? \*\*Target/)
    generated[level] = '##' + generated[level]
    h.setMarkdown(generated.join('\n'))
    h.fireEdit(); vi.advanceTimersByTime(800); h.fireSave()
    const fixed = h.markdown().split('\n')
    expect(fixed[level]).toBe(marker + '## **Target**')
    expect(fixed[level + 1]).toBe(marker + '# ' + Array(level).fill('1').join('.') + ' Next')
    h.setMarkdown(h.markdown().replace(marker + '## **Target**', marker + '# **Target**'))
    h.fireEdit(); vi.advanceTimersByTime(800); h.fireSave()
    expect(h.markdown().split('\n')[level]).toBe(marker + '# ' + Array(level).fill('1').join('.') + ' **Target**')
    expect(h.service.refreshNumbering().status).toBe('UNCHANGED')
  })

  it.each(['manual', 'resume', 'hidden', 'auto'])('NUM-04..13 reclassifies the entire orphan subtree on %s', mode => {
    const heading = { enabled: true, headingNumberingVisible: true }
    const initial = '# Book\n## A\n### B\n#### C\n##### D\n###### E\n### F'
    const h = createHarness(initial, { heading })
    h.service.bindEditor()
    h.service.refreshNumbering()
    heading.enabled = mode !== 'manual' && mode !== 'resume'
    heading.headingNumberingVisible = mode !== 'hidden'
    h.service.refreshEditor()
    const orphan = h.markdown().replace('### 1.1 B\n', '')
    h.setMarkdown(orphan); h.fireEdit(); vi.advanceTimersByTime(800); h.fireSave()
    if (mode !== 'auto') expect(h.markdown()).toBe(orphan)
    if (mode === 'manual') h.service.refreshNumbering()
    else {
      heading.enabled = heading.headingNumberingVisible = true
      h.service.refreshEditor(); vi.advanceTimersByTime(800)
    }
    expect(h.markdown()).toBe('# Book\n## 1. A\n#### C\n##### D\n###### E\n### 1.1 F')
    expect(h.service.refreshNumbering().status).toBe('UNCHANGED')
    h.setMarkdown(h.markdown().replace('#### C', '### B\n#### C'))
    h.fireEdit(); vi.advanceTimersByTime(800); h.fireSave()
    if (mode === 'manual') h.service.refreshNumbering()
    expect(h.markdown()).toBe(h.writes[0])
  })

  it.each(['4. **Unknown**', '3.14 data', '1.1 GB', '2026 年', '3D model', '1.1 unknown'])(
    'NUM-14 never adopts an orphan prefix from syntax alone (%s)', title => {
      const initial = '# Book\n## 1. A\n#### ' + title + '\n\n4.1 样本记录\n\n~~~md\n#### 4. Ignored\n~~~\n'
      const h = createHarness(initial)
      h.service.bindEditor()
      h.service.refreshNumbering(); h.fireSave()
      expect(h.markdown()).toBe(initial)
    })

  it('refuses to strip edited or duplicated numbers and unowned former valid numbers', () => {
    for (const change of ['#### 7. B', '#### 2. B\n#### 2. B', '#### 2. Edited']) {
      const h = createHarness('# Book\n## A\n## B')
      h.service.bindEditor()
      h.service.refreshNumbering()
      const edited = h.markdown().replace('## 2. B', change)
      h.setMarkdown(edited); h.fireSave(); h.service.refreshNumbering()
      expect(h.markdown()).toBe(edited)
    }
    const user = createHarness('# Book\n## 1. A\n## 2. B')
    user.service.bindEditor()
    user.setMarkdown('# Book\n## 1. A\n#### 2. B')
    user.fireSave(); user.service.refreshNumbering()
    expect(user.writes).toEqual([])
  })

  it('NUM-20 restores H1-rooted legal numbering after moving a generated branch', () => {
    const heading = { enabled: true, numberingStart: 'h1' as const }
    const h = createHarness('# Alpha\n## Beta\n### Gamma\n# Delta', { heading })
    h.service.bindEditor(); h.service.refreshNumbering()
    const rows = h.markdown().split('\n')
    h.setMarkdown([rows[0], rows[1], rows[3], rows[2]].join('\n'))
    h.fireSave()
    expect(h.markdown().split('\n')[3]).toBe('### Gamma')
    h.setMarkdown(h.markdown().replace('### Gamma', '## Parent\n### Gamma'))
    h.fireSave()
    expect(h.markdown()).toContain('## 2.1 Parent\n### 2.1.1 Gamma')
  })

  it('auto-edit sync ignores body-only typing', () => {
    const harness = createHarness(['# 文档', '## 研究背景'].join('\n'))
    harness.service.writeNumbersToSource()
    harness.service.setSettings({ syncTiming: 'edit' })
    const before = harness.writes.length

    harness.setMarkdown(harness.markdown() + '\n\n普通正文，不改变标题结构。')
    harness.fireEdit()
    vi.advanceTimersByTime(1000)
    expect(harness.writes).toHaveLength(before)
  })

  it('auto-edit sync writes after a heading structure change', () => {
    const harness = createHarness(['# 文档', '## 研究背景'].join('\n'))
    harness.service.writeNumbersToSource()
    harness.service.setSettings({ syncTiming: 'edit' })
    const before = harness.writes.length

    harness.setMarkdown(harness.markdown() + '\n## 新增章节\n')
    harness.fireEdit()
    vi.advanceTimersByTime(1000)
    expect(harness.writes.length).toBe(before + 1)
    expect(harness.markdown()).toContain('## 2. 新增章节')
  })

  it('does not recurse when the write fires the edit listener again', () => {
    const harness = createHarness(['# 文档', '## 研究背景'].join('\n'))
    harness.service.writeNumbersToSource()
    harness.service.setSettings({ syncTiming: 'edit' })
    const before = harness.writes.length
    harness.setMarkdown(['# 文档', '## 研究背景', '## 第二节'].join('\n'))
    harness.fireEdit()
    vi.advanceTimersByTime(2000)
    expect(harness.writes.length).toBe(before + 1)
  })

  it('save-timing sync runs before save', () => {
    const harness = createHarness(['# 文档', '## 研究背景'].join('\n'))
    harness.service.setSettings({ storageMode: 'source', existingNumberPolicy: 'adopt', syncTiming: 'save' })
    const before = harness.writes.length
    harness.fireSave()
    expect(harness.writes.length).toBe(before + 1)
  })

  it('automatic save sync diagnoses a user-edited wrong number instead of overwriting it (R58)', () => {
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
      '',
    ].join('\n')
    const harness = createHarness(markdown)
    harness.service.setSettings({
      storageMode: 'source',
      existingNumberPolicy: 'adaptive',
      syncTiming: 'save',
    })
    harness.fireSave()
    // The user's real wrong number survives the automatic save.
    expect(harness.markdown()).toContain('### 4.11 3D模型分析')

    // An explicit sync (user repair entry) writes the structural number.
    const explicit = harness.service.resynchronizeAll()
    expect(explicit.status).toBe('APPLIED')
    expect(harness.markdown()).toContain('### 4.1 3D模型分析')
    expect(harness.markdown()).toContain('### 4.2 Python 3.12 环境')
  })

  it('document switch resets guards so the next document syncs', () => {
    const harness = createHarness(['# 文档', '## 研究背景'].join('\n'))
    harness.service.writeNumbersToSource()
    harness.fireSwitch()
    harness.setMarkdown(['# 其他文档', '## 研究背景'].join('\n'))
    const result = harness.service.resynchronizeAll()
    expect(result.status).toBe('APPLIED')
    expect(harness.markdown()).toBe(['# 其他文档', '## 1. 研究背景'].join('\n'))
  })

  it('checks conflicts and returns Lxx lines', () => {
    const harness = createHarness(['# 文档', '## 1.5 研究背景'].join('\n'))
    harness.service.setSettings({ storageMode: 'render' })
    const report = harness.service.checkConflicts()
    expect(report).not.toBeNull()
    expect(report?.issues.length).toBeGreaterThan(0)
    expect(report?.issues[0].line).toBe(2)
  })

  it('preview exposes current and planned lines', () => {
    const harness = createHarness(['# 文档', '## 研究背景'].join('\n'))
    harness.service.setSettings({ storageMode: 'source', existingNumberPolicy: 'adopt' })
    const preview = harness.service.getPreview()
    expect(preview.before[1].after).toBe('## 1. 研究背景')
  })

  it('structure signature ignores body text and hash differs on edit', () => {
    const a = ['# 文档', '## 研究背景'].join('\n')
    const b = a + '\n\n正文'
    expect(computeHeadingStructureSignature(a)).toBe(computeHeadingStructureSignature(b))
    expect(hashMarkdown(a)).not.toBe(hashMarkdown(b))
  })

  // ── R09-03 — user-edited source numbers / ownership / mode switching ──────

  it('keeps a user-edited number under adaptive auto-sync and repairs on explicit sync (R58)', () => {
    const harness = createHarness(['# 文档', '## 研究背景'].join('\n'))
    harness.service.writeNumbersToSource()
    harness.service.setSettings({ syncTiming: 'edit' })
    const before = harness.writes.length

    // The user rewrites the managed number. Adaptive auto-sync must NOT
    // overwrite it: the defect is diagnosed and awaits an explicit repair.
    harness.setMarkdown(['# 文档', '## 2.5 研究背景'].join('\n'))
    harness.fireEdit()
    vi.advanceTimersByTime(1000)

    expect(harness.writes.length).toBe(before)
    expect(harness.markdown()).toContain('## 2.5 研究背景')

    // The explicit repair entry writes the structural number exactly once.
    const explicit = harness.service.resynchronizeAll()
    expect(explicit.status).toBe('APPLIED')
    expect(harness.markdown()).toBe(['# 文档', '## 1. 研究背景'].join('\n'))
    expect(harness.service.resynchronizeAll().status).toBe('UNCHANGED')
  })

  it('an edited prefix loses ownership until the user explicitly adopts it again', () => {
    const harness = createHarness(['# 文档', '## 研究背景'].join('\n'))
    harness.service.writeNumbersToSource()
    harness.service.setSettings({ syncTiming: 'edit', existingNumberPolicy: 'adopt' })
    const before = harness.writes.length

    harness.setMarkdown(['# 文档', '## 2.5 研究背景'].join('\n'))
    harness.fireEdit()
    vi.advanceTimersByTime(1000)

    expect(harness.writes.length).toBe(before)
    expect(harness.markdown()).toContain('## 2.5 研究背景')
    expect(harness.service.adoptExistingNumbers().status).toBe('APPLIED')
    expect(harness.markdown()).toBe(['# 文档', '## 1. 研究背景'].join('\n'))
  })

  it('keeps a USER-PRESERVED number after the user edits it', () => {
    const harness = createHarness(['# 文档', '## 研究背景'].join('\n'))
    harness.service.setSettings({ storageMode: 'source', existingNumberPolicy: 'preserve', syncTiming: 'edit' })
    harness.service.resynchronizeAll()
    const before = harness.writes.length

    harness.setMarkdown(['# 文档', '## 2.5 研究背景'].join('\n'))
    harness.fireEdit()
    vi.advanceTimersByTime(1000)

    expect(harness.writes.length).toBe(before)
    expect(harness.markdown()).toContain('## 2.5 研究背景')
  })

  it('mode switches never delete persisted source numbers', () => {
    const harness = createHarness(['# 文档', '## 研究背景'].join('\n'))
    harness.service.writeNumbersToSource()
    const numbered = harness.markdown()
    const before = harness.writes.length

    harness.service.setSettings({ storageMode: 'render' })
    expect(harness.service.resynchronizeAll().status).toBe('SKIPPED')
    expect(harness.markdown()).toBe(numbered)

    harness.service.setSettings({ storageMode: 'export' })
    expect(harness.service.resynchronizeAll().status).toBe('SKIPPED')
    expect(harness.markdown()).toBe(numbered)

    harness.service.setSettings({ storageMode: 'source' })
    expect(harness.service.resynchronizeAll().status).toBe('UNCHANGED')
    expect(harness.writes.length).toBe(before)
    expect(harness.markdown()).toBe(numbered)
  })

  it('export → source switching still writes a numbered copy only', () => {
    const original = ['# 文档', '## 研究背景'].join('\n')
    const harness = createHarness(original)
    harness.service.setSettings({ storageMode: 'export' })
    const exported = harness.service.exportNumberedMarkdown()
    expect(exported.ok).toBe(true)
    expect(harness.markdown()).toBe(original)

    harness.service.setSettings({ storageMode: 'source', existingNumberPolicy: 'adopt' })
    const result = harness.service.resynchronizeAll()
    expect(result.status).toBe('APPLIED')
    expect(harness.markdown()).toBe(['# 文档', '## 1. 研究背景'].join('\n'))
  })

  it('isolates ownership between documents', () => {
    const harness = createHarness(['# 文档', '## 研究背景'].join('\n'))
    harness.service.writeNumbersToSource()
    const docAWrites = harness.writes.length

    harness.setDocumentKey('docs/other.md')
    harness.fireSwitch()
    harness.setMarkdown(['# 其他文档', '## 研究背景'].join('\n'))
    harness.service.writeNumbersToSource()
    expect(harness.writes.length).toBe(docAWrites + 1)
    expect(harness.markdown()).toBe(['# 其他文档', '## 1. 研究背景'].join('\n'))

    // Back to doc A: its own document override (source/adopt) still applies and
    // the already-correct file needs no write.
    harness.setDocumentKey('docs/doc.md')
    harness.setMarkdown(['# 文档', '## 1. 研究背景'].join('\n'))
    const beforeBack = harness.writes.length
    expect(harness.service.resynchronizeAll().status).toBe('UNCHANGED')
    expect(harness.writes.length).toBe(beforeBack)
  })

  // ── R239/R243/R244 — write-state model: pending vs real failure ─────────

  it('R239 — a save-timed document is PENDING_AUTO before the first save', () => {
    // Default config is source + save: the number exists at runtime but the
    // authorised trigger has not fired yet.
    const harness = createHarness(['# 文档', '## 占位标题'].join('\n'))
    expect(harness.service.getWriteState()).toBe('PENDING_AUTO')
    expect(harness.service.getDiagnosticsFacts().writeState).toBe('PENDING_AUTO')
  })

  it('R239 — a pending save is not reported as a missing number', () => {
    const harness = createHarness(['# 文档', '## 占位标题'].join('\n'))
    const report = harness.service.checkConflicts()
    expect(report?.issues.some(i => i.code === 'HEADING_NUMBER_MISSING')).toBe(false)
  })

  it('R239 — a successful save write flips the state to WRITTEN', () => {
    const harness = createHarness(['# 文档', '## 占位标题'].join('\n'))
    harness.fireSave()
    expect(harness.markdown()).toContain('## 1. 占位标题')
    expect(harness.service.getWriteState()).toBe('WRITTEN')
  })

  it('R239/R243 — a real write failure is surfaced as FAILED, never hidden', () => {
    const harness = createHarness(['# 文档', '## 占位标题'].join('\n'), { failWrite: true })
    const result = harness.service.resynchronizeAll()
    expect(result.status).toBe('FAILED')
    expect(harness.service.getWriteState()).toBe('FAILED')
    expect(harness.service.getDiagnosticsFacts().writeState).toBe('FAILED')
    // The failure escalation lives on the conflict report (error severity).
    const report = harness.service.checkConflicts()
    const missing = report?.issues.find(i => i.code === 'HEADING_NUMBER_MISSING')
    expect(missing?.severity).toBe('warning')
    expect(missing?.message).toContain('编号保存失败')
  })

  it('R240 — render-only documents are never asked for a source number', () => {
    const harness = createHarness(['# 文档', '## 占位标题'].join('\n'))
    harness.service.setSettings({ storageMode: 'render' })
    expect(harness.service.getWriteState()).toBe('RENDER_ONLY')
    expect(harness.service.checkConflicts()?.issues.some(i => i.code === 'HEADING_NUMBER_MISSING')).toBe(false)
  })

  it('R244 — filling missing numbers keeps an existing wrong source number', () => {
    const harness = createHarness(['# 文档', '## 9. 占位标题', '## 数据说明'].join('\n'))
    harness.service.setSettings({ storageMode: 'source', existingNumberPolicy: 'adaptive', syncTiming: 'manual' })
    const result = harness.service.fillMissingNumbers()
    expect(result.status).toBe('APPLIED')
    expect(harness.markdown()).toContain('## 9. 占位标题')
    // The structural number is 2. (the second H2); only the MISSING prefix is
    // written, the user's existing 9. is untouched.
    expect(harness.markdown()).toContain('## 2. 数据说明')
  })

  it('R245 — a written number is never projected a second time', () => {
    const harness = createHarness(['# 文档', '## 占位标题'].join('\n'))
    harness.fireSave()
    const plan = harness.service.planCurrent()
    const heading = plan?.headings.find(h => h.title === '占位标题')
    expect(heading?.detected?.numberText).toBe('1')
    expect(heading?.visibleNumber).toBe('1')
    expect(plan?.patches).toHaveLength(0)
    expect(harness.markdown()).not.toMatch(/1\.\s+1\./)
  })
})
