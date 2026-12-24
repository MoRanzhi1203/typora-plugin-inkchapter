import { expect, it } from 'vitest'
import { HostUpdateReminder } from '../infrastructure/host-update-reminder'
import { opaque } from './document'
import { Sessions } from './session'
import { protocol, type Permission } from './protocol'

async function fixture(permissions: Permission[], initial?: boolean, installed = true) {
  let native = initial, stored: string | null = null, now = 0, clear = true, seq = 0, writes = 0, checks = 0
  let wait: Promise<void> | undefined, unlock!: () => void, badReadback = false
  const renderer = opaque(), id = opaque(), lease = { renderer,editor:{},key:'a.md',generation:1,revision:1,markdown:'body' }
  const service = new HostUpdateReminder(async (channel,...args) => {
    if (channel === 'setting.get') return native
    if (channel === 'setting.put') { writes++; native = args[1] as boolean | undefined; if (badReadback) native = true }
    if (channel === 'updater.checkForUpdates') checks++
  },{ getItem:() => stored,setItem:(_,value) => { stored = value },removeItem:() => { stored = null } },
  { request:async (_:string,fn:() => unknown) => { await wait; return fn() } } as unknown as LockManager)
  const replies = new Map<string,(answer:any) => void>()
  const sessions = new Sessions({ read:() => ({ ...lease }),checking:() => false,checked:() => null,hostUpdates:() => installed ? service : undefined,
    inputClear:async () => clear,lockEditor:() => ({ current:() => true,release() {} }),
    writer:{ baseline:() => 'body',identity:() => ['a','b'],commit() { throw Error('no document changes') } } },
    { send:(_,m:any) => replies.get(m.requestId)?.(m),close() {},update() {},reserve:(_,__,done) => done(true) },renderer,() => now)
  const send = (fields:object) => new Promise<any>(resolve => {
    const requestId = opaque(); replies.set(requestId,resolve); sessions.receive(id,{ requestId,protocol,...fields })
  })
  const { challenge } = await send({ kind:'hello',label:'client' })
  const pairing = send({ kind:'pair',seq:++seq,challenge })
  sessions.decide(id,permissions.some(k => k === 'hostWrite' || k === 'hostCheck') ? 'operate' : 'read',permissions)
  const { token,error } = await pairing
  if (error) throw Error(error.code)
  const call = (tool:string,args = {}) => send({ kind:'call',seq:++seq,tool:'inkchapter_' + tool,args,token })
  const { id:docId,version } = (await call('get_active_document')).data
  const ref = { docId,version }
  const take = async () => { expect(await sessions.handoff(id)).toBe(true); return (await call('get_edit_state')).data.ownerEpoch }
  return { call,take,ref,read:() => call('get_host_settings',ref),plan:(method:string) => call('plan_host_settings',{ ...ref,method }),
    apply:(planId:string,ownerEpoch:string) => call('apply_host_settings',{ ...ref,planId,ownerEpoch }),
    state:() => ({ native,stored,writes,checks }),native:(value:boolean) => { native = value },breakReadback:() => { badReadback = true },
    block:() => { wait = new Promise<void>(resolve => { unlock = resolve }) },unblock:() => unlock(),expire:() => { now += 30001 },
    change:() => { lease.revision++ },reclaim:() => sessions.reclaim(),compose:() => { clear = false } }
}

it('requires explicit profile access, separates network checks and rejects unsupported hosts',async () => {
  await expect(fixture(['hostRead'],true,false)).rejects.toThrow('CAPABILITY_UNAVAILABLE')
  const plain = await fixture([]), reader = await fixture(['hostRead']), checker = await fixture(['hostCheck'])
  expect((await plain.read()).error.code).toBe('PERMISSION_DENIED')
  expect((await reader.read()).data.native).toBeNull()
  expect((await reader.plan('check')).error.code).toBe('PERMISSION_DENIED')
  expect((await checker.plan('restore')).error.code).toBe('PERMISSION_DENIED')
  const { planId } = (await checker.plan('check')).data
  expect((await checker.apply(planId,opaque())).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
  const epoch = await checker.take()
  expect((await checker.apply(planId,epoch)).data.status).toBe('CHECK_REQUESTED')
  expect((await checker.apply(planId,epoch)).error.code).toBe('STALE_PLAN')
  expect(checker.state()).toMatchObject({ checks:1,writes:0 })
})
it.each([true,false,undefined])('round trips a shared native preference from %s without granting network access',async original => {
  const f = await fixture(['hostWrite'],original), epoch = await f.take()
  expect((await f.plan('check')).error.code).toBe('PERMISSION_DENIED')
  for (const method of ['suppress','suppress','restore']) {
    const plan = (await f.plan(method)).data
    expect((await f.apply(plan.planId,epoch)).data).toMatchObject({ status:'PREFERENCE_VERIFIED',after:{ suppressed:method === 'suppress' } })
  }
  expect(f.state()).toEqual({ native:original,stored:'off',checks:0,writes:original === false ? 0 : 2 })
})
it('does not reconcile the lease during inspection or overwrite a later native edit',async () => {
  const f = await fixture(['hostWrite']), epoch = await f.take()
  await f.apply((await f.plan('suppress')).data.planId,epoch)
  const restore = (await f.plan('restore')).data
  f.native(true)
  expect((await f.read()).data).toMatchObject({ native:true,suppressed:false,original:'default' })
  expect((await f.apply(restore.planId,epoch)).error.code).toBe('RESOURCE_CHANGED')
  expect(f.state().stored).toBe('default')
  await f.apply((await f.plan('restore')).data.planId,epoch)
  expect(f.state()).toMatchObject({ native:true,stored:'off',writes:1 })
})
it.each([['reclaim','EDIT_OWNERSHIP_REQUIRED'],['compose','IME_ACTIVE'],['expire','TIMEOUT'],['change','EDIT_OWNERSHIP_REQUIRED']] as const)(
  'refuses %s while queued for the profile lock',async (event,code) => {
    const f = await fixture(['hostWrite'],true), epoch = await f.take(), plan = (await f.plan('suppress')).data
    f.block()
    const result = f.apply(plan.planId,epoch)
    f[event](); f.unblock()
    expect((await result).error.code).toBe(code)
    expect(f.state()).toMatchObject({ native:true,stored:null,writes:0 })
  })
it('rejects an expired preview before starting a new request',async () => {
  const f = await fixture(['hostWrite'],true), epoch = await f.take(), plan = (await f.plan('suppress')).data
  f.expire()
  expect((await f.apply(plan.planId,epoch)).error.code).toBe('STALE_PLAN')
  expect(f.state().writes).toBe(0)
})
it('never reports an unverified IPC write as successful',async () => {
  const f = await fixture(['hostWrite'],true), epoch = await f.take(), plan = (await f.plan('suppress')).data
  f.breakReadback()
  expect((await f.apply(plan.planId,epoch)).error.code).toBe('OUTCOME_UNKNOWN')
  expect((await f.apply(plan.planId,epoch)).error.code).toBe('STALE_PLAN')
})
