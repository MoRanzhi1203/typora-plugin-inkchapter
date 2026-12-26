import { CapabilityError } from '../core/capability-registry'
import { record } from '../core/contract-schema'
import type { HeadingPolicy, RulePlan } from '../core/object-rule-contract'
import { ALLOWED_MAX_LEVELS, levelRangeKey, resolveEffectiveMaxLevel, type HeadingLevelRangeSettings } from '../heading-numbering/heading-types'
import { isAdaptiveNumberingStyleExplicit, normalizeNumberingPersistenceConfig, resolveNumberingPersistenceSettings,
  withNumberingPersistenceSettings, withoutNumberingPersistenceDocumentOverride, type NumberingPersistenceConfig } from '../heading-numbering/numbering-persistence-settings'
import type { InkChapterPluginSettings } from '../settings/inkchapter-plugin-settings'
import type { InkChapterSettings } from '../settings/settings-model'

type Section = 'levelRange' | 'specialNumbering' | 'numberingPersistence'
type Publish = <K extends Section>(section: K, value: InkChapterSettings[K], id: string | null, check: () => void) => void
const unavailable = (): never => { throw new CapabilityError('CAPABILITY_UNAVAILABLE') }
function range(raw?: HeadingLevelRangeSettings): HeadingLevelRangeSettings | undefined {
  if (raw === undefined) return { defaultMaxLevel: 6, documentOverrides: {} }
  if (raw && ALLOWED_MAX_LEVELS.includes(raw.defaultMaxLevel) && record(raw.documentOverrides) &&
      Object.values(raw.documentOverrides).every(v => v && (v.mode === 'inherit' || v.mode === 'custom' && v.maxLevel && ALLOWED_MAX_LEVELS.includes(v.maxLevel)))) return raw
}
// Ownership is source evidence, never a setting. Don't normalize or copy it on a preferences read.
function preferences(raw?: NumberingPersistenceConfig) {
  if (raw === undefined) return normalizeNumberingPersistenceConfig(undefined)
  if (!raw || raw.schemaVersion !== 1 || raw.persistenceRevision !== undefined && raw.persistenceRevision !== 2 ||
    !record(raw.global) || !record(raw.documentOverrides) || !record(raw.ownership) || !record(raw.documentOrigins ?? {})) return
  return normalizeNumberingPersistenceConfig({ ...raw, ownership: {} })
}
export function headingPolicies(store: Pick<InkChapterPluginSettings,'get'>, key: () => string | null,
  activePath: () => string | null, publish: Publish) {
  const change = <K extends Section>(section: K, value: InkChapterSettings[K], id: string | null): RulePlan => {
    const before = store.get(section)
    return { changed: JSON.stringify(value) !== JSON.stringify(before), write(check) {
      publish(section,value,id,check)
      return validate => publish(section,before,id,validate)
    } }
  }
  return {
    inspect() {
      const id = key(), levels = range(store.get('levelRange')), rangeKey = levelRangeKey(levels,id,activePath())
      const prefs = preferences(store.get('numberingPersistence'))
      return {
        range: levels ? { global: levels.defaultMaxLevel, effective: resolveEffectiveMaxLevel(levels,rangeKey),
          source: rangeKey && levels.documentOverrides[rangeKey]?.mode === 'custom' ? 'document' : 'global' } : null,
        unnumberedCounterPolicy: store.get('specialNumbering')?.unnumberedCounterPolicy === 'consume' ? 'consume' : 'skip',
        persistence: prefs ? { global: prefs.global, effective: resolveNumberingPersistenceSettings(prefs,id),
          overridden: id ? Object.keys(prefs.documentOverrides[id] ?? {}) : [],
          adaptiveStyleExplicit: isAdaptiveNumberingStyleExplicit(prefs,id) } : null,
      }
    },
    plan(input: HeadingPolicy) {
      const id = key()
      if (input.scope === 'document' && !id) return unavailable()
      if ('maxLevel' in input) {
        const raw = store.get('levelRange'), current = range(raw) ?? unavailable()
        if (input.scope === 'global') return change('levelRange',current.defaultMaxLevel === input.maxLevel ? raw :
          { ...current, defaultMaxLevel: input.maxLevel ?? unavailable() },id)
        const k = levelRangeKey(current,id,activePath()) ?? unavailable()
        const local = current.documentOverrides[k]
        if (input.maxLevel === null && local?.mode !== 'custom' || local?.mode === 'custom' && local.maxLevel === input.maxLevel)
          return change('levelRange',raw,id)
        const documentOverrides = { ...current.documentOverrides }
        documentOverrides[k] = input.maxLevel === null ? { mode: 'inherit' } : { mode: 'custom', maxLevel: input.maxLevel }
        return change('levelRange',{ ...current, documentOverrides },id)
      }
      if ('unnumberedCounterPolicy' in input) {
        const raw = store.get('specialNumbering')
        if (raw !== undefined && (!raw || !['skip','consume'].includes(raw.unnumberedCounterPolicy))) return unavailable()
        const initial = raw ?? { nameSettings: { enabled: false, candidates: [], matchMode: 'trim', matchAction: 'prompt' } }
        return change('specialNumbering',input.unnumberedCounterPolicy === (raw?.unnumberedCounterPolicy ?? 'skip') ? raw :
          { ...initial, unnumberedCounterPolicy: input.unnumberedCounterPolicy },id)
      }
      const raw = store.get('numberingPersistence'), normalized = preferences(raw) ?? unavailable()
      const source = raw ?? normalized
      const updated = input.persistence === null ? withoutNumberingPersistenceDocumentOverride(normalized,id) :
        withNumberingPersistenceSettings(normalized,input.persistence,input.scope,id)
      if (input.scope === 'global') {
        const fields = input.persistence ?? unavailable()
        const mode = fields.storageMode !== undefined || fields.syncTiming !== undefined
        // When making a legacy default explicit, materialize both effective values together.
        const next = { ...source, global: { ...source.global, ...fields,
          ...(mode ? { storageMode: updated.global.storageMode, syncTiming: updated.global.syncTiming } : {}) },
          ...(mode ? { globalOrigin: updated.globalOrigin } : {}),
          ...(fields.adaptiveNumberingStyle ? { adaptiveNumberingStyleExplicit: updated.adaptiveNumberingStyleExplicit } : {}) }
        return change('numberingPersistence',next,id)
      }
      const k = id ?? unavailable()
      const documentOverrides = { ...source.documentOverrides }, documentOrigins = { ...source.documentOrigins }
      if (!Object.hasOwn(updated.documentOverrides,k)) {
        if (!Object.hasOwn(documentOverrides,k)) return change('numberingPersistence',raw,id)
        delete documentOverrides[k]; delete documentOrigins[k]
      } else {
        if (Object.hasOwn(documentOverrides,k) && !record(documentOverrides[k])) return unavailable()
        const local = { ...documentOverrides[k] }
        const origin = documentOrigins[k]
        // Do not promote the old implicit pair when only one field becomes explicit.
        if (origin === 'LEGACY_DEFAULT' || origin === 'INHERITED_SETTING') {
          delete local.storageMode; delete local.syncTiming
        }
        documentOverrides[k] = { ...local, ...updated.documentOverrides[k] }
        documentOrigins[k] = updated.documentOrigins?.[k] ?? 'DOCUMENT_OVERRIDE'
      }
      return change('numberingPersistence',{ ...source, documentOverrides, documentOrigins },id)
    },
  }
}
