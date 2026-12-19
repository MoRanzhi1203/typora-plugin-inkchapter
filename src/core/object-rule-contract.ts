import { record } from './contract-schema'

export const ruleKinds = ['figure','table','code','formula'] as const
export type RuleKind = typeof ruleKinds[number]
export const isRuleKind = (kind: unknown): kind is RuleKind => ruleKinds.some(k => k === kind)
export type RestoreRule = (check: () => void) => void
export interface RulePort {
  inspect(): object
  plan(input: unknown): { changed: boolean; write(check: () => void): RestoreRule }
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
