import { record } from './contract-schema'

export const ruleKinds = ['figure','table','code','formula'] as const
export type RuleKind = typeof ruleKinds[number]
export const isRuleKind = (kind: unknown): kind is RuleKind => ruleKinds.some(k => k === kind)
export const numberingKinds = [...ruleKinds,'heading'] as const
export type NumberingKind = typeof numberingKinds[number]
export const isNumberingKind = (k: unknown): k is NumberingKind => k === 'heading' || isRuleKind(k)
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
export type RestoreRule = (check: () => void) => void
export interface RulePlan { changed: boolean; receipt?: object; write(check: () => void): RestoreRule }
export interface RulePort {
  inspect(): object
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
