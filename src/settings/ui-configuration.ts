import { isNumberingKind, numberingKinds, type NumberingKind, type RulePort, type RestoreRule } from '../core/object-rule-contract'
import { randomBytes } from 'crypto'
import { record } from '../core/contract-schema'
import { DEFAULT_UI_SETTINGS, resolveUiSettings } from './ui-defaults'
import type { InkChapterUiSettings as Ui } from './settings-model'
import type { InkChapterPluginSettings } from './inkchapter-plugin-settings'

type Store = Pick<InkChapterPluginSettings,'configurationRevision'|'storedUi'|'commitUi'> & Partial<Pick<InkChapterPluginSettings,'configurationReady'|'storedTemplates'|'commitTemplates'|'storedWorkflows'|'commitWorkflows'>>
type Module = 'navigation' | 'headings' | 'code-fold' | 'check' | 'interface'
interface Host {
  store: Store
  generation(): number
  enabled(id: Module): boolean
  numbering?(kind: NumberingKind): RulePort | undefined
  moduleVersion?(id: Module): string | undefined
  tocKey(): string | null
  checkKey(): string | null
  refresh(): void
}
const bool = { type: 'boolean' } as const
const rules = {
  bodyTocVisible: ['navigation',bool], bodyTocNumberingEnabled: ['headings',bool],
  diagnosticsEnabled: ['check',bool], requireTitle: ['check',bool], elevateHeadingIssues: ['check',bool],
  diagnosticProfile: ['check',{ type: 'string', enum: ['general','academic','lab-report','custom'] }],
  codeBlockPreviewLines: ['code-fold',{ type: 'integer', enum: [5,10] }], codeBlockAutoExpandOnEdit: ['code-fold',bool],
  academicWidthPreset: ['interface',{ type: 'string', enum: ['narrow','standard','wide','lab-report','custom'] }],
  academicCustomWidthPx: ['interface',{ type: 'integer', minimum: 560, maximum: 1200 }],
  fileTreeLocateFlash: ['interface',bool], emptyWorkspaceCreate: ['interface',bool], ribbon: ['interface',bool],
  'menu.closeAll': ['interface',bool], 'menu.copyAbsolute': ['interface',bool], 'menu.copyRelative': ['interface',bool],
  'menu.revealTree': ['interface',bool], 'menu.revealExplorer': ['interface',bool],
} as const
type Key = keyof typeof rules
type Level = 'global' | 'document'
type Value = string | boolean | number
type Entry = { key: Key; scope: Level; value: Value | null }
const keys = Object.keys(rules) as Key[]
const token = () => randomBytes(16).toString('hex')
export class ConfigurationError extends Error {
  constructor(readonly code: 'INVALID_REQUEST' | 'STALE_PLAN' | 'CAPABILITY_UNAVAILABLE' | 'RESOURCE_CHANGED' | 'OUTCOME_UNKNOWN') { super(code) }
}
function fail(code: ConfigurationError['code']): never { throw new ConfigurationError(code) }
const local = (key: Key) => key === 'bodyTocVisible' || key === 'requireTitle' || key === 'elevateHeadingIssues'
function valid(key: Key, value: unknown): value is Value {
  const spec = rules[key][1]
  if ('enum' in spec) return (spec.enum as readonly unknown[]).includes(value)
  if (spec.type === 'integer') return typeof value === 'number' && Number.isInteger(value) && value >= spec.minimum && value <= spec.maximum
  return typeof value === 'boolean'
}
function read(ui: Partial<Ui>, key: Key): Value | undefined {
  if (key.startsWith('menu.')) return ui.docViewMenu?.[key.slice(5) as keyof Ui['docViewMenu']]
  return ui[key as keyof Ui] as Value | undefined
}
function raw(ui: Partial<Ui>, key: Key, doc: string | null): Value | undefined {
  if (!doc) return read(ui,key)
  if (key === 'bodyTocVisible') return ui.bodyTocOverrides?.[doc]
  if (key === 'requireTitle' || key === 'elevateHeadingIssues') return ui.headingCheckOverrides?.[doc]?.[key]
}
function put(ui: Partial<Ui>, { key, value }: Entry, doc: string | null) {
  const set = (object: Record<string,unknown>, name: string) => {
    if (value === null) delete object[name]
    else object[name] = value
  }
  if (!doc) {
    if (!key.startsWith('menu.')) return set(ui,key)
    const menu = { ...ui.docViewMenu }
    set(menu,key.slice(5))
    if (Object.keys(menu).length) ui.docViewMenu = menu as Ui['docViewMenu']
    else delete ui.docViewMenu
  } else if (key === 'bodyTocVisible') {
    const map = { ...ui.bodyTocOverrides }
    set(map,doc)
    if (Object.keys(map).length) ui.bodyTocOverrides = map
    else delete ui.bodyTocOverrides
  } else {
    const map = { ...ui.headingCheckOverrides }, item = { ...map[doc] }
    set(item,key)
    if (Object.keys(item).length) map[doc] = item
    else delete map[doc]
    if (Object.keys(map).length) ui.headingCheckOverrides = map
    else delete ui.headingCheckOverrides
  }
}

/** Per connection. Only closed public keys leave this service. Raw paths, other
 * documents' overrides and the rest of the store never form part of a receipt. */
export class UiConfiguration {
  private version = token()
  private stamp = ''
  private undo?: Entry[] | { kind: NumberingKind; restore: RestoreRule }
  constructor(private host: Host) {}
  private doc(key: Key) {
    if (!local(key)) return null
    const id = key === 'bodyTocVisible' ? this.host.tocKey() : this.host.checkKey()
    return id && !['__proto__','prototype','constructor'].includes(id) ? id : null
  }
  pinSourcePreferences(kind: 'heading' | 'object' = 'heading') {
    const check = this.host.numbering?.(kind)?.pinPreferences?.(), identity = this.identity(true)
    return () => check?.() === true && identity === this.identity(true)
  }
  private identity(omitRevision = false) {
    if (this.host.store.configurationReady === false) return fail('RESOURCE_CHANGED')
    return JSON.stringify([this.host.generation(),omitRevision ? null : this.host.store.configurationRevision,this.host.tocKey(),this.host.checkKey(),
      keys.filter(key => this.host.enabled(rules[key][0]))])
  }
  private sync() {
    const next = this.identity()
    if (next === this.stamp) return
    this.stamp = next
    this.version = token()
    this.undo = undefined
  }
  inspect() {
    this.sync()
    const ui = this.host.store.storedUi(), resolved = resolveUiSettings(ui)
    const items = keys.flatMap(key => {
      const [moduleId, schema] = rules[key]
      if (!this.host.enabled(moduleId)) return []
      const doc = this.doc(key), localValue = doc ? raw(ui,key,doc) : undefined
      const global = read(resolved,key), explicit = read(ui,key)
      const overridden = typeof localValue === 'boolean'
      return [{ key, moduleId, schema, default: read(DEFAULT_UI_SETTINGS,key), global, documentScope: !!doc,
        effective: overridden ? localValue : global, source: overridden ? 'document' : valid(key,explicit) ? 'global' : 'default',
        sideEffect: moduleId === 'check' ? 'diagnostics' : 'view' }]
    })
    const numbering = numberingKinds.flatMap(kind => this.host.numbering?.(kind)?.inspect() ?? [])
    return { configVersion: this.version, canUndo: !!this.undo, items, numbering }
  }
  formatPage(offset: number, version?: string, id?: string, slot?: number) {
    this.sync()
    if ((offset > 0 || id !== undefined || version !== undefined) && this.version !== version) return fail('STALE_PLAN')
    const port = this.host.numbering?.('heading')?.formats
    if (!port) return fail('CAPABILITY_UNAVAILABLE')
    return { configVersion: this.version, ...port.page(offset,id,slot) }
  }
  private planFormat(input: unknown) {
    const port = this.host.numbering?.('heading')?.formats
    if (!port) return fail('CAPABILITY_UNAVAILABLE')
    return { kind: 'heading' as const, ...port.plan(input) }
  }
  get workflowStore() {
    const { store } = this.host
    if (!store.storedWorkflows || !store.commitWorkflows) return fail('CAPABILITY_UNAVAILABLE')
    return { read: store.storedWorkflows.bind(store), write: store.commitWorkflows.bind(store) }
  }
  get templateStore() {
    const { store } = this.host
    if (!store.storedTemplates || !store.commitTemplates) return fail('CAPABILITY_UNAVAILABLE')
    return { read: store.storedTemplates.bind(store), write: store.commitTemplates.bind(store) }
  }
  moduleVersion(key: Key) {
    const id = rules[key][0]
    return { id, version: this.host.moduleVersion?.(id) }
  }
  parse(entries: unknown) {
    if (!Array.isArray(entries) || !entries.length || entries.length > 32) return fail('INVALID_REQUEST')
    const parsed: Entry[] = [], seen = new Set<string>()
    for (const row of entries) {
      if (!record(row) || Object.keys(row).length !== 3 || !['value','key','scope'].every(k => Object.hasOwn(row,k)) ||
          typeof row.key !== 'string' || !Object.hasOwn(rules,row.key) || (row.scope !== 'document' && row.scope !== 'global')) return fail('INVALID_REQUEST')
      const key = row.key as Key, { scope, value } = row, id = scope + ':' + key
      if (seen.has(id) || value !== null && !valid(key,value)) return fail('INVALID_REQUEST')
      seen.add(id)
      if (scope === 'document' && !local(key)) return fail('INVALID_REQUEST')
      parsed.push({ key, scope, value })
    }
    return parsed
  }
  private plan(entries: unknown) {
    const previous: Entry[] = [], ui = this.host.store.storedUi(), next = { ...ui }
    const diff: (Entry & { before: Value | null })[] = []
    for (const { key, scope, value } of this.parse(entries)) {
      const doc = scope === 'document' ? this.doc(key) : null
      if (!this.host.enabled(rules[key][0]) || scope === 'document' && !doc) return fail('CAPABILITY_UNAVAILABLE')
      const old = raw(ui,key,doc)
      if (old !== undefined && !valid(key,old)) return fail('RESOURCE_CHANGED')
      if (old === value || old === undefined && value === null) continue
      previous.push({ key, scope, value: old ?? null })
      diff.push({ key, scope, before: old ?? null, value })
      put(next,{ key, scope, value },doc)
    }
    return { previous, next, diff }
  }
  preview(entries: unknown) {
    this.sync()
    return { configVersion: this.version, diff: this.plan(entries).diff }
  }
  planRule(kind: unknown, patch: unknown) {
    if (!isNumberingKind(kind)) return fail('INVALID_REQUEST')
    const port = this.host.numbering?.(kind)
    if (!port) return fail('CAPABILITY_UNAVAILABLE')
    return { kind, ...port.plan(patch) }
  }
  apply(version: string, changes: unknown, undo: boolean, check: () => void, rule?: Record<string,unknown>, format?: Record<string,unknown>) {
    this.sync()
    if (version !== this.version) return fail('STALE_PLAN')
    if (undo && changes !== undefined) return fail('INVALID_REQUEST')
    const entries = undo ? this.undo : changes
    const restore = undo && this.undo && !Array.isArray(this.undo) ? this.undo : undefined
    if (format && (rule || undo || changes !== undefined)) return fail('INVALID_REQUEST')
    const planned = format ? this.planFormat(format) : rule && this.planRule(rule.kind,rule.patch)
    if (restore && !this.host.numbering?.(restore.kind)) return fail('CAPABILITY_UNAVAILABLE')
    const ui = restore || planned ? undefined : this.plan(entries)
    if (ui && !ui.previous.length || planned && !planned.changed) return { ...this.inspect(), status: 'UNCHANGED' }
    const validate = () => {
      check()
      if (this.identity() !== this.stamp) fail('STALE_PLAN')
    }
    validate()
    let inverse: typeof this.undo
    try {
      if (restore) restore.restore(validate)
      else if (planned) inverse = { kind: planned.kind, restore: planned.write(validate) }
      else if (ui) { this.host.store.commitUi(ui.next,validate); inverse = ui.previous }
      else return fail('INVALID_REQUEST')
    }
    catch (error) {
      if (error instanceof Error && error.message === 'CONFIG_CONFLICT') return fail('RESOURCE_CHANGED')
      if (error instanceof Error && error.message === 'CONFIG_UNCONFIRMED') return fail('OUTCOME_UNKNOWN')
      throw error
    }
    this.sync()
    this.undo = undo ? undefined : inverse
    try { this.host.refresh() } catch { return fail('OUTCOME_UNKNOWN') }
    return { ...this.inspect(), status: 'SETTINGS_VERIFIED', ...(planned?.receipt && { format: planned.receipt }) }
  }
}
