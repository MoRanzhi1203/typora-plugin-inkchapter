// @vitest-environment jsdom
import { afterEach,expect,it,vi } from 'vitest'
import { DocumentEditGuard } from '../document-utilities/document-edit-guard'
import { Sessions } from './session'
import { opaque } from './document'
import { protocol,type Permission } from './protocol'

const cleanup:(() => void)[] = []
afterEach(() => { for (const off of cleanup.splice(0)) off(); document.body.replaceChildren() })
function open(permissions:Permission[] = ['lockControl'],locked=false) {
  const guard = new DocumentEditGuard(), root = document.createElement('div')
  root.id = 'write'; document.body.append(root)
  if (locked) expect(guard.lock()).toBe(true)
  cleanup.push(() => guard.dispose())
  const renderer = opaque(), id = opaque(), lease = { renderer,editor:{},root,key:'doc.md',generation:1,revision:1,markdown:'unchanged' }
  const disk = 'base'
  let seq = 0, reply:any, hold=false, resume!:(ok:boolean)=>void, fail=false, clear=true
  const commit = vi.fn(), release = vi.fn()
  const sessions = new Sessions({ read:() => ({ ...lease }),checking:() => false,checked:() => null,
    inputClear:async () => clear,lockEditor:(_,__,unlockOnly) => ({ unlockOnly,current:() => guard.isLocked() === unlockOnly,release() {} }),
    documentLock:() => {
      const state = guard.observe(guard.isLocked())
      return state && { ...state,set:(next:boolean) => {
        if (!fail) { if (next) guard.lock(); else guard.unlock() }
        return true
      } }
    },writer:{ baseline:() => { if (guard.isLocked()) throw Error(); return disk },lockBaseline:() => disk,
      identity:() => ['a','b'],clean:() => true,commit } },
    { send:(_,value) => { reply = value },close() {},update() {},release,reserve:(_,__,done) => { if (hold) resume=done; else done(true) } },renderer)
  const send = (fields:object,input = true) => { reply = undefined; sessions.receive(id,{ requestId:opaque(),protocol,...fields },input); return reply }
  const { challenge } = send({ kind:'hello',label:'client' })
  send({ kind:'pair',challenge,seq:++seq }); sessions.decide(id,'operate',permissions)
  const token = reply.token
  const call = (name:string,args = {},input = true) => send({ kind:'call',tool:'inkchapter_'+name,token,args,seq:++seq },input)
  const { id:docId,version } = call('get_active_document').data, ref = { docId,version }
  return { guard,root,commit,release,call,ref,take:(unlock=false) => sessions.handoff(id,unlock),
    state:() => call('get_edit_state').data,read:() => call('get_document_lock',ref),
    set:(method:string,ownerEpoch:string,configVersion:string,input=true) => call('set_document_lock',{ ...ref,method,ownerEpoch,configVersion },input),
    wait:() => { hold=true },resume:() => resume(true),switch:() => { lease.generation++ },noChange:() => { fail=true },compose:() => { clear=false } }
}
it('verifies actual capture guards, returns ownership, and limits a new handoff to unlocking',async () => {
  const f = open(), version = f.read().data.configVersion
  expect((await f.take(true))).toBe(false)
  expect(f.set('lock',opaque(),version).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
  expect(await f.take()).toBe(true)
  const first = f.state().ownerEpoch, receipt = f.set('lock',first,version).data
  expect(receipt).toMatchObject({ status:'LOCK_VERIFIED',locked:true })
  expect(f.root.dispatchEvent(new Event('paste',{ cancelable:true }))).toBe(false)
  expect(f.state().mine).toBe(false)
  expect(f.release).toHaveBeenCalledTimes(1)
  expect(await f.take()).toBe(false)
  expect(await f.take(true)).toBe(true)
  const second = f.state()
  expect(second.unlockOnly).toBe(true)
  expect(f.call('execute_operation',{ ...f.ref,ownerEpoch:second.ownerEpoch,proposalId:opaque(),candidateHash:'0'.repeat(64) }).error.code).toBe('DOCUMENT_LOCKED')
  expect(f.set('unlock',first,receipt.configVersion).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
  expect(f.set('unlock',second.ownerEpoch,receipt.configVersion).data.locked).toBe(false)
  expect(f.root.dispatchEvent(new Event('paste',{ cancelable:true }))).toBe(true)
  expect(f.state().mine).toBe(false)
  expect(f.commit).not.toHaveBeenCalled()
})
it.each([['lockRead'],[]] as Permission[][])('does not derive lock authority from continuous editing: %s',async (...keys) => {
  const f = open(keys as Permission[],true)
  expect(await f.take(true)).toBe(false)
  if (keys.length) expect(f.read().data.locked).toBe(true)
  else expect(f.read().error.code).toBe('PERMISSION_DENIED')
  expect(f.set('unlock',opaque(),opaque()).error.code).toBe('PERMISSION_DENIED')
  expect(f.guard.isLocked()).toBe(true)
})
it.each(['switch','compose','lock-cycle'])('rejects %s while awaiting the broker',async event => {
  const f = open(['lockControl'],true)
  f.wait()
  const pending = f.take(true)
  if (event === 'switch') f.switch()
  if (event === 'compose') f.compose()
  if (event === 'lock-cycle') { f.guard.unlock(); f.guard.lock() }
  f.resume()
  expect(await pending).toBe(false)
  expect(f.guard.isLocked()).toBe(true)
  expect(f.commit).not.toHaveBeenCalled()
})
it('invalidates an accepted handoff after an external lock and unlock cycle',async () => {
  const f = open()
  expect(await f.take()).toBe(true)
  f.guard.lock(); f.guard.unlock()
  expect(f.state()).toMatchObject({ state:'INVALIDATED',mine:false })
})
it('does not trust a replaced root or a claimed lock without readback',async () => {
  const f = open(), version = f.read().data.configVersion
  expect(await f.take()).toBe(true)
  f.noChange()
  expect(f.set('lock',f.state().ownerEpoch,version).error.code).toBe('READBACK_FAILED')
  expect(f.state().mine).toBe(false)
  f.root.replaceWith(f.root.cloneNode())
  expect(f.read().error.code).toBe('CAPABILITY_UNAVAILABLE')
})
it('refuses stale settings and unknown IME, leaving the original editor lock intact',async () => {
  const f = open(['lockControl'],true), version = f.read().data.configVersion
  f.guard.unlock(); f.guard.lock()
  expect(await f.take(true)).toBe(true)
  expect(f.set('unlock',f.state().ownerEpoch,version).error.code).toBe('STALE_PLAN')
  expect(f.set('unlock',f.state().ownerEpoch,f.read().data.configVersion,false).error.code).toBe('IME_ACTIVE')
  expect(f.guard.isLocked()).toBe(true)
  expect(f.state().mine).toBe(false)
})
