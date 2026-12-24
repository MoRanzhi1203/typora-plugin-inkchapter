// @vitest-environment jsdom
import { afterEach,expect,it,vi } from 'vitest'
import { mkdtempSync,rmSync,realpathSync } from 'fs'
import { join,dirname } from 'path'
import { tmpdir } from 'os'
import { DocumentPropertiesSession } from '../modules/document-properties-session'
import type { SourceSession } from '../modules/source-session'
import { commitSource } from '../infrastructure/document-source-transaction'
import { ParagraphControl } from '../heading-numbering/paragraph-control'
import { DEFAULT_PARAGRAPH_LAYOUT } from '../heading-numbering/heading-types'
import { loadParagraphLayout,saveParagraphLayout,setVaultRootForTesting } from '../heading-numbering/paragraph-layout-store'
import { ExportLayout } from '../heading-numbering/export-layout'
import { TypographyControl } from '../heading-numbering/typography-control'
import { base,templatesKey,targetKey } from '../heading-numbering/typography-preferences'
import { opaque } from './document'
import { Sessions } from './session'
import { protocol, type Permission } from './protocol'
const file = 'd:/library/manuscript.md'
const dispose:(() => void)[] = []
afterEach(() => { for (const off of dispose.splice(0)) off(); localStorage.clear(); vi.unstubAllGlobals() })
async function fixture(permissions:Permission[],installed=true,formats=['pdf','image'],paragraph?:ParagraphControl, manuscript?:string) {
  let clear = true, seq = 0, path = file, wait:Promise<void> | undefined, unlock!:() => void
  vi.stubGlobal('navigator',{ locks:{ request:async (_:string,fn:() => unknown) => { await wait; return fn() } } })
  const renderer = opaque(), id = opaque(), lease = { renderer,editor:{},key:file,generation:1,revision:1,markdown:manuscript ?? 'body' }
  const properties=manuscript && new DocumentPropertiesSession({
    get revision(){return lease.revision},generation:1,lease:()=>({...lease}), binding:()=>({editorPath:path}),
    isCurrent:(v:typeof lease)=>v.markdown===lease.markdown && v.revision===lease.revision,
  } as unknown as SourceSession)
  const service = new TypographyControl(() => path,() => false,properties || undefined)
  dispose.push(() => service.dispose())
  const print = new ExportLayout(() => path,type => formats.includes(type))
  const bridge = { loadExportOption:(input:Record<string,unknown>) => input }
  const unbind = print.bind(bridge)
  dispose.push(unbind)
  const replies = new Map<string,(answer:any) => void>()
  const sessions = new Sessions({ read:() => ({ ...lease }),checking:() => false,checked:() => null,typography:() => installed ? service : undefined,
    paragraph:() => installed ? paragraph : undefined,
    exportLayout:() => installed ? print : undefined,
    inputClear:async () => clear,lockEditor:() => ({ current:() => true,release() {} }),
    writer:{ baseline:() => 'body',identity:() => ['a','b'],commit(before,next,approve,owner) {
      if (!properties || !owner) throw Error('no document changes')
      commitSource(before,'agent',next,{read:()=>({...lease}),authorized:owner,authorizeAgent:approve,
        allowProperties:(a,b)=>properties.allows(a,b),write:value=>{lease.markdown=value;lease.revision++}})
    } } },
    { send:(_,m:any) => replies.get(m.requestId)?.(m),close() {},update() {},reserve:(_,__,done) => done(true) },renderer,() => 0)
  const send = (fields:object) => new Promise<any>(resolve => {
    const requestId = opaque(); replies.set(requestId,resolve); sessions.receive(id,{ requestId,protocol,...fields })
  })
  const { challenge } = await send({ kind:'hello',label:'client' })
  const pairing = send({ kind:'pair',seq:++seq,challenge })
  sessions.decide(id,permissions.some(k => ['typographyWrite','typographyManage','printWrite','printManage','indentWrite'].includes(k)) ? 'operate' : 'read',permissions)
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
  return { lease,layout,setLayout,unbind,options:(type:string) => bridge.loadExportOption({ type }),read,change,take,service,call,ref,block:() => { wait = new Promise<void>(resolve => { unlock = resolve }) },unblock:() => unlock(),
    reclaim:() => sessions.reclaim(),compose:() => { clear = false },other:() => { path = 'd:/other/manuscript.md' } }
}
async function paragraphs(permissions:Permission[] = ['indentWrite']) {
  const parent = realpathSync(tmpdir()), vault = mkdtempSync(join(parent,'ink-indent-'))
  setVaultRootForTesting(vault)
  const root = document.createElement('div')
  root.id = 'write'; root.innerHTML = '<h1>Title</h1><p>first</p><p><img></p><p>first</p><p></p>'
  document.body.append(root)
  dispose.push(() => {
    root.remove(); setVaultRootForTesting('')
    if (realpathSync(vault) !== vault || dirname(vault) !== parent) throw Error('Unexpected test root')
    rmSync(vault,{ recursive:true })
  })
  const key = file
  const control = new ParagraphControl(() => ({ key,path:file,root,settings:DEFAULT_PARAGRAPH_LAYOUT }))
  const f = await fixture(permissions,true,[],control)
  const read = async () => f.call('get_paragraph_indent',f.ref)
  const set = (ownerEpoch:string,configVersion:string,index:number,method:string) =>
    f.call('change_paragraph_indent',{ ...f.ref,ownerEpoch,configVersion,index,method })
  return { ...f,read,set,root,control,key,rows:() => loadParagraphLayout(key)?.paragraphOverrides }
}
it('uses the same paragraph service for UI and handoff, preserving the repeated text identity across reopen',async () => {
  const f = await paragraphs(), target = f.root.querySelectorAll('p')[2]
  document.getSelection()!.selectAllChildren(target)
  expect(f.control.current('force-indent')).toBe(true)
  const rows = f.rows()!
  expect(rows).toMatchObject([{ mode:'force-indent',anchor:{ lastKnownOrdinal:2,occurrence:2 } }])
  target.replaceWith(document.createElement('p'))
  const again = f.root.querySelectorAll('p')[2]; again.textContent = 'first'
  f.control.restore()
  expect(again.classList.contains('inkchapter-paragraph-effective-indent-2')).toBe(true)
  expect(f.root.querySelector('p')!.className).toBe('')
  const current = (await f.read()).data
  expect(current.items.map((p:any) => p.index)).toEqual([0,2,3])
  const rejected = await f.take()
  expect((await f.set(rejected,current.configVersion,1,'force-indent')).error.code).toBe('INVALID_REQUEST')
  expect((await f.set(rejected,current.configVersion,2,'force-indent')).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
  const epoch = await f.take()
  const flush = (await f.set(epoch,current.configVersion,2,'force-flush')).data
  expect(flush).toMatchObject({ status:'INDENT_VERIFIED',before:'force-indent',mode:'force-flush' })
  expect(f.rows()).toMatchObject([{ id:rows[0].id,mode:'force-flush' }])
  expect((await f.set(epoch,flush.configVersion,2,'force-flush')).data.status).toBe('UNCHANGED')
  const reset = (await f.set(epoch,flush.configVersion,2,'auto')).data
  expect(f.rows()).toEqual([])
  expect(again.hasAttribute('data-inkchapter-indent-mode')).toBe(false)
  expect((await f.set(epoch,reset.configVersion,3,'force-indent')).data.status).toBe('INDENT_VERIFIED')
  expect((await f.set(epoch,current.configVersion,2,'auto')).error.code).toBe('STALE_PLAN')
  expect(f.rows()).toMatchObject([{ temporary:true }])
  expect(f.root.querySelectorAll('p')[3].childNodes.length).toBe(0)
})
it('requires a separate grant, installed service and current owner epoch',async () => {
  await expect(fixture(['indentWrite'])).rejects.toThrow('CAPABILITY_UNAVAILABLE')
  const f = await paragraphs(['indentRead'])
  expect((await f.set(opaque(),(await f.read()).data.configVersion,0,'auto')).error.code).toBe('PERMISSION_DENIED')
  const missing = await fixture([])
  expect((await missing.call('get_paragraph_indent',missing.ref)).error.code).toBe('PERMISSION_DENIED')
})
it.each(['reclaim','compose','remount','disk'] as const)('rejects a paragraph update after %s while queued',async event => {
  const f = await paragraphs(), version = (await f.read()).data.configVersion
  expect((await f.set(opaque(),version,0,'force-indent')).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
  const epoch = await f.take()
  f.block()
  const pending = f.set(epoch,version,0,'force-indent')
  if (event === 'remount') f.root.innerHTML = f.root.innerHTML
  else if (event === 'disk') expect(saveParagraphLayout(f.key,file,[])).toBe(true)
  else f[event]()
  f.unblock()
  expect((await pending).error.code).toBe(event === 'compose' ? 'IME_ACTIVE' : event === 'reclaim' ? 'EDIT_OWNERSHIP_REQUIRED' : 'STALE_PLAN')
  expect(f.rows() ?? []).toEqual([])
  expect(f.root.querySelector('[data-inkchapter-indent-mode]')).toBeNull()
})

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

it('uses the shared table selection with native body layout and versioned undo',async()=>{
  const f=await fixture(['typographyWrite'])
  let epoch=await f.take()
  const patch=async(tableStyle:string)=>f.change(epoch,(await f.read()).data.configVersion,'patch',{target:'doc',settings:{tableStyle,exportMode:'native'}})
  expect((await patch('custom')).error.code).toBe('INVALID_REQUEST')
  expect((await patch('grid')).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
  epoch=await f.take()
  for(const tableStyle of ['grid','three-line','native']) {
    expect((await patch(tableStyle)).data.effective.tableStyle).toBe(tableStyle)
    expect(f.service.forExport()?.tableStyle ?? 'native').toBe(tableStyle)
    expect(document.head.textContent?.includes('1.5pt solid')).toBe(tableStyle==='three-line')
  }
  expect((await f.change(epoch,(await f.read()).data.configVersion,'undo')).data.effective.tableStyle).toBe('three-line')
})
it('commits a granted table change through the protected document layer and rejects stale plans', async()=>{
  const initial='---\nreview: synthetic # kept\ninkchapter:\n  version: 1\n  typography:\n    tableStyle: grid\n---\n\n~~~yaml\ntableStyle: grid\n~~~\n'
  localStorage.setItem(base,JSON.stringify({tableStyle:'native'}))
  const f=await fixture(['typographyWrite'],true,[],undefined,initial)
  const before=(await f.read()).data, epoch=await f.take()
  expect(before.effective.tableStyle).toBe('grid')
  const changed=await f.change(epoch,before.configVersion,'patch',{target:'doc',settings:{tableStyle:'three-line'}})
  expect(changed).toMatchObject({ok:true,data:{status:'PREFERENCE_VERIFIED',effective:{tableStyle:'three-line'}}})
  expect(f.lease.markdown).toBe(initial.replace('tableStyle: grid','tableStyle: three-line'))
  expect(localStorage.getItem(targetKey(file,'doc'))).toBeNull()
  expect((await f.read()).error.code).toBe('STALE_SOURCE')
  const refresh=async()=>{ f.ref.version=(await f.call('get_active_document')).data.version }
  await refresh()
  expect((await f.change(epoch,changed.data.configVersion,'undo')).data.effective.tableStyle).toBe('grid')
  expect(f.lease.markdown).toBe(initial)
  await refresh()
  expect((await f.change(epoch,(await f.read()).data.configVersion,'reset',{target:'doc'})).data.effective.tableStyle).toBe('native')
  expect(f.lease.markdown).toContain('review: synthetic # kept')
  expect(f.lease.markdown).not.toContain('typography:')
  await refresh()
  expect((await f.change(epoch,before.configVersion,'patch',{target:'doc',settings:{tableStyle:'grid'}})).error.code).toBe('STALE_PLAN')
})
