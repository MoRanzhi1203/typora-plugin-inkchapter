import { record } from './contract-schema'

export const ruleKinds = ['figure','table','code','formula'] as const
export type RuleKind = typeof ruleKinds[number]
export const isRuleKind = (kind: unknown): kind is RuleKind => ruleKinds.some(k => k === kind)
export const numberingKinds = [...ruleKinds,'heading','object'] as const
export type NumberingKind = typeof numberingKinds[number]
export const isNumberingKind = (k: unknown): k is NumberingKind => k === 'heading' || k === 'object' || isRuleKind(k)
// Keep the agent-only bundle independent of the heading renderer and format library.
export const headingPresets = ['decimal-hierarchical','chinese-chapter','chinese-outline','academic-paper',
  'chapter-section-clause','appendix-hierarchical','roman-hierarchical','roman-mixed','letter-mixed'] as const
export type HeadingPatch = {
  scope: 'global' | 'document'; enabled?: boolean; headingNumberingVisible?: boolean
  numberingStart?: 'h1' | 'h2'; preset?: typeof headingPresets[number]
}
export function headingPatch(value: unknown): value is HeadingPatch {
  return record(value) && (value.scope === 'document' || value.scope === 'global') && Object.keys(value).length > 1 &&
    Object.keys(value).every(k => ['scope','enabled','headingNumberingVisible','numberingStart','preset'].includes(k)) &&
    (!('enabled' in value) || typeof value.enabled === 'boolean') &&
    (!('headingNumberingVisible' in value) || typeof value.headingNumberingVisible === 'boolean') &&
    (!('numberingStart' in value) || value.numberingStart === 'h1' || value.numberingStart === 'h2') &&
    (!('preset' in value) || headingPresets.some(p => p === value.preset))
}
const persistenceOptions = {
  storageMode: ['source','render','export'], existingNumberPolicy: ['adaptive','adopt','replace','preserve','detect-only'],
  syncTiming: ['manual','edit','save'], adaptiveNumberingStyle: ['plugin','document'],
  dedupeProjectedNumbers: [true,false], protectManagedNumbers: [true,false],
} as const
type PersistencePatch = { [K in keyof typeof persistenceOptions]?: typeof persistenceOptions[K][number] }
type Scope = 'document' | 'global'
export type HeadingPolicy = { scope: Scope; maxLevel: 2 | 3 | 4 | 5 | 6 | null } |
  { scope: 'global'; unnumberedCounterPolicy: 'skip' | 'consume' } | { scope: Scope; persistence: PersistencePatch | null }
export function headingPolicy(input: unknown): input is HeadingPolicy {
  if (!record(input) || Object.keys(input).length !== 2 || input.scope !== 'document' && input.scope !== 'global') return false
  if ('maxLevel' in input) return input.maxLevel === null ? input.scope === 'document' :
    Number.isInteger(input.maxLevel) && Number(input.maxLevel) >= 2 && Number(input.maxLevel) <= 6
  if ('unnumberedCounterPolicy' in input) return input.scope === 'global' &&
    (input.unnumberedCounterPolicy === 'skip' || input.unnumberedCounterPolicy === 'consume')
  const p = input.persistence
  if (p === null) return input.scope === 'document'
  return record(p) && Object.keys(p).length > 0 && Object.entries(p).every(([k,v]) =>
    Object.hasOwn(persistenceOptions,k) && persistenceOptions[k as keyof PersistencePatch].some(option => option === v))
}
const objectOptions = {
  storageMode: persistenceOptions.storageMode, syncTiming: persistenceOptions.syncTiming,
  existingCaptionPolicy: ['preserve','adopt','replace','detect-only'],
  codeOnly: [true,false], dedupeProjectedNumbers: [true,false],
} as const
type ObjectFields = { [K in keyof typeof objectOptions]?: typeof objectOptions[K][number] }
export function objectPolicy(input: unknown): input is { scope: Scope; persistence: ObjectFields | null } {
  if (!record(input) || Object.keys(input).length !== 2 || input.scope !== 'document' && input.scope !== 'global') return false
  const p = input.persistence
  if (p === null) return input.scope === 'document'
  return record(p) && Object.keys(p).length > 0 && Object.entries(p).every(([key,value]) =>
    Object.hasOwn(objectOptions,key) && objectOptions[key as keyof ObjectFields].some(v => v === value))
}
export type HeadingException = { scope: 'document'; clearOverrides: true } |
  { scope: 'document'; line: number; level: number; range: 'self' | 'following' | 'subtree'; mode: 'inherit' | 'numbered' | 'unnumbered' }
export function headingException(input: unknown): input is HeadingException {
  if (!record(input) || input.scope !== 'document') return false
  if ('clearOverrides' in input) return Object.keys(input).length === 2 && input.clearOverrides === true
  return Object.keys(input).length === 5 && Number.isSafeInteger(input.line) && Number(input.line) > 0 && Number(input.line) <= 524288 &&
    Number.isInteger(input.level) && Number(input.level) >= 1 && Number(input.level) <= 6 &&
    (input.range === 'self' || input.range === 'following' || input.range === 'subtree') &&
    (input.mode === 'unnumbered' || input.mode === 'inherit' && input.range !== 'following' || input.mode === 'numbered' && input.range !== 'subtree')
}
export type RestoreRule = (check: () => void) => void
export interface RulePlan { changed: boolean; receipt?: object; write(check: () => void): RestoreRule }
export interface RulePort {
  inspect(): object
  pinPreferences?(): () => boolean
  plan(input: unknown): RulePlan
  formats?: { page(offset: number, formatId?: string, slot?: number): object; plan(input: unknown): RulePlan }
}
// Portable workflows deliberately omit free text, even for legacy templates.
export function portableRule(input: unknown) {
  if (!record(input) || !Object.keys(input).length || !Object.keys(input).every(k => ['enabled','preset','startAt','minDigits','position','scope'].includes(k))) return false
  if ('enabled' in input && typeof input.enabled !== 'boolean' || 'position' in input && input.position !== 'above' && input.position !== 'below') return false
  if ('preset' in input && (typeof input.preset !== 'string' || !/^(global|(chapter|section)-(dot|dash))$/.test(input.preset) || 'scope' in input)) return false
  const integer = (n: unknown, max: number) => Number.isSafeInteger(n) && Number(n) >= 1 && Number(n) <= max
  if ('startAt' in input && !integer(input.startAt,999999) || 'minDigits' in input && !integer(input.minDigits,6)) return false
  if (!('scope' in input)) return true
  const s = input.scope
  return record(s) && Object.keys(s).length === 4 && (s.resetLevel === 'document' || integer(s.resetLevel,6)) &&
    (s.prefixLevel === 'none' || integer(s.prefixLevel,6)) && (s.style === 'dash' || s.style === 'dot') &&
    (s.missingLevelPolicy === 'nearest-ancestor' || s.missingLevelPolicy === 'document' || s.missingLevelPolicy === 'diagnostic')
}
