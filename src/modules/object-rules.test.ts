import { expect, it, vi } from 'vitest'
import { DEFAULT_CAPTION_SETTINGS } from '../heading-numbering/caption-system'
import { migrateObjectNumberingConfig } from '../heading-numbering/object-numbering-settings'
import { getPublicPresetOptions, selectObjectPreset } from '../heading-numbering/object-numbering-presets'
import { ruleKinds, type RuleKind } from '../core/object-rule-contract'
import { UiConfiguration } from '../settings/ui-configuration'
import type { InkChapterSettings } from '../settings/settings-model'
import { objectRules } from './object-rules'

const scope = { resetLevel: 2, prefixLevel: 1, missingLevelPolicy: 'diagnostic', style: 'dash' }
function setup() {
  let active = true
  const data: Partial<InkChapterSettings> = { caption: structuredClone(DEFAULT_CAPTION_SETTINGS) }
  const store = { storedUi: () => ({}), configurationRevision: 0, commitUi: vi.fn(),
    get: <K extends keyof InkChapterSettings>(key: K) => data[key] as InkChapterSettings[K],
    commitNumbering<K extends 'caption' | 'captionFormula' | 'headingNumberingScopes' | 'formatLibrary'>(key: K, value: InkChapterSettings[K], check: () => void) {
      check(); data[key] = value; this.configurationRevision++
    } }
  const config = new UiConfiguration({ store, enabled: () => true, generation: () => 1, refresh: vi.fn(),
    tocKey: () => 'doc', checkKey: () => 'doc', numbering: kind => active && kind !== 'heading' ? objectRules(kind,store) : undefined })
  const read = (kind: RuleKind) => kind === 'formula' ? data.captionFormula : data.caption?.types[kind]
  const version = () => config.inspect().configVersion
  const apply = (kind: RuleKind, patch: unknown, check = () => {}) => config.apply(version(),undefined,false,check,{ kind, patch })
  return { config, apply, read, data, store, version, disable() { active = false } }
}
it.each(ruleKinds)('matches the UI presets, resets explicit scope, preserves siblings and undoes %s', kind => {
  const f = setup()
  const before = JSON.stringify(f.data)
  const patch = { enabled: true, startAt: 7, minDigits: 3, scope }
  const changed = f.apply(kind,patch)
  expect(f.read(kind)).toMatchObject(patch)
  expect(f.apply(kind,patch).status).toBe('UNCHANGED')
  expect(f.store.configurationRevision).toBe(1)
  f.config.apply(changed.configVersion,undefined,true,vi.fn())
  expect(JSON.stringify(f.data)).toBe(before)
  f.apply(kind,patch)
  for (const { value } of getPublicPresetOptions()) {
    const previous = f.read(kind)
    f.apply(kind,{ preset: value })
    expect(migrateObjectNumberingConfig(kind,f.read(kind))).toEqual(migrateObjectNumberingConfig(kind,{ ...previous,...selectObjectPreset(value) }))
    expect(f.read(kind)).toMatchObject({ enabled: true, startAt: 7, minDigits: 3 })
  }
  for (const other of ['figure','code','table'] as const) if (other !== kind) expect(f.read(other)).toEqual(DEFAULT_CAPTION_SETTINGS.types[other])
})
it('preserves implicit presets, edits legacy formats only in their own mode and never exposes unknown settings', () => {
  const f = setup(), figure = f.data.caption!.types.figure
  Object.assign(figure,{ template: '{chapter}/{n}', privateInfo: 'internal-only' })
  f.apply('figure',{ prefix: 'Fig.', position: 'above', template: '{chapter} / {n}' })
  expect(f.read('figure')).not.toHaveProperty('preset')
  expect(f.read('figure')).toMatchObject({ privateInfo: 'internal-only', position: 'above', prefix: 'Fig.' })
  expect(JSON.stringify(f.config.inspect())).not.toContain('internal-only')
  f.apply('figure',{ preset: 'global' })
  expect(() => f.apply('figure',{ template: '{n}' })).toThrow('INVALID_REQUEST')
})
it('rejects invalid fields, stale versions, disabled modules, missing authority and formula source controls', () => {
  const f = setup(), version = f.version()
  for (const patch of [{}, { minDigits: 7 }, { preset: 'legacy-custom' }, { preset: 'global', scope }, { enabled: 1 },
    { scope: { ...scope, resetLevel: 7 } }, { scope: { ...scope, extra: 1 } }, { formulaMode: 'typora-native' }, { prefix: 'x' },
    { template: 'tag' }, { position: 'above' }, { path: 'other' }]) expect(() => f.apply('formula',patch)).toThrow('INVALID_REQUEST')
  expect(() => f.apply('table',{ prefix: '<script>' })).toThrow('INVALID_REQUEST')
  expect(() => f.apply('code',{ enabled: false },() => { throw Error('revoked') })).toThrow('revoked')
  expect(f.store.configurationRevision).toBe(0)
  f.apply('formula',{ enabled: true })
  expect(() => f.config.apply(version,undefined,true,vi.fn())).toThrow('STALE_PLAN')
  f.disable()
  expect(f.config.inspect().numbering).toEqual([])
  expect(() => f.apply('figure',{ enabled: false })).toThrow('CAPABILITY_UNAVAILABLE')
  expect(() => f.config.apply(f.version(),undefined,true,vi.fn())).toThrow('CAPABILITY_UNAVAILABLE')
})
