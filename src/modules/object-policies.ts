import { CapabilityError } from '../core/capability-registry'
import { record } from '../core/contract-schema'
import { objectPolicy, type RulePort } from '../core/object-rule-contract'
import { normalizeObjectNumberPersistenceConfig, resolveObjectNumberPersistenceSettings,
  type ObjectNumberPersistenceConfig } from '../heading-numbering/object-number-persistence-settings'
import type { InkChapterPluginSettings } from '../settings/inkchapter-plugin-settings'

const section = 'objectNumberingPersistence'
const missing = (): never => { throw new CapabilityError('CAPABILITY_UNAVAILABLE') }
// Project only policy fields. Neither a read nor an unrelated edit normalizes the ownership ledger.
function policies(raw: ObjectNumberPersistenceConfig | undefined) {
  if (raw !== undefined && (!raw || raw.schemaVersion !== 1 || !record(raw.global) ||
      !record(raw.documentOverrides) || !record(raw.ownership))) return
  return normalizeObjectNumberPersistenceConfig(raw && { ...raw, ownership: {} })
}
export function objectPolicies(store: Pick<InkChapterPluginSettings,'get' | 'commitNumbering'> & Partial<Pick<InkChapterPluginSettings,'pinPreferences'>>, key: () => string | null): RulePort {
  const current = () => {
    const id = key()
    return id && !['__proto__','constructor','prototype'].includes(id) ? id : null
  }
  return {
    pinPreferences: () => store.pinPreferences?.(value => value,normalizeObjectNumberPersistenceConfig) ?? (() => false),
    inspect() {
      const config = policies(store.get(section)), id = current()
      return { kind: 'object', persistence: config ? { global: config.global,
        effective: resolveObjectNumberPersistenceSettings(config,id),
        overridden: id ? Object.keys(config.documentOverrides[id] ?? {}) : [] } : null }
    },
    plan(input) {
      if (!objectPolicy(input)) throw new CapabilityError('INVALID_REQUEST')
      const id = current(), local = input.scope === 'document'
      if (local && !id) return missing()
      const before = store.get(section), normalized = policies(before) ?? missing(), source = before ?? normalized
      const { persistence } = input
      let next: ObjectNumberPersistenceConfig
      if (local) {
        const documentOverrides = { ...source.documentOverrides }
        if (persistence === null) delete documentOverrides[id!]
        else documentOverrides[id!] = { ...documentOverrides[id!], ...persistence }
        next = { ...source, documentOverrides }
      } else next = { ...source, global: { ...normalized.global, ...source.global, ...persistence } }
      const changed = local ? JSON.stringify(source.documentOverrides[id!]) !== JSON.stringify(next.documentOverrides[id!]) :
        Object.entries(persistence!).some(([name,value]) => normalized.global[name as keyof typeof normalized.global] !== value)
      function publish(data: typeof before, check: () => void) {
        store.commitNumbering(section,data,() => {
          check()
          if (id !== current()) throw new CapabilityError('STALE_PLAN')
        })
        if (JSON.stringify(store.get(section)) !== JSON.stringify(data)) throw Error('CONFIG_UNCONFIRMED')
      }
      return { changed, write(check) {
        publish(next,check)
        return validate => publish(before,validate)
      } }
    },
  }
}
