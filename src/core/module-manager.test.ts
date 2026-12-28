import { expect, it } from 'vitest'
import * as json from '../modules/catalog.json'
import { CapabilityRegistry } from './capability-registry'
import { ModuleRuntime, resolveModules, type ModuleSpec } from './module-runtime'
import { bindModuleQueries } from './module-actions'
import { ModuleManager } from './module-manager'

const catalog = ('default' in json ? json.default : json) as readonly ModuleSpec[]
const host = new Set(['workspace','editor'])
function combination(selected: string[], disabled: string[] = []) {
  const actions = new CapabilityRegistry(), order = resolveModules(catalog,selected,'1',host)
  const runtime = new ModuleRuntime(order,actions)
  const manager = new ModuleManager(catalog,actions,{ runtime },'1',host)
  bindModuleQueries(actions,manager,'1')
  runtime.start(Object.fromEntries(order.map(m => [m.id, scope => {
    for (const service of m.provides) scope.provide(service,{})
  }])),new Set(disabled))
  const query = (name: string, input: object, generation = actions.generation) =>
    actions.invoke('module.' + name,1,generation,{ ...input },() => true)
  return { manager, actions, runtime, query }
}

it('distinguishes installed, disabled, missing and optional providers in the shipped catalog', () => {
  const { query, runtime } = combination(['agent-bridge','repair'],['check'])
  expect(query('catalog',{}).items).toHaveLength(catalog.length)
  expect(query('state',{ id: 'repair' })).toMatchObject({ runtime: 'blocked', installed: true, state: 'INSTALLED_DISABLED',
    kind:'optional', recovery:'ENABLE_DEPENDENCIES', probe:'runtime' })
  expect(query('state',{id:'source-safety'})).toMatchObject({kind:'infrastructure',recovery:'NONE'})
  expect(query('state',{ id: 'headings' })).toMatchObject({ state: 'AVAILABLE', installed: false })
  expect(query('dependencies',{ id: 'check' })).toMatchObject({
    required: [], optional: ['headings', 'figure-caption', 'table-caption', 'code-caption'],
    requiredBy: ['repair'], optionalFor: ['agent-bridge'],
  })
  expect(query('preview',{ id: 'check', enable: true })).toMatchObject({ steps: ['check'], reason: 'NONE' })
  expect(query('preview',{ id: 'repair', enable: true })).toMatchObject({ steps: ['check','repair'], reason: 'NONE' })
  expect(query('preview',{ id: 'source-safety', enable: false })).toMatchObject({ reason: 'DISCONNECT' })
  expect(query('preview',{ id: 'pdf', enable: true })).toMatchObject({ steps: ['web-render','pdf'], reason: 'NOT_INSTALLED' })
  expect(query('dependencies',{ id: 'pdf' }).missing).toEqual(['web-render','pdf'])
  expect(runtime.state('repair')).toBe('blocked')
  expect(() => query('preview',{ id: 'pdf', enable: true, steps: [] })).toThrow('INVALID_REQUEST')
  expect(() => query('state',{ id: 'constructor' })).toThrow('INVALID_REQUEST')
})

it('orders shared dependencies once, refuses busy closures and invalidates pages on actionless changes', async () => {
  const { runtime, manager, query, actions } = combination(['png','pdf'])
  const old = actions.generation
  expect(manager.plan('web-render',false).steps).toEqual(['png','pdf','web-render'])
  await runtime.run('pdf',async () => {
    expect(manager.plan('web-render',false)).toMatchObject({ busy: ['pdf'], reason: 'BUSY' })
  })
  runtime.toggle('png',false)
  runtime.toggle('png',true)
  expect(() => query('catalog',{},old)).toThrow('STALE_PLAN')
  expect(manager.plan('pdf',false).steps).toEqual(['pdf'])
})

it('does not equate full packaging with a successful activation or an independent switch', () => {
  const manager = new ModuleManager(catalog,new CapabilityRegistry(),{ probes: {
    check: () => { throw Error('private detail') }, library: () => true,
  } },'1',host)
  expect(manager.state('check').state).toBe('FAILED')
  expect(manager.state('library').state).toBe('ENABLED')
  expect(manager.state('word').state).toBe('BUNDLED')
  expect(manager.plan('word',false)).toMatchObject({ restartRequired: true, reason: 'FULL_PACKAGE' })
  expect(JSON.stringify(manager.list())).not.toContain('private detail')
})

it('reports restart-required runtime state without treating it as an active busy module', () => {
  const runtime = { state: (id: string) => id === 'agent-bridge' ? 'restart' : 'installed' } as unknown as ModuleRuntime
  const manager = new ModuleManager(catalog,new CapabilityRegistry(),{ runtime },'1',host)
  expect(manager.plan('agent-bridge',false)).toMatchObject({
    reason: 'RESTART_REQUIRED', restartRequired: true, busy: [],
  })
})

function reloadFixture(failure: 'none' | 'once' | 'always' | 'cleanup') {
  const actions = new CapabilityRegistry(), order = resolveModules(catalog,['png','pdf'],'1',host)
  const runtime = new ModuleRuntime(order,actions), log:string[] = [], signals:AbortSignal[] = []
  let initial = true
  runtime.start(Object.fromEntries(order.map(m => [m.id, scope => {
    log.push('+' + m.id)
    signals.push(scope.signal)
    scope.own(() => {
      log.push('-' + m.id)
      if (failure === 'cleanup' && m.id === 'pdf') throw Error('cannot release')
    })
    if (!initial && m.id === 'pdf' && (failure === 'once' || failure === 'always')) {
      if (failure === 'once') failure = 'none'
      throw Error('probe')
    }
    for (const service of m.provides) scope.provide(service,{})
  }])))
  initial = false
  log.length = 0
  const manager = new ModuleManager(catalog,actions,{ runtime,prefs:{ commitModules() { throw Error('unexpected write') } } },'1',host)
  const plan = manager.plan('web-render','reload')
  const run = (check = () => {}) => manager.apply(plan,{ local:true,check })
  return { runtime, manager, log, signals, run }
}
it('rebuilds in forward order only after all old scopes are released and refuses replay', async () => {
  const {runtime,manager,signals,log,run} = reloadFixture('none')
  await runtime.run('png',async () => expect(manager.plan('web-render','reload').reason).toBe('BUSY'))
  run()
  expect(log).toEqual(['-png','-pdf','-web-render','+web-render','+pdf','+png'])
  expect(signals.map(s => s.aborted)).toEqual([true,true,true,false,false,false])
  expect(run).toThrow('STALE_PLAN')
})
it.each(['once','always','cleanup'] as const)('does not certify a failed reload: %s', failure => {
  const {runtime,manager,log,run} = reloadFixture(failure)
  expect(run).toThrow(failure === 'once' ? 'probe' : 'MODULE_RECOVERY_REQUIRED')
  if (failure === 'cleanup') expect(log).toEqual(['-png','-pdf'])
  if (failure === 'once') expect(runtime.order.map(m => runtime.state(m.id))).toEqual(['active','active','active'])
  else {
    expect(() => runtime.toggle('png',true)).toThrow()
    expect(manager.state('pdf').recovery).toBe('RESTART_REQUIRED')
    expect(manager.plan('png',true)).toMatchObject({reason:'RESTART_REQUIRED',restartRequired:true})
  }
})
it('restores stopped scopes on mid-transition revocation without stopping additional dependents', () => {
  const {log,run} = reloadFixture('none')
  expect(() => run(() => { if (log.length) throw Error('revoked') })).toThrow('revoked')
  expect(log).toEqual(['-png','+png'])
})
