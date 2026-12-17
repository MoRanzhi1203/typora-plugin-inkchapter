import { expect, it } from 'vitest'
import { meetsVersion, requireModuleHost } from './module-version'
import { ModuleRuntime, resolveModules, type ModuleSpec } from './module-runtime'

const mod = (id: string, required: Record<string,string> = {}): ModuleSpec => ({
  id, name: id, version: '1', core: '1', required, host: [], provides: [id],
  activation: 'open', resources: [], optional: [], settings: [],
})
const base = mod('base'), left = mod('left', { base: '1' }), right = mod('right', { base: '1' })
const plan = (catalog: ModuleSpec[], ids = ['left']) => resolveModules(catalog, ids, '1', new Set())

it('refuses incompatible runtime versions before resolving any installed business', () => {
  const manifest = { platforms: ['win32'], minAppVersion: '1.6.0', minCoreVersion: '2.9.0' }
  const check = (typora: unknown, core: string, os = 'win32') => requireModuleHost(manifest, os, typora, core)
  expect(() => check('1.6.7', '2.10.0')).not.toThrow()
  expect(() => check('1.6.0', '2.9.0')).not.toThrow()
  expect(() => check('1.5.99', '2.10.0')).toThrow(/Typora/)
  expect(() => check(undefined, '2.10.0')).toThrow(/Typora/)
  expect(() => check('1.6.7', '2.9.0-rc.1')).toThrow(/框架/)
  expect(() => check('1.6.7', '2.9.0', 'darwin')).toThrow(/平台/)
  expect(meetsVersion('0.1.0-alpha.1', '0.1.0')).toBe(false)
  expect(meetsVersion('0.1.0-alpha.11', '0.1.0-alpha.2')).toBe(true)
  expect(meetsVersion('1.0.0', '1.0.0-unknown')).toBe(false)
})

it('computes a shared dependency only once and never pulls optional consumers', () => {
  const all = [base, { ...left, optional: ['right'] }, right, mod('both', { left: '1', right: '1' })]
  expect(plan(all).map(s => s.id)).toEqual(['base', 'left'])
  expect(plan(all, ['both','left']).map(s => s.id)).toEqual(['base','left','right','both'])
  expect(() => plan([base, base, left])).toThrow(/duplicate/)
  expect(() => plan([left])).toThrow(/Missing/)
  expect(() => plan([base, left, mod('right', { base: '2' })], ['left','right'])).toThrow(/Incompatible/)
  expect(() => plan([left, mod('base', { left: '1' })])).toThrow(/cycle/)
  expect(() => plan([base, { ...left, host: ['math'] }])).toThrow(/math/)
})

it('rolls back a partially initialized module before releasing its provider', () => {
  const runtime = new ModuleRuntime(plan([base, left])), released: string[] = []
  expect(() => runtime.start({
    base: scope => { scope.provide('base', 3); scope.own(() => released.push('base')) },
    left: scope => { expect(scope.get('base')).toBe(3); scope.own(() => released.push('partial')); throw Error('failed') },
  })).toThrow('failed')
  runtime.dispose()
  expect(released).toEqual(['partial','base'])
  expect(runtime.state('left')).toBe('failed')
})

it('defers task engines and cancels work before disposing shared dependencies', async () => {
  const runtime = new ModuleRuntime(plan([base, { ...left, activation: 'task' }])), released: string[] = []
  runtime.start({
    base: scope => { scope.provide('base', 3); scope.own(() => released.push('base')) },
    left: scope => { scope.provide('left', 4); scope.own(() => released.push('left')) },
  })
  expect(runtime.state('left')).toBe('enabled')
  const work = runtime.run('left', signal => new Promise<void>(done => signal.addEventListener('abort', () => done())))
  expect(runtime.state('left')).toBe('busy')
  runtime.dispose()
  expect(released).toEqual([])
  await work
  expect(released).toEqual(['left','base'])
  await expect(runtime.run('left', async () => true)).rejects.toThrow(/closed/)
})

it('prevents removing a live provider and cleans each hot activation exactly once', () => {
  const runtime = new ModuleRuntime(plan([base, left])), exits: string[] = []
  runtime.start(Object.fromEntries([base, left].map(({id}) => [id, scope => {
    scope.provide(id, id)
    scope.own(() => exits.push(id))
  }])), new Set(['base']))
  expect(runtime.state('left')).toBe('blocked')
  expect(() => runtime.toggle('left', true)).toThrow('base')
  runtime.toggle('base', true)
  runtime.toggle('left', true)
  expect(() => runtime.toggle('base', false)).toThrow('left')
  runtime.toggle('left', false)
  runtime.toggle('left', true)
  runtime.dispose()
  expect(exits).toEqual(['left','left','base'])
})

it('distinguishes a missing provider from a consumer waiting for explicit activation', () => {
  const top = mod('top', { left: '1' })
  const rt = new ModuleRuntime(plan([base, left, top], ['top']))
  const started: string[] = []
  rt.start(Object.fromEntries([base, left, top].map(({ id }) => [id, scope => {
    started.push(id)
    scope.provide(id, id)
  }])), new Set(['base']))
  expect(rt.state('top')).toBe('blocked')
  rt.toggle('base', true)
  expect(rt.state('left')).toBe('installed')
  expect(rt.state('top')).toBe('blocked')
  expect(started).toEqual(['base'])
  rt.toggle('base', false)
  expect(rt.state('left')).toBe('blocked')
  rt.toggle('base', true)
  rt.toggle('left', true)
  expect(rt.state('top')).toBe('installed')
  rt.dispose()
})

it('publishes only busy edges, rejects mid-task disable and invalidates callbacks from an old activation', async () => {
  const rt = new ModuleRuntime(plan([base], ['base']))
  const history: string[] = []
  let start!: () => Promise<void>
  rt.start({ base: scope => {
    scope.provide('base', 1)
    start = () => scope.run(async () => {})
  } })
  const unsubscribe = rt.subscribe(() => history.push(rt.state('base')))
  const stale = start, jobs = [start(), start()]
  expect(() => rt.toggle('base', false)).toThrow('等待')
  await Promise.all(jobs)
  unsubscribe()
  rt.toggle('base', false)
  rt.toggle('base', true)
  await expect(stale()).rejects.toThrow(/no longer active/)
  await start()
  expect(history).toEqual(['busy', 'active'])
  rt.dispose()
})
