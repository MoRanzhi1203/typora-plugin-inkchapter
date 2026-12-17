// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { HeadingPage } from './heading-preferences'
import { readObjectStructure } from './structure-snapshot'
import type { PackageHost } from './package-host'
import { HeadingOverrideStore } from '../heading-numbering/heading-override-store'
import { getDefaultHeadingNumberingSettings } from '../heading-numbering/heading-numbering-scope-store'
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
  return { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = value } } as unknown as PackageHost['settings']
}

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

it('changes protection independently of save timing, inherits it and refuses stale settings', () => {
  const settings = prefs({}), key = () => 'Study.MD'
  const service = new NumberingPersistenceService({ settings, getDocumentKey: key, getMarkdown: () => '',
    getHeadingSettings: getDefaultHeadingNumberingSettings, getSourceOverrideEntries: () => ({ entries: [], counterPolicy: 'skip' }) })
  service.setSettings({ protectManagedNumbers: false }, 'global')
  service.setSettings({ syncTiming: 'manual', storageMode: 'source' }, 'document')
  const page = new HeadingPage(settings, key, service, new AbortController().signal)
  document.body.append(page.containerEl); page.onshow()
  const protection = () => page.containerEl.querySelector<HTMLSelectElement>('[aria-label="保护已托管的标题编号"]')!
  const apply = () => Array.from(page.containerEl.querySelectorAll('button')).find(b => b.textContent === '应用')!.click()
  expect(protection().value).toBe('inherit')
  protection().value = 'on'; apply()
  expect(service.getSettings()).toMatchObject({ protectManagedNumbers: true, syncTiming: 'manual' })
  protection().value = 'inherit'; apply()
  expect(service.getSettings()).toMatchObject({ protectManagedNumbers: false, syncTiming: 'manual' })
  protection().value = 'off'
  service.setSettings({ protectManagedNumbers: true }, 'document'); apply()
  expect(service.getSettings().protectManagedNumbers).toBe(true)
  expect(page.containerEl.querySelector('[role=status]')?.textContent).toContain('已变化')
})
