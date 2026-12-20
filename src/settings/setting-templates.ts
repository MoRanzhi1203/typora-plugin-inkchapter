import { createHash } from 'crypto'
import { record } from '../core/contract-schema'
import { ConfigurationError, type UiConfiguration } from './ui-configuration'

type Entry = ReturnType<UiConfiguration['parse']>[number]
type Definition = { schema: 1; changes: Entry[]; requires: { id: string; version: string }[] }
type Item = { name: string; definition: Definition }
const fail = (code: ConfigurationError['code'] = 'INVALID_REQUEST'): never => { throw new ConfigurationError(code) }
const hash = (definition: Definition) => createHash('sha256').update(JSON.stringify(definition)).digest('hex')
const nameOf = (name: unknown) => typeof name === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(name) ? name : fail()
const closed = (row: unknown, keys: string[]): row is Record<string,unknown> => record(row) &&
  Object.keys(row).length === keys.length && keys.every(k => Object.hasOwn(row,k))

/** Closed, portable UI recipes. No document keys, installation paths or credentials. */
export class SettingTemplates {
  constructor(private config: UiConfiguration) {}
  private definition(value: unknown, stored: boolean): Definition {
    if (!record(value) || value.schema !== 1) return fail()
    const explicit = Object.hasOwn(value,'requires')
    if (stored && !explicit || !closed(value,explicit ? ['schema','changes','requires'] : ['schema','changes'])) return fail()
    const changes = this.config.parse(value.changes)
    const modules = new Map(changes.map(({ key }) => {
      const { id, version } = this.config.moduleVersion(key)
      return [id,version]
    }))
    const versions = value.requires
    if (explicit && (!Array.isArray(versions) || versions.length !== modules.size)) return fail()
    const requires = [...modules.keys()].sort().map((id,i) => {
      const given = explicit && Array.isArray(versions) ? versions[i] : { id, version: modules.get(id) }
      if (!closed(given,['id','version']) || given.id !== id || typeof given.version !== 'string' ||
          !/^[0-9]+\.[0-9]+\.[0-9]+(?:-(?:alpha|beta|rc)\.[0-9]+)?$/.test(given.version) || given.version.length > 40) return fail()
      if (!stored && given.version !== modules.get(id)) return fail('CAPABILITY_UNAVAILABLE')
      return { id, version: given.version }
    })
    return { schema: 1, changes, requires }
  }
  private book(): Item[] {
    const data = this.config.templateStore.read()
    if (data === undefined) return []
    if (!closed(data,['schema','items']) || data.schema !== 1 || !Array.isArray(data.items) || data.items.length > 24) return fail('RESOURCE_CHANGED')
    const names = new Set<string>()
    return data.items.map(row => {
      if (!closed(row,['name','definition'])) return fail('RESOURCE_CHANGED')
      const name = nameOf(row.name)
      if (names.has(name)) return fail('RESOURCE_CHANGED')
      names.add(name)
      return { name, definition: this.definition(row.definition,true) }
    })
  }
  read(method: string, name?: string) {
    const { configVersion } = this.config.inspect()
    const items = this.book()
    if (method === 'list' && name === undefined) return { configVersion, status: 'LIST',
      items: items.map(({ name,definition }) => ({ name, revision: hash(definition), requires: definition.requires })) }
    if (method !== 'inspect' && method !== 'preview' && method !== 'export') return fail()
    const item = items.find(row => row.name === nameOf(name))
    if (!item) return fail('CAPABILITY_UNAVAILABLE')
    if (method === 'export') return { status: 'EXPORTED', configVersion, template:item.definition }
    const result = { ...item, configVersion, revision: hash(item.definition) }
    if (method === 'inspect') return { ...result, status: 'DEFINITION' }
    const { changes } = this.definition(item.definition,false)
    return { ...result, status: 'PREVIEW', ...this.config.preview(changes) }
  }
  write(method: string, name: string, configVersion: string, value: unknown, check: () => void) {
    nameOf(name)
    const current = () => { if (this.config.inspect().configVersion !== configVersion) fail('STALE_PLAN') }
    current()
    const store = this.config.templateStore, items = this.book(), i = items.findIndex(row => row.name === name)
    if (method === 'create' ? i >= 0 : i < 0) return fail('STALE_PLAN')
    if (method === 'delete' || method === 'apply') {
      if (value !== undefined) return fail()
      if (method === 'apply') return this.config.apply(configVersion,this.definition(items[i].definition,false).changes,false,check)
      items.splice(i,1)
    } else {
      if (method !== 'create' && method !== 'update') return fail()
      const definition = this.definition(value,false)
      this.config.preview(definition.changes)
      if (i >= 0 && hash(items[i].definition) === hash(definition)) return { status: 'UNCHANGED', configVersion }
      if (i < 0 && items.length >= 24) return fail('INVALID_REQUEST')
      items[i < 0 ? items.length : i] = { name, definition }
    }
    const validate = () => { check(); current() }
    validate()
    try { store.write({ schema: 1, items },validate) }
    catch (error) {
      if (error instanceof Error && error.message === 'CONFIG_CONFLICT') return fail('RESOURCE_CHANGED')
      if (error instanceof Error && error.message === 'CONFIG_UNCONFIRMED') return fail('OUTCOME_UNKNOWN')
      throw error
    }
    if (JSON.stringify(this.book()) !== JSON.stringify(items)) return fail('OUTCOME_UNKNOWN')
    return { status: 'TEMPLATES_VERIFIED', configVersion: this.config.inspect().configVersion }
  }
}
