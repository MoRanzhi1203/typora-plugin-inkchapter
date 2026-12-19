import type { ModuleSpec } from './module-runtime'

export interface RuleExtension {
  api: 1
  id: string
  name: string
  version: string
  kind: 'terms'
  configVersion: 2
  rules: readonly { from: string; to: string; boundary: 'word' | 'literal' }[]
}
const reject = (): never => { throw Error('INVALID_EXTENSION') }
const closed = (data: unknown, keys: string[]): data is Record<string,unknown> =>
  !!data && typeof data === 'object' && !Array.isArray(data) && Object.getPrototypeOf(data) === Object.prototype &&
  Object.keys(data).length === keys.length && keys.every(key => Object.hasOwn(data,key))
const term = (value: unknown): value is string => typeof value === 'string' && value.length <= 64 &&
  /^[\p{L}\p{N}]+(?:[ .-][\p{L}\p{N}]+)*$/u.test(value)
export const extensionId = (id: unknown): id is string => typeof id === 'string' && /^ext-[a-z][a-z0-9-]{0,39}$/.test(id)

/** Parse closed data only. Upgrade the in-memory copy; never rewrite the supplied rules. */
export function ruleExtension(data: unknown): RuleExtension {
  if (!closed(data,['api','id','version','name','kind','configVersion','rules']) || data.api !== 1 || data.kind !== 'terms' ||
      !extensionId(data.id) || !term(data.name) || typeof data.version !== 'string' || !/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(data.version) ||
      data.configVersion !== 1 && data.configVersion !== 2 || !Array.isArray(data.rules) || !data.rules.length || data.rules.length > 64) return reject()
  const seen = new Set<string>()
  const rules = data.rules.map((row: unknown) => {
    if (!closed(row,data.configVersion === 1 ? ['from','to'] : ['from','to','boundary']) || !term(row.from) || !term(row.to) ||
        row.from === row.to || seen.has(row.from)) return reject()
    const boundary = data.configVersion === 1 ? 'literal' : row.boundary
    if (boundary !== 'literal' && boundary !== 'word') return reject()
    seen.add(row.from)
    return Object.freeze({ from: row.from, to: row.to, boundary })
  })
  // Do not emit another match (or a growing copy of the same match) inside a replacement.
  if (rules.some(({ to }) => rules.some(({ from }) => to.includes(from)))) return reject()
  return Object.freeze({ api: 1, kind: 'terms', id: data.id, version: data.version, name: data.name,
    configVersion: 2, rules: Object.freeze(rules) })
}

export function ruleSpec(input: unknown): ModuleSpec {
  const { id, name, version } = ruleExtension(input)
  return { id, name, version, core: '1', required: { 'source-safety': '1.0.0' }, optional: [], provides: [],
    host: ['workspace','editor'], activation: 'open', settings: [], resources: [] }
}
