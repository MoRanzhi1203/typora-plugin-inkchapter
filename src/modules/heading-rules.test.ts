import { expect, it, vi } from 'vitest'
import { headingPresets } from '../core/object-rule-contract'
import { workflow } from '../core/workflow'
import { getDefaultHeadingNumberingSettings, resolveEffectiveSettings } from '../heading-numbering/heading-numbering-scope-store'
import type { HeadingNumberingScopeStore } from '../heading-numbering/heading-types'
import { PRESET_LIST } from '../heading-numbering/presets'
import type { NumberingSection, InkChapterSettings } from '../settings/settings-model'
import { UiConfiguration } from '../settings/ui-configuration'
import { createDefaultNumberingPersistenceConfig } from '../heading-numbering/numbering-persistence-settings'
import { headingRules } from './heading-rules'
import { HeadingOverrideStore } from '../heading-numbering/heading-override-store'
import { resolveOverrides } from '../heading-numbering/heading-override-resolution'
import type { HeadingFrame } from './heading-exceptions'

function fixture(frame?: () => HeadingFrame | null) {
  let id: string | null = 'private-doc', enabled = true
  const initial: HeadingNumberingScopeStore = { schemaVersion: 1, globalDefault: getDefaultHeadingNumberingSettings(),
    globalParagraphLayout: { defaultIndent: 'flush', flushAfterDisplayMath: true, indentShortcutEnabled: true },
    documentOverrides: { 'private-doc': { updatedAt: 4, layoutOverrides: {}, headingOverrides: {} },
      'private-other': { updatedAt: 8, settings: { ...getDefaultHeadingNumberingSettings(), enabled: false } } } }
  const data: Partial<InkChapterSettings> = { headingNumberingScopes: initial }
  const store = { configurationRevision: 0, storedUi: () => ({}), commitUi: vi.fn(),
    get: <K extends keyof InkChapterSettings>(key: K) => data[key] as InkChapterSettings[K],
    commitNumbering<K extends NumberingSection>(key: K, value: InkChapterSettings[K], check: () => void) {
      check(); data[key] = value; this.configurationRevision++
    } }
  const refresh = vi.fn(), service = headingRules(store,() => id,refresh,() => 'private-full',frame)
  const config = new UiConfiguration({ store, generation: () => 1, enabled: () => enabled, refresh: vi.fn(),
    tocKey: () => 'fixed', checkKey: () => 'fixed', numbering: kind => enabled && kind === 'heading' ? service : undefined })
  const version = () => config.inspect().configVersion
  const apply = (patch: unknown, check = () => {}) => config.apply(version(),undefined,false,check,{ kind: 'heading', patch })
  const undo = () => config.apply(version(),undefined,true,vi.fn())
  const change = (format: Record<string,unknown>) => config.apply(version(),undefined,false,vi.fn(),undefined,format)
  const page = () => config.formatPage(0) as { configVersion: string; nextOffset: number | null; items: { id: string }[]; presets: { hidden: boolean }[] }
  return { config, change, page, version, initial, store, refresh, apply, undo, inspect: () => config.inspect().numbering, data,
    move(v: string | null) { id = v }, disable() { enabled = false } }
}
const exception = { scope: 'document', range: 'self', mode: 'unnumbered', line: 3, level: 2 }
const frame = () => ({ markdown: '# A\n\n## B\n### C\n## D', headings: [
  { key: '1', level: 1 as const, text: 'A' }, { key: '2', level: 2 as const, text: 'B' },
  { key: '3', level: 3 as const, text: 'C' }, { key: '4', level: 2 as const, text: 'D' }] })
it('shares subtree and following-level resolution with the renderer and restores the exact previous rows', () => {
  const live = frame(), h = fixture(() => live)
  const doc = () => h.data.headingNumberingScopes!.documentOverrides['private-doc']
  const modes = () => resolveOverrides(live.headings,new HeadingOverrideStore('private-doc',doc().headingOverrides),h.initial.globalDefault)
  const subtree = { ...exception, range: 'subtree' }
  h.apply(subtree)
  expect(modes().get('2')).toBe('unnumbered'); expect(modes().get('3')).toBe('unnumbered')
  expect(modes().has('4')).toBe(false)
  expect(h.apply(subtree).status).toBe('UNCHANGED')
  h.apply({ ...exception, line: 4, level: 3, mode: 'numbered' })
  expect(modes().get('3')).toBe('numbered')
  h.apply({ ...subtree, mode: 'inherit' }); expect(modes().has('2')).toBe(false)
  h.apply({ ...exception, range: 'following' })
  expect(modes().get('4')).toBe('unnumbered'); expect(modes().get('3')).toBe('numbered')
  const last = structuredClone(doc())
  const clear = { scope: 'document', clearOverrides: true }
  h.apply(clear); expect(h.inspect()[0]).toMatchObject({ overrideCount: 0 })
  expect(doc().layoutOverrides).toEqual({}); expect(h.apply(clear).status).toBe('UNCHANGED')
  h.undo(); expect(doc()).toEqual(last)
  expect(h.data.headingNumberingScopes!.documentOverrides['private-other']).toEqual(h.initial.documentOverrides['private-other'])
  expect(JSON.stringify(h.inspect())).not.toMatch(/private-|hfp-/)
})
it('refuses collisions, invalid lines, stale rendering and ambiguous batches without committing a partial override', () => {
  const live = frame(), h = fixture(() => live)
  for (const p of [{ level: 1 }, { line: 2 }, { scope: 'global' }, { range: 'following', mode: 'inherit' },
    { range: 'subtree', mode: 'numbered' }, { clearOverrides: true }]) {
    expect(() => h.apply({ ...exception, ...p })).toThrow('INVALID_REQUEST')
  }
  expect(() => h.apply(exception,() => { live.headings[1].key = 'changed' })).toThrow('STALE_PLAN')
  live.headings[3].text = 'B'
  expect(() => h.apply(exception)).toThrow('CAPABILITY_UNAVAILABLE')
  live.markdown = live.markdown.replace('## D','## B')
  for (const range of ['self','subtree','following']) expect(() => h.apply({ ...exception, range })).toThrow('CAPABILITY_UNAVAILABLE')
  expect(h.store.configurationRevision).toBe(0)
})
it('does not rewrite ownership evidence, unrelated preferences or legacy exceptions on scoped policy edits', () => {
  const h = fixture()
  const prefs = h.data.numberingPersistence = createDefaultNumberingPersistenceConfig()
  const record = { identity: 'private-identity', ownership: 'adopted' as const, numberText: 'private-label', updatedAt: 1, extra: true }
  prefs.ownership['private-doc'] = { key: record }
  prefs.documentOverrides['private-other'] = { protectManagedNumbers: false, syncTiming: 'manual' }
  const original = structuredClone(prefs)
  const persistence = { adaptiveNumberingStyle: 'document', storageMode: 'source', syncTiming: 'save',
    protectManagedNumbers: true, dedupeProjectedNumbers: false, existingNumberPolicy: 'preserve' }
  const patch = { scope: 'document', persistence }
  expect(h.apply(patch).status).toBe('SETTINGS_VERIFIED')
  expect(h.apply(patch).status).toBe('UNCHANGED')
  expect(h.inspect()[0]).toMatchObject({ persistence: { effective: persistence, adaptiveStyleExplicit: true } })
  expect(JSON.stringify(h.inspect())).not.toContain('private-')
  expect(h.data.numberingPersistence.ownership).toEqual(original.ownership)
  expect(h.data.numberingPersistence.documentOverrides['private-other']).toEqual(original.documentOverrides['private-other'])
  h.apply({ scope: 'document', persistence: null })
  expect(h.data.numberingPersistence.documentOverrides).toEqual(original.documentOverrides)
  expect(h.data.numberingPersistence.ownership).toEqual(original.ownership)
  h.undo(); expect(h.inspect()[0]).toMatchObject({ persistence: { effective: persistence } })
})
it('keeps inherited timing implicit and distinguishes explicit choices from default-filled fields', () => {
  const h = fixture(), prefs = h.data.numberingPersistence = createDefaultNumberingPersistenceConfig()
  prefs.adaptiveNumberingStyleExplicit = false
  prefs.globalOrigin = 'LEGACY_DEFAULT'
  prefs.global.storageMode = 'render'; prefs.global.syncTiming = 'manual'
  const previous = { storageMode: 'render' as const, syncTiming: 'manual' as const, extra: true, protectManagedNumbers: false }
  prefs.documentOverrides['private-doc'] = previous
  prefs.documentOrigins!['private-doc'] = 'INHERITED_SETTING'
  h.apply({ scope: 'document', persistence: { storageMode: 'export' } })
  expect(h.data.numberingPersistence.documentOverrides['private-doc']).toEqual({ extra: true, storageMode: 'export', protectManagedNumbers: false })
  expect(h.inspect()[0]).toMatchObject({ persistence: { effective: { storageMode: 'export', syncTiming: 'save' } } })
  h.apply({ scope: 'global', persistence: { existingNumberPolicy: 'adopt' } })
  expect(h.data.numberingPersistence).toMatchObject({ globalOrigin: 'LEGACY_DEFAULT', adaptiveNumberingStyleExplicit: false })
  h.apply({ scope: 'global', persistence: { syncTiming: 'edit' } })
  expect(h.data.numberingPersistence.global).toMatchObject({ storageMode: 'source', syncTiming: 'edit' })
  const patch = { scope: 'global', persistence: { adaptiveNumberingStyle: 'plugin' } }
  expect(h.apply(patch).status).toBe('SETTINGS_VERIFIED')
  const version = h.version()
  expect(h.apply(patch).status).toBe('UNCHANGED')
  expect(h.version()).toBe(version)
  expect(h.inspect()[0]).toMatchObject({ persistence: { adaptiveStyleExplicit: true } })
})
it('preserves the exact legacy range override and does not merge policy controls or expose internal fields', () => {
  const h = fixture()
  h.data.levelRange = { defaultMaxLevel: 5, documentOverrides: { 'private-full': { mode: 'custom', maxLevel: 3 } } }
  h.data.specialNumbering = { unnumberedCounterPolicy: 'skip', nameSettings: { enabled: true, matchMode: 'trim',
    matchAction: 'prompt', candidates: [{ text: 'private-special', enabled: true }] } }
  expect(h.inspect()[0]).toMatchObject({ range: { global: 5, effective: 3, source: 'document' } })
  h.apply({ scope: 'document', maxLevel: 2 })
  expect(h.data.levelRange.documentOverrides).toEqual({ 'private-full': { mode: 'custom', maxLevel: 2 } })
  h.apply({ scope: 'document', maxLevel: null })
  h.apply({ scope: 'global', maxLevel: 4 })
  h.apply({ scope: 'global', unnumberedCounterPolicy: 'consume' })
  expect(h.inspect()[0]).toMatchObject({ range: { effective: 4, source: 'global' }, unnumberedCounterPolicy: 'consume' })
  expect(h.data.specialNumbering.nameSettings.candidates[0].text).toBe('private-special')
  expect(JSON.stringify(h.inspect())).not.toContain('private-')
  for (const p of [{ maxLevel: 7 },{ maxLevel: 1 },{ maxLevel: 2, enabled: false },{ unnumberedCounterPolicy: 'skip' },
    { persistence: {} }, { persistence: { ownership: {} } }, { persistence: { storageMode: 'manual' } },{ persistence: { protectManagedNumbers: 1 } }]) {
    expect(() => h.apply({ scope: 'document', ...p })).toThrow('INVALID_REQUEST')
  }
  h.move(null)
  expect(() => h.apply({ scope: 'document', persistence: null })).toThrow('CAPABILITY_UNAVAILABLE')
})
it('edits a live linked format, preserves segment order and legacy projection, and protects its references', () => {
  const h = fixture()
  h.apply({ scope: 'global', numberingStart: 'h1' })
  h.change({ action: 'create', name: '罗马', base: 'roman-hierarchical' })
  const { id } = h.page().items[0]
  h.change({ action: 'apply', id, scope: 'document' })
  expect(h.page()).toMatchObject({ mode: 'override', effective: id, items: [{ references: 1 }] })
  const segments = [{ level: 2, tokenStyle: 'roman-upper', prefix: '第', suffix: '节' }, { text: '—' },
    { level: 1, tokenStyle: 'arabic', prefix: '', suffix: '' }]
  const position = { numberAlignment: 'right', numberBoxWidthEm: 4.5, numberTextGapEm: 1.2, alignWrappedLines: true }
  const edit = { action: 'edit', id, slot: 2, patch: { startAt: 4, segments, position } }
  h.change(edit)
  expect(h.change(edit).status).toBe('UNCHANGED')
  expect(h.config.formatPage(0,h.version(),id,2)).toMatchObject({ version: 1, style: { segments, startAt: 4 } })
  const resolved = () => resolveEffectiveSettings(h.data.headingNumberingScopes!,'private-doc',h.data.formatLibrary).effectiveSettings
  expect(resolved().levels[2].multilevelFormatVariants.withLevelOne).toEqual([
    { type: 'level-template-reference', level: 2 },{ type: 'literal', value: '—' },{ type: 'level-template-reference', level: 1 }])
  expect(resolved().levels[2]).toMatchObject({ startAt: 4, position })
  expect(() => h.change({ action: 'delete', id })).toThrow('CAPABILITY_UNAVAILABLE')
  expect(() => h.change({ action: 'reset', expectedCount: 1 })).toThrow('CAPABILITY_UNAVAILABLE')
  h.change({ action: 'inherit', scope: 'document' })
  expect(h.page()).toMatchObject({ mode: 'inherit', effective: 'decimal-hierarchical' })
  expect(h.data.headingNumberingScopes!.documentOverrides['private-doc']).toMatchObject({ headingOverrides: {}, layoutOverrides: {} })
  h.change({ action: 'apply', scope: 'global', id })
  expect(() => h.change({ action: 'delete', id })).toThrow('CAPABILITY_UNAVAILABLE')
  h.change({ action: 'apply', scope: 'global', id: 'letter-mixed' })
  h.change({ action: 'reset', expectedCount: 1 })
  expect(h.page().items).toEqual([])
  h.undo(); expect(h.page().items[0].id).toBe(id)
})
it('paginates an ordered library, preserves private references, and expires cursors on change', () => {
  const h = fixture()
  h.change({ action: 'create', name: '空白', base: 'blank' })
  const origin = h.page().items[0].id
  for (let i = 0; i < 12; i++) h.change({ action: 'create', name: '新格式' + i, base: i === 0 ? 'current' : origin })
  const first = h.page()
  expect(first.nextOffset).toBe(12)
  expect(h.config.formatPage(12,h.version())).toMatchObject({ items: [{ name: '新格式11' }], nextOffset: null })
  h.change({ action: 'move', id: origin, index: 12 })
  expect(() => h.config.formatPage(12,first.configVersion)).toThrow('STALE_PLAN')
  h.change({ action: 'rename', id: origin, name: '新版' })
  expect(h.config.formatPage(12,h.version())).toMatchObject({ items: [{ name: '新版', version: 1 }] })
  h.change({ action: 'visibility', preset: 'letter-mixed', hidden: true })
  expect(h.page().presets.at(-1)?.hidden).toBe(true)
  h.change({ action: 'restorePresets' }); expect(h.page().presets.at(-1)?.hidden).toBe(false)
  const f = h.data.formatLibrary!.formats[0]
  f.name = 'private-path/hidden'; f.description = 'private-note'
  h.initial.documentOverrides['private-other'].formatSource = { type: 'custom', formatId: f.id }
  const last = h.config.formatPage(12,h.version())
  expect(last).toMatchObject({ items: [{ name: null, references: 1 }] })
  expect(JSON.stringify(last)).not.toContain('private-'); expect(JSON.stringify(last)).not.toContain(f.id)
  expect(() => h.change({ action: 'delete', id: origin })).toThrow('CAPABILITY_UNAVAILABLE')
})
it('rejects duplicate, missing, upward and malformed slot edits without changing anything', () => {
  const h = fixture()
  h.change({ action: 'create', name: '格式', base: 'blank' })
  const id = h.page().items[0].id, before = h.version()
  const self = { level: 2, tokenStyle: 'arabic', prefix: '', suffix: '' }
  for (const patch of [{}, { enabled: 1 }, { startAt: 1000 }, { position: { numberBoxWidthEm: -1 } }, { restartAfterLevel: 2 }, { numberTitleSpacing: 'wide' },
    { segments: [] }, { segments: [self,self] }, { segments: [{ ...self, level: 3 },self] }, { segments: [{ text: 'X' }] },
    { segments: [{ ...self, tokenStyle: 'user' }] }, { segments: [{ text: '<b>' },self] }, { file: 'test' }]) {
    expect(() => h.change({ action: 'edit', id, slot: 2, patch })).toThrow('INVALID_REQUEST')
  }
  expect(() => h.change({ action: 'reset', expectedCount: 0 })).toThrow('STALE_PLAN')
  expect(() => h.change({ action: 'create', base: 'blank', name: '格式' })).toThrow('INVALID_REQUEST')
  expect(() => h.change({ action: 'apply', scope: 'document', id, key: 'other' })).toThrow('INVALID_REQUEST')
  expect(h.version()).toBe(before)
})
it('projects only active and global controls; a switch preserves custom links, layout, other documents and idempotent undo', () => {
  const h = fixture(), g = h.initial.globalDefault
  g.preset = 'custom'; g.formatSource = { type: 'custom', formatId: 'private-format' }
  const before = JSON.stringify(h.initial)
  expect(h.inspect()[0]).toMatchObject({ source: 'global', effective: { preset: 'custom' } })
  const patch = { scope: 'document', headingNumberingVisible: false }
  expect(h.apply(patch).status).toBe('SETTINGS_VERIFIED')
  expect(h.apply(patch).status).toBe('UNCHANGED')
  expect(h.refresh).toHaveBeenCalledTimes(1)
  const now = h.data.headingNumberingScopes!
  expect(now.globalDefault.formatSource).toEqual(g.formatSource)
  expect(now.documentOverrides['private-doc']).toMatchObject({ layoutOverrides: {}, headingOverrides: {}, settings: { enabled: true, headingNumberingVisible: false } })
  expect(now.documentOverrides['private-other']).toEqual(h.initial.documentOverrides['private-other'])
  expect(JSON.stringify(h.inspect())).not.toContain('private-')
  h.undo(); expect(JSON.stringify(h.data.headingNumberingScopes)).toBe(before)
  expect(h.refresh).toHaveBeenCalledTimes(2)
})
it('matches every installed built-in grammar and keeps the independent H1 policy', () => {
  expect(headingPresets).toEqual(PRESET_LIST.map(p => p.key))
  const h = fixture()
  h.apply({ scope: 'global', numberingStart: 'h1' })
  for (const { key, levels } of PRESET_LIST) {
    const patch = { scope: 'document', preset: key }
    h.apply(patch)
    const effective = resolveEffectiveSettings(h.data.headingNumberingScopes!,'private-doc').effectiveSettings
    expect(effective.levels).toEqual(levels)
    expect(effective.numberingStart).toBe('h1')
    expect(h.apply(patch).status).toBe('UNCHANGED')
  }
})
it('refuses unknown fields, corrupted scopes, disabled modules, unbound documents and changes during publication', () => {
  const h = fixture()
  for (const row of [{}, { enabled: true }, { scope: 'global' }, { scope: 'global', enabled: 1 },
    { scope: 'document', preset: 'custom' }, { scope: 'other', enabled: true }, { scope: 'global', numberingStart: 'h3' },
    { scope: 'global', id: 'other', enabled: false }]) expect(() => h.apply(row)).toThrow('INVALID_REQUEST')
  const patch = { scope: 'document', enabled: false }
  expect(() => h.apply(patch,() => h.move('other'))).toThrow('RESOURCE_CHANGED')
  h.move(null)
  expect(() => h.apply(patch)).toThrow('CAPABILITY_UNAVAILABLE')
  h.move('private-doc')
  h.initial.documentOverrides['private-other'].settings!.preset = 'unrecognized' as never
  expect(h.inspect()).toEqual([{ kind: 'heading', available: false }])
  expect(() => h.apply(patch)).toThrow('CAPABILITY_UNAVAILABLE')
  h.disable(); expect(h.inspect()).toEqual([])
  expect(() => h.apply(patch)).toThrow('CAPABILITY_UNAVAILABLE')
  expect(h.store.configurationRevision).toBe(0)
})
it('does not resolve a planned line against a later source revision', () => {
  const apply = { id: 'set', action: 'heading.override', input: exception, schemaVersion: 1 }
  const edit = { id: 'fix', action: 'diagnostic.fix', input: { mode: 'allSafe' }, schemaVersion: 1 }
  expect(() => workflow({ schema: 1, steps: [edit, apply] })).toThrow('INVALID_REQUEST')
  expect(workflow({ schema: 1, steps: [apply, edit] }).steps).toHaveLength(2)
})
it('cannot use narrow workflow switches to perform a different change', () => {
  for (const [action,input] of [['heading.visibility',{ scope: 'global', enabled: false }],
    ['heading.automatic',{ scope: 'document', enabled: true, preset: 'roman-mixed' }],
    ['heading.rules',{ scope: 'document', preset: 'untrusted' }],
    ['heading.clear',exception], ['heading.override',{ scope: 'document', clearOverrides: true }]]) {
    expect(() => workflow({ schema: 1, steps: [{ id: 'step', action, input, schemaVersion: 1 }] })).toThrow('INVALID_REQUEST')
  }
})
