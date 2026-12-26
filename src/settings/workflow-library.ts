import { record } from '../core/contract-schema'
import { CapabilityError } from '../core/capability-registry'
import { workflow, workflowRevision } from '../core/workflow'
import { ConfigurationError, type UiConfiguration } from './ui-configuration'

const refuse = (code: ConfigurationError['code'] = 'INVALID_REQUEST'): never => { throw new ConfigurationError(code) }
const slug = (name: unknown) => typeof name === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(name) ? name : refuse()
interface Item { name: string; definition: unknown }
function decode(item: Item) {
  if (record(item.definition) && item.definition.schema !== 1) throw new CapabilityError('VERSION_INCOMPATIBLE')
  return workflow(item.definition)
}
export class WorkflowLibrary {
  constructor(private config: UiConfiguration) {}
  private items(): Item[] {
    const data = this.config.workflowStore.read()
    if (data === undefined) return []
    if (!record(data) || data.schema !== 1 || !Array.isArray(data.items) || Object.keys(data).length !== 2 || data.items.length > 24) return refuse('RESOURCE_CHANGED')
    const names = new Set<string>()
    return data.items.map(item => {
      if (!record(item) || !Object.hasOwn(item,'definition') || Object.keys(item).length !== 2) return refuse('RESOURCE_CHANGED')
      const name = slug(item.name)
      if (names.has(name)) return refuse('RESOURCE_CHANGED')
      names.add(name)
      return { name, definition: item.definition }
    })
  }
  list() {
    const { configVersion } = this.config.inspect()
    return { status: 'LIST', configVersion, items: this.items().map(item => {
      try {
        const definition = decode(item)
        return { name: item.name, revision: workflowRevision(definition), steps: definition.steps.length }
      } catch (error) {
        if (!(error instanceof CapabilityError)) throw error
        return { name: item.name, unavailable: error.code }
      }
    }) }
  }
  inspect(name: string) {
    const item = this.items().find(row => row.name === slug(name))
    if (!item) return refuse('CAPABILITY_UNAVAILABLE')
    const definition = decode(item)
    return { status: 'DEFINITION', configVersion: this.config.inspect().configVersion, name, definition, revision: workflowRevision(definition) }
  }
  write(method: string, name: string, configVersion: string, input: unknown, check: () => void) {
    slug(name)
    const validate = () => {
      check()
      if (this.config.inspect().configVersion !== configVersion) refuse('STALE_PLAN')
    }
    validate()
    const items = this.items(), i = items.findIndex(item => item.name === name)
    if (method === 'create' ? i >= 0 : i < 0) return refuse('STALE_PLAN')
    const previous = i >= 0 ? decode(items[i]) : undefined
    if (method === 'delete') {
      if (input !== undefined) return refuse()
      items.splice(i,1)
    } else {
      if (method !== 'create' && method !== 'update' || i < 0 && items.length >= 24) return refuse()
      const definition = workflow(input)
      if (previous && workflowRevision(definition) === workflowRevision(previous)) return { status: 'UNCHANGED', configVersion }
      items[i < 0 ? items.length : i] = { name, definition }
    }
    try { this.config.workflowStore.write({ schema: 1, items },validate) }
    catch (error) {
      if (error instanceof Error && error.message === 'CONFIG_CONFLICT') return refuse('RESOURCE_CHANGED')
      if (error instanceof Error && error.message === 'CONFIG_UNCONFIRMED') return refuse('OUTCOME_UNKNOWN')
      throw error
    }
    if (JSON.stringify(this.items()) !== JSON.stringify(items)) return refuse('OUTCOME_UNKNOWN')
    return { status: 'WORKFLOWS_VERIFIED', configVersion: this.config.inspect().configVersion }
  }
}
