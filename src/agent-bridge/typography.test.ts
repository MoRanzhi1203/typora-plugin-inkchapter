// @vitest-environment jsdom
import { afterEach,expect,it,vi } from 'vitest'
import { ExportLayout } from '../heading-numbering/export-layout'
import { TypographyControl } from '../heading-numbering/typography-control'
import { base,templatesKey,targetKey } from '../heading-numbering/typography-preferences'
import { opaque } from './document'
import { Sessions } from './session'
import { protocol, type Permission } from './protocol'
const file = 'd:/library/manuscript.md'
const dispose:(() => void)[] = []
afterEach(() => { for (const off of dispose.splice(0)) off(); localStorage.clear(); vi.unstubAllGlobals() })
async function fixture(permissions:Permission[],installed=true,formats=['pdf','image']) {
  let clear = true, seq = 0, path = file, wait:Promise<void> | undefined, unlock!:() => void
  vi.stubGlobal('navigator',{ locks:{ request:async (_:string,fn:() => unknown) => { await wait; return fn() } } })
  const renderer = opaque(), id = opaque(), lease = { renderer,editor:{},key:file,generation:1,revision:1,markdown:'body' }
  const service = new TypographyControl(() => path,() => false)
  dispose.push(() => service.dispose())
  const print = new ExportLayout(() => path,type => formats.includes(type))
  const bridge = { loadExportOption:(input:Record<string,unknown>) => input }
  const unbind = print.bind(bridge)
  dispose.push(unbind)
  const replies = new Map<string,(answer:any) => void>()
  const sessions = new Sessions({ read:() => ({ ...lease }),checking:() => false,checked:() => null,typography:() => installed ? service : undefined,
    exportLayout:() => installed ? print : undefined,
    inputClear:async () => clear,lockEditor:() => ({ current:() => true,release() {} }),
    writer:{ baseline:() => 'body',identity:() => ['a','b'],commit() { throw Error('no document changes') } } },
    { send:(_,m:any) => replies.get(m.requestId)?.(m),close() {},update() {},reserve:(_,__,done) => done(true) },renderer,() => 0)
  const send = (fields:object) => new Promise<any>(resolve => {
    const requestId = opaque(); replies.set(requestId,resolve); sessions.receive(id,{ requestId,protocol,...fields })
  })
  const { challenge } = await send({ kind:'hello',label:'client' })
  const pairing = send({ kind:'pair',seq:++seq,challenge })
  sessions.decide(id,permissions.some(k => ['typographyWrite','typographyManage','printWrite','printManage'].includes(k)) ? 'operate' : 'read',permissions)
  const { token,error } = await pairing
  if (error) throw Error(error.code)
  const call = (tool:string,args = {}) => send({ kind:'call',seq:++seq,tool:'inkchapter_' + tool,args,token })
  const { id:docId,version } = (await call('get_active_document')).data
  const ref = { docId,version }
  const take = async () => { expect(await sessions.handoff(id)).toBe(true); return (await call('get_edit_state')).data.ownerEpoch }
  const read = async (arg = {}) => call('get_typography',{ ...ref,...arg })
  const change = (ownerEpoch:string,configVersion:string,method:string,fields = {}) =>
    call('change_typography' + (['create','delete'].includes(method) ? '_template' : ''),{ ...ref,ownerEpoch,configVersion,method,...fields })
  const layout = async () => call('get_export_layout',ref)
  const setLayout = (ownerEpoch:string,configVersion:string,target:string,settings?:object) => call('change_export_layout',
    { ...ref,ownerEpoch,configVersion,target,...(settings ? { method:'patch',settings } : { method:'reset' }) })
  return { layout,setLayout,unbind,options:(type:string) => bridge.loadExportOption({ type }),read,change,take,service,call,ref,block:() => { wait = new Promise<void>(resolve => { unlock = resolve }) },unblock:() => unlock(),
    reclaim:() => sessions.reclaim(),compose:() => { clear = false },other:() => { path = 'd:/other/manuscript.md' } }
}
it('does not grant layout access with ordinary reads or when unavailable',async () => {
  await expect(fixture(['typographyRead'],false)).rejects.toThrow('CAPABILITY_UNAVAILABLE')
  expect((await (await fixture([])).read()).error.code).toBe('PERMISSION_DENIED')
  const reader = await fixture(['typographyRead'])
  expect((await reader.change(opaque(),(await reader.read()).data.configVersion,'reset',{ target:'doc' })).error.code).toBe('PERMISSION_DENIED')
})
it('uses real editor and export styles; document writes do not grant broader scope',async () => {
  localStorage.setItem(base,JSON.stringify({ size:14,latin:'Cambria',secret:'private' }))
  localStorage.setItem(targetKey(file,'folder'),JSON.stringify({ size:15 }))
  const f = await fixture(['typographyWrite']), before = (await f.read()).data
  expect(JSON.stringify(before)).not.toContain('private')
  expect(before.effective.size).toBe(15)
  expect((await f.change(opaque(),before.configVersion,'reset',{ target:'doc' })).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
  const epoch = await f.take(), run = (method:string,fields:object) => f.change(epoch,before.configVersion,method,fields)
  for (const target of ['global','folder']) expect((await run('reset',{ target })).error.code).toBe('PERMISSION_DENIED')
  expect((await run('create',{ name:'shared' })).error.code).toBe('PERMISSION_DENIED')
  const next = (await run('patch',{ target:'doc',settings:{ size:'五号',editorMode:'professional',exportMode:'inherit',striped:true } })).data
  expect(next.effective).toMatchObject({ size:10.5,latin:'Cambria',striped:true })
  expect(document.head.textContent).toContain('10.5pt')
  expect(f.service.forExport()).toEqual(next.effective)
  expect((await f.change(epoch,next.configVersion,'undo')).data.effective.size).toBe(15)
  expect(localStorage.getItem(targetKey(file,'doc'))).toBeNull()
})
it('creates, reads, applies and deletes a shared preset; restores the exact book on undo',async () => {
  const f = await fixture(['typographyManage']), epoch = await f.take()
  const run = async (method:string,fields={}) => (await f.change(epoch,(await f.read()).data.configVersion,method,fields)).data
  expect((await run('patch',{ target:'global',settings:{ line:1.8 } })).effective.line).toBe(1.8)
  expect((await run('create',{ name:'Journal',settings:{ size:18,exportMode:'native' } })).templates).toEqual(['Journal'])
  expect((await f.read({ name:'Journal' })).data.template).toMatchObject({ size:18,line:1.8 })
  expect((await run('apply',{ target:'folder',name:'Journal' })).effective.size).toBe(18)
  expect(f.service.forExport()).toBeUndefined()
  const book = localStorage.getItem(templatesKey)
  expect((await run('delete',{ name:'Journal' })).templates).toEqual([])
  await run('undo'); expect(localStorage.getItem(templatesKey)).toBe(book)
  expect((await run('academic',{ target:'doc' })).effective.size).toBe(12)
  expect((await run('reset',{ target:'doc' })).effective.size).toBe(18)
})
it.each([{ latin:'bad; css' },{ size:100 },{ cellSize:'四小' },{ tocDepth:1.5 },{ path:'user' },{ editorMode:'other' }])('rejects unsafe or unknown settings %j',async settings => {
  const f = await fixture(['typographyWrite'])
  expect((await f.change(await f.take(),(await f.read()).data.configVersion,'patch',{ target:'doc',settings })).error.code).toBe('INVALID_REQUEST')
  expect(localStorage.length).toBe(0)
})
it.each([['compose','IME_ACTIVE'],['reclaim','EDIT_OWNERSHIP_REQUIRED'],['other','CAPABILITY_UNAVAILABLE'],['changed','STALE_PLAN']] as const)(
  'checks %s after acquiring the cross-window lock',async (event,code) => {
    const f = await fixture(['typographyWrite']), epoch = await f.take(), version = (await f.read()).data.configVersion
    f.block()
    const pending = f.change(epoch,version,'patch',{ target:'doc',settings:{ size:19 } })
    if (event === 'changed') localStorage.setItem(base,'{"size":17}')
    else f[event]()
    f.unblock()
    expect((await pending).error.code).toBe(code)
    expect(localStorage.getItem(targetKey(file,'doc'))).toBeNull()
  })
it('pages a versioned template book, refuses stale continuation and preserves malformed storage',async () => {
  const f = await fixture(['typographyRead'])
  localStorage.setItem(templatesKey,JSON.stringify(Object.fromEntries(Array.from({ length:42 },(_,i) => ['T'+i,{}]))))
  const { configVersion,nextOffset } = (await f.read()).data
  expect((await f.read({ configVersion,offset:nextOffset })).data.templates).toEqual(['T40','T41'])
  localStorage.setItem(templatesKey,'{')
  expect((await f.read({ configVersion,offset:nextOffset })).error.code).toBe('STALE_PLAN')
  expect((await f.read()).error.code).toBe('CAPABILITY_UNAVAILABLE')
  expect(localStorage.getItem(templatesKey)).toBe('{')
})

it('runs the real option wrapper once, without consuming a pending override on read or HTML export',async () => {
  const f = await fixture(['printManage']), epoch = await f.take()
  const set = async (target:string,settings?:object) => (await f.setLayout(epoch,(await f.layout()).data.configVersion,target,settings)).data
  expect((await set('global',{ width:810,scale:3 })).effective.width).toBe(810)
  await set('document',{ width:980,landscape:true,paper:'A3',bodyFont:11 })
  const pending = await set('once',{ width:1310,scale:2,caption:84.5 })
  expect(f.options('html')).toEqual({ type:'html' })
  expect((await f.layout()).data.once.width).toBe(1310)
  expect(f.options('image')).toMatchObject({ imageWidth:2620,inkchapterScale:2 })
  expect((await f.layout()).data.once).toBeNull()
  expect(f.options('image').imageWidth).toBe(2940)
  expect(f.options('pdf')['paper.custom']).toEqual([420,297])
  expect((await f.setLayout(epoch,pending.configVersion,'document',{ width:850 })).error.code).toBe('STALE_PLAN')
})
it('limits the target to granted scopes and installed formats; reset restores inheritance',async () => {
  const f = await fixture(['printWrite'],true,['pdf']), epoch = await f.take(), start = (await f.layout()).data
  expect(start).toMatchObject({ pdf:true,png:false })
  expect((await f.setLayout(epoch,start.configVersion,'global',{ margin:30 })).error.code).toBe('PERMISSION_DENIED')
  const once = (await f.setLayout(epoch,start.configVersion,'once',{ margin:30 })).data
  expect(f.options('image')).toEqual({ type:'image' })
  expect((await f.layout()).data.configVersion).toBe(once.configVersion)
  const cleared = (await f.setLayout(epoch,once.configVersion,'once')).data
  expect(cleared.once).toBeNull()
  expect((await f.setLayout(epoch,cleared.configVersion,'document',{ width:640 })).error.code).toBe('CAPABILITY_UNAVAILABLE')
})
it.each([{ background:'url(private)' },{ landscape:'yes' },{ caption:72.3 },{ group:8,gap:8 },{ width:400,horizontal:90 },{ extraCss:'raw' }])(
  'rejects malformed export options %j without updating storage',async settings => {
    const f = await fixture(['printWrite'])
    expect((await f.setLayout(await f.take(),(await f.layout()).data.configVersion,'document',settings)).error.code).toBe('INVALID_REQUEST')
    expect(localStorage.length).toBe(0)
  })
it('detects changed native wrappers and does not silently inherit print permissions',async () => {
  expect((await (await fixture(['typographyManage'])).layout()).error.code).toBe('PERMISSION_DENIED')
  const f = await fixture(['printWrite']), epoch = await f.take(), start = (await f.layout()).data
  f.block()
  const pending = f.setLayout(epoch,start.configVersion,'once',{ margin:17 })
  f.unbind(); f.unblock()
  expect((await pending).error.code).toBe('CAPABILITY_UNAVAILABLE')
  expect(f.options('pdf')).toEqual({ type:'pdf' })
})
