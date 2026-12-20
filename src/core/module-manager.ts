import { CapabilityError, type CapabilityRegistry } from './capability-registry'
import { resolveModules, type ModuleRuntime, type ModuleSpec, type ModuleState } from './module-runtime'

const status = {
  uninstalled: 'AVAILABLE', installed: 'INSTALLED_DISABLED', blocked: 'INSTALLED_DISABLED', disabled: 'INSTALLED_DISABLED',
  enabled: 'ENABLED', active: 'ENABLED', busy: 'ENABLED', starting: 'STARTING', stopping: 'STOPPING',
  failed: 'FAILED', restart: 'RESTART_REQUIRED', bundled: 'BUNDLED',
} as const
export type BuiltinProbe = () => boolean
interface ModulePreferences {
  commitModules(changes: Record<string,boolean>, activate: () => void): void
}
export type Assembly = { runtime: ModuleRuntime; prefs?: ModulePreferences } | { probes: Readonly<Record<string, BuiltinProbe>> }

/** The shipped catalog is the source of dependency/version truth. Inventory describes this
 * window's loaded assembly; it does not certify files on disk or a pending replacement. */
export class ModuleManager {
  private readonly order: readonly ModuleSpec[]
  constructor(readonly catalog: readonly ModuleSpec[], private actions: CapabilityRegistry,
    private packageHost: Assembly, abi: string, private host: ReadonlySet<string>) {
    // Validate the graph without requiring the host to support every unselected module.
    this.order = resolveModules(catalog, catalog.map(m => m.id), abi, new Set(catalog.flatMap(m => m.host)))
  }
  private spec(id: string) {
    const spec = this.catalog.find(m => m.id === id)
    if (!spec) throw new CapabilityError('INVALID_REQUEST')
    return spec
  }
  private raw(id: string): ModuleState | 'bundled' {
    if ('runtime' in this.packageHost) return this.packageHost.runtime.state(id)
    const probe = this.packageHost.probes[id]
    if (!Object.hasOwn(this.packageHost.probes,id)) return 'bundled'
    try { return probe() ? 'active' : 'failed' } catch { return 'failed' }
  }
  private summary(spec: ModuleSpec) {
    const { id, name, version, core, optional } = spec, runtime = this.raw(id)
    return { id, name, version, core, required: Object.keys(spec.required), optional: [...optional],
      missingHost: spec.host.filter(key => !this.host.has(key)), runtime, state: status[runtime], installed: runtime !== 'uninstalled' }
  }
  list() {
    return { assembly: 'runtime' in this.packageHost ? 'combination' : 'full', items: this.catalog.map(m => this.summary(m)) }
  }
  state(id: string) {
    const spec = this.spec(id)
    const registered = this.actions.discover(a => a.moduleId === id).items
    return { ...this.summary(spec), provides: [...spec.provides], activation: spec.activation,
      requires: Object.entries(spec.required).map(([id, version]) => ({ id, version })),
      actions: registered.map(({ id, available }) => ({ id, available })) }
  }
  dependencies(id: string) {
    const spec = this.spec(id), needs = new Set([id]), affected = new Set([id])
    const reverse = [...this.order].reverse()
    for (const m of reverse) if (needs.has(m.id)) for (const key of Object.keys(m.required)) needs.add(key)
    for (const m of this.order) if (Object.keys(m.required).some(key => affected.has(key))) affected.add(m.id)
    const requiredBy = this.order.filter(m => Object.hasOwn(m.required,id)).map(m => m.id)
    const optionalFor = this.order.filter(m => m.optional.includes(id)).map(m => m.id)
    const installOrder = this.order.filter(m => needs.has(m.id)).map(m => m.id)
    const disableOrder = reverse.filter(m => affected.has(m.id)).map(m => m.id)
    return { id, required: Object.keys(spec.required), optional: [...spec.optional], requiredBy, optionalFor,
      installOrder, missing: installOrder.filter(key => this.raw(key) === 'uninstalled'), disableOrder,
      enabledDependents: disableOrder.filter(key => key !== id && status[this.raw(key)] === 'ENABLED') }
  }
  apply(plan: ReturnType<ModuleManager['plan']>, access: { local: boolean; disconnect?: boolean; check(steps: readonly string[]): void }) {
    const assembly = this.packageHost
    const fresh = this.plan(plan.id,plan.reload ? 'reload' : plan.enable)
    if (JSON.stringify(plan) !== JSON.stringify(fresh)) throw new CapabilityError('STALE_PLAN')
    const stopSelf = access.disconnect && fresh.id === 'agent-bridge' && !fresh.enable && fresh.steps.length === 1 && fresh.steps[0] === fresh.id
    if (!('runtime' in assembly) || !assembly.prefs || fresh.reason !== 'NONE' && !(fresh.reason === 'DISCONNECT' && (access.local || stopSelf))) {
      throw new CapabilityError('CAPABILITY_UNAVAILABLE')
    }
    const { steps, enable } = fresh, prefs = assembly.prefs
    const check = () => access.check([...steps])
    check()
    if (fresh.reload) assembly.runtime.reload(steps,check)
    else if (steps.length) assembly.runtime.change(steps,enable,activate =>
      prefs.commitModules(Object.fromEntries(steps.map(id => [id,enable])),activate),check)
    return { changed: steps, generation: this.actions.generation }
  }
  plan(id: string, intent: boolean | 'reload') {
    const reload = intent === 'reload', enable = intent === true
    const { installOrder, disableOrder, missing } = this.dependencies(id)
    const closure = enable ? installOrder : disableOrder
    const steps = closure.filter(key => {
      if (reload) return this.raw(key) === 'active'
      const state = status[this.raw(key)]
      return enable ? state !== 'ENABLED' : state === 'ENABLED' || state === 'BUNDLED'
    })
    const busy = closure.filter(key => ['busy','starting','stopping','restart'].includes(this.raw(key)))
    const reason = !('runtime' in this.packageHost) ? 'FULL_PACKAGE' : this.raw(id) === 'uninstalled' || enable && missing.length ?
      'NOT_INSTALLED' : busy.length ? 'BUSY' : reload && (!steps.includes(id) || steps.includes('agent-bridge') || steps.includes('source-safety')) ?
        'RELOAD_UNAVAILABLE' : steps.includes('agent-bridge') && !enable ? 'DISCONNECT' : 'NONE'
    return { id, enable, ...(reload ? { reload: true as const, start: [...steps].reverse() } : {}), steps, busy, reason, restartRequired: reason === 'FULL_PACKAGE' || reason === 'NOT_INSTALLED',
      generation: this.actions.generation }
  }
}
