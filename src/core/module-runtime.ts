import type { Binding, CapabilityRegistry } from './capability-registry'

/** Composition only. The Typora framework owns the outer plugin and its routes. */
export interface ModuleSpec {
  id: string
  name: string
  version: string
  core: string
  required: Readonly<Record<string, string>>
  optional: readonly string[]
  provides: readonly string[]
  host: readonly string[]
  activation: 'open' | 'task'
  settings: readonly string[]
  resources: readonly string[]
}

/** The runtime uses the catalog order; offline recovery uses the verified installed order. */
export function moduleImpact(order: readonly ModuleSpec[], id: string) {
  const needs = new Set([id]), affected = new Set([id])
  const reverse = [...order].reverse()
  for (const m of reverse) if (needs.has(m.id)) for (const key of Object.keys(m.required)) needs.add(key)
  for (const m of order) if (Object.keys(m.required).some(key => affected.has(key))) affected.add(m.id)
  const requiredBy = order.filter(m => Object.hasOwn(m.required,id)).map(m => m.id)
  const optionalFor = order.filter(m => m.optional.includes(id)).map(m => m.id)
  const installOrder = order.filter(m => needs.has(m.id)).map(m => m.id)
  const disableOrder = reverse.filter(m => affected.has(m.id)).map(m => m.id)
  return { requiredBy, optionalFor, installOrder, disableOrder }
}

/** Local packages use an exact ABI. No implicit upgrade or untrusted discovery. */
export function resolveModules(catalog: readonly ModuleSpec[], selected: readonly string[], abi: string, host: ReadonlySet<string>): ModuleSpec[] {
  const available = new Map<string, ModuleSpec>()
  for (const spec of catalog) {
    if (!/^[a-z][a-z0-9-]*$/.test(spec.id) || available.has(spec.id)) throw Error('Invalid or duplicate module: ' + spec.id)
    available.set(spec.id, spec)
  }
  const visiting = new Set<string>(), added = new Set<string>(), provided = new Map<string, string>()
  const result: ModuleSpec[] = []
  function add(id: string, version?: string) {
    const spec = available.get(id)
    if (!spec) throw Error('Missing module: ' + id)
    if (spec.core !== abi || (version !== undefined && spec.version !== version)) throw Error('Incompatible module: ' + id)
    if (added.has(id)) return
    if (visiting.has(id)) throw Error('Dependency cycle: ' + [...visiting, id].join(' → '))
    visiting.add(id)
    for (const need of spec.host) if (!host.has(need)) throw Error(id + ' requires host capability: ' + need)
    for (const [dep, required] of Object.entries(spec.required)) add(dep, required)
    for (const key of spec.provides) {
      if (provided.has(key)) throw Error('Duplicate capability: ' + key)
      provided.set(key, id)
    }
    visiting.delete(id)
    added.add(id)
    result.push(spec)
  }
  for (const id of selected) add(id)
  return result
}

/** The monolithic plugin already owns its services. Validate their catalog owners with
 * the same resolver and publish their actions together, without activating them twice. */
export function bindBuiltins(registry: CapabilityRegistry, catalog: readonly ModuleSpec[], host: ReadonlySet<string>,
  bindings: Readonly<Record<string,readonly Binding[]>>, mount: () => () => void) {
  const order = resolveModules(catalog,Object.keys(bindings),'1',host)
  const lifetime = new AbortController()
  try {
    for (const owner of order) {
      if (!Object.hasOwn(bindings,owner.id)) throw Error('Missing built-in owner: ' + owner.id)
      registry.bind(owner,bindings[owner.id],lifetime.signal)
    }
    const close = mount()
    return () => {
      if (lifetime.signal.aborted) return
      lifetime.abort()
      close()
    }
  } catch (error) {
    lifetime.abort()
    throw error
  }
}

export type ModuleState = 'starting' | 'stopping' | 'installed' | 'enabled' | 'active' | 'busy' | 'disabled' | 'restart' | 'failed' | 'blocked' | 'uninstalled'
export interface ModuleScope {
  readonly signal: AbortSignal
  run<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T>
  own(dispose: () => void): void
  expose(binding: Binding): void
  provide(name: string, capability: unknown): void
  get<T>(name: string): T | undefined
}
export type Activate = (scope: ModuleScope) => void

/** One runtime per renderer. Capabilities cannot outlive their owner. */
export class ModuleRuntime {
  private readonly states = new Map<string, ModuleState>()
  private readonly active = new Map<string, { abort: AbortController; cleanup: (() => void)[]; tasks: number }>()
  private readonly bindings = new Map<string, unknown>()
  private readonly factories = new Map<string, Activate>()
  private closing = false
  private changing = false
  private cleanupFailed = false
  get restartRequired() { return this.cleanupFailed }
  private readonly listeners = new Set<() => void>()

  subscribe(listener: () => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private publish() {
    for (const fn of this.listeners) {
      try { fn() } catch (e) { console.warn('[InkChapter] 模块状态显示失败', e instanceof Error ? e.name : 'unknown') }
    }
  }

  readonly order: readonly ModuleSpec[]
  private readonly actions?: CapabilityRegistry
  constructor(order: readonly ModuleSpec[], actions?: CapabilityRegistry) {
    this.actions = actions
    this.order = order
    for (const spec of order) this.states.set(spec.id, 'installed')
  }

  state(id: string): ModuleState {
    const state = this.states.get(id) ?? 'uninstalled'
    if (state !== 'blocked') return state
    // A restored prerequisite must not start a blocked consumer behind the user's back.
    const spec = this.order.find(item => item.id === id)
    return spec && Object.keys(spec.required).every(key => this.available(key)) ? 'installed' : 'blocked'
  }

  private transition(id: string, next: ModuleState) {
    if (this.states.get(id) === next) return
    this.states.set(id, next)
    this.actions?.invalidate()
  }

  private available(id: string) {
    const state = this.states.get(id)
    return state === 'active' || state === 'enabled' || state === 'busy'
  }

  start(factories: Readonly<Record<string, Activate>>, disabled: ReadonlySet<string> = new Set()): void {
    if (this.closing || this.factories.size) throw Error('Module runtime already used')
    for (const spec of this.order) {
      if (typeof factories[spec.id] !== 'function') throw Error('Missing activation: ' + spec.id)
      this.factories.set(spec.id, factories[spec.id])
      const blocked = Object.keys(spec.required).some(id => !this.available(id))
      this.states.set(spec.id, disabled.has(spec.id) ? 'disabled' : blocked ? 'blocked' : 'enabled')
    }
    try {
      for (const spec of this.order) if (spec.activation === 'open' && this.state(spec.id) === 'enabled') this.activate(spec.id)
    } catch (e) { this.dispose(); throw e }
  }

  toggle(id: string, enable: boolean): void {
    if (this.changing || this.cleanupFailed) throw Error('模块操作尚未完成')
    this.switchOne(id,enable)
  }

  /** The manager supplies a fresh, ordered closure. All steps and the final settings
   * commit are synchronous; callbacks cannot nest another transition. */
  change(ids: readonly string[], enable: boolean, persist: (activate: () => void) => void, check: () => void) {
    if (this.changing || this.closing || this.cleanupFailed) throw Error('MODULE_RECOVERY_REQUIRED')
    const prior = new Map(this.states), changed: string[] = []
    const verify = () => {
      if (this.cleanupFailed || this.closing) throw Error('MODULE_RECOVERY_REQUIRED')
      for (const id of changed) if (this.available(id) !== enable || this.state(id) === 'busy') throw Error('MODULE_CONFLICT')
      check()
    }
    this.changing = true
    try {
      verify()
      persist(() => {
        if (changed.length) throw Error('MODULE_CONFLICT')
        for (const id of ids) {
          verify()
          if (this.available(id) === enable) throw Error('MODULE_CONFLICT')
          changed.push(id)
          this.switchOne(id,enable)
        }
        verify()
      })
      if (changed.length !== ids.length) throw Error('MODULE_CONFLICT')
    } catch (error) {
      let recovery = this.cleanupFailed || this.closing || error instanceof Error && error.message === 'CONFIG_UNCONFIRMED'
      for (const id of changed.reverse()) {
        try {
          if (this.available(id) === enable) this.switchOne(id,!enable)
          if (this.available(id) === enable) recovery = true
          else if (enable) this.transition(id,prior.get(id)!)
        } catch { recovery = true }
      }
      if (recovery || this.cleanupFailed) {
        this.cleanupFailed = true
        throw Error('MODULE_RECOVERY_REQUIRED')
      }
      throw error
    } finally { this.changing = false; this.publish() }
  }

  /** Recreate the currently active scopes only. Never rewrite settings or load new code. */
  reload(stop: readonly string[], check: () => void) {
    if (this.changing || this.closing || this.cleanupFailed) throw Error('MODULE_RECOVERY_REQUIRED')
    if (!stop.length || new Set(stop).size !== stop.length || stop.some(id => this.state(id) !== 'active')) throw Error('MODULE_CONFLICT')
    const stopped: string[] = []
    const verify = () => {
      if (this.cleanupFailed || this.closing) throw Error('MODULE_RECOVERY_REQUIRED')
      check()
    }
    this.changing = true
    try {
      for (const id of stop) {
        verify()
        this.switchOne(id,false)
        stopped.unshift(id)
      }
      for (const id of stopped) {
        verify()
        this.transition(id,'enabled')
        this.activate(id)
      }
      verify()
    } catch (error) {
      // Restore previously active consumers in dependency order, even on a revoked request.
      // Never create a second scope after an unconfirmed disposal.
      if (!this.cleanupFailed && !this.closing) {
        for (const id of stopped) {
          if (this.state(id) === 'active') continue
          try { this.transition(id,'enabled'); this.activate(id) }
          catch { this.cleanupFailed = true; break }
        }
      }
      if (this.cleanupFailed || this.closing) throw Error('MODULE_RECOVERY_REQUIRED')
      throw error
    } finally { this.changing = false; this.publish() }
  }

  private switchOne(id: string, enable: boolean): void {
    const spec = this.order.find(s => s.id === id)
    if (!spec || this.closing || !this.factories.has(id)) throw Error('模块未安装或已关闭')
    if (['busy','starting','stopping'].includes(this.state(id))) throw Error('请等待任务结束')
    if (!enable) {
      const consumer = this.order.find(s => Object.hasOwn(s.required, id) && this.available(s.id))
      if (consumer) throw Error('请先停用：' + consumer.name)
      this.release(id)
      this.transition(id, 'disabled')
      return
    }
    if (this.active.has(id)) return
    for (const key of Object.keys(spec.required)) {
      if (!this.available(key)) throw Error('请先启用：' + key)
    }
    this.transition(id, 'enabled')
    if (spec.activation === 'open') this.activate(id)
  }

  private activate(id: string): void {
    if (this.closing) throw Error('Module runtime closed')
    if (this.active.has(id)) return
    const spec = this.order.find(s => s.id === id)
    if (!spec || this.state(id) !== 'enabled') throw Error('Module unavailable: ' + id)
    for (const dep of Object.keys(spec.required)) this.activate(dep)
    const abort = new AbortController(), cleanup: (() => void)[] = []
    const allowed = new Set([...Object.keys(spec.required), ...spec.optional])
    const actions: Binding[] = []
    let initializing = true
    const scope: ModuleScope = {
      expose: binding => {
        if (!initializing || abort.signal.aborted || !this.actions) throw Error('Cannot publish action: ' + id)
        actions.push(binding)
      },
      signal: abort.signal,
      run: work => abort.signal.aborted ? Promise.reject(Error('Module no longer active')) : this.run(id, work),
      own: fn => { if (abort.signal.aborted) fn(); else cleanup.push(fn) },
      provide: (key, value) => {
        if (abort.signal.aborted || !spec.provides.includes(key) || value == null || this.bindings.has(key)) throw Error('Invalid capability: ' + key)
        this.bindings.set(key, value)
        cleanup.push(() => this.bindings.delete(key))
      },
      get: <T>(key: string) => {
        if (abort.signal.aborted) return undefined
        const owner = this.order.find(s => s.provides.includes(key))
        if (!owner) return undefined
        if (!allowed.has(owner.id)) throw Error('Undeclared dependency: ' + owner.id)
        return this.bindings.get(key) as T | undefined
      },
    }
    this.transition(id, 'starting')
    this.active.set(id, { abort, cleanup, tasks: 0 })
    try {
      this.factories.get(id)!(scope)
      if (spec.provides.some(key => !this.bindings.has(key))) throw Error('Missing capability: ' + id)
      initializing = false
      if (actions.length) cleanup.push(this.actions!.bind(spec, actions, abort.signal))
      this.transition(id, 'active')
    } catch (error) {
      this.release(id)
      this.transition(id, 'failed')
      throw error
    }
  }

  async run<T>(id: string, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.changing || this.cleanupFailed) throw Error('Module transition in progress')
    this.activate(id)
    const entry = this.active.get(id)!
    entry.tasks++
    this.states.set(id, 'busy')
    if (entry.tasks === 1) this.publish()
    try { return await work(entry.abort.signal) }
    finally {
      if (--entry.tasks === 0) {
        this.states.set(id, 'active')
        if (this.closing) this.dispose()
        else this.publish()
      }
    }
  }

  private release(id: string): void {
    const entry = this.active.get(id)
    if (!entry) return
    this.transition(id, 'stopping')
    this.active.delete(id)
    entry.abort.abort()
    for (const fn of entry.cleanup.splice(0).reverse()) {
      try { fn() } catch (error) { this.cleanupFailed = true; console.error('[InkChapter] Module cleanup failed', id, error) }
    }
    this.transition(id, 'disabled')
  }

  dispose(): void {
    this.closing = true
    this.listeners.clear()
    for (const entry of this.active.values()) entry.abort.abort()
    if ([...this.active.values()].some(e => e.tasks)) return
    for (const spec of [...this.order].reverse()) this.release(spec.id)
    this.factories.clear()
  }
}
