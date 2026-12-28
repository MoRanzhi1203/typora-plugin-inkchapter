import { expect,it } from 'vitest'
import { opaque } from './document'
import { valid,validConnector } from './protocol'
import { windowConfig,WindowRouting } from './window-routing'

const a = opaque(), b = opaque(), signal = new AbortController().signal
it('requires reselection after the active direct window is replaced',async()=>{
  const r=new WindowRouting([a],opaque,async()=>({paired:false}),true)
  r.refresh([b],()=>{})
  r.refresh([b],()=>{})
  expect(()=>r.current()).toThrow('WINDOW_SELECTION_REQUIRED')
  await r.select(r.slots[0].windowId,signal)
  expect(r.current().route).toBe(b)
})
it('preserves the single explicit route and keeps connector tools out of host calls',async () => {
  expect(windowConfig([a])).toEqual({ routes:[a] })
  expect(windowConfig([a,'--trae','--window='+b])).toEqual({ routes:[a,b],profile:'trae' })
  const r = new WindowRouting([a],opaque,async () => ({ paired:false }))
  expect(r.current().route).toBe(a)
  expect((await r.list(signal)).items[0]).toMatchObject({ selected:true,online:true,paired:false })
  expect(validConnector('inkchapter_list_windows',{})).toBe(true)
  expect(validConnector('inkchapter_select_window',{ windowId:opaque() })).toBe(true)
  expect(validConnector('inkchapter_select_window',{ windowId:opaque(),route:a })).toBe(false)
  expect(validConnector('inkchapter_list_windows',{ path:'other' })).toBe(false)
  expect(valid('inkchapter_list_windows',{})).toBe(false)
})
it.each([[],[a,b],[a,'--window='+a],[a,'--codex','--trae'],[a,'--window=../other'],[a,...Array.from({ length:8 },()=> '--window='+opaque())]].map(args=>({ args })))('rejects unknown, duplicate, unbounded or malformed configuration %#',({args}) => {
  expect(() => windowConfig(args)).toThrow('Invalid window configuration')
})
it('discovers signed instances without exposing routes or transferring an old handle',async()=>{
  expect(windowConfig(['--discover','--codex','--instance='+a])).toMatchObject({discover:true,instance:a,routes:[]})
  expect(()=>windowConfig(['--discover'])).toThrow()
  expect(()=>windowConfig(['--discover','--instance='+a,'--window='+b])).toThrow()
  const r=new WindowRouting<string>([],opaque,async()=>({paired:false})),closed:string[]=[]
  const update=(ids:string[])=>r.refresh(ids,slot=>closed.push(slot.route))
  expect(()=>r.current()).toThrow('HOST_OFFLINE')
  update([a,b]);expect(()=>r.current()).toThrow('WINDOW_SELECTION_REQUIRED')
  const handle=r.slots[0].windowId
  await r.select(handle,signal);r.current().link='active'
  update([b,a]);expect(r.current().link).toBe('active')
  update([b]);expect(closed).toEqual([a]);expect(r.current().link).toBeUndefined()
  await expect(r.select(handle,signal)).rejects.toBe('STALE_PLAN')
  expect(()=>update([b,b])).toThrow('LIMIT_EXCEEDED')
})
it('requires a choice when another standby window wakes, preserving only an explicit selection',async()=>{
  const r=new WindowRouting([],opaque,async()=>({paired:true}))
  const refresh=(routes:string[])=>r.refresh(routes,()=>{})
  refresh([a]);const first=r.current().windowId
  refresh([a,b]);expect(()=>r.current()).toThrow('WINDOW_SELECTION_REQUIRED')
  await r.select(first,signal);refresh([a]);refresh([b,a]);expect(r.current().windowId).toBe(first)
})
it('only reports liveness in configured order and keeps authorization and request state per slot',async () => {
  const r = new WindowRouting<{ token:string;seq:number }>([a,b],opaque,async slot => ({ paired:!!slot.link?.token }))
  expect(() => r.current()).toThrow('WINDOW_SELECTION_REQUIRED')
  const [first,second] = (await r.list(signal)).items
  expect([first.slot,second.slot]).toEqual([1,2])
  await r.select(first.windowId,signal)
  const connection = r.current().link = { token:opaque(),seq:7 }
  const view = await r.list(signal)
  expect(view.items.map(s => [s.paired,s.selected])).toEqual([[true,true],[false,false]])
  for (const privateId of [a,b,connection.token]) expect(JSON.stringify(view)).not.toContain(privateId)
  expect((await r.select(second.windowId,signal)).paired).toBe(false)
  expect(r.current().link).toBeUndefined()
  await r.select(first.windowId,signal)
  expect(r.current().link).toBe(connection)
})
it('never falls back to an old target on cancellation, restart or offline selection',async () => {
  const r = new WindowRouting([a,b],opaque,async slot => {
    if (slot.route === b) throw Error('private path')
    return { paired:false }
  })
  const [first,second] = (await r.list(signal)).items
  expect(second).toMatchObject({ online:false,reason:'HOST_OFFLINE' })
  await r.select(first.windowId,signal)
  await expect(r.select(second.windowId,signal)).rejects.toBe('HOST_OFFLINE')
  expect(() => r.current()).toThrow('WINDOW_SELECTION_REQUIRED')
  await expect(r.select(a,signal)).rejects.toBe('STALE_PLAN')
  const controller = new AbortController()
  const pending = r.select(first.windowId,controller.signal)
  controller.abort()
  await expect(pending).rejects.toBe('CANCELLED')
  expect(() => r.current()).toThrow('WINDOW_SELECTION_REQUIRED')
  const fresh = new WindowRouting([a],opaque,async () => ({ paired:false }))
  await expect(fresh.select(first.windowId,signal)).rejects.toBe('STALE_PLAN')
  expect(() => fresh.current()).toThrow('WINDOW_SELECTION_REQUIRED')
})
