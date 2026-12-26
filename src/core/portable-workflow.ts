import { CapabilityError } from './capability-registry'
import { record } from './contract-schema'
import { workflow } from './workflow'

const invalid = (): never => { throw new CapabilityError('INVALID_REQUEST') }
const slot = /^@(extension|template|target)([1-9]|1[0-9]|2[0-4])$/
const exact = (o: Record<string,unknown>,keys: string[]) => Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o,k))
const targeted = (input: Record<string,unknown>) => ['lines','line','index'].some(k => Object.hasOwn(input,k))

/** Only the closed workflow vocabulary crosses libraries. Rebind private selectors,
 * extension IDs and template revisions rather than silently selecting a local namesake. */
export function exportSkill(value: unknown) {
  const { steps } = workflow(value)
  const labels = new Map(steps.map((step,i) => [step.id,'step' + (i+1)]))
  const groups = new Map<string,string>(), refs = new Map<string,string>()
  function alias(key: string,kind: string) {
    if (!refs.has(key)) refs.set(key,'@' + kind + (refs.size+1))
    return refs.get(key)!
  }
  for (const step of steps) {
    step.id = labels.get(step.id)!
    if (step.from) step.from = labels.get(step.from)!
    if (step.when) step.when.step = labels.get(step.when.step)!
    if (step.parallel) {
      if (!groups.has(step.parallel)) groups.set(step.parallel,'group' + (groups.size+1))
      step.parallel = groups.get(step.parallel)!
    }
    if (step.action.startsWith('ext-')) {
      const [module,operation] = step.action.split('.')
      step.action = alias(module,'extension') + '.' + operation
    } else if (step.action === 'template.apply') {
      step.input = { slot:alias(JSON.stringify([step.input.name,step.input.revision]),'template') }
    } else if (targeted(step.input)) step.input = { slot:alias('target:' + step.id,'target') }
  }
  return { schema:1,steps }
}

// This is a read-only compilation step. Authority, versions and registration are
// checked by the same planner as locally created workflows, including at execution.
export function bindSkill(input: unknown) {
  if (!record(input) || !exact(input,['skill','bindings'])) return invalid()
  const {skill,bindings} = input
  if (!record(bindings) || !record(skill) || !exact(skill,['schema','steps']) || skill.schema !== 1 ||
      !Array.isArray(skill.steps) || !skill.steps.length || skill.steps.length > 24) return invalid()
  const used = new Set<string>()
  const take = (key: unknown,kind: string) => {
    if (typeof key !== 'string' || slot.exec(key)?.[1] !== kind || !Object.hasOwn(bindings,key)) return invalid()
    used.add(key)
    return bindings[key]
  }
  const steps = skill.steps.map((step: unknown) => {
    if (!record(step) || typeof step.action !== 'string' || !record(step.input)) return invalid()
    let action = step.action, args = step.input
    if (action.startsWith('ext-') || targeted(args)) return invalid()
    if (action.startsWith('@')) {
      const [ref,operation,...extra] = action.split('.')
      const id = take(ref,'extension')
      if (extra.length || typeof id !== 'string' || !/^ext-[a-z][a-z0-9-]{0,39}$/.test(id) ||
        operation !== 'check' && operation !== 'fix') return invalid()
      action = id + '.' + operation
    }
    if (action === 'template.apply' || Object.hasOwn(args,'slot')) {
      if (!exact(args,['slot'])) return invalid()
      const template = action === 'template.apply'
      const value = take(args.slot,template ? 'template' : 'target')
      if (!record(value) || (!template && !targeted(value))) return invalid()
      args = value
    }
    return { ...step,action,input:args }
  })
  if (used.size !== Object.keys(bindings).length) return invalid()
  return workflow({ schema:1,steps })
}
