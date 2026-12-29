// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type { SourceSession } from './source-session'
import { headingScope, readHeadingStore } from './heading-scope'
import { HeadingPage } from './heading-preferences'
import { readObjectStructure } from './structure-snapshot'
import type { PackageHost } from './package-host'
import { HeadingOverrideStore } from '../heading-numbering/heading-override-store'
import { getDefaultHeadingNumberingSettings, saveHeadingSwitches } from '../heading-numbering/heading-numbering-scope-store'
import { NumberingPersistenceService } from '../heading-numbering/numbering-persistence-service'
import { HeadingNumberingAuthority } from '../heading-numbering/heading-numbering-snapshot'

vi.mock('@typora-community-plugin/core', () => ({ SettingTab: class {
  containerEl = document.createElement('section')
  addSetting(create: (row: unknown) => void) {
    const add = (tag: string) => (init: (el: Element) => void) => {
      const el = document.createElement(tag); init(el); this.containerEl.append(el)
    }
    create({ addName() {}, addDescription() {}, addCheckbox: add('input'), addSelect: add('select') })
  }
} }))
afterEach(() => document.body.replaceChildren())
function prefs(data: Record<string, unknown>) {
  const callbacks = new Map<string, Set<() => void>>()
  return {
    get: (key: string) => data[key],
    set: (key: string, value: unknown) => { data[key] = value; for (const listener of [...callbacks.get(key) ?? []]) listener() },
    onChange: (key: string, listener: () => void) => {
      const listeners = callbacks.get(key) ?? new Set()
      callbacks.set(key, listeners)
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  } as unknown as PackageHost['settings']
}

it('uses the exact historical file only as fallback and never borrows a same-named scope', () => {
  const overrides: Record<string,object> = { 'library/a/Study.md': { mode: 'custom', maxLevel: 3 } }
  const settings = prefs({ levelRange: { defaultMaxLevel: 6, documentOverrides: overrides } })
  expect(headingScope(settings,'a/Study.md','library/a/Study.md').config.maxDepth).toBe(3)
  expect(headingScope(settings,'b/Study.md','library/b/Study.md').config.maxDepth).toBe(6)
  expect(headingScope(settings,null,'library/a/Study.md').config.maxDepth).toBe(6)
  overrides['a/Study.md'] = { mode: 'inherit' }
  expect(headingScope(settings,'a/Study.md','library/a/Study.md').config.maxDepth).toBe(6)
})

it('keeps object chapters aligned with a skipped heading, counter changes and the next document', () => {
  const doc = 'Study.MD', root = document.createElement('div')
  root.id = 'write'; root.innerHTML = '<h2>前言</h2><h2>方法</h2><div class="md-math-block"></div>'
  document.body.append(root)
  const overrides = new HeadingOverrideStore(doc)
  overrides.setOverride(HeadingOverrideStore.fingerprint(doc, 2, { parentLine: null, ancestorLevels: [] }, '前言'), 'unnumbered', 'self', 'manual')
  const specialNumbering = { unnumberedCounterPolicy: 'skip' }
  const settings = prefs({ specialNumbering, headingNumberingScopes: {
    schemaVersion: 1, globalDefault: { ...getDefaultHeadingNumberingSettings(), enabled: true },
    documentOverrides: { [doc]: { headingOverrides: overrides.getAllOverrides() } },
  } })
  const authority = new HeadingNumberingAuthority()
  const chapter = (file: string) => {
    const { snapshot, preceding } = readObjectStructure(settings, root, file, authority, [root.lastElementChild as HTMLElement])
    return [snapshot.physical.map(h => h.label), preceding[0]?.chapterOrdinal]
  }
  expect(chapter(doc)).toEqual([['', '1'], 1])
  specialNumbering.unnumberedCounterPolicy = 'consume'
  expect(chapter(doc)).toEqual([['', '2'], 2])
  expect(chapter('Next.MD')).toEqual([['1', '2'], 2])
})

it('changes visibility independently of maintenance, preserves legacy permissions and refuses stale settings', () => {
  const settings = prefs({}), key = () => 'Study.MD'
  const service = new NumberingPersistenceService({ settings, getDocumentKey: key, getMarkdown: () => '',
    getHeadingSettings: getDefaultHeadingNumberingSettings, getSourceOverrideEntries: () => ({ entries: [], counterPolicy: 'skip' }) })
  service.setSettings({ protectManagedNumbers: false }, 'global')
  service.setSettings({ syncTiming: 'manual', storageMode: 'source' }, 'document')
  const page = new HeadingPage(settings, key, service, new AbortController().signal, {} as SourceSession)
  document.body.append(page.containerEl); page.onshow()
  const visibility = () => page.containerEl.querySelector<HTMLSelectElement>('[aria-label="显示标题编号"]')!
  const enabled = headingScope(settings, key()).config.enabled
  const apply = () => Array.from(page.containerEl.querySelectorAll('button')).find(b => b.textContent === '应用')!.click()
  visibility().value = 'no'; apply()
  expect(headingScope(settings, key()).config).toMatchObject({ headingNumberingVisible: false, enabled })
  expect(service.getSettings()).toMatchObject({ protectManagedNumbers: false, syncTiming: 'manual' })
  visibility().value = 'yes'
  service.setSettings({ protectManagedNumbers: true }, 'document'); apply()
  expect(service.getSettings().protectManagedNumbers).toBe(true)
  expect(headingScope(settings, key()).config.headingNumberingVisible).toBe(false)
  expect(page.containerEl.querySelector('[role=status]')?.textContent).toContain('已变化')
})

it('rebases untouched controls on committed changes and applies drafts only to the active scope', () => {
  const settings = prefs({}), id = 'study.md', other = 'other.md'
  const key = () => id
  const service = new NumberingPersistenceService({ settings, getDocumentKey: key, getMarkdown: () => '',
    getHeadingSettings: () => headingScope(settings, id).config,
    getSourceOverrideEntries: () => ({ entries: [], counterPolicy: 'skip' }) })
  const page = new HeadingPage(settings, key, service, new AbortController().signal, {} as SourceSession)
  document.body.append(page.containerEl); page.onshow()
  const visible = () => page.containerEl.querySelector<HTMLSelectElement>('[aria-label="显示标题编号"]')!
  const enabled = () => page.containerEl.querySelector<HTMLInputElement>('[aria-label="自动维护标题编号"]')!
  const apply = () => Array.from(page.containerEl.querySelectorAll('button')).find(el => el.textContent === '应用')!.click()
  visible().value = 'no'
  visible().dispatchEvent(new Event('change'))
  expect(enabled().disabled).toBe(true)
  expect(enabled().checked).toBe(true)
  expect(headingScope(settings, id).config.headingNumberingVisible).toBe(true)
  const set = (target: string | null, changes: Parameters<typeof saveHeadingSwitches>[2]) =>
    settings.set('headingNumberingScopes', saveHeadingSwitches(readHeadingStore(settings), target, changes))
  set(id, { enabled: false })
  expect(enabled().checked).toBe(false)
  expect(visible().value).toBe('no')
  expect(readHeadingStore(settings).documentOverrides[id].settings).toBeUndefined()
  set(null, { headingNumberingVisible: false })
  expect(headingScope(settings, id).config.headingNumberingVisible).toBe(false)
  set(null, { headingNumberingVisible: true })
  expect(visible().value).toBe('yes')
  expect(enabled().disabled).toBe(false)
  visible().value = 'no'; apply()
  expect(headingScope(settings, id).config).toMatchObject({ enabled: false, headingNumberingVisible: false })
  expect(headingScope(settings, other).config).toMatchObject({ enabled: true, headingNumberingVisible: true })
  page.onhide()
})

it('reviews without writing and refuses confirmation after a revision, external edit, lock or composition', () => {
  const settings = prefs({}), key = () => 'Paper.MD'
  let markdown = '# 文稿\n## 1. 甲\n## 乙\n\n正文', revision = 1, locked = false, disk = true
  const initial = markdown, writes: string[] = []
  const session = {
    generation: 1, lease: () => ({ key: key(), markdown, revision }), isSourceWriteBlocked: () => locked,
    isCurrent: (lease: { revision: number }) => lease.revision === revision,
    disk: { allows: () => disk }, tasks: { info: vi.fn() }, composing: false,
  }
  const service = new NumberingPersistenceService({ settings, getDocumentKey: key, getMarkdown: () => markdown,
    getHeadingSettings: () => headingScope(settings, key()).config,
    getSourceOverrideEntries: () => ({ entries: [], counterPolicy: 'skip' }),
    reloadContentPreservingUndo(next) { writes.push(next); markdown = next; revision++ },
  })
  const page = new HeadingPage(settings, key, service, new AbortController().signal, session as unknown as SourceSession)
  document.body.append(page.containerEl); page.onshow()
  const click = (label: string) => Array.from(page.containerEl.querySelectorAll('button')).find(b => b.textContent === label)!.click()
  const review = () => click('检查并修复编号…')
  expect(page.containerEl.textContent).toContain('1 个已有编号')
  review(); expect(page.containerEl.textContent).toContain('## 2. 乙'); click('放弃操作')
  review(); revision++; click('确认修复')
  review(); locked = true; click('确认修复'); locked = false
  review(); disk = false; click('确认修复'); disk = true
  review(); session.composing = true; click('确认修复'); session.composing = false
  review(); session.generation++; click('确认修复')
  expect(page.containerEl.querySelector('[role=status]')?.textContent).toContain('已变化')
  page.onshow()
  expect(writes).toEqual([])
  expect(service.getSettings().existingNumberPolicy).toBe('adaptive')
  review(); click('确认修复')
  expect(writes).toEqual([initial.replace('## 乙', '## 2. 乙')])
  expect(service.getSettings().existingNumberPolicy).toBe('adaptive')
  click('移除托管编号…'); click('确认移除')
  expect(writes[1]).toBe(initial.replace('1. 甲', '甲'))

  // Review over a page boundary: hidden rows must not be selected again on load.
  markdown = '# 文稿\r\n## 1. 甲\r\n## 9. 乙\r\n' + Array.from({ length: 100 }, (_, i) => '## 标题' + i + '\r\n正文').join('\r\n')
  revision++
  const before = markdown
  page.onshow(); review()
  const boxes = () => page.containerEl.querySelectorAll<HTMLInputElement>('.ic-heading-changes input')
  const all = () => page.containerEl.querySelector<HTMLInputElement>('.ic-heading-changes')!.previousElementSibling!.querySelector('input')!
  all().click(); click('确认修复')
  expect(writes).toHaveLength(2)
  boxes()[0].click(); click('查看更多（还剩 1 处）')
  expect(boxes()[100].checked).toBe(false)
  boxes()[100].click(); click('确认修复')
  const two = before.replace('9. 乙', '2. 乙').replace('## 标题99', '## 102. 标题99')
  expect(writes.slice(2)).toEqual([two])
  review(); all().click(); boxes()[1].click(); click('确认修复')
  expect(writes.slice(3)).toEqual([two.replace('## 标题1\r', '## 4. 标题1\r')])
})
