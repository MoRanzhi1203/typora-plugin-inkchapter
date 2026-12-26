import { expect, it, vi } from 'vitest'
import { CapabilityRegistry, type Binding } from './capability-registry'
import { object } from './contract-schema'
import { bindBuiltins, ModuleRuntime, type ModuleSpec } from './module-runtime'

const spec = (id: string): ModuleSpec => ({ id, name: id, version: '1', core: '1', required: {}, optional: [],
  provides: [], host: [], activation: 'open', settings: [], resources: [] })
const yes = () => true
const count = { type: 'integer', minimum: 0, maximum: 9 } as const
const sample = (id = 'sample.read'): Binding => ({
  contract: { id, title: 'Sample', description: 'Read a row', schemaVersion: 1, target: 'document',
    inputSchema: object({ index: count }), outputSchema: object({ row: count }), permissions: ['document.read'],
    effect: 'read', editOwnership: 'none', idempotency: 'read-only', preview: false, rollback: 'none' },
  ready: yes, execute: ({ index }) => ({ row: index }),
})

it('checks full-package dependencies before mounting and unwinds only its own registrations', () => {
  const registry = new CapabilityRegistry(), host = new Set<string>()
  const base = spec('base'), consumer = { ...spec('consumer'), required: { base: '1' } }
  const close = vi.fn(), mount = vi.fn(() => close)
  const bindings = { base: [sample('base.read')], consumer: [sample()] }
  expect(() => bindBuiltins(registry,[consumer],host,{ consumer: [sample()] },mount)).toThrow('Missing module')
  expect(mount).not.toHaveBeenCalled()
  expect(() => bindBuiltins(registry,[base,consumer],host,bindings,() => { throw Error('page') })).toThrow('page')
  expect(registry.discover(yes).items).toEqual([])
  const dispose = bindBuiltins(registry,[base,consumer],host,bindings,mount)
  const generation = registry.generation
  expect(() => bindBuiltins(registry,[base,consumer],host,bindings,mount)).toThrow('INVALID_REQUEST')
  expect(registry.invoke('sample.read',1,generation,{ index: 2 },yes)).toEqual({ row: 2 })
  dispose(); dispose()
  expect(close).toHaveBeenCalledTimes(1)
  expect(registry.discover(yes).items).toEqual([])
  expect(() => registry.invoke('sample.read',1,generation,{ index: 2 },yes)).toThrow('STALE_PLAN')
})

it('invalidates handles on disable, reactivation and teardown without dropping unrelated actions', () => {
  const actions = new CapabilityRegistry(), runtime = new ModuleRuntime([spec('main'),spec('extra')],actions)
  const retained: (() => void)[] = []
  runtime.start({ main: scope => scope.expose(sample('main.read')), extra: scope => {
    retained.push(() => scope.expose(sample('extra.late')))
    scope.expose(sample())
  } })
  const before = actions.discover(yes)
  expect(before.items.map(i => i.id)).toEqual(['main.read','sample.read'])
  expect(retained[0]).toThrow()
  runtime.toggle('extra',false)
  expect(actions.discover(yes).items.map(i => i.id)).toEqual(['main.read'])
  runtime.toggle('extra',true)
  expect(retained[0]).toThrow()
  expect(() => actions.invoke('sample.read',1,before.generation,{ index: 1 },yes)).toThrow('STALE_PLAN')
  expect(actions.invoke('sample.read',1,actions.generation,{ index: 2 },yes)).toEqual({ row: 2 })
  runtime.dispose()
  expect(actions.discover(yes).items).toEqual([])
})

it('rolls back all initial activations and releases services on duplicate ids or initialization failure', () => {
  for (const duplicate of [true,false]) {
    const actions = new CapabilityRegistry(), runtime = new ModuleRuntime([spec('a'),spec('b')],actions)
    const released: string[] = []
    expect(() => runtime.start({ a: s => { s.expose(sample()); s.own(() => released.push('a')) }, b: s => {
      s.own(() => released.push('b'))
      s.expose(sample('extra.read'))
      if (!duplicate) throw Error('init')
      s.expose(sample())
    } })).toThrow(duplicate ? 'INVALID_REQUEST' : 'init')
    expect(released).toEqual(['b','a'])
    expect(actions.discover(yes).items).toEqual([])
  }
})

it('rechecks optional dependencies and grants and validates both sides of a closed contract', () => {
  const actions = new CapabilityRegistry(), dependency = { ...spec('provider'), provides: ['rows'] }
  const runtime = new ModuleRuntime([dependency,{ ...spec('consumer'), optional: ['provider'] }],actions)
  const execute = vi.fn(() => ({ row: 11 }))
  runtime.start({ provider: s => s.provide('rows',{}), consumer: s => s.expose({ ...sample(), ready: () => !!s.get('rows'), execute }) })
  const invoke = (input: Record<string,unknown>, allow = yes) => actions.invoke('sample.read',1,actions.generation,input,allow)
  expect(actions.discover(yes).items[0].available).toBe(true)
  runtime.toggle('provider',false)
  expect(actions.discover(yes).items[0].available).toBe(false)
  expect(() => invoke({ index: 1 })).toThrow('CAPABILITY_UNAVAILABLE')
  runtime.toggle('provider',true)
  expect(() => invoke({ index: 1 },() => false)).toThrow('PERMISSION_DENIED')
  for (const input of [{}, { index: 10 }, { index: 2.5 }, { index: 1, debug: true }]) {
    expect(() => invoke(input)).toThrow('INVALID_REQUEST')
  }
  expect(execute).not.toHaveBeenCalled()
  expect(() => invoke({ index: 2 })).toThrow('READBACK_FAILED')
  runtime.dispose()
})
