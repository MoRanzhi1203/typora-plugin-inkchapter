import { describe,it,expect,vi,afterEach } from 'vitest'
import { mkdtempSync,realpathSync,existsSync,readFileSync,rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { scopePathKey } from '../image-management/image-scope-settings'
import { client } from './session-fixture'
import { opaque } from './document'
import { assetServices } from './assets'
import { ImageScopeStore } from '../image-management/image-scope-store'
import { resolveImageSettings,EMPTY_IMAGE_REMOTE_PROFILE } from '../image-management/image-settings'
import { ImageDocumentScopeService } from '../image-management/image-document-scope-service'
import { policyEditor } from '../image-management/image-policy-edit'
import type { Permission } from './protocol'

const dirs:string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir,{ recursive:true,force:true }) })
function setup(permissions:Permission[] = ['imageDocument']) {
  const root = mkdtempSync(join(realpathSync(tmpdir()),'ink-policy-'))
  dirs.push(root)
  const file = join(root,'notes','private.md'), dataRoot = join(root,'image')
  const global = resolveImageSettings({ autoUpload:true, remoteProfiles:[{ ...EMPTY_IMAGE_REMOTE_PROFILE,enabled:true,
    owner:'sample',repository:'sample',remoteDirectory:'images',remoteProfileId:'private-profile',credentialReferenceId:'private-credential' }] })
  const store = new ImageScopeStore({ dataRoot }), refresh = vi.fn()
  const service = new ImageDocumentScopeService({ store,getGlobalSettings:() => global,getActiveDocumentPath:() => file })
  const editor = policyEditor(service,refresh)
  const services = assetServices({ installed:() => false,policy:() => editor,library:() => undefined,convert:() => undefined })
  const c = client('operate',{ services },false,false,permissions,scopePathKey(file))
  const wait = async (taskId:string) => {
    const status = () => c.call('get_task_status',{ taskId }).data
    await vi.waitFor(() => expect(['RUNNING','CANCELLING']).not.toContain(status().status),{ interval:5,timeout:3000 })
    const receipt = status()
    expect(JSON.stringify(receipt)).not.toMatch(/private-|ink-policy-|private.md/)
    return receipt
  }
  const plan = (settings:Record<string,unknown>,target='document',method='patch') => {
    const result = c.call('plan_image_scope',{ ...c.ref,clientId:opaque(),settings,target,method })
    return result.error ? Promise.resolve(result.error) : wait(result.data.taskId)
  }
  const request = (planId:string,target='document') => ({ ...c.ref,clientId:opaque(),planId,target,
    ownerEpoch:c.call('get_edit_state').data.ownerEpoch || opaque() })
  const apply = async (planId:string,target='document') => {
    const args = request(planId,target), result = c.call('apply_image_scope',args)
    if (result.error) return result.error
    const receipt = await wait(result.data.taskId)
    expect(c.call('apply_image_scope',args).data.taskId).toBe(receipt.taskId)
    return receipt
  }
  return { c,file,root,global,refresh,store,service,plan,apply,request,path:store.getFilePath() }
}

describe('scoped image policy publication',() => {
  it('shares the settings store, honors folder masking and inheritance, supports explicit reset and deduplicates publication',async () => {
    const { c,plan,apply,store,service,refresh,path } = setup(['imageFolder','imageDocument','imageAutomation'])
    const first = await plan({ compressionMode:'smart',documentResourceDirectory:'图片/原稿' })
    expect(first.status).toBe('SUCCEEDED')
    const id = first.outputs[0].planId
    expect((await apply(id)).code).toBe('EDIT_OWNERSHIP_REQUIRED')
    expect(existsSync(path)).toBe(false)
    expect(await c.sessions.handoff(c.id)).toBe(true)
    expect((await apply(id)).outputs[0].result).toBe('IMAGE_SCOPE_VERIFIED')
    expect((await apply(id)).code).toBe('STALE_PLAN')
    const folder = await plan({ compressionMode:'lossless',autoUpload:false,defaultRemoteProfileId:0,uploadService:'github' },'folder')
    const { planId,details } = folder.outputs[0]
    expect(details.folderAfter).toContainEqual({ key:'compressionMode',value:'lossless',origin:'folder' })
    expect(details.after).toContainEqual({ key:'compressionMode',value:'smart',origin:'document' })
    expect((await apply(planId)).code).toBe('STALE_PLAN')
    expect((await apply(planId,'folder')).status).toBe('SUCCEEDED')
    const inherit = await plan({ compressionMode:null })
    expect((await apply(inherit.outputs[0].planId)).status).toBe('SUCCEEDED')
    expect((await service.resolve()).settings.compressionMode).toBe('lossless')
    const clear = await plan({},'document','clear')
    expect((await apply(clear.outputs[0].planId)).status).toBe('SUCCEEDED')
    expect(await service.getDocumentOverride()).toBeNull()
    expect((await store.list(true))[0].overrides.defaultRemoteProfileId).toBe('private-profile')
    expect(refresh).toHaveBeenCalledTimes(4)
    expect(c.write).not.toHaveBeenCalled()
  })
  it('accepts normalized editor keys but refuses an unrelated active file',async () => {
    const { plan,service,file,path } = setup()
    expect((await plan({ convertToWebp:true })).status).toBe('SUCCEEDED')
    vi.spyOn(service,'getActiveDocumentPath').mockReturnValue(file + '.md')
    expect((await plan({ convertToWebp:true })).reason).toBe('RESOURCE_CHANGED')
    expect(existsSync(path)).toBe(false)
  })
  it('denies legacy permissions, the other target, direct automation and implicit reactivation on clear',async () => {
    expect((await setup(['resources']).plan({ convertToWebp:true })).code).toBe('PERMISSION_DENIED')
    const { plan,service } = setup()
    expect((await plan({ convertToWebp:true },'folder')).code).toBe('PERMISSION_DENIED')
    expect((await plan({ autoUpload:false })).reason).toBe('PERMISSION_DENIED')
    await service.setDocumentScope({ autoUpload:false })
    expect((await plan({},'document','clear')).reason).toBe('PERMISSION_DENIED')
    expect(await service.getDocumentOverride()).toEqual({ autoUpload:false })
  })
  it('detects implicit transfer changes for siblings when a nearer folder shadows an ancestor',async () => {
    const { store,root,plan,service } = setup(['imageFolder'])
    await store.setFolder(root,{ autoUpload:false })
    await service.setDocumentScope({ autoUpload:false })
    expect((await plan({ convertToWebp:true },'folder')).reason).toBe('PERMISSION_DENIED')
  })
  it('rejects credentials, implicit normalization, devices, unknown fields, empty or unusable settings',async () => {
    const { plan,path } = setup(['imageDocument','imageAutomation'])
    for (const patch of [{},{ token:'test' },{ autoUpload:'true' },{ defaultRemoteProfileId:1 },{ compressionMode:'bad' },
      ...['C:/test','../../outside','foo//bar','AUX.png','a:stream','link/..','bad.','x'.repeat(513)].map(documentResourceDirectory => ({ documentResourceDirectory }))]) {
      expect((await plan(patch)).reason).toBe('INVALID_REQUEST')
    }
    expect(existsSync(path)).toBe(false)
  })
  it.each(['ime','reclaim','raced','global','uncertain','expired','changed'])('guards publication and reports actual effects: %s',async event => {
    const { plan,c,apply,path,service,refresh,global } = setup()
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const { planId } = (await plan({ convertToWebp:true })).outputs[0]
    if (event === 'expired') { c.expire(); expect((await apply(planId)).code).toBe('STALE_PLAN'); return }
    if (event === 'changed') { c.sessions.reclaim(); expect((await apply(planId)).code).toBe('STALE_PLAN'); return }
    if (event === 'raced') await service.setDocumentScope({ compressionMode:'smart' })
    if (event === 'global') global.autoUpload = false
    if (event === 'ime') c.port.inputClear = async () => { throw Error('unknown') }
    if (event === 'reclaim') c.port.inputClear = async () => { c.sessions.reclaim(); return true }
    if (event === 'uncertain') refresh.mockImplementation(() => { throw Error('reload failed') })
    const result = await apply(planId)
    expect(existsSync(path + '.tmp')).toBe(false)
    if (event === 'uncertain') {
      expect(result).toMatchObject({ status:'UNCERTAIN',reason:'OUTCOME_UNKNOWN' })
      expect(JSON.parse(readFileSync(path,'utf8')).entries[0].overrides.convertToWebp).toBe(true)
    } else {
      expect(result.status).toBe('FAILED')
      if (event === 'ime') expect(result.reason).toBe('IME_ACTIVE')
      if (event === 'raced') expect(await service.getDocumentOverride()).toEqual({ compressionMode:'smart' })
      else expect(existsSync(path)).toBe(false)
    }
  })
})
