import { afterEach, expect, it } from 'vitest'
import { bindAuditScope, clearRuntimeAudit, enableRuntimeAudit, getAuditEvents, recordRuntimeAudit } from '../heading-numbering/runtime-audit'
import { opaque } from './document'
import { Sessions } from './session'
import { protocol, type Permission } from './protocol'

let release: (() => void) | undefined
afterEach(() => { release?.(); clearRuntimeAudit() })
function fixture(permissions: Permission[]) {
  const owner = {}, other = {}, renderer = opaque(), id = opaque()
  let current = owner, reply: any, seq = 0, now = 0
  const lease = { renderer,editor:{},key:'current/draft.md',generation:1,revision:1,markdown:'private text' }
  release = bindAuditScope(() => current)
  const sessions = new Sessions({ read:() => ({ ...lease }),auditScope:() => current,checking:() => false,checked:() => null },
    { send:(_,message) => { reply = message },close() {},update() {} },renderer,() => now)
  const send = (fields: object) => { sessions.receive(id,{ protocol,requestId:opaque(),...fields }); return reply }
  const { challenge } = send({ kind:'hello',label:'client' })
  send({ kind:'pair',seq:++seq,challenge }); sessions.decide(id,'read',permissions)
  const token = reply.token
  const call = (tool: string,args = {}) => send({ kind:'call',tool:'inkchapter_' + tool,token,seq:++seq,args })
  const { id:docId,version } = call('get_active_document').data
  return { call,ref:{ docId,version },other:() => { current = other },back:() => { current = owner },expire:() => { now += 60001 } }
}
it('reports recorder state without enabling it and denies a plain reader', () => {
  const f = fixture([])
  expect(f.call('runtime_status',f.ref).error.code).toBe('PERMISSION_DENIED')
  expect(f.call('get_capabilities').data.available).not.toContain('inkchapter_runtime_status')
  release?.()
  const g = fixture(['runtimeRead'])
  expect(g.call('runtime_status',g.ref).data).toMatchObject({ status:'LOADED',count:0,recording:false })
  expect(g.call('runtime_clear',{ ...g.ref,recordsVersion:opaque() }).error.code).toBe('PERMISSION_DENIED')
})
it('copies only scoped diagnostic fields and leaves even identically named foreign events intact', () => {
  const f = fixture(['runtimeClear'])
  enableRuntimeAudit()
  f.other(); recordRuntimeAudit('doRefresh:end',{ documentKey:'draft.md',headingCount:999 }); f.back()
  recordRuntimeAudit('doRefresh:end',{ documentKey:'draft.md',headingCount:4,details:{ textPreview:'private',key:'secret' } })
  recordRuntimeAudit('secret-path',{ refreshReason:'private',details:{ token:'secret' } })
  const snapshot = f.call('runtime_snapshot',f.ref).data
  expect(snapshot.items).toEqual([{ ordinal:1,event:'doRefresh:end',headingCount:4 },{ ordinal:2,event:'other' }])
  const ref = { ...f.ref,recordsVersion:snapshot.recordsVersion }
  expect(JSON.parse(f.call('runtime_copy',ref).data.text)).toEqual(snapshot.items)
  expect(f.call('runtime_clear',ref).data.removed).toBe(2)
  expect(f.call('runtime_clear',ref).error.code).toBe('STALE_PLAN')
  expect(getAuditEvents().map(row => row.headingCount)).toEqual([999])
  f.other()
  expect(f.call('runtime_status',f.ref).error.code).toBe('DOC_NOT_AUTHORIZED')
})
it('requires every page in order before clear and refuses changed or expired snapshots', () => {
  const f = fixture(['runtimeClear'])
  enableRuntimeAudit()
  for (let i = 0; i < 124; i++) recordRuntimeAudit('doRefresh:start',{ renderVersion:i })
  const first = () => ({ ...f.ref,recordsVersion:f.call('runtime_snapshot',f.ref).data.recordsVersion })
  const ref = first()
  f.call('runtime_snapshot',{ ...ref,offset:120 })
  expect(f.call('runtime_clear',ref).error.code).toBe('APPROVAL_REQUIRED')
  recordRuntimeAudit('doRefresh:end')
  expect(f.call('runtime_snapshot',{ ...ref,offset:60 }).error.code).toBe('STALE_PLAN')
  const old = first(); f.expire()
  expect(f.call('runtime_snapshot',{ ...old,offset:60 }).error.code).toBe('STALE_PLAN')
  const fresh = first()
  for (const offset of [60,120]) expect(f.call('runtime_snapshot',{ ...fresh,offset }).ok).toBe(true)
  expect(f.call('runtime_clear',fresh).data.removed).toBe(125)
})
