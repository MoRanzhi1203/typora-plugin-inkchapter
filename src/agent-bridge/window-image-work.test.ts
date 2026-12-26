import { describe,expect,it,vi } from 'vitest'
import { assetServices } from './assets'
import { opaque } from './document'
import { client } from './session-fixture'
import type { WindowImageMethod } from './window-image-work'

describe('standalone image cancellation',()=>{
  it('does not advertise window controllers in a package without them',()=>{
    const services = assetServices({ installed:()=>false,convert:()=>undefined,library:()=>undefined })
    const c = client('operate',{ services },false,false,['resources'])
    expect(c.call('get_capabilities').data.available).not.toContain('inkchapter_cancel_window_images')
    expect(c.call('inspect_window_images',{ ...c.ref,clientId:opaque() }).error.code).toBe('PERMISSION_DENIED')
  })
  it.each(['upload','conversion','download','relist','expired','swapped','ended','other','method','ime','reclaimed','unknown','stale','revoked'])('stops only the inspected work: %s',async event=>{
    const tasks = { upload:new AbortController(),conversion:new AbortController(),download:new AbortController() }
    const method:WindowImageMethod = event === 'download' || event === 'conversion' ? event : 'upload'
    const old = tasks[method], stop = vi.fn((kind:WindowImageMethod)=>{ if (event !== 'unknown') tasks[kind].abort() })
    const services = assetServices({ installed:()=>false,convert:()=>undefined,library:()=>undefined,
      windowImages:kind=>({ signal:tasks[kind].signal,stop:()=>stop(kind) }) })
    const setup = ()=>client('operate',{ services },false,false,['imageCancel'])
    const c = setup()
    const inspect = async (peer=c)=>{
      const job = peer.call('inspect_window_images',{ ...peer.ref,clientId:opaque() })
      expect(job.error).toBeUndefined()
      const read = ()=>peer.call('get_task_status',{ taskId:job.data.taskId }).data
      await vi.waitFor(()=>expect(read().items).toHaveLength(3),{ interval:5 })
      return read()
    }
    const listed = await inspect(event === 'other' ? setup() : c)
    const resourceId = listed.items.find((item:{kind:string})=>item.kind===method).resourceId
    const params = { ...c.ref,method:event === 'method' ? 'conversion' : method,resourceId,clientId:opaque() }
    const tool = 'cancel_window_images'
    expect(c.call(tool,{ ...params,ownerEpoch:opaque() }).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const args = { ...params,ownerEpoch:c.call('get_edit_state').data.ownerEpoch }
    if (event === 'relist') await inspect()
    if (event === 'expired') c.expire()
    if (event === 'ended') old.abort()
    if (event === 'revoked') c.sessions.reclaim()
    c.port.inputClear = async()=>{
      if (event === 'swapped') tasks[method] = new AbortController()
      if (event === 'reclaimed') c.sessions.reclaim()
      if (event === 'stale') c.live.revision++
      return event !== 'ime'
    }
    const result = c.call(tool,args)
    if (event === 'revoked') { expect(result.error.code).toBe('EDIT_OWNERSHIP_REQUIRED'); return }
    const status = ()=>c.call('get_task_status',{ taskId:result.data.taskId }).data
    await vi.waitFor(()=>expect(['RUNNING','CANCELLING']).not.toContain(status().status),{ interval:5 })
    const final = status()
    if (event === 'unknown') expect(final).toMatchObject({ status:'UNCERTAIN',reason:'OUTCOME_UNKNOWN' })
    else if (event === method) {
      expect(final.outputs).toEqual([{ result:'CANCELLATION_REQUESTED',details:{ method,rollback:false } }])
      expect(old.signal.aborted).toBe(true); expect(c.call(tool,args).data).toEqual(final); expect(stop).toHaveBeenCalledTimes(1)
    } else {
      expect(final.reason).toBeTruthy(); expect(stop).not.toHaveBeenCalled()
      if (event === 'ime') expect(final.reason).toBe('IME_ACTIVE')
      if (event === 'swapped') expect(tasks[method].signal.aborted).toBe(false)
    }
    expect(Object.entries(tasks).filter(([k])=>k!==method).every(([,v])=>!v.signal.aborted)).toBe(true)
    expect(c.write).not.toHaveBeenCalled()
  })
})
