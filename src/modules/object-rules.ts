import { portableRule, type RuleKind, type RulePort } from '../core/object-rule-contract'
import { record } from '../core/contract-schema'
import { CapabilityError } from '../core/capability-registry'
import { DEFAULT_CAPTION_SETTINGS, type CaptionSettings } from '../heading-numbering/caption-system'
import { validateNumberTemplate, type ObjectNumberingConfig } from '../heading-numbering/object-numbering-engine'
import { migrateObjectNumberingConfig } from '../heading-numbering/object-numbering-settings'
import { normalizeObjectNumberingScope } from '../heading-numbering/object-scope-config'
import { getPublicPresetOptions, selectObjectPreset } from '../heading-numbering/object-numbering-presets'
import type { InkChapterPluginSettings } from '../settings/inkchapter-plugin-settings'

type Store = Pick<InkChapterPluginSettings,'get' | 'commitNumbering'>
const invalid = (): never => { throw new CapabilityError('INVALID_REQUEST') }
const label = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max &&
  !/[\u0000-\u001f\u007f<>\/\\:\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(value)
const safeTemplate = (value: unknown): value is string => typeof value === 'string' && value.length <= 120 &&
  /^(?:\{(?:n|chapter|section|type)\}|[\p{L}\p{N} ().·，、。\/（）—_-])+$/u.test(value) && validateNumberTemplate(value).valid
const presets = getPublicPresetOptions().map(item => item.value)

/** A patch preserves unmentioned legacy fields. Selecting a preset explicitly relinquishes a custom scope. */
export function objectRules(kind: RuleKind, store: Store, refresh: () => void = () => {}): RulePort {
  const formula = kind === 'formula'
  const read = () => formula ? store.get('captionFormula') : store.get('caption')?.types?.[kind]
  const view = () => migrateObjectNumberingConfig(kind,read())
  const publish = (key: 'caption' | 'captionFormula', data: CaptionSettings | ObjectNumberingConfig | undefined, check: () => void) => {
    store.commitNumbering(key,data,check)
    if (JSON.stringify(store.get(key)) !== JSON.stringify(data)) throw Error('CONFIG_UNCONFIRMED')
    try { refresh() } catch { throw Error('CONFIG_UNCONFIRMED') }
  }
  return {
    inspect() {
      const { enabled, preset, position, prefix, startAt, minDigits, scope, template } = view()
      return { kind, enabled, preset, presets, startAt, minDigits, scope: scope ?? null,
        ...(!formula && { position, prefix: label(prefix,48) ? prefix : null,
          ...(preset === 'legacy-custom' && { template: safeTemplate(template) ? template : null }) }) }
    },
    plan(input) {
      if (!record(input) || !Object.keys(input).length) return invalid()
      const { prefix, template, ...numeric } = input
      const effective = view()
      if (Object.keys(numeric).length && !portableRule(numeric) || formula && ('prefix' in input || 'template' in input || 'position' in input) ||
          'prefix' in input && !label(prefix,48) || 'template' in input && (effective.preset !== 'legacy-custom' || 'preset' in input ||
          !safeTemplate(template)) || 'preset' in input && !presets.some(p => p === input.preset)) return invalid()
      const patch: Record<string,unknown> = { ...input, ...('scope' in input && { scope: normalizeObjectNumberingScope(input.scope) }), ...('preset' in input ? selectObjectPreset(presets.find(p => p === input.preset)!) : {}) }
      const key = formula ? 'captionFormula' : 'caption'
      const before = store.get(key)
      const saved = store.get('caption') ?? DEFAULT_CAPTION_SETTINGS
      const next = formula ? { ...effective,...store.get('captionFormula'),...patch } as ObjectNumberingConfig : {
        ...saved, types: { ...saved.types, [kind]: { ...(saved.types?.[kind] ?? DEFAULT_CAPTION_SETTINGS.types[kind]),...patch } },
      }
      if (formula && !('preset' in input) && !Object.hasOwn(before ?? {},'preset')) delete (next as ObjectNumberingConfig).preset
      const changed = Object.keys(input).some(k => JSON.stringify(patch[k]) !== JSON.stringify(effective[k as keyof ObjectNumberingConfig])) ||
        'preset' in input && (effective.scope !== undefined || !Object.hasOwn(read() ?? {},'preset'))
      return { changed, write(check) {
        publish(key,next,check)
        return validate => publish(key,before,validate)
      } }
    },
  }
}
