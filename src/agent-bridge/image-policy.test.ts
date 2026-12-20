import { describe,it,expect,vi,afterEach } from 'vitest'
import { mkdtempSync,realpathSync,existsSync,readFileSync,rmSync,mkdirSync,writeFileSync,renameSync,readdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { commitSettings } from '../infrastructure/settings-transaction'
import { globalPolicy,type ImagePreferences } from '../image-management/global-image-policy'
import { IMAGE_LIBRARY_MARKER } from '../image-management/image-library-inspection'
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
function setup(permissions:Permission[] = ['imageDocument'],nested=false,marked=true) {
  const root = mkdtempSync(join(realpathSync(tmpdir()),'ink-policy-'))
  dirs.push(root)
  const file = join(root,'notes','private.md'), dataRoot = join(root,'image')
  const global = resolveImageSettings({ autoUpload:true, remoteProfiles:[{ ...EMPTY_IMAGE_REMOTE_PROFILE,enabled:true,
    owner:'sample',repository:'sample',remoteDirectory:'images',remoteProfileId:'private-profile',credentialReferenceId:'private-credential' }] })
  const store = new ImageScopeStore({ dataRoot }), refresh = vi.fn()
  const service = new ImageDocumentScopeService({ store,getGlobalSettings:() => global,getActiveDocumentPath:() => file })
  const config = join(root,'data','ranzhi.inkchapter.json'), gallery = join(root,'private-gallery'), cache = join(nested ? gallery : root,'private-cache')
  const payload = (image:typeof global) => JSON.stringify({ version:1,settings:{ other:'unchanged',image } })
  const prefs:ImagePreferences = { get:() => global,configurationRevision:0,commitImage(next,check) {
    commitSettings(root,payload(global),payload(next),check)
    Object.assign(global,next); this.configurationRevision++
  } }
  if (permissions.includes('imageGlobal')) {
    mkdirSync(join(root,'data')); mkdirSync(gallery); mkdirSync(cache)
    writeFileSync(config,payload(global))
    if (marked) writeFileSync(join(gallery,IMAGE_LIBRARY_MARKER),JSON.stringify({ schemaVersion:1,createdBy:'inkchapter' }))
  }
  const editor = policyEditor(service,refresh,globalPolicy(prefs,() => join(root,'data')))
  const services = assetServices({ installed:() => false,policy:() => editor,library:() => undefined,convert:() => undefined })
  const c = client('operate',{ services },false,false,permissions,scopePathKey(file),undefined,undefined,
    { libraryRoot:gallery,cacheRoot:cache })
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
  return { c,file,root,global,refresh,config,gallery,cache,store,service,plan,apply,request,path:store.getFilePath() }
}

describe('reviewed library initialization',() => {
  const rights:Permission[] = ['imageGlobal','imageLocations','imageAutomation','imageInitialize']
  const init = { libraryRoot:'authorized',child:'',allowNonEmpty:false }
  it.each(['empty','child','nonempty','marked','partial','conflict','raced','ime'])('verifies each effect separately: %s',async event => {
    const adopt = event === 'nonempty'
    const { plan,apply,gallery,c,config } = setup(adopt ? [...rights,'imageAdopt'] : rights,false,event === 'marked')
    const child = event === 'child' || event === 'partial' ? 'new' : ''
    const root = join(gallery,child), marker = join(root,IMAGE_LIBRARY_MARKER)
    if (adopt) writeFileSync(join(root,'keep.txt'),'unchanged')
    const before = readFileSync(config)
    const planned = await plan({ ...init,child,allowNonEmpty:adopt },'global','initialize')
    expect(planned.status).toBe('SUCCEEDED')
    expect(planned.outputs[0].details.initialization).toMatchObject({ existingMarker:event === 'marked',createDirectory:!!child,adopt })
    expect(existsSync(marker)).toBe(event === 'marked')
    if (child) expect(existsSync(root)).toBe(false)
    expect(await c.sessions.handoff(c.id)).toBe(true)
    if (event === 'conflict') writeFileSync(config,'{"external":true}')
    if (event === 'raced') writeFileSync(marker,'unrelated')
    if (event === 'ime') c.port.inputClear = async () => false
    if (event === 'partial') c.port.inputClear = async () => !existsSync(root)
    const receipt = await apply(planned.outputs[0].planId,'global')
    const outcomes = receipt.outputs.map((v:{ result:string }) => v.result)
    if (event === 'raced' || event === 'ime') {
      expect(receipt.status).toBe('FAILED')
      if (event === 'raced') expect(readFileSync(marker,'utf8')).toBe('unrelated')
      else expect(existsSync(marker)).toBe(false)
      expect(readFileSync(config)).toEqual(before)
      return
    }
    if (event === 'partial' || event === 'conflict') {
      expect(receipt.status).toBe('PARTIAL')
      expect(outcomes).toEqual([event === 'partial' ? 'LIBRARY_DIRECTORY_VERIFIED' : 'LIBRARY_MARKER_VERIFIED'])
      if (event === 'partial') { expect(readdirSync(root)).toEqual([]); expect(readFileSync(config)).toEqual(before) }
      else expect(JSON.parse(readFileSync(config,'utf8'))).toEqual({ external:true })
      return
    }
    expect(receipt.status).toBe('SUCCEEDED')
    expect(outcomes).toEqual([...(child ? ['LIBRARY_DIRECTORY_VERIFIED'] : []),
      ...(event !== 'marked' ? ['LIBRARY_MARKER_VERIFIED'] : []),'IMAGE_SCOPE_VERIFIED'])
    expect(JSON.parse(readFileSync(marker,'utf8')).createdBy).toBe('inkchapter')
    expect(JSON.parse(readFileSync(config,'utf8')).settings.image).toMatchObject({ initialized:true,enabled:true,globalLibrary:{ mode:'archive',root } })
    if (adopt) expect(readFileSync(join(root,'keep.txt'),'utf8')).toBe('unchanged')
  })
  it('requires explicit adoption, blocks unsafe child names, and does not upgrade a location grant',async () => {
    const { gallery,plan } = setup(rights,false,false)
    writeFileSync(join(gallery,'existing'),'keep')
    expect((await plan(init,'global','initialize')).reason).toBe('PERMISSION_DENIED')
    expect((await plan({ ...init,allowNonEmpty:true },'global','initialize')).code).toBe('PERMISSION_DENIED')
    const other = setup(['imageGlobal','imageLocations','imageAutomation'])
    expect((await other.plan(init,'global','initialize')).code).toBe('PERMISSION_DENIED')
    for (const child of ['..','../outside','AUX','foo/bar','.hidden','file:stream'])
      expect((await plan({ ...init,child },'global','initialize')).reason).toBe('INVALID_REQUEST')
    expect(readdirSync(gallery)).toEqual(['existing'])
  })
})

describe('global image policy and authorized library switches',() => {
  const choose = { libraryRoot:'authorized',libraryMode:'archive' }
  const rights:Permission[] = ['imageGlobal','imageLocations','imageAutomation']
  it('publishes via the host settings transaction without copying files, disclosing paths or deleting unrelated settings',async () => {
    const { c,plan,apply,gallery,config,cache } = setup(rights)
    const patch = { compressionMode:'lossless',enabled:true,placement:'preserve',uploadService:'github',defaultRemoteProfileId:0,
      cacheMode:'manual',cacheMaxSizeMB:1024,cacheRoot:'authorized',maxConcurrentDownloads:6,maxTransientRetries:0 }
    const review = await plan(patch,'global')
    expect(review.outputs[0].details.after).toMatchObject({ ...patch,cacheRoot:true })
    expect(await c.sessions.handoff(c.id)).toBe(true)
    expect((await apply(review.outputs[0].planId,'global')).status).toBe('SUCCEEDED')
    const changed = await plan(choose,'global','switch')
    expect((await apply(changed.outputs[0].planId,'global')).outputs[0].result).toBe('IMAGE_SCOPE_VERIFIED')
    expect(readdirSync(gallery)).toEqual([IMAGE_LIBRARY_MARKER])
    const saved = JSON.parse(readFileSync(config,'utf8')).settings
    expect(saved.other).toBe('unchanged')
    expect(saved.image).toMatchObject({ enabled:true,initialized:false,cache:{ mode:'manual',root:cache,maxSizeMB:1024 },
      globalLibrary:{ mode:'archive',root:gallery },limits:{ maxConcurrentDownloads:6,maxTransientRetries:0 },defaultRemoteProfileId:'private-profile' })
    expect(saved.image.remoteProfiles[0].credentialReferenceId).toBe('private-credential')
    expect(c.write).not.toHaveBeenCalled()
  })
  it('prevents privilege expansion and ignores no unknown or clamped setting',async () => {
    const ordinary = setup(['imageGlobal'])
    expect((await ordinary.plan(choose,'global','switch')).code).toBe('PERMISSION_DENIED')
    expect((await ordinary.plan({ enabled:true },'global')).reason).toBe('PERMISSION_DENIED')
    const { plan } = setup(rights,true)
    for (const patch of [{ initialized:true },{ remoteProfiles:[] },{ cacheRoot:'absolute' },{ maxTransientRetries:-1 },
      { cacheMaxSizeMB:63 },{ autoUpload:'false' },{ databaseRoot:'C:/raw' },{ ...choose,cacheRoot:'authorized' }])
      expect((await plan(patch,'global')).reason).toBe('INVALID_REQUEST')
    expect((await plan({ projectRoot:'authorized' },'global')).reason).toBe('PERMISSION_DENIED')
  })
  it.each(['folder','marker','disk','ime'])('refuses changed library or authority before configuration publication: %s',async event => {
    const { c,plan,apply,gallery,config,root } = setup(rights)
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const review = await plan(choose,'global','switch')
    if (event === 'folder') {
      renameSync(gallery,join(root,'previous')); mkdirSync(gallery)
      writeFileSync(join(gallery,IMAGE_LIBRARY_MARKER),JSON.stringify({ schemaVersion:1,createdBy:'inkchapter' }))
    }
    if (event === 'marker') writeFileSync(join(gallery,IMAGE_LIBRARY_MARKER),'{}')
    if (event === 'disk') writeFileSync(config,'{"external":true}')
    if (event === 'ime') c.port.inputClear = async () => false
    const before = readFileSync(config)
    expect((await apply(review.outputs[0].planId,'global')).status).toBe('FAILED')
    expect(readFileSync(config)).toEqual(before)
  })
})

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
