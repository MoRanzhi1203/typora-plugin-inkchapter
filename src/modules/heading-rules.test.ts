import { expect, it, vi } from 'vitest'
import { headingPresets } from '../core/object-rule-contract'
import { workflow } from '../core/workflow'
import { getDefaultHeadingNumberingSettings, resolveEffectiveSettings } from '../heading-numbering/heading-numbering-scope-store'
import type { HeadingNumberingScopeStore } from '../heading-numbering/heading-types'
import { PRESET_LIST } from '../heading-numbering/presets'
import type { InkChapterSettings } from '../settings/settings-model'
import { UiConfiguration } from '../settings/ui-configuration'
import { headingRules } from './heading-rules'

function fixture() {
  let id: string | null = 'private-doc', enabled = true
  const initial: HeadingNumberingScopeStore = { schemaVersion: 1, globalDefault: getDefaultHeadingNumberingSettings(),
    globalParagraphLayout: { defaultIndent: 'flush', flushAfterDisplayMath: true, indentShortcutEnabled: true },
    documentOverrides: { 'private-doc': { updatedAt: 4, layoutOverrides: {}, headingOverrides: {} },
      'private-other': { updatedAt: 8, settings: { ...getDefaultHeadingNumberingSettings(), enabled: false } } } }
  const data: Partial<InkChapterSettings> = { headingNumberingScopes: initial }
  const store = { configurationRevision: 0, storedUi: () => ({}), commitUi: vi.fn(),
    get: <K extends keyof InkChapterSettings>(key: K) => data[key] as InkChapterSettings[K],
    commitNumbering<K extends 'caption' | 'captionFormula' | 'headingNumberingScopes'>(key: K, value: InkChapterSettings[K], check: () => void) {
      check(); data[key] = value; this.configurationRevision++
    } }
  const refresh = vi.fn(), service = headingRules(store,() => id,refresh)
  const config = new UiConfiguration({ store, generation: () => 1, enabled: () => enabled, refresh: vi.fn(),
    tocKey: () => 'fixed', checkKey: () => 'fixed', numbering: kind => enabled && kind === 'heading' ? service : undefined })
  const version = () => config.inspect().configVersion
  const apply = (patch: unknown, check = () => {}) => config.apply(version(),undefined,false,check,{ kind: 'heading', patch })
  const undo = () => config.apply(version(),undefined,true,vi.fn())
  return { initial, store, refresh, apply, undo, inspect: () => config.inspect().numbering, data,
    move(v: string | null) { id = v }, disable() { enabled = false } }
}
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
it('cannot use narrow workflow switches to perform a different change', () => {
  for (const [action,input] of [['heading.visibility',{ scope: 'global', enabled: false }],
    ['heading.automatic',{ scope: 'document', enabled: true, preset: 'roman-mixed' }],
    ['heading.rules',{ scope: 'document', preset: 'untrusted' }]]) {
    expect(() => workflow({ schema: 1, steps: [{ id: 'step', action, input, schemaVersion: 1 }] })).toThrow('INVALID_REQUEST')
  }
})
