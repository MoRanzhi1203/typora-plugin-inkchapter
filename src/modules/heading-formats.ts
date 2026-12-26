import { editSlot, readSlot, slotNumber } from './format-slots'
import { createHash } from 'crypto'
import { CapabilityError } from '../core/capability-registry'
import { record } from '../core/contract-schema'
import type { RulePlan, RulePort } from '../core/object-rule-contract'
import { BUILT_IN_PRESET_IDS, type BuiltInPresetId, type CustomNumberingFormat as Format, type FormatLibrary,
  type HeadingNumberingScopeStore as Scopes, type NumberingFormatSource } from '../heading-numbering/heading-types'
import { addFormatToLibrary, blankFormatLevels, copyFormat, createFormat, deleteFormat, getDefaultFormatLibrary,
  getFormatPreview, getOrderedCustomFormats, hideBuiltInPreset, isBuiltInPresetHidden, migrateFormatLibrary,
  renameFormat, resetFormatLibrary, restoreBuiltInPresets, setCustomFormatOrder, showBuiltInPreset, updateFormatInLibrary,
  validateFormatName } from '../heading-numbering/format-library'
import { customFormatRef, findFormatReferences, resolveDocumentFormatBinding, resolveEffectiveFormatId, resolveGlobalDefaultFormatRef } from '../heading-numbering/document-format-binding'
import { inheritHeadingFormat, isClonableHeadingSettings, resolveEffectiveSettings, saveHeadingSettings } from '../heading-numbering/heading-numbering-scope-store'
import { getPresetLevels, PRESETS } from '../heading-numbering/presets'
import type { InkChapterPluginSettings } from '../settings/inkchapter-plugin-settings'
import type { InkChapterSettings } from '../settings/settings-model'

type Section = 'headingNumberingScopes' | 'formatLibrary'
type Publish = <K extends Section>(key: K, value: InkChapterSettings[K], id: string | null, check: () => void) => void
const invalid = (): never => { throw new CapabilityError('INVALID_REQUEST') }
const unavailable = (): never => { throw new CapabilityError('CAPABILITY_UNAVAILABLE') }
const stale = (): never => { throw new CapabilityError('STALE_PLAN') }
const handle = (f: Format) => createHash('sha256').update(f.id,'utf8').digest('hex').slice(0,32)
const preset = (k: unknown): k is BuiltInPresetId => BUILT_IN_PRESET_IDS.some(id => id === k)
const safe = (s: unknown, max: number): s is string => typeof s === 'string' && s.length <= max &&
  !/[\u0000-\u001f\u007f<>\/\\:\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(s)
const match = (row: Record<string,unknown>, ...keys: string[]) => Object.keys(row).length === keys.length + 1 && keys.every(k => Object.hasOwn(row,k))
function library(raw?: FormatLibrary) {
  if (raw === undefined) return getDefaultFormatLibrary()
  if (!raw || ![1,2].includes(raw.version) || !Array.isArray(raw.formats) || raw.formats.some(f => !f || typeof f.id !== 'string' ||
    !f.id || typeof f.name !== 'string' || !isClonableHeadingSettings(f.settings) || ![1,2,3,4,5,6].every(i => Object.hasOwn(f.settings.levels,i)) ||
    !slotNumber(f.settings.maxDepth) || f.version != null && (!Number.isSafeInteger(f.version) || f.version < 0)) ||
    new Set(raw.formats.map(handle)).size !== raw.formats.length) return unavailable()
  const prefs = raw.preferences
  if (prefs && (!Array.isArray(prefs.hiddenBuiltInPresetIds ?? []) || !Array.isArray(prefs.customFormatOrder ?? []))) return unavailable()
  return migrateFormatLibrary(raw)
}
function summary(f: Format, scopes: Scopes) {
  const refs = findFormatReferences(scopes,customFormatRef(f.id))
  return { id: handle(f), version: f.version, name: safe(f.name,30) ? f.name : null,
    global: refs.isGlobalDefault, references: refs.overrideDocumentKeys.length,
    preview: getFormatPreview(f).map(label => safe(label,64) ? label : null) }
}
export function headingFormats(store: Pick<InkChapterPluginSettings,'get'>, key: () => string | null, scopes: () => Scopes,
  publish: Publish): NonNullable<RulePort['formats']> {
  const plan = <K extends Section>(section: K, value: InkChapterSettings[K], receipt?: object): RulePlan => {
    const before = store.get(section), id = key()
    return { changed: JSON.stringify(before) !== JSON.stringify(value), receipt, write(check) {
      publish(section,value,id,check)
      return validate => publish(section,before,id,validate)
    } }
  }
  return {
    page(offset,formatId,slot) {
      const data = library(store.get('formatLibrary')), list = getOrderedCustomFormats(data), original = scopes()
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > list.length) return invalid()
      if (formatId !== undefined || slot !== undefined) {
        if (offset !== 0 || !slotNumber(slot) || !formatId) return invalid()
        const f = list.find(f => handle(f) === formatId) ?? stale()
        return { ...summary(f,original), slot, style: readSlot(f.settings.levels[slot]) }
      }
      const binding = resolveDocumentFormatBinding(original,key()), global = resolveGlobalDefaultFormatRef(original)
      const effective = resolveEffectiveFormatId(binding,global)
      const ref = (value: string) => {
        const builtin = BUILT_IN_PRESET_IDS.find(k => 'preset:' + k === value)
        const custom = data.formats.find(f => customFormatRef(f.id) === value)
        return builtin ?? (custom ? handle(custom) : null)
      }
      return { global: ref(global), effective: ref(effective), mode: binding.mode, total: list.length,
        presets: BUILT_IN_PRESET_IDS.map(id => ({ id, name: PRESETS[id].name, hidden: isBuiltInPresetHidden(data,id) })),
        items: list.slice(offset,offset+12).map(f => summary(f,original)), nextOffset: offset + 12 < list.length ? offset + 12 : null }
    },
    plan(row) {
      if (!record(row) || typeof row.action !== 'string' || !Object.hasOwn(row,'action')) return invalid()
      const raw = store.get('formatLibrary'), data = library(raw), original = scopes(), id = key()
      const edit = (next: FormatLibrary, result?: Format) => plan('formatLibrary',
        JSON.stringify(next) === JSON.stringify(data) ? raw : next, result ? { id: handle(result), version: result.version } : undefined)
      const lookup = (token: unknown) => {
        if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) return invalid()
        return data.formats.find(f => handle(f) === token) ?? stale()
      }
      const name = (text: unknown) => safe(text,30) && !validateFormatName(text,data) ? text.trim() : invalid()
      const inUse = (format: Format) => {
        const refs = findFormatReferences(original,customFormatRef(format.id))
        return refs.isGlobalDefault || refs.overrideDocumentKeys.length > 0
      }
      if (row.action === 'create' && match(row,'name','base')) {
        const title = name(row.name), base = row.base
        const added = base === 'current' ? (() => {
          if (!id) return unavailable()
          const active = resolveEffectiveSettings(original,id,data).effectiveSettings
          const f = createFormat(title,'',{ type: 'blank' },active.levels)
          f.settings.maxDepth = active.maxDepth; f.settings.enabled = active.enabled
          f.settings.showLevelOneNumber = active.numberingStart === 'h1'
          return f
        })() : base === 'blank' ? createFormat(title,'',{ type: 'blank' },blankFormatLevels()) :
          preset(base) ? createFormat(title,'',{ type: 'built-in', presetId: base },getPresetLevels(base)) : copyFormat(lookup(base),title)
        return edit(addFormatToLibrary(data,added),added)
      }
      if (row.action === 'edit' && match(row,'id','slot','patch') && slotNumber(row.slot)) {
        const f = lookup(row.id), levels = f.settings.levels, style = levels[row.slot]
        const updated = editSlot(style,row.slot,row.patch)
        if (JSON.stringify(style) === JSON.stringify(updated)) return edit(data)
        const next = updateFormatInLibrary(data,{ ...f, settings: { ...f.settings, levels: { ...levels, [row.slot]: updated } } })
        return edit(next,next.formats.find(v => v.id === f.id))
      }
      if (row.action === 'rename' && match(row,'id','name')) {
        const f = lookup(row.id)
        if (row.name === f.name) return edit(data)
        const next = updateFormatInLibrary(data,renameFormat(f,name(row.name)))
        return edit(next,next.formats.find(v => v.id === f.id))
      }
      if (row.action === 'move' && match(row,'id','index')) {
        const f = lookup(row.id), items = getOrderedCustomFormats(data)
        if (!Number.isSafeInteger(row.index) || Number(row.index) < 0 || Number(row.index) >= items.length) return invalid()
        if (items[Number(row.index)] === f) return edit(data)
        const order = items.filter(v => v !== f).map(v => v.id)
        order.splice(Number(row.index),0,f.id)
        return edit(setCustomFormatOrder(data,order))
      }
      if (row.action === 'visibility' && match(row,'preset','hidden') && preset(row.preset) && typeof row.hidden === 'boolean') {
        return edit((row.hidden ? hideBuiltInPreset : showBuiltInPreset)(data,row.preset))
      }
      if (row.action === 'restorePresets' && match(row)) return edit(restoreBuiltInPresets(data))
      if (row.action === 'delete' && match(row,'id')) {
        const f = lookup(row.id)
        return inUse(f) ? unavailable() : edit(deleteFormat(data,f.id))
      }
      if (row.action === 'reset' && match(row,'expectedCount')) {
        if (row.expectedCount !== data.formats.length) return stale()
        if (data.formats.some(inUse)) return unavailable()
        if (!data.formats.length && !data.preferences.hiddenBuiltInPresetIds.length) return edit(data)
        return edit(resetFormatLibrary())
      }
      if (row.action === 'inherit' && match(row,'scope') && row.scope === 'document') {
        if (!id) return unavailable()
        const next = inheritHeadingFormat(original,id)
        return plan('headingNumberingScopes',next === original ? store.get('headingNumberingScopes') : next)
      }
      if (row.action === 'apply' && match(row,'scope','id') && (row.scope === 'document' || row.scope === 'global')) {
        if (row.scope === 'document' && !id) return unavailable()
        const local = row.scope === 'document' && id ? original.documentOverrides[id] : undefined
        const base = local?.settings ?? original.globalDefault
        const source = row.scope === 'document' ? local?.formatSource : original.globalDefault.formatSource
        const custom = preset(row.id) ? undefined : lookup(row.id)
        const formatSource: NumberingFormatSource = custom ? { type: 'custom', formatId: custom.id, version: custom.version } :
          { type: 'built-in', presetId: String(row.id) }
        const selected = preset(row.id) ? row.id : 'custom'
        if (source?.type === formatSource.type && base.preset === selected && (source.type === 'built-in' ? source.presetId === selected :
          source.type === 'custom' && source.formatId === custom?.id && source.version === custom?.version)) {
          return plan('headingNumberingScopes',store.get('headingNumberingScopes'))
        }
        const levels = custom?.settings.levels ?? getPresetLevels(selected)
        const next = saveHeadingSettings(original,{ scope: row.scope, documentKey: id, formatSource,
          settings: { ...base, preset: selected, maxDepth: custom?.settings.maxDepth ?? 6, levels, customDefinition: levels } })
        if (base._overrides && (row.scope === 'global' || local?.settings)) {
          const target = row.scope === 'global' ? next.globalDefault : next.documentOverrides[id!].settings!
          target._overrides = base._overrides
        }
        return plan('headingNumberingScopes',next)
      }
      return invalid()
    },
  }
}
