import { normalizeNumberingPersistenceConfig } from '../heading-numbering/numbering-persistence-settings'
import { planException, type HeadingFrame } from './heading-exceptions'
import { headingPolicies } from './heading-policies'
import { headingFormats } from './heading-formats'
import type { InkChapterSettings, NumberingSection } from '../settings/settings-model'
import { CapabilityError } from '../core/capability-registry'
import { record } from '../core/contract-schema'
import { headingPatch, headingPolicy, headingException, type RulePort } from '../core/object-rule-contract'
import { getPresetLevels, PRESET_LIST } from '../heading-numbering/presets'
import { getDefaultHeadingNumberingSettings, resolveEffectiveSettings, sanitizeHeadingNumberingScopeStore, saveHeadingSettings } from '../heading-numbering/heading-numbering-scope-store'
import type { HeadingNumberingScopeStore as Scopes, HeadingNumberingSettings as Settings } from '../heading-numbering/heading-types'
import type { InkChapterPluginSettings } from '../settings/inkchapter-plugin-settings'

type Store = Pick<InkChapterPluginSettings,'get' | 'commitNumbering'> & Partial<Pick<InkChapterPluginSettings,'pinPreferences'>>
const unavailable = (): never => { throw new CapabilityError('CAPABILITY_UNAVAILABLE') }
const presets = PRESET_LIST.map(p => p.key)
function load(raw: Scopes | undefined): Scopes | null {
  if (raw === undefined) return { schemaVersion: 1, globalDefault: getDefaultHeadingNumberingSettings(), documentOverrides: {},
    globalParagraphLayout: { defaultIndent: 'flush', flushAfterDisplayMath: true, indentShortcutEnabled: true } }
  if (!raw || raw.schemaVersion !== 1 || !record(raw.documentOverrides)) return null
  const shape = (s: Settings) => !!s && typeof s.enabled === 'boolean' && (s.preset === 'custom' || presets.includes(s.preset)) &&
    (s.headingNumberingVisible === undefined || typeof s.headingNumberingVisible === 'boolean') &&
    (s.numberingStart === undefined || s.numberingStart === 'h1' || s.numberingStart === 'h2') &&
    [1,2,3,4,5,6].every(i => Object.hasOwn(s.levels ?? {},i))
  const valid = sanitizeHeadingNumberingScopeStore(raw)
  // The UI may display a repaired fallback. An unattended patch must never persist it over corrupt data.
  if (!valid || !shape(valid.globalDefault) || Object.entries(raw.documentOverrides).some(([id,row]) =>
    !record(row) || !Object.hasOwn(valid.documentOverrides,id) || valid.documentOverrides[id] !== row ||
    row.settings !== undefined && !shape(row.settings))) return null
  return valid
}
function view(settings: Settings) {
  return { enabled: settings.enabled !== false, headingNumberingVisible: settings.headingNumberingVisible !== false,
    numberingStart: settings.numberingStart === 'h1' ? 'h1' : 'h2', preset: presets.includes(settings.preset) ? settings.preset : 'custom' }
}
export function headingRules(store: Store, key: () => string | null, refresh: () => void = () => {},
  activePath: () => string | null = () => null, frame: () => HeadingFrame | null = () => null): RulePort {
  const current = () => {
    const id = key()
    return id && !Object.hasOwn(Object.prototype,id) && id !== 'prototype' ? id : null
  }
  const read = () => store.get('headingNumberingScopes')
  const publish = <K extends NumberingSection>(section: K, value: InkChapterSettings[K], id: string | null, check: () => void) => {
    store.commitNumbering(section,value,() => {
      check()
      if (current() !== id) throw Error('CONFIG_CONFLICT')
    })
    if (JSON.stringify(store.get(section)) !== JSON.stringify(value)) throw Error('CONFIG_UNCONFIRMED')
    try { refresh() } catch { throw Error('CONFIG_UNCONFIRMED') }
  }
  const policies = headingPolicies(store,current,activePath,publish)
  return {
    pinPreferences: () => store.pinPreferences?.(normalizeNumberingPersistenceConfig) ?? (() => false),
    formats: headingFormats(store,current,() => load(read()) ?? unavailable(),publish),
    inspect() {
      const scope = load(read()), id = current()
      if (!scope) return { kind: 'heading', available: false }
      const row = id ? scope.documentOverrides[id] : undefined, local = row?.settings
      const overrideCount = Object.keys(row?.headingOverrides ?? local?._overrides ?? {}).length
      return { kind: 'heading', ...policies.inspect(), overrideCount, presets: [...presets], global: view(scope.globalDefault), documentScope: !!id,
        source: local ? 'document' : 'global', effective: view(resolveEffectiveSettings(scope,id).effectiveSettings) }
    },
    plan(input) {
      if (headingPolicy(input)) return policies.plan(input)
      if (headingException(input)) {
        const before = read(), original = load(before) ?? unavailable(), id = current() ?? unavailable()
        const plan = planException(original,id,input,frame)
        return { changed: plan.changed, write(check) {
          publish('headingNumberingScopes',plan.next,id,() => { check(); plan.verify() })
          return validate => publish('headingNumberingScopes',before,id,validate)
        } }
      }
      if (!headingPatch(input)) throw new CapabilityError('INVALID_REQUEST')
      const before = read(), original = load(before), id = current()
      if (!original || input.scope === 'document' && !id) return unavailable()
      const local = input.scope === 'document' && id ? original.documentOverrides[id] : undefined
      const base = local?.settings ?? original.globalDefault
      const { scope, preset, ...patch } = input
      const previous = view(base)
      const source = scope === 'document' ? local?.formatSource : base.formatSource
      const changed = Object.entries(patch).some(([k,v]) => previous[k as keyof typeof previous] !== v) ||
        !!preset && (base.preset !== preset || source?.type !== 'built-in' || source.presetId !== preset)
      const formatSource = preset ? { type: 'built-in' as const, presetId: preset } : undefined
      const settings = { ...base, ...patch, ...(preset && { preset, levels: getPresetLevels(preset), maxDepth: 6 as const }) }
      const next = changed ? saveHeadingSettings(original,{ scope, documentKey: id, settings, formatSource }) : original
      // Keep legacy per-heading exceptions separate from the selected format.
      if (changed && base._overrides && (scope === 'global' || local?.settings)) {
        const target = scope === 'global' ? next.globalDefault : next.documentOverrides[id!].settings!
        target._overrides = base._overrides
      }
      return { changed, write(check) {
        publish('headingNumberingScopes',next,id,check)
        return validate => publish('headingNumberingScopes',before,id,validate)
      } }
    },
  }
}
