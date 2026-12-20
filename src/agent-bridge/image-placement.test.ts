import { describe,expect,it,vi } from 'vitest'
import { dirname,join } from 'path'
import { mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { client } from './session-fixture'
import { imagePlacementCandidate } from '../image-management/image-placement-candidate'
import { convertImageReferences } from '../image-management/image-inline'
import { assetServices } from './assets'
import { opaque } from './document'
import { valid,type Permission } from './protocol'

const payload = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
const services = assetServices({ installed:()=>false,placement:()=>imagePlacementCandidate,library:()=>undefined,convert:()=>convertImageReferences })
const text = '正文\r\n\r\n![甲][a] ![乙][a]\r\n\r\n[a]: old.gif "共享"\r\n\r\n~~~\r\n代码\r\n~~~\r\n'

describe('placing a selected image in the current buffer',()=>{
  it('rejects paths, missing parameters, arbitrary source edits and ungranted placement',()=>{
    const c = client('operate',{ services }), args = { ...c.ref,clientId:opaque(),resourceId:opaque(),target:'inline',index:1,name:'' }
    expect(c.call('plan_image_insert',args).error.code).toBe('PERMISSION_DENIED')
    expect(c.call('get_capabilities').data.available).not.toContain('inkchapter_execute_image_placement')
    for (const extra of [{ path:'other.gif' },{ index:-1 },{ target:'remote' },{ name:undefined },{ markdown:'other' }])
      expect(valid('inkchapter_plan_image_insert',{ ...args,...extra })).toBe(false)
  })
  it.each(['relative','absolute','inline','append','replace','html','denied','code','injection','expired','relist','file','hash','disk',
    'ime','unknown','reclaim','cancel','revoked','changed','decode','unclosed'])('isolates the requested occurrence and rechecks the lease: %s',async event=>{
    const base = realpathSync(tmpdir()), root = mkdtempSync(join(base,'ink-place-')), dir = join(root,'photos')
    const file = join(event === 'relative' && process.platform === 'win32' ? root.toLowerCase() : root,'paper.md'), image = join(dir,'x (1).gif'), replacing = ['replace','html'].includes(event)
    const original = event === 'html' ? '<img src="old.gif" width="40" alt="图">' : event === 'unclosed' ? '~~~\ncode' : text
    let onDecode = ()=>{}
    vi.stubGlobal('Image',class { naturalWidth=1; naturalHeight=1; async decode(){ onDecode() } removeAttribute(){} })
    try {
      mkdirSync(dir); writeFileSync(image,payload,'base64'); writeFileSync(file,original)
      const permissions:Permission[] = ['imagePlace','sourceImages']
      if (event === 'absolute') permissions.push('filePath')
      const c = client('operate',{ services },false,false,permissions,file,undefined,undefined,{ sourceRoot:dir })
      c.live.markdown = original
      const ref = { ...c.ref,version:c.call('get_active_document').data.version }
      const run = async (tool:string,args:Record<string,unknown>={}) => {
        const first = c.call(tool,{ ...ref,clientId:opaque(),...args })
        if (first.error) return first.error
        const status = () => c.call('get_task_status',{ taskId:first.data.taskId }).data
        await vi.waitFor(()=>expect(['RUNNING','CANCELLING']).not.toContain(status()?.status),{ interval:5 })
        return status()
      }
      const resourceId = (await run('list_image_sources')).items[0].resourceId
      const target = event === 'denied' || event === 'absolute' ? 'absolute' : event === 'inline' ? 'inline' : 'relative'
      const name = event === 'injection' ? '](evil) ![' : '样图', index = event === 'code' ? 8 : event === 'append' || event === 'unclosed' ? 0 : 1
      const clientId = opaque(), select = { clientId,resourceId,target }
      const items = c.call('inspect_resources',ref).data.items
      const plan = replacing ? await run('plan_image_replace',{ ...select,targets:[{ resourceId:items.at(-1).resourceId }] }) :
        await run('plan_image_insert',{ ...select,name,index })
      if (['code','unclosed','injection','denied'].includes(event)) {
        expect(plan.reason ?? plan.code).toBe(event === 'denied' ? 'PERMISSION_DENIED' : event === 'injection' ? 'INVALID_REQUEST' : 'PROTECTED_SOURCE')
        expect(c.write).not.toHaveBeenCalled(); return
      }
      expect(plan.status).toBe('SUCCEEDED')
      expect(plan.outputs[0]).toMatchObject({ result:'IMAGE_PLACEMENT_PLANNED',details:{ width:1,height:1,target } })
      if (!replacing) expect((await run('plan_image_insert',{ ...select,name,index:index+1 })).code).toBe('INVALID_REQUEST')
      expect(c.call('apply_resource_transfer',{ taskId:plan.taskId }).error.code).toBe('PERMISSION_DENIED')
      const { planId,sha256:candidateHash } = plan.outputs[0], execute = 'execute_image_placement'
      expect((await run(execute,{ ownerEpoch:opaque(),planId,candidateHash })).code).toBe('EDIT_OWNERSHIP_REQUIRED')
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const ownerEpoch = c.call('get_edit_state').data.ownerEpoch, args = { ownerEpoch,clientId:opaque(),planId,candidateHash }
      if (event === 'expired') c.expire()
      if (event === 'relist') await run('list_image_sources')
      if (event === 'file') writeFileSync(image,'bad')
      if (event === 'hash') args.candidateHash = '0'.repeat(64)
      if (event === 'disk') c.conflict()
      if (event === 'unknown') c.corrupt()
      if (event === 'revoked') c.sessions.reclaim()
      onDecode = () => {
        if (event === 'ime') c.port.inputClear = async()=>false
        if (event === 'reclaim') c.sessions.reclaim()
        if (event === 'changed') writeFileSync(image,'bad')
        if (event === 'decode') throw Error('invalid')
      }
      const first = c.call(execute,{ ...ref,...args })
      if (event === 'cancel') c.call('cancel_task',{ taskId:first.data.taskId })
      const done = await run(execute,args)
      expect(readFileSync(file,'utf8')).toBe(original)
      expect(JSON.stringify(done)).not.toContain('ink-place-')
      if (event === 'unknown') {
        expect(done).toMatchObject({ status:'UNCERTAIN',reason:'OUTCOME_UNKNOWN' }); expect(c.write).toHaveBeenCalledTimes(1); return
      }
      if (!['relative','absolute','inline','append','replace','html'].includes(event)) {
        expect(done.reason ?? done.code).toBeTruthy()
        if (event === 'ime') expect(done.reason).toBe('IME_ACTIVE')
        expect(c.write).not.toHaveBeenCalled(); return
      }
      expect(done).toMatchObject({ status:'SUCCEEDED',sourceVersion:ref.version,outputs:[{ result:'BUFFER_VERIFIED' }],saveRequested:false })
      expect(done.version).toBe(c.call('get_active_document').data.version)
      expect(done.version).not.toBe(ref.version)
      const path = 'photos/x%20%281%29.gif', dest = target === 'inline' ? 'data:image/gif;base64,'+payload :
        target === 'absolute' ? root.replaceAll('\\','/')+'/'+path : path
      const token = '!['+name+']('+dest+')'
      expect(c.live.markdown).toBe(event === 'append' ? text+'\r\n'+token : event === 'replace' ? text.replace('![乙][a]','![乙]('+dest+' "共享")') :
        event === 'html' ? original.replace('old.gif',dest) : text.replace('正文','正文\r\n\r\n'+token))
      expect(await run(execute,args)).toEqual(done); expect(c.write).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
      if (dirname(root) === base && realpathSync(root) === root) rmSync(root,{ recursive:true })
    }
  })
})
