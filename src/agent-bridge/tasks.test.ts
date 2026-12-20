import { describe, expect, it, vi } from 'vitest'
import { DocumentGrant, opaque } from './document'
import type { SourcePort } from './document'
import { permitted, valid } from './protocol'
import { ResourceTasks } from './tasks'
import type { TaskPlan,ResourceControl } from './tasks'

function fixture(run: TaskPlan['run'] = async ctx => { ctx.effect(); ctx.verified({ result: 'FILE_VERIFIED' }) },control?:ResourceControl) {
  const lease = { key: 'sample.md', renderer: opaque(), editor: {}, generation: 1, revision: 1, markdown: 'draft' }
  let time = 0, disk = 'base'
  const perform = vi.fn(run)
  const port: SourcePort = { read: () => ({ ...lease }), checked: () => null, checking: () => false,
    writer: { baseline: () => disk, identity: () => ['a','b'], commit() { throw Error('unexpected write') } },
    services: { formats: () => ['html'], actions: () => ['upload','download','migrate'], gallery: () => ['github'], share: () => true,
      inspect: () => [{ line: 3, kind: 'data', syntax: 'inline', status: 'inline' }],
      plan: () => ({ preview: () => ({ title: 'test', lines: ['local only'], canRun: true }), run: perform }) } }
  const grant = new DocumentGrant(port, { ...lease }, opaque(), true, true, ['resources','export','transfer'])
  const info = grant.call('inkchapter_get_active_document', {}) as { id: string; version: string }
  const ref = { docId: info.id, version: info.version }
  const tasks = new ResourceTasks(port,grant,() => time,vi.fn(),() => true,vi.fn(),control)
  const args = { ...ref, format: 'html' as const, clientId: opaque() }
  const start = () => tasks.call('inkchapter_export_document',args) as { taskId: string }
  const status = (taskId: string) => tasks.call('inkchapter_get_task_status',{taskId})
  return { port, lease, ref, tasks, args, start, status, perform, expire() { time += 180001 }, conflict() { disk = 'other' } }
}

describe('resource permission and transaction boundary', () => {
  it.each(['ok','ime','revoked','disk'])('uses a verified lease for a fresh export without a local review: %s',async event=>{
    const epoch=opaque(),effect=vi.fn()
    let active=true
    const f=fixture(async ctx=>{
      await ctx.beforeEffect!()
      ctx.effect();effect();ctx.verified({result:'FILE_VERIFIED',bytes:42,sha256:'a'.repeat(64)})
    },{check(owner,_,scope){
      expect(owner).toBe(epoch);expect(scope).toBe('export.create')
      if (!active) throw Error('revoked')
    },clear:async()=>{
      if(event==='revoked')active=false
      if(event==='disk')f.conflict()
      return event!=='ime'
    },commit:()=>{throw Error('unexpected write')}})
    const tool='inkchapter_export_document',args={...f.args,ownerEpoch:epoch,conflict:'reject' as const}
    expect(valid(tool,args)).toBe(true)
    expect(valid(tool,{...args,conflict:'overwrite'})).toBe(false)
    expect(valid(tool,{...f.args,ownerEpoch:epoch})).toBe(false)
    const job=f.tasks.call(tool,args) as {taskId:string}
    expect(f.tasks.review()).toBeUndefined()
    await vi.waitFor(()=>expect(f.status(job.taskId)).toMatchObject({status:event==='ok'?'SUCCEEDED':'FAILED'}))
    f.tasks.call(tool,args)
    expect(effect).toHaveBeenCalledTimes(event==='ok'?1:0)
  })
  it('keeps unrelated grants independent and rejects caller supplied paths or URLs', () => {
    const {port,args} = fixture(), services = port.services!
    expect(permitted([],services)).toEqual({ formats: [], actions: [], gallery: [], inspect: false, share: false })
    expect(permitted(['transfer','resources'],services).actions).toEqual(['download'])
    expect(permitted(['migrate','resources'],services).actions).toEqual(['migrate'])
    expect(permitted(['resources','remoteWrite'],services).actions).toEqual([])
    expect(permitted(['share','remoteWrite'],services).share).toBe(false)
    expect(permitted(['share','remoteWrite','gallery'],services).share).toBe(true)
    expect(valid('inkchapter_export_document',{ ...args, path: 'secret' })).toBe(false)
    expect(valid('inkchapter_create_share_manifest',{ ...args, url: 'https://example.invalid' })).toBe(false)
  })
  it('requires a live resource ID, correct grant, separate apply and local approval', async () => {
    const f = fixture(), { tasks, ref } = f
    const rows = tasks.call('inkchapter_inspect_resources',ref) as { items: { resourceId: string }[] }
    const args = { ...ref, action: 'download' as const, clientId: opaque(), targets: [{resourceId:rows.items[0].resourceId}] }
    const propose = 'inkchapter_propose_resource_transfer'
    expect(() => tasks.call(propose,{...args,action:'upload'})).toThrow('PERMISSION_DENIED')
    expect(() => tasks.call(propose,{...args,targets:[{resourceId:opaque()}]})).toThrow('INVALID_REQUEST')
    const {taskId} = tasks.call(propose,args) as {taskId:string}
    expect(tasks.review()).toBeUndefined()
    tasks.call('inkchapter_apply_resource_transfer',{taskId})
    const id = tasks.review()!.revision
    await tasks.decide(opaque(),'accept')
    expect(f.perform).not.toHaveBeenCalled()
    await tasks.decide(id,'reject')
    await tasks.decide(id,'accept')
    expect(f.status(taskId)).toMatchObject({ status:'REJECTED' })
    expect(f.perform).not.toHaveBeenCalled()
  })
  it('never replays a completed effect or exports private UI data', async () => {
    const f = fixture(), first = f.start(), revision = f.tasks.review()!.revision
    expect(f.start().taskId).toBe(first.taskId)
    await f.tasks.decide(revision,'accept')
    await f.tasks.decide(revision,'accept')
    expect(f.start()).toMatchObject({status:'SUCCEEDED',saveRequested:false})
    expect(JSON.stringify(f.start())).not.toContain('local only')
    expect(f.perform).toHaveBeenCalledTimes(1)
    expect(() => f.tasks.call('inkchapter_export_document',{...f.args,format:'png'})).toThrow('INVALID_REQUEST')
  })
  it('fails closed if the native input check is inconclusive after conversion', async () => {
    const f = fixture(async ctx => ctx.commit('after', vi.fn()))
    f.port.inputClear = async () => false
    const write = vi.spyOn(f.port.writer!, 'commit')
    const { taskId } = f.start()
    await f.tasks.decide(f.tasks.review()!.revision, 'accept')
    expect(f.status(taskId)).toMatchObject({status:'FAILED', reason:'IME_ACTIVE'})
    expect(write).not.toHaveBeenCalled()
  })
  it.each(['expiry','disk','switch','edit','cancel'] as const)('blocks an intervening %s',async event => {
    const f = fixture(), {taskId} = f.start(), revision = f.tasks.review()!.revision
    if (event==='expiry') f.expire()
    if (event==='disk') f.conflict()
    if (event==='switch') f.lease.generation++
    if (event==='edit') f.lease.revision++
    if (event==='cancel') f.tasks.call('inkchapter_cancel_task',{taskId})
    f.tasks.tick(); await f.tasks.decide(revision,'accept')
    expect(f.perform).not.toHaveBeenCalled()
    expect(f.status(taskId)).toMatchObject({status:event==='expiry'?'EXPIRED':event==='cancel'?'CANCELLED':'FAILED'})
  })
  it.each([true,false])('distinguishes ambiguous and verified partial effects (%s)',async pending => {
    const f = fixture(async ctx => {
      ctx.effect(); ctx.verified({result:'FILE_VERIFIED'})
      if (pending) ctx.effect()
      await new Promise<void>(resolve => ctx.signal.addEventListener('abort',()=>resolve()))
      ctx.check()
    })
    const {taskId} = f.start(), job = f.tasks.decide(f.tasks.review()!.revision,'accept')
    expect(f.tasks.call('inkchapter_cancel_task',{taskId})).toMatchObject({status:'CANCELLING'})
    await job
    expect(f.status(taskId)).toMatchObject({status:pending?'UNCERTAIN':'PARTIAL',outputs:[{result:'FILE_VERIFIED'}]})
  })
})
