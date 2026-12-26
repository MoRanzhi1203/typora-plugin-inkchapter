import * as fs from 'node:fs'
vi.mock('fs', async actual => ({ ...await actual<typeof import('fs')>() }))
import * as io from 'fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { commitSettings } from './settings-transaction'
import { ModuleManager } from '../core/module-manager'
import { CapabilityRegistry } from '../core/capability-registry'
import { ModuleRuntime, type ModuleSpec } from '../core/module-runtime'

const temporary = fs.realpathSync.native(os.tmpdir()), dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) {
    if (path.dirname(dir) !== temporary || !path.basename(dir).startsWith('ic-modules-') || fs.realpathSync.native(dir) !== dir) throw Error('boundary')
    fs.rmSync(dir,{ recursive: true })
  }
})
const fixture = () => {
  const root = fs.mkdtempSync(path.join(temporary,'ic-modules-'))
  dirs.push(root)
  const dir = path.join(root,'data'), file = path.join(dir,'ranzhi.inkchapter.json')
  fs.mkdirSync(dir)
  const original = JSON.stringify({ version: 1, settings: { ui: { value: 'preserve' } } })
  fs.writeFileSync(file,original)
  return { root, dir, file, original }
}
it('rejects stale settings, nested changes, replaced files and hard links without overwriting them', () => {
  const { root, dir, file, original } = fixture()
  const activate = vi.fn(), next = original.replace('preserve','candidate')
  expect(() => commitSettings(root,next,original,activate)).toThrow('CONFIG_CONFLICT')
  expect(() => commitSettings(root,original,next,() => commitSettings(root,original,next,activate))).toThrow()
  const external = original.replace('preserve','external')
  expect(() => commitSettings(root,original,next,() => fs.writeFileSync(file,external))).toThrow('CONFIG_CONFLICT')
  expect(fs.readFileSync(file,'utf8')).toBe(external)
  expect(fs.readdirSync(dir)).toEqual([path.basename(file)])
  fs.linkSync(file,path.join(dir,'copy'))
  expect(() => commitSettings(root,external,next,activate)).toThrow('CONFIG_CONFLICT')
  expect(activate).not.toHaveBeenCalled()
})

it.runIf(process.platform === 'win32')('pins only the framework global junction and refuses a redirected settings commit', () => {
  const home = fs.mkdtempSync(path.join(temporary,'ic-modules-'))
  dirs.push(home)
  const roaming = path.join(home,'AppData','Roaming')
  const link = path.join(roaming,'Typora','plugins')
  const target = path.join(home,'.typora','community-plugins')
  const root = path.join(link,'settings')
  const data = path.join(target,'settings','data')
  const file = path.join(data,'ranzhi.inkchapter.json')
  const other = path.join(home,'other')
  fs.mkdirSync(path.dirname(link),{ recursive:true })
  fs.mkdirSync(data,{ recursive:true })
  fs.mkdirSync(path.join(other,'settings'),{ recursive:true })
  const original = JSON.stringify({ version:11, settings:{ numberingPersistence:{} } })
  const next = JSON.stringify({ version:11, settings:{ numberingPersistence:{ persistenceRevision:2 } } })
  fs.writeFileSync(file,original)
  fs.symlinkSync(target,link,'junction')
  vi.stubEnv('USERPROFILE',home)
  vi.stubEnv('APPDATA',roaming)
  try {
    const apply = vi.fn()
    expect(() => commitSettings(root,original,next,apply)).toThrow('CONFIG_CONFLICT')
    commitSettings(root,original,next,apply,true)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(JSON.parse(fs.readFileSync(file,'utf8'))).toEqual(JSON.parse(next))
    expect(() => commitSettings(root,original,next,apply,true)).toThrow('CONFIG_CONFLICT')
    expect(() => commitSettings(root,next,original,() => {
      fs.unlinkSync(link)
      fs.symlinkSync(other,link,'junction')
    },true)).toThrow('CONFIG_CONFLICT')
    expect(() => commitSettings(root,next,original,apply,true)).toThrow('CONFIG_CONFLICT')
    expect(apply).toHaveBeenCalledTimes(1)
    expect(fs.readdirSync(path.join(other,'settings'))).toEqual([])
    expect(fs.readdirSync(data)).toEqual([path.basename(file)])
    expect(JSON.parse(fs.readFileSync(file,'utf8'))).toEqual(JSON.parse(next))
  } finally {
    vi.unstubAllEnvs()
    if (fs.lstatSync(link,{ throwIfNoEntry:false })?.isSymbolicLink()) fs.unlinkSync(link)
  }
})

function setup() {
  const { root, file, original } = fixture(), actions = new CapabilityRegistry()
  const base: ModuleSpec = { id: 'engine', name: 'engine', core: '1', version: '1', host: [], required: {},
    optional: [], provides: [], activation: 'open', settings: [], resources: [] }
  const catalog = [base,{ ...base, id: 'consumer', required: { engine: '1' } }]
  const runtime = new ModuleRuntime(catalog,actions), history: string[] = []
  let inject = '', expected = original
  const prefs = { commitModules(changes: Record<string,boolean>, activate: () => void) {
    const raw = JSON.parse(expected)
    raw.settings.moduleEnabled = { ...raw.settings.moduleEnabled,...changes }
    const next = JSON.stringify(raw)
    commitSettings(root,expected,next,() => {
      activate()
      if (inject === 'disk') fs.writeFileSync(file,original.replace('preserve','external'))
    })
    expected = next
  } }
  const manager = new ModuleManager(catalog,actions,{ runtime, prefs },'1',new Set())
  runtime.start(Object.fromEntries(catalog.map(({ id }) => [id,scope => {
    history.push('+' + id)
    scope.own(() => history.push('-' + id))
    if (inject === id) throw Error('activation failed')
  }])),new Set(['engine','consumer']))
  const read = () => JSON.parse(fs.readFileSync(file,'utf8')).settings
  const apply = (plan: ReturnType<typeof manager.plan>, check = (_steps: readonly string[]) => {}) =>
    manager.apply(plan,{ local: false, check })
  return { manager, runtime, apply, history, read, fail: (at: string) => { inject = at } }
}

it('commits the full closure in one file and rejects old or amended plans and partial authority', () => {
  const { manager, apply, history, read } = setup()
  const plan = manager.plan('consumer',true)
  expect(() => apply({ ...plan, steps: ['consumer'] })).toThrow('STALE_PLAN')
  expect(() => apply(plan,steps => { if (steps.includes('engine')) throw Error('not granted') })).toThrow('not granted')
  expect(history).toEqual([])
  apply(plan)
  expect(read()).toEqual({ ui: { value: 'preserve' }, moduleEnabled: { engine: true, consumer: true } })
  expect(() => apply(plan)).toThrow('STALE_PLAN')
  apply(manager.plan('engine',false))
  expect(history).toEqual(['+engine','+consumer','-consumer','-engine'])
  expect(read().moduleEnabled).toEqual({ engine: false, consumer: false })
})

it('restores enabled consumers when a disk swap fails and blocks after unverifiable cleanup', () => {
  const { manager, runtime, apply, read, history, fail } = setup()
  apply(manager.plan('consumer',true))
  vi.spyOn(io,'renameSync').mockImplementationOnce(() => { throw Error('write failed') })
  expect(() => apply(manager.plan('engine',false))).toThrow('write failed')
  expect(history.slice(-4)).toEqual(['-consumer','-engine','+engine','+consumer'])
  expect(runtime.state('consumer')).toBe('active')
  expect(read().moduleEnabled).toEqual({ engine: true, consumer: true })
  fail('engine')
  vi.spyOn(io,'renameSync').mockImplementationOnce(() => { throw Error('write failed') })
  expect(() => apply(manager.plan('engine',false))).toThrow('MODULE_RECOVERY_REQUIRED')
  expect(() => apply(manager.plan('engine',true))).toThrow('MODULE_RECOVERY_REQUIRED')
})

it.each(['consumer','disk'])('rolls back partial activation on %s failure, preserving external changes', failure => {
  const { manager, runtime, apply, history, read, fail } = setup()
  fail(failure)
  expect(() => apply(manager.plan('consumer',true))).toThrow()
  expect(history).toEqual(['+engine','+consumer','-consumer','-engine'])
  expect(runtime.state('engine')).toBe('disabled')
  expect(runtime.state('consumer')).toBe('disabled')
  expect(read()).toEqual({ ui: { value: failure === 'disk' ? 'external' : 'preserve' } })
})
