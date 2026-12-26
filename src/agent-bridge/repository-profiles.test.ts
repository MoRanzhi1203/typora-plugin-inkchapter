import { describe,expect,it,vi } from 'vitest'
import { resolveImageSettings,EMPTY_IMAGE_REMOTE_PROFILE,type ImageSettings } from '../image-management/image-settings'
import { repositoryPreferences } from '../image-management/repository-preferences'
import { repositoryAccess } from '../image-management/repository-access'
import { client } from './session-fixture'
import { assetServices } from './assets'
import { opaque } from './document'

describe('scoped local repository management',()=>{
  it.each(['create','empty','save','clear','select','other','noClear','ime','lost','stale','expired','secret','directory','missing','invalid','duplicate','module','unpaired','rebound'])('protects settings: %s',async event=>{
    const profile = { ...EMPTY_IMAGE_REMOTE_PROFILE,owner:'example',repository:'notes',enabled:true,remoteProfileId:'hidden-id',credentialReferenceId:'vault-key' }
    let settings:ImageSettings|undefined = event==='empty' ? undefined : resolveImageSettings({enabled:true,initialized:true,autoUpload:true,
      uploadService:'github',remoteProfiles:[profile,{...profile,repository:'other',remoteProfileId:'hidden-second'}],defaultRemoteProfileId:'hidden-second'})
    const initial = JSON.stringify(settings)
    const store = { configurationRevision:1,get:()=>settings,commitImage:vi.fn((next:ImageSettings,check:()=>void)=>{check();settings=next;store.configurationRevision++}) }
    const api = repositoryPreferences(store,()=>{}), active = repositoryAccess(()=>'/fixture',store.get)
    let enabled = true
    const services = assetServices({installed:()=>false,convert:()=>undefined,library:()=>undefined,profiles:()=>enabled ? api : undefined})
    const c = client('operate',{services},false,false,event==='unpaired' ? [] : event==='noClear' ? ['profileManage'] : ['profileManage','profileClear'],
      'fixture/a.md',undefined,undefined,{profileTargets:'example/notes example/fresh'})
    const run = async (tool:string,params:Record<string,unknown>={})=>{
      const args = {...c.ref,clientId:opaque(),...params}, start = c.call(tool,args)
      if (start.error) return start.error
      const {taskId} = start.data,status = ()=>c.call('get_task_status',{taskId}).data
      await vi.waitFor(()=>expect(['RUNNING','CANCELLING']).not.toContain(status().status),{interval:5,timeout:1500})
      const result = status()
      expect(JSON.stringify(result)).not.toMatch(/hidden-|vault-key|example\/other|credentialReference|remoteProfileId/)
      if (result.status==='SUCCEEDED') expect(c.call(tool,args).data.taskId).toBe(taskId)
      return result
    }
    const inspect = await run('inspect_remote_profile')
    if (event==='unpaired') { expect(inspect.code).toBeTruthy();return }
    expect(inspect.status,JSON.stringify(inspect)).toBe('SUCCEEDED')
    expect(inspect.outputs[0].details.profiles).toHaveLength(event==='empty'?0:1)
    const method = ['create','empty'].includes(event) ? 'create' : ['noClear','clear'].includes(event) ? 'clear' : event==='select' ? 'select' : 'save'
    const slot = method==='create' || event==='other' ? 1 : 0
    const fields = {method,slot,...(method!=='select' && method!=='clear' && event!=='missing' && {branch:'topic',directory:event==='directory' ? '../other' : 'papers'})}
    if (event==='secret' || event==='invalid') {
      const args = {...c.ref,clientId:opaque(),...fields,...(event==='secret'?{token:'never-accepted'}:{slot:12})}
      expect(c.call('plan_remote_profile',args).error.code).toBe('INVALID_REQUEST');return
    }
    if (event==='duplicate') {
      const args = {...c.ref,clientId:opaque(),...fields}
      expect(c.call('plan_remote_profile',args).data.taskId).toBeTruthy()
      expect(c.call('plan_remote_profile',{...args,directory:'different'}).error.code).toBe('INVALID_REQUEST');return
    }
    const plan = await run('plan_remote_profile',fields)
    expect(store.commitImage).not.toHaveBeenCalled()
    if (['noClear','other','directory','missing'].includes(event)) { expect(plan.code ?? plan.reason).toBeTruthy();return }
    expect(plan.status,JSON.stringify(plan)).toBe('SUCCEEDED')
    const choice = event==='rebound' ? active.choices()[0] : undefined
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    if (event==='lost') c.sessions.reclaim()
    if (event==='ime') c.port.inputClear=async()=>false
    if (event==='stale') store.configurationRevision++
    if (event==='expired') c.expire()
    if (event==='module') enabled=false
    const result = await run('execute_remote_profile',{ownerEpoch,planId:plan.outputs[0].planId,candidateHash:plan.outputs[0].sha256})
    if (['ime','lost','stale','expired','module'].includes(event)) {
      expect(result.reason ?? result.code).toBeTruthy();expect(JSON.stringify(settings)).toBe(initial);return
    }
    expect(result.status,JSON.stringify(result)).toBe('SUCCEEDED');expect(store.commitImage).toHaveBeenCalledTimes(1)
    expect(settings).toMatchObject({autoUpload:false,uploadService:'none'})
    if (event==='rebound') { expect(choice).toBeDefined();expect(()=>active.resolve(choice!)).toThrow() }
    const visible = (await run('inspect_remote_profile')).outputs[0].details.profiles
    expect(visible).toEqual(result.outputs[0].details.profiles)
    if (method==='clear') expect(visible).toHaveLength(0)
    else expect(visible.find((p:{selected:boolean})=>p.selected)).toMatchObject({repository:method==='create'?'example/fresh':'example/notes'})
  })
})
