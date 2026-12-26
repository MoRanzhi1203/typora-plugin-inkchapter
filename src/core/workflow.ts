import { createHash } from 'crypto'
import { headingPatch, headingPolicy, headingException, objectPolicy, portableRule } from './object-rule-contract'
import { validImageStyle } from './image-contract'
import { record } from './contract-schema'
import { CapabilityError } from './capability-registry'

export type Step = {
  id: string; action: string; schemaVersion: number; input: Record<string,unknown>
  from?: string; when?: { step: string; count: 'zero' | 'positive' }
  repeat?: number; parallel?: string; onFailure?: 'stop' | 'continue'
}
export type Workflow = { schema: 1; steps: Step[] }
export type StepPolicy = { permission: string; effect: 'read' | 'view' | 'settings' | 'write' | 'save' | 'resource' | 'export'; target: 'document' | 'settings' | 'document-directory' }
const policy = (permission: string, effect: StepPolicy['effect'] = 'read'): StepPolicy =>
  ({ permission, effect, target: effect === 'settings' ? 'settings' : 'document' })
const read = policy('document.inspect')
const output: StepPolicy = { permission: 'export.create', effect: 'export', target: 'document-directory' }
const supported: Record<string,StepPolicy> = {
  'document.read': policy('document.read'), 'heading.outline': read, 'diagnostic.list': read,
  'object.write': policy('document.write','write'), 'object.sync': policy('document.write','write'),
  'object.adopt': policy('document.write','write'), 'object.remove': policy('document.write','write'),
  'image.style': policy('document.write','write'),
  'heading.write': policy('document.write','write'), 'heading.fill': policy('document.write','write'),
  'heading.sync': policy('document.write','write'), 'heading.renumber': policy('document.write','write'),
  'heading.remove': policy('document.write','write'), 'heading.clear-manual': policy('document.write','write'),
  'heading.facts': read, 'heading.conflicts': read, 'object.conflicts': read, 'formula.facts': read,
  'figure.facts': read, 'table.facts': read, 'code.facts': read, 'code.fold.state': read, 'code.copy': read,
  'code.fold.block': policy('view.control','view'), 'code.fold.set': policy('view.control','view'),
  'heading.override': policy('config.write','settings'), 'heading.clear': policy('config.write','settings'),
  'heading.rules': policy('config.write','settings'), 'heading.automatic': policy('config.write','settings'),
  'heading.visibility': policy('config.write','settings'), 'heading.settings': policy('config.write','settings'),
  'figure.rules': policy('config.write','settings'), 'table.rules': policy('config.write','settings'),
  'object.rules': policy('config.write','settings'),
  'code.rules': policy('config.write','settings'), 'formula.rules': policy('config.write','settings'),
  'template.apply': policy('config.write','settings'), 'diagnostic.fix': policy('document.write','write'),
  'document.save': policy('document.save','save'),
  'image.convert': policy('resource.transfer','resource'),
  'heading.export': output, 'object.export': output,
  'export.html': output, 'export.docx': output, 'export.pdf': output, 'export.png': output,
}
const invalid = (): never => { throw new CapabilityError('INVALID_REQUEST') }
const slug = (id: unknown): id is string => typeof id === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(id)
const closed = (data: unknown, required: string[], optional: string[] = []): data is Record<string,unknown> =>
  record(data) && required.every(k => Object.hasOwn(data,k)) && Object.keys(data).every(k => required.includes(k) || optional.includes(k))
export function stepPolicy(action: string) {
  if (Object.hasOwn(supported,action)) return supported[action]
  if (/^ext-[a-z][a-z0-9-]{0,39}\.(check|fix)$/.test(action)) return action.endsWith('.fix') ? policy('document.write','write') : read
  return invalid()
}
export function numberingStep(action: string) {
  return action === 'heading.override' || action === 'heading.clear' || action === 'heading.settings' || action.endsWith('.rules') || action === 'heading.automatic' || action === 'heading.visibility'
}
function inputFor(action: string, input: unknown) {
  if (action === 'heading.override' || action === 'heading.clear')
    return headingException(input) && ('clearOverrides' in input) === (action === 'heading.clear')
  if (action === 'image.style') return validImageStyle(input)
  if (action === 'heading.clear-manual') return closed(input,['line']) && Number.isSafeInteger(input.line) && Number(input.line) >= 1 && Number(input.line) <= 524288
  if (['heading.write','heading.sync','heading.fill','heading.remove','heading.renumber'].includes(action)) {
    return closed(input,[],['lines']) && (!('lines' in input) || Array.isArray(input.lines) && input.lines.length > 0 && input.lines.length <= 24 &&
      new Set(input.lines).size === input.lines.length && input.lines.every(n => Number.isSafeInteger(n) && n >= 1 && n <= 524288))
  }
  if (action === 'heading.settings') return headingPolicy(input)
  if (action === 'heading.rules') return headingPatch(input)
  if (action === 'heading.automatic' || action === 'heading.visibility') {
    return closed(input,['scope',action === 'heading.automatic' ? 'enabled' : 'headingNumberingVisible']) && headingPatch(input)
  }
  if (action === 'object.rules') return objectPolicy(input)
  if (action.endsWith('.rules')) return portableRule(input) && !(action === 'formula.rules' && record(input) && 'position' in input)
  if (action === 'image.convert') return closed(input,['mode','selection']) && input.selection === 'allLocal' &&
    (input.mode === 'embed' || input.mode === 'relative' || input.mode === 'extract')
  if (action.startsWith('export.') || action === 'heading.export' || action === 'object.export') return closed(input,['target','overwrite']) && input.target === 'document-directory' && input.overwrite === false
  if (action === 'code.copy') return closed(input,['index']) && Number.isSafeInteger(input.index) && Number(input.index) >= 0 && Number(input.index) <= 10000
  if (action === 'code.fold.set' || action === 'code.fold.block') return closed(input,['folded']) && typeof input.folded === 'boolean'
  if (action === 'template.apply') return closed(input,['name','revision']) && slug(input.name) &&
    typeof input.revision === 'string' && /^[0-9a-f]{64}$/.test(input.revision)
  if (action === 'diagnostic.fix') return closed(input,['mode']) && input.mode === 'allSafe'
  return closed(input,[])
}
/** No embedded text, prompts, file names, expressions, tokens or arbitrary action payloads. */
export function workflow(value: unknown): Workflow {
  if (!closed(value,['schema','steps']) || value.schema !== 1 || !Array.isArray(value.steps) || !value.steps.length || value.steps.length > 24) return invalid()
  const steps: Step[] = [], previous = new Map<string,Step>(), groups = new Set<string>()
  let total = 0, width = 0
  for (const s of value.steps) {
    if (!closed(s,['id','action','schemaVersion','input'],['from','when','repeat','parallel','onFailure']) || !slug(s.id) || previous.has(s.id) ||
        typeof s.action !== 'string' || s.action.length > 64 || !inputFor(s.action,s.input)) return invalid()
    const { effect } = stepPolicy(s.action)
    // Source line targets belong to the planned revision. Re-plan after any source mutation.
    if ((s.action === 'image.style' || s.action === 'heading.override' || s.action === 'heading.clear-manual' || record(s.input) && 'lines' in s.input) && steps.some(row => ['write','resource'].includes(stepPolicy(row.action).effect))) return invalid()
    if (effect === 'export' && steps.some(row => row.action === s.action)) return invalid()
    const version = s.action === 'code.copy' || s.action === 'code.fold.block' ? 2 : 1
    if (s.schemaVersion !== version) throw new CapabilityError('VERSION_INCOMPATIBLE')
    if ('repeat' in s && (effect !== 'read' || !Number.isSafeInteger(s.repeat) || Number(s.repeat) < 1 || Number(s.repeat) > 8)) return invalid()
    total += Number(s.repeat ?? 1)
    if (total > 48) throw new CapabilityError('LIMIT_EXCEEDED')
    if ('onFailure' in s && s.onFailure !== 'stop' && !(s.onFailure === 'continue' && effect === 'read')) return invalid()
    if ('parallel' in s) {
      if (!slug(s.parallel) || effect !== 'read' || s.repeat !== undefined) return invalid()
      if (steps.at(-1)?.parallel !== s.parallel) {
        if (groups.has(s.parallel)) return invalid()
        groups.add(s.parallel); width = 0
      }
      if (++width > 4) return invalid()
    }
    if ('when' in s) {
      const c = s.when
      if (!closed(c,['step','count']) || !slug(c.step) || !previous.has(c.step) ||
          c.count !== 'positive' && c.count !== 'zero' || s.parallel && previous.get(c.step)?.parallel === s.parallel) return invalid()
    }
    const needed = s.action === 'code.fold.block' ? 'code.copy' : s.action.startsWith('ext-') && s.action.endsWith('.fix') ? s.action.slice(0,-3) + 'check' : undefined
    if (needed ? !slug(s.from) || previous.get(s.from)?.action !== needed : 'from' in s) return invalid()
    const step = JSON.parse(JSON.stringify(s)) as Step
    previous.set(step.id,step)
    steps.push(step)
  }
  return { schema: 1, steps }
}
export const workflowRevision = (recipe: Workflow) => createHash('sha256').update(JSON.stringify(recipe)).digest('hex')
