import { describe,expect,it,vi } from 'vitest'
import { createHash } from 'crypto'
import { existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,writeFileSync } from 'fs'
import { dirname,join } from 'path'
import { tmpdir } from 'os'
import { ImageDocumentScopeService } from '../image-management/image-document-scope-service'
import { ImageScopeStore } from '../image-management/image-scope-store'
import { policyEditor } from '../image-management/image-policy-edit'
import { EMPTY_IMAGE_REMOTE_PROFILE,resolveImageSettings } from '../image-management/image-settings'
import { repositoryAccess } from '../image-management/repository-access'
import type { ImageCredentialStore } from '../image-management/image-credential-store'
import { contentsBody,type githubContentsRequest } from '../image-management/github-connection-test'
import { taskNeedsInputCheck,type Permission } from './protocol'
import { client } from './session-fixture'
import { imagePlacementCandidate } from '../image-management/image-placement-candidate'
import { assetServices } from './assets'
import { opaque } from './document'

function setup(permission:Permission='repositoryRead',destination:'private'|'public'='private',dir?:string,mixed=false) {
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  const md = Buffer.from('文档内容'.repeat(4000))
  const profile = { ...EMPTY_IMAGE_REMOTE_PROFILE,owner:'example',repository:'notes',remoteDirectory:'shared',enabled:true,
    credentialReferenceId:'hidden-reference',remoteProfileId:'hidden-profile' }
  const sharing = permission === 'repositoryShare'
  const creating = permission === 'repositoryCreate', updating = permission === 'repositoryUpdate'
  const localize = permission === 'imageLocalize', download = localize || permission === 'imageDownload'
  const upload = permission === 'imageUpload', writing = creating || updating || upload
  const state = { sequence:'',added:[] as string[],existing:'',disabled:false,blockIndex:false,mismatch:false,changedBlob:false,executable:false,published:'',created:'',destPrivate:destination === 'private',destCommit:'7'.repeat(40),lost:false,commit:'1'.repeat(40),private:true,configured:true,cancel:false,corrupt:false }
  const root = '2'.repeat(40), folder = '3'.repeat(40), blob = '4'.repeat(40)
  const currentTree = ()=>state.added.length ? (state.added.length===1 ? 'a' : 'b').repeat(40) : root
  const currentFolder = ()=>state.added.length ? (state.added.length===1 ? 'c' : 'd').repeat(40) : folder
  const credentials = { backend:'windows-dpapi',status:async () => ({ configured:state.configured }),
    read:async () => ({ ok:true,secret:'hidden-secret' }) } as unknown as ImageCredentialStore
  const request = vi.fn<typeof githubContentsRequest>(async input => {
    const other = input.path.startsWith('/repos/example/other')
    if (other && !sharing || !other && !input.path.startsWith('/repos/example/notes')) throw Error('invalid')
    if (state.cancel) profile.remoteDirectory = 'different'
    const suffix = input.path.slice('/repos/example/notes'.length)
    const ok = (json:unknown) => ({ status:200,json })
    if (!suffix) return ok({ full_name:other ? 'example/other' : 'example/notes',id:other ? 73 : 72,archived:false,
      permissions:{ push:other || writing },private:other ? state.destPrivate : state.private,
      visibility:(other ? state.destPrivate : state.private) ? 'private' : 'public',default_branch:'topic' })
    if (input.create || input.update) {
      if (!writing && (!other || !suffix.startsWith('/contents/shared/share-'))) throw Error('outside')
      state.published = (input.create ?? input.update)!.content
      state.created = suffix.slice('/contents/shared/'.length)
      if (state.blockIndex && dir) writeFileSync(join(dir,'image','image-assets.json.tmp'),'busy')
      if (state.lost) throw Error('lost response')
      if (state.sequence) {
        const parent = state.commit, updated = (state.added.length ? '8' : '9').repeat(40)
        state.added.push(state.created)
        state.commit = state.sequence === 'external' ? 'd'.repeat(40) : updated
        return { status:201,json:{ content:{sha:blob},commit:{sha:updated,tree:{sha:currentTree()},
          parents:[{ sha:state.sequence === 'parent' ? 'e'.repeat(40) : parent }] } } }
      }
      return { status:input.update ? 200 : 201,json:{ content:{ sha:blob },commit:{ sha:'9'.repeat(40),tree:{ sha:'5'.repeat(40) } } } }
    }
    if (suffix === '/git/trees/'+'5'.repeat(40)) return ok({ sha:'5'.repeat(40),truncated:false,
      tree:[{ path:'shared',type:'tree',mode:'040000',sha:'6'.repeat(40) }] })
    if (suffix === '/git/trees/'+'6'.repeat(40)) return ok({ sha:'6'.repeat(40),truncated:false,
      tree:[{ path:state.created,type:'blob',mode:'100644',sha:blob,size:Buffer.from(state.published,'base64').length }] })
    if (state.created && suffix === '/contents/shared/'+state.created+'?ref='+'9'.repeat(40)) return ok({ path:'shared/'+state.created,
      type:'file',encoding:'base64',sha:blob,content:state.mismatch ? Buffer.alloc(Buffer.from(state.published,'base64').length).toString('base64') : state.published,size:Buffer.from(state.published,'base64').length })
    if (suffix === '/branches/topic') return ok({ name:'topic',commit:{ sha:other ? state.destCommit : state.commit,commit:{ tree:{ sha:currentTree() } } } })
    if (suffix === '/git/trees/'+currentTree()) return ok({ sha:currentTree(),truncated:false,tree:[{ path:'shared',type:'tree',mode:'040000',sha:currentFolder() }] })
    if (suffix === '/git/trees/'+currentFolder()) return ok({ sha:currentFolder(),truncated:false,tree:[
      ...state.added.map(path=>({ path,mode:'100644',sha:blob,size:image.length,type:'blob' })),
      ...(state.existing ? [{ path:state.existing,mode:'100644',sha:blob,size:image.length,type:'blob' }] : []),
      { path:'alias.md',mode:'120000',sha:blob,size:4,type:'blob' },
      ...Array.from({ length:66 },(_,i) => ({ path:i === 0 ? 'sample.png' : i+'.md',mode:state.executable ? '100755' : '100644',type:'blob',sha:state.changedBlob ? 'a'.repeat(40) : blob,size:i===0 ? image.length : md.length })) ] })
    const name = suffix.split('?')[0].slice('/contents/'.length), bytes = name.endsWith('png') ? image : md
    if (suffix === '/contents/'+name+'?ref='+state.commit) return ok({ path:name,type:'file',sha:blob,encoding:'base64',
      content:state.corrupt ? Buffer.alloc(bytes.length).toString('base64') : bytes.toString('base64'),size:bytes.length,download_url:'hidden-signed' })
    throw Error('unexpected')
  })
  const packages = permission.startsWith('package')
  const offline = permission.startsWith('offline')
  const settings = () => resolveImageSettings({ enabled:true,initialized:true,...(offline && dir && { offline:{ root:join(dir,'pins') } }),uploadService:state.disabled ? 'none' : 'github',remoteProfiles:[profile,
    { ...profile,repository:'other',remoteProfileId:'hidden-other' }] })
  const key = dir ? join(dir,'draft.md') : 'fixture/a.md'
  const policy = dir ? policyEditor(new ImageDocumentScopeService({ getActiveDocumentPath:()=>key,getGlobalSettings:settings,
    store:new ImageScopeStore({ dataRoot:join(dir,'image') }) }),()=>{}) : undefined
  const access = repositoryAccess(() => dir ?? 'private-path',settings,() => credentials,request)
  const services = assetServices({ placement:()=>imagePlacementCandidate,installed:()=>false,convert:()=>undefined,library:()=>undefined,repositories:()=>access,policy:()=>policy })
  const web = permission === 'webDownload' || permission === 'webLocalize'
  const grants:Permission[] = offline ? [...(permission==='offlineRefresh' ? ['offlineRefresh','offlinePin'] as const : [permission]),...(mixed ? ['repositoryRead'] as const : [])] : mixed && upload ? ['imageUpload','imageDownload','repositoryRead','sourceImages'] : mixed ? ['webDownload','imageDownload','repositoryRead'] : web ? (permission === 'webLocalize' ? ['webDownload','webLocalize'] : ['webDownload']) : download ? localize ? ['imageDownload','imageLocalize','repositoryRead'] : [permission,'repositoryRead'] : upload ? [permission,'sourceImages'] : [permission]
  const c = client(packages || offline || sharing || writing || web || download ? 'operate' : 'read',{ services },false,false,grants,key,undefined,undefined,
    dir ? { ...(packages && { packageSource:permission==='packageReceive' ? join(dirname(dir),'out','bundle') : dir,packageTarget:join(dirname(dir),permission==='packageReceive' ? 'received' : 'out') }),sourceRoot:join(dir,'input'),downloadRoot:join(dir,'downloads'),...(offline && { offlineRoot:join(dir,'pins') }),...(web && { webOrigins:'https://img.example.org' }) } : {},web && !mixed ? [] : [
    { ...access.choices()[0],cli:false,...(upload && { upload:destination }),...(creating && { create:destination }),...(updating && { update:destination }) },...(sharing ? [{ ...access.choices()[1],cli:false,share:destination }] : []) ])
  const run = async (tool:string,params:Record<string,unknown>={}) => {
    const args = { ...c.ref,clientId:opaque(),...params }
    const first = c.call(tool,args)
    if (first.error) return first.error
    const { taskId } = first.data
    const status = () => c.call('get_task_status',{ taskId }).data
    // ResourceTasks publishes progress and completion via Sessions.update. Polling
    // every 5 ms repeats synchronous scope checks while index I/O is still pending.
    // Read first for synchronous completion, then subscribe in the same turn.
    let receipt = status()
    while (['RUNNING','CANCELLING','PREPARING'].includes(receipt.status)) {
      await c.nextUpdate()
      receipt = status()
    }
    expect(['RUNNING','CANCELLING','PREPARING']).not.toContain(receipt.status)
    expect(receipt.taskId).toBe(taskId)
    expect(c.call('get_task_status',{taskId}).data).toEqual(receipt)
    expect(JSON.stringify(receipt)).not.toMatch(/hidden-|private-path/)
    expect(c.call(tool,args).data.taskId).toBe(taskId)
    return receipt
  }
  return { c,run,profile,request,state,image,md,access }
}

describe('paged document downloads',()=>{
  it.each(['web','mixed','duplicate','partial','blocked','unlisted','empty','next','outside','expire','replan','tamper','ime','changed','revoke','repo'])('authorizes each source and preserves verified results: %s',async event=>{
    const base = realpathSync(tmpdir()), dir = mkdtempSync(join(base,'ink-page-')), folder = join(dir,'downloads')
    const draft = join(dir,'draft.md'), index = join(dir,'image','image-assets.json')
    try {
      mkdirSync(folder); mkdirSync(join(dir,'image'))
      const mixed = event === 'mixed', github = event === 'repo' || event === 'unlisted'
      const { c,run,request,image,access } = setup(github ? 'imageDownload' : 'webDownload','private',dir,mixed)
      const raw = 'https://raw.githubusercontent.com/example/notes/topic/shared/sample.png'
      const web = 'https://img.example.org/', foreign = 'https://other.example.org/b.png'
      const fetch = vi.spyOn(access,'fetchAuthorizedImage').mockResolvedValue(image)
      const urls = event === 'empty' ? [] : event === 'blocked' ? [foreign] : github ? [raw] : mixed ? [raw,web+'b'] :
        event === 'partial' ? [foreign,web+'a'] : event === 'next' ? Array.from({length:6},(_,i)=>web+i) : [web+'a',web+'a',web+'b']
      const body = '![local](local.png)\n\n'+urls.map(url=>'![img]('+url+')').join('\n\n')+'\n'
      writeFileSync(draft,body); c.live.markdown = body; c.ref.version = c.call('get_active_document').data.version
      if (mixed || event === 'repo') await run('list_repository',{ slot:0 })
      const plan = (offset=0)=>run('plan_batch_image_download',{ offset,target:'authorized' })
      if (event === 'outside') { expect((await plan(99)).reason).toBe('INVALID_REQUEST'); return }
      const preview = await plan(), output = preview.outputs[0]
      expect(preview.status).toBe('SUCCEEDED'); expect(JSON.stringify(preview)).not.toMatch(/example\.org|githubusercontent/)
      expect(output.details.total).toBe(new Set(urls).size); expect(readdirSync(folder)).toEqual([])
      if (['empty','blocked','unlisted'].includes(event)) {
        expect(output.planId).toBeUndefined(); expect(output.details.ready).toBe(0); expect(fetch).not.toHaveBeenCalled(); return
      }
      if (event === 'next') {
        expect(output.details).toMatchObject({ next:4,ready:4 }); expect(fetch).toHaveBeenCalledTimes(4)
        const args = { ...c.ref,clientId:opaque(),offset:4,target:'authorized' }
        const start = c.call('plan_batch_image_download',args)
        expect(start.data.taskId).toBeTruthy()
        expect(c.call('plan_batch_image_download',{ ...args,offset:0 }).error.code).toBe('INVALID_REQUEST')
        await vi.waitFor(()=>expect(c.call('get_task_status',{ taskId:start.data.taskId }).data.status).toBe('SUCCEEDED'),{ interval:5 })
        expect(c.call('get_task_status',{ taskId:start.data.taskId }).data.outputs[0].details).toMatchObject({ offset:4,next:null,ready:2 }); return
      }
      expect(output.details.ready).toBe(event==='partial' || github ? 1 : 2)
      if (event === 'replan') await plan()
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const args = { planId:output.planId,candidateHash:output.sha256,ownerEpoch:c.call('get_edit_state').data.ownerEpoch }
      if (event === 'tamper') args.candidateHash = '7'.repeat(64)
      if (event === 'expire') c.expire()
      if (event === 'ime') c.port.inputClear = async()=>!existsSync(index)
      if (event === 'revoke') fetch.mockImplementation(async()=>{ c.sessions.reclaim(); return image })
      if (event === 'changed') fetch.mockResolvedValueOnce(Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64'))
      const result = await run('execute_batch_image_download',args)
      expect(readFileSync(draft,'utf8')).toBe(body); expect(c.write).not.toHaveBeenCalled()
      expect(request.mock.calls.every(([v])=>!v.create && !v.update)).toBe(true)
      if (['replan','expire','tamper','revoke'].includes(event)) {
        expect(result.code ?? result.reason).toMatch(/STALE_PLAN|EDIT_OWNERSHIP_REQUIRED|CANCELLED/)
        expect(readdirSync(folder)).toEqual([]); return
      }
      expect(readdirSync(folder)).toHaveLength(1)
      if (event === 'ime') { expect(result).toMatchObject({ status:'PARTIAL',reason:'IME_ACTIVE' }); return }
      const partial = ['partial','changed'].includes(event)
      expect(result.status).toBe(partial ? 'PARTIAL' : 'SUCCEEDED')
      expect(result.outputs.at(-1).details).toMatchObject({ failed:partial ? 1 : 0,completed:partial || github ? 1 : 2 })
      if (!partial && !github) expect(result.outputs.some((o: { result:string })=>o.result==='IMAGE_FILE_REUSED')).toBe(true)
      if (github || mixed) expect(readFileSync(index,'utf8')).toContain('github')
      expect(readFileSync(index,'utf8')).not.toContain('example.org')
    } finally { if (dirname(dir)===base && realpathSync(dir)===dir) rmSync(dir,{ recursive:true }) }
  })
})

describe('web image selection independent of repository access',()=>{
  it.each(['only','local','same','foreign','wrongScheme','github','query','changed','ime','reclaim','badBytes','scope','denied','duplicate'])('binds the origin, exact content and document before publication: %s',async event=>{
    const base = realpathSync(tmpdir()), dir = mkdtempSync(join(base,'ink-web-images-')), folder = join(dir,'downloads')
    const draft = join(dir,'draft.md'), index = join(dir,'image','image-assets.json')
    try {
      mkdirSync(folder); mkdirSync(join(dir,'image'))
      const only = event === 'only'
      const { c,run,request,image,access } = setup(event === 'denied' ? 'imageDownload' : only ? 'webDownload' : 'webLocalize','private',dir)
      const fetch = vi.spyOn(access,'fetchAuthorizedImage').mockResolvedValue(event === 'badBytes' ? Buffer.from('not an image') : image)
      const url = 'https://img.example.org/test.png'
      const selected = event === 'foreign' ? 'https://other.example.org/test.png' : event === 'wrongScheme' ? url.replace('https','http') :
        event === 'github' ? 'https://raw.githubusercontent.com/example/docs/main/test.png' : event === 'query' ? url+'?signature=hidden' :
        event === 'duplicate' ? url+'s' : url
      const body = '![first]('+url+')\n\n![keep][a] ![rewrite][a]\n\n[a]: '+selected+' "title"\n'
      writeFileSync(draft,body); c.live.markdown = body; c.ref.version = c.call('get_active_document').data.version
      const items = c.call('inspect_resources',c.ref).data.items
      const targets = [items[0],items[2]].map(row=>({ resourceId:row.resourceId }))
      if (event !== 'denied') expect((await run('list_repository',{ slot:0 })).code).toBe('PERMISSION_DENIED')
      if (only) expect((await run('plan_web_image_localization',{ targets })).code).toBe('PERMISSION_DENIED')
      const tool = only ? 'web_image_download' : 'web_image_localization'
      const plan = await run('plan_'+tool,{ targets,...(only && { target:'authorized' }) })
      if (['foreign','wrongScheme','github','query','denied','badBytes'].includes(event)) {
        expect(plan.code ?? plan.reason).toMatch(/ACCESS_UNVERIFIED|PERMISSION_DENIED|TARGET_UNSAFE/)
        if (event !== 'badBytes') expect(fetch).not.toHaveBeenCalled()
        expect(readdirSync(folder)).toEqual([]); expect(c.write).not.toHaveBeenCalled(); return
      }
      expect(plan.status).toBe('SUCCEEDED'); expect(JSON.stringify(plan)).not.toContain('example.org')
      expect(fetch).toHaveBeenCalledTimes(event === 'duplicate' ? 2 : 1)
      const output = plan.outputs[0], file = join(folder,plan.items[0].name)
      expect(output.details).toMatchObject({ files:1,references:2 })
      expect(readdirSync(folder)).toEqual([]); expect(request).not.toHaveBeenCalled()
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const args = { planId:output.planId,candidateHash:output.sha256,ownerEpoch:c.call('get_edit_state').data.ownerEpoch }
      if (event === 'scope') expect((await run('execute_web_image_download',args)).code).toBe('STALE_PLAN')
      if (event === 'changed') fetch.mockResolvedValue(Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64'))
      if (event === 'ime') c.port.inputClear = async()=>!existsSync(index)
      if (event === 'reclaim') fetch.mockImplementation(async()=>{ c.sessions.reclaim(); return image })
      const result = await run('execute_'+tool,args)
      expect(readFileSync(draft,'utf8')).toBe(body); expect(request).not.toHaveBeenCalled()
      if (['changed','reclaim'].includes(event)) {
        expect(result.reason ?? result.code).toMatch(/RESOURCE_CHANGED|EDIT_OWNERSHIP_REQUIRED|CANCELLED/)
        expect(readdirSync(folder)).toEqual([]); expect(c.write).not.toHaveBeenCalled(); return
      }
      expect(result.outputs.slice(0,2).map((o:{ result:string })=>o.result)).toEqual(['IMAGE_FILE_VERIFIED','IMAGE_INDEX_VERIFIED'])
      expect(readFileSync(index,'utf8')).not.toMatch(/example\.org|github/)
      expect(readFileSync(file).toString('base64')).toBe(image.toString('base64'))
      if (event === 'ime') { expect(result).toMatchObject({ status:'PARTIAL',reason:'IME_ACTIVE' }); expect(c.write).not.toHaveBeenCalled(); return }
      expect(result.status).toBe('SUCCEEDED')
      if (only) { expect(c.write).not.toHaveBeenCalled(); return }
      const dest = 'downloads/'+plan.items[0].name
      expect(c.live.markdown).toBe(body.replace(url,dest).replace('![rewrite][a]','![rewrite]('+dest+' "title")'))
      expect(result.outputs[2].result).toBe('BUFFER_VERIFIED')
    } finally { if (dirname(dir) === base && realpathSync(dir) === dir) rmSync(dir,{ recursive:true }) }
  })
})

describe('document GitHub image selection',()=>{
  it.each(['only','one','both','foreign','unlisted','query','wrongRef','changed','relist','ime','tamper','readback','malformed','scope'])('matches listed blobs without fetching document URLs: %s',async event=>{
    const base = realpathSync(tmpdir()), dir = mkdtempSync(join(base,'ink-doc-images-')), folder = join(dir,'downloads')
    const draft = join(dir,'draft.md'), index = join(dir,'image','image-assets.json')
    try {
      mkdirSync(folder); mkdirSync(join(dir,'image'))
      const { c,run,state,request,image } = setup(event === 'only' ? 'imageDownload' : 'imageLocalize','private',dir)
      const raw = 'https://raw.githubusercontent.com/example/notes/topic/shared/sample.png'
      const pin = 'https://github.com/example/notes/blob/'+state.commit+'/shared/sample.png'
      const url = event === 'foreign' ? raw.replace('/notes/','/elsewhere/') : event === 'query' ? raw+'?token=sensitive' :
        event === 'wrongRef' ? raw.replace('/topic/','/unknown/') : event === 'malformed' ? raw.replace('/shared/','/shared/%2e%2e/shared/') : pin
      const body = '![first]('+raw+')\n\n![keep][a] ![rewrite][a]\n\n[a]: '+url+' "title"\n'
      writeFileSync(draft,body); c.live.markdown = body
      c.ref.version = c.call('get_active_document').data.version
      const items = c.call('inspect_resources',c.ref).data.items
      const targets = (event === 'both' ? [items[0],items[2]] : [items[2]]).map(row=>({ resourceId:row.resourceId }))
      const download = event === 'only', tool = download ? 'document_image_download' : 'image_localization'
      const params = { targets,...(download && { target:'authorized' }) }
      if (event !== 'unlisted') await run('list_repository',{ slot:0 })
      if (download) expect((await run('plan_image_localization',{ targets })).code).toBe('PERMISSION_DENIED')
      const before = request.mock.calls.length
      const plan = await run('plan_'+tool,params)
      if (['foreign','unlisted','query','wrongRef','malformed'].includes(event)) {
        expect(plan.code ?? plan.reason).toMatch(/ACCESS_UNVERIFIED|TARGET_UNSAFE/)
        expect(request.mock.calls).toHaveLength(before); expect(readdirSync(folder)).toEqual([]); return
      }
      expect(plan.status).toBe('SUCCEEDED')
      const output = plan.outputs[0], file = join(folder,plan.items[0].name)
      expect(output.details).toMatchObject({ files:1,references:targets.length })
      expect(request.mock.calls.slice(before).filter(([v])=>v.path.includes('/contents/'))).toHaveLength(1)
      expect(readdirSync(folder)).toEqual([]); expect(c.write).not.toHaveBeenCalled()
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const args = { planId:output.planId,candidateHash:output.sha256,ownerEpoch:c.call('get_edit_state').data.ownerEpoch }
      expect((await run('execute_image_download',args)).code).toBe('STALE_PLAN')
      if (event === 'scope') expect((await run('execute_document_image_download',args)).code).toBe('STALE_PLAN')
      if (event === 'changed') state.commit = 'f'.repeat(40)
      if (event === 'relist') await run('list_repository',{ slot:0 })
      if (event === 'readback') c.corrupt()
      if (event === 'ime' || event === 'tamper') c.port.inputClear = async()=>{
        if (!existsSync(index)) return true
        if (event === 'ime') return false
        writeFileSync(file,'external'); return true
      }
      const result = await run('execute_'+tool,args)
      expect(request.mock.calls.every(([v])=>!v.create && !v.update)).toBe(true)
      expect(readFileSync(draft,'utf8')).toBe(body)
      if (['changed','relist'].includes(event)) {
        expect(result.reason ?? result.code).toMatch(/STALE_PLAN|RESOURCE_CHANGED|ACCESS_UNVERIFIED/)
        expect(readdirSync(folder)).toEqual([]); expect(c.write).not.toHaveBeenCalled(); return
      }
      expect(result.outputs.slice(0,2).map((o:{ result:string })=>o.result)).toEqual(['IMAGE_FILE_VERIFIED','IMAGE_INDEX_VERIFIED'])
      if (event === 'ime' || event === 'tamper') {
        expect(result.status).toBe('PARTIAL'); expect(c.write).not.toHaveBeenCalled()
        if (event === 'ime') expect(result.reason).toBe('IME_ACTIVE')
        else expect(readFileSync(file,'utf8')).toBe('external')
        return
      }
      expect(readFileSync(file).toString('base64')).toBe(image.toString('base64'))
      if (event === 'readback') { expect(result.status).toBe('UNCERTAIN'); expect(c.write).toHaveBeenCalledTimes(1); return }
      expect(result.status).toBe('SUCCEEDED')
      if (download) { expect(c.write).not.toHaveBeenCalled(); expect(c.live.markdown).toBe(body); return }
      const dest = 'downloads/'+plan.items[0].name
      const next = body.replace('![rewrite][a]','![rewrite]('+dest+' "title")')
      expect(c.live.markdown).toBe(event === 'both' ? next.replace(raw,dest) : next)
      expect(createHash('sha256').update(c.live.markdown).digest('hex')).toBe(output.details.draftHash)
      expect(result.version).toBe(c.call('get_active_document').data.version)
      expect(result.outputs[2].result).toBe('BUFFER_VERIFIED'); expect(c.write).toHaveBeenCalledTimes(1)
    } finally { if (dirname(dir) === base && realpathSync(dir) === dir) rmSync(dir,{ recursive:true }) }
  })
})

describe('selected repository image downloads',()=>{
  it.each(['new','reuse','duplicate','later','other','lateLink','folder','branch','relist','ime','reclaim','cancel','imeDuringStaging','busy','corrupt','digest'])('checks both locations and never replaces an unapproved file: %s',async event=>{
    const base = realpathSync(tmpdir()), dir = mkdtempSync(join(base,'ink-download-')), folder = join(dir,'downloads')
    const index = join(dir,'image','image-assets.json')
    try {
      mkdirSync(folder); mkdirSync(join(dir,'image'))
      const { c,run,request,state,image } = setup('imageDownload','private',dir)
      if (event === 'duplicate') state.existing = 'second.png'
      const rows = (await run('list_repository',{ slot:0 })).items
      const targets = rows.filter((r:{kind:string})=>r.kind === 'image').map((r:{resourceId:string})=>({ resourceId:r.resourceId }))
      const params = { target:'authorized',targets }
      expect((await run('plan_image_download',{ target:'document',targets })).reason).toBe('PERMISSION_DENIED')
      expect((await run('plan_image_download',{ ...params,targets:[{ resourceId:rows.at(-1).resourceId }] })).code).toBe('TARGET_UNSAFE')
      let review = await run('plan_image_download',params)
      expect(review.outputs[0]).toMatchObject({ result:'IMAGE_DOWNLOAD_PLANNED',details:{ files:1,references:targets.length } })
      expect(JSON.stringify(review)).not.toMatch(/ink-download-|private-path|hidden-/)
      expect(readdirSync(folder)).toEqual([])
      const file = join(folder,review.items[0].name)
      if (event === 'reuse') { writeFileSync(file,new Uint8Array(image)); review = await run('plan_image_download',params); expect(review.items[0].state).toBe('reuse') }
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const { planId,sha256 } = review.outputs[0]
      const args = { planId,candidateHash:sha256,ownerEpoch:c.call('get_edit_state').data.ownerEpoch }
      if (event === 'later') writeFileSync(file,new Uint8Array(image))
      if (event === 'other') writeFileSync(file,'do not replace')
      if (event === 'lateLink') { writeFileSync(join(dir,'outside.png'),'private'); linkSync(join(dir,'outside.png'),file) }
      if (event === 'folder') { renameSync(folder,join(dir,'old')); mkdirSync(folder) }
      if (event === 'branch') state.commit = '5'.repeat(40)
      if (event === 'relist') await run('list_repository',{ slot:0 })
      if (event === 'ime') c.port.inputClear = async()=>false
      if (event === 'reclaim') c.sessions.reclaim()
      if (event === 'cancel') c.port.inputClear = async()=>{ c.sessions.reclaim(); return true }
      if (event === 'imeDuringStaging') c.port.inputClear = async()=>!readdirSync(folder).some(f=>f.endsWith('.tmp'))
      if (event === 'busy') { state.blockIndex = true; writeFileSync(index+'.tmp','other') }
      if (event === 'corrupt') state.corrupt = true
      if (event === 'digest') args.candidateHash = 'a'.repeat(64)
      const result = await run('execute_image_download',args)
      expect(request.mock.calls.every(([v])=>!v.create && !v.update)).toBe(true)
      if (['new','reuse','duplicate','busy'].includes(event)) {
        expect(readFileSync(file).toString('base64')).toBe(image.toString('base64'))
        expect(readdirSync(folder)).toEqual([review.items[0].name])
        expect(result.outputs[0].result).toBe(event === 'reuse' ? 'IMAGE_FILE_REUSED' : 'IMAGE_FILE_VERIFIED')
        if (event === 'busy') {
          expect(result.status).toBe('PARTIAL'); expect(existsSync(index)).toBe(false)
          expect(readFileSync(index+'.tmp','utf8')).toBe('other')
        } else {
          expect(result.status).toBe('SUCCEEDED')
          expect(result.outputs[1].result).toBe('IMAGE_INDEX_VERIFIED')
          const disk = JSON.parse(readFileSync(index,'utf8'))
          expect(disk.assets).toHaveLength(1)
          expect(disk.assets[0].locations).toHaveLength(1+targets.length)
          expect(disk.assets[0].locations[0].locator).toBe(file)
        }
        expect((await run('execute_image_download',args)).code).toBe('STALE_PLAN')
      } else {
        expect(result.reason ?? result.code).toMatch(/PERMISSION_DENIED|STALE_PLAN|RESOURCE_CHANGED|IME_ACTIVE|EDIT_OWNERSHIP_REQUIRED|ACCESS_UNVERIFIED|TARGET_UNSAFE/)
        expect(existsSync(index)).toBe(false)
        if (event === 'other') expect(readFileSync(file,'utf8')).toBe('do not replace')
        else if (event === 'lateLink') expect(readFileSync(file,'utf8')).toBe('private')
        else if (event !== 'later') expect(readdirSync(folder)).toEqual([])
      }
      expect(c.write).not.toHaveBeenCalled()
    } finally { if (dirname(dir) === base && realpathSync(dir) === dir) rmSync(dir,{ recursive:true }) }
  })
})

describe('portable image projects',()=>{
  it('requires native IME clearance before handoff requests but keeps status and cancellation usable',()=>{
    for (const suffix of ['export_image_package','receive_image_package','execute_offline_pin','execute_offline_copy','execute_dual_links',
      'execute_batch_image_download','execute_batch_image_upload','execute_web_image_download','execute_web_image_localization'])
      expect(taskNeedsInputCheck('inkchapter_'+suffix),suffix).toBe(true)
    for (const suffix of ['get_task_status','cancel_task','inspect_resources','get_edit_state','plan_image_package','plan_dual_links'])
      expect(taskNeedsInputCheck('inkchapter_'+suffix),suffix).toBe(false)
    expect(taskNeedsInputCheck('__proto__')).toBe(false)
  })
  it.each(['folder','zip','receive','plain','manifest','ambiguous','stale','dirty','ime','revoke','race','outside','name','tamper','timeout','remote','renamed','swapZip'])('verifies the exact package without external connections: %s',async event=>{
    const base = realpathSync(tmpdir()), temp = mkdtempSync(join(base,'ink-package-')), dir = join(temp,'project')
    const file = join(dir,'assets','images','pic.png'), draft = join(dir,'draft.md'), target = join(temp,'out','bundle')
    const received = join(temp,'received','copy')
    try {
      mkdirSync(join(dir,'assets','images'),{recursive:true}); mkdirSync(join(temp,'out')); mkdirSync(join(temp,'received'))
      const { c,run,request,image,access } = setup('packageExport','private',dir)
      const body = '# Draft\n\n![1](assets/images/pic.png)\n\n![2](assets/images/pic.png)\n\n![3](https://img.example.org/link.png)\n'
      writeFileSync(draft,event==='dirty' ? 'earlier' : body); writeFileSync(file,new Uint8Array(image))
      c.live.markdown=body; c.ref.version=c.call('get_active_document').data.version
      const zip = event==='zip' || event==='swapZip'
      if (event==='outside') writeFileSync(file,'not an image')
      if (event==='swapZip') {
        const actual = access.packages.exportSharePackage
        vi.spyOn(access.packages,'exportSharePackage').mockImplementation(async options=>{
          const result = await actual(options)
          if (result.zipPath) writeFileSync(result.zipPath,'other')
          return result
        })
      }
      const plan = await run('plan_image_package',{ name:event==='name' ? '../bundle' : 'bundle',method:zip ? 'zip' : 'folder' })
      expect(existsSync(target)).toBe(false); expect(request).not.toHaveBeenCalled()
      if (['dirty','outside','name'].includes(event)) { expect(plan.reason ?? plan.code).toBeTruthy(); return }
      expect(plan.status,JSON.stringify(plan)).toBe('SUCCEEDED')
      expect(plan.outputs[0].details).toMatchObject({ images:1,references:3,remote:1,zip })
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const args = { ownerEpoch:c.call('get_edit_state').data.ownerEpoch,planId:plan.outputs[0].planId,candidateHash:plan.outputs[0].sha256 }
      if (event==='ime') c.port.inputClear = async()=>false
      if (event==='revoke') c.port.inputClear = async()=>{c.sessions.reclaim();return true}
      if (event==='timeout') c.expire()
      if (event==='tamper') args.candidateHash='a'.repeat(64)
      if (event==='stale') writeFileSync(file,'other')
      if (event==='race') mkdirSync(target)
      const result = await run('export_image_package',args)
      expect(c.write).not.toHaveBeenCalled(); expect(request).not.toHaveBeenCalled(); expect(readFileSync(draft,'utf8')).toBe(body)
      if (event==='swapZip') { expect(result.status).toBe('UNCERTAIN'); return }
      if (['stale','race','ime','revoke','tamper','timeout'].includes(event)) {
        expect(result.reason ?? result.code).toBeTruthy(); expect(existsSync(target)).toBe(event==='race'); return
      }
      expect(result.status,JSON.stringify(result)).toBe('SUCCEEDED')
      const manifest = join(target,'inkchapter-images.json')
      expect(result.outputs[0].details.manifestSha256).toBe(createHash('sha256').update(new Uint8Array(readFileSync(manifest))).digest('hex'))
      if (zip) expect(result.outputs[0].details.zipSha256).toBe(createHash('sha256').update(new Uint8Array(readFileSync(join(target,'draft.zip')))).digest('hex'))
      if (['zip','folder'].includes(event)) return
      if (event==='plain') renameSync(manifest,join(target,'no-manifest.json'))
      if (event==='ambiguous') writeFileSync(join(target,'foreign.md'),'other')
      if (event==='manifest') writeFileSync(manifest,'{}')
      const peer = setup('packageReceive','private',dir)
      const review = await peer.run('plan_image_receive',{ name:'copy' })
      if (event==='ambiguous' || event==='manifest') { expect(review.reason ?? review.code).toBeTruthy(); expect(existsSync(received)).toBe(false); return }
      expect(review.status,JSON.stringify(review)).toBe('SUCCEEDED')
      expect(await peer.c.sessions.handoff(peer.c.id)).toBe(true)
      if (event==='renamed') renameSync(join(target,'draft.md'),join(target,'changed.md'))
      const outcome = await peer.run('receive_image_package',{ planId:review.outputs[0].planId,candidateHash:review.outputs[0].sha256,
        ownerEpoch:peer.c.call('get_edit_state').data.ownerEpoch })
      expect(peer.request).not.toHaveBeenCalled(); expect(peer.c.write).not.toHaveBeenCalled()
      if (event==='renamed') { expect(outcome.reason ?? outcome.code).toBeTruthy(); expect(existsSync(received)).toBe(false); return }
      expect(outcome.status,JSON.stringify(outcome)).toBe('SUCCEEDED')
      expect(readFileSync(join(received,'draft.md'),'utf8')).toContain('https://img.example.org/link.png')
      expect(outcome.outputs[0].details).toMatchObject({ remote:1,references:3,images:1 })
    } finally { if (dirname(temp)===base && realpathSync(temp)===temp) rmSync(temp,{recursive:true}) }
  })
})

describe('authorized offline evidence',()=>{
  it.each(['local','copy','pin','copyRemote','reuse','replace','refresh','foreign','unlisted','changed','dirty','outside','exists','race','ime','reclaim','expire','tamper','mismatch','corrupt','aliases'])('keeps copies and manifests within the reviewed root: %s',async event=>{
    const base = realpathSync(tmpdir()), dir = mkdtempSync(join(base,'ink-offline-')), root = join(dir,'pins')
    const draft = join(dir,'draft.md'), local = join(dir,'sample.png'), copy = join(root,'readable')
    const raw = 'https://raw.githubusercontent.com/example/notes/topic/shared/sample.png'
    const remote = ['pin','copyRemote','reuse','replace','refresh','foreign','unlisted','corrupt','mismatch'].includes(event)
    const work = ['copy','copyRemote','outside','exists','race','aliases'].includes(event)
    try {
      mkdirSync(root); mkdirSync(join(dir,'image'))
      const { c,run,request,image,state } = setup(work ? 'offlineCopy' : event==='refresh' ? 'offlineRefresh' : 'offlinePin','private',dir,remote)
      const url = event==='foreign' ? 'https://img.example.org/a.png' : remote ? raw : event==='outside' ? '../outside.png' : 'sample.png'
      const body = '# Test\n\n![a]('+url+')\n\n![b][r]\n\n[r]: '+url+' "title"\n'
      writeFileSync(draft,event==='dirty' ? 'old' : body); c.live.markdown=body
      writeFileSync(local,new Uint8Array(image)); c.ref.version=c.call('get_active_document').data.version
      if (remote && event!=='unlisted') await run('list_repository',{slot:0})
      const params = work ? {name:event==='aliases' ? '../other' : 'readable'} : {}
      const tool = work ? 'offline_copy' : 'offline_pin'
      if (event==='exists') mkdirSync(copy)
      const review = await run('plan_'+tool,params)
      if (['outside','exists','aliases','dirty','foreign','unlisted'].includes(event)) {
        expect(review.code ?? review.reason).toBeTruthy(); expect(readdirSync(root)).toHaveLength(event==='exists' ? 1 : 0); return
      }
      expect(review.status,JSON.stringify(review)).toBe('SUCCEEDED'); expect(JSON.stringify(review)).not.toMatch(/sample.png|githubusercontent|ink-offline-/)
      expect(readdirSync(root)).toEqual([])
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const execute = (plan:typeof review)=>run('execute_'+tool,{planId:plan.outputs[0].planId,candidateHash:event==='tamper' ? 'a'.repeat(64) : plan.outputs[0].sha256,ownerEpoch:c.call('get_edit_state').data.ownerEpoch})
      if (event==='changed') writeFileSync(local,'external')
      if (event==='race') mkdirSync(copy)
      if (event==='ime') c.port.inputClear = async()=>false
      if (event==='reclaim') c.port.inputClear = async()=>{ c.sessions.reclaim(); return true }
      if (event==='expire') c.expire()
      if (event==='mismatch') state.commit='d'.repeat(40)
      if (event==='corrupt') state.corrupt=true
      const result = await execute(review)
      expect(c.write).not.toHaveBeenCalled(); expect(readFileSync(draft,'utf8')).toBe(body)
      expect(request.mock.calls.some(([r])=>r.create || r.update)).toBe(false)
      if (['changed','race','ime','reclaim','expire','tamper','mismatch','corrupt'].includes(event)) {
        expect(result.reason ?? result.code).toBeTruthy(); expect(readdirSync(root)).toHaveLength(event==='race' ? 1 : 0); return
      }
      expect(result.status,JSON.stringify(result)).toBe('SUCCEEDED')
      if (work) {
        const markdown = readFileSync(join(copy,'draft.offline.md'),'utf8')
        expect(markdown.match(/\]\(assets\//g)).toHaveLength(2)
        expect(readdirSync(join(copy,'assets'))).toHaveLength(1)
        expect(result.outputs[0].result).toBe('OFFLINE_COPY_VERIFIED'); return
      }
      expect(result.outputs.at(-1).result).toBe('OFFLINE_MANIFEST_VERIFIED')
      const manifest = join(root,'manifests',readdirSync(join(root,'manifests'))[0])
      const text = readFileSync(manifest,'utf8')
      expect(text).not.toMatch(/githubusercontent|ink-offline-/)
      if (event==='replace') { expect((await run('plan_offline_pin')).reason).toBe('PERMISSION_DENIED'); expect(readFileSync(manifest,'utf8')).toBe(text) }
      if (event==='refresh') {
        const update = await run('plan_offline_pin')
        expect(update.outputs[0].details.replace).toBe(true)
        expect((await execute(update)).status).toBe('SUCCEEDED')
      }
      if (event==='reuse') {
        const other = setup('offlineCopy','private',dir)
        other.c.live.markdown = body; other.c.ref.version=other.c.call('get_active_document').data.version
        const offline = await other.run('plan_offline_copy',{name:'readable'})
        expect(offline.outputs[0].details.reused).toBe(1)
        expect(await other.c.sessions.handoff(other.c.id)).toBe(true)
        const receipt = await other.run('execute_offline_copy',{planId:offline.outputs[0].planId,candidateHash:offline.outputs[0].sha256,
          ownerEpoch:other.c.call('get_edit_state').data.ownerEpoch})
        expect(receipt.status).toBe('SUCCEEDED'); expect(other.request).not.toHaveBeenCalled()
      }
    } finally { if (dirname(dir)===base && realpathSync(dir)===dir) rmSync(dir,{recursive:true}) }
  })
})

describe('dual image coverage',()=>{
  it.each(['both','missing','onlyUpload','onlyDownload','none','unknown','revoke','ime','tamper','repeat','next','uploadGrant','downloadGrant'])('binds both directions without crossing source grants: %s',async event=>{
    const base = realpathSync(tmpdir()), dir = mkdtempSync(join(base,'ink-links-')), input = join(dir,'input'), downloads = join(dir,'downloads')
    const draft = join(dir,'draft.md'), index = join(dir,'image','image-assets.json')
    try {
      mkdirSync(input); mkdirSync(downloads); mkdirSync(join(dir,'image'))
      const { c,run,request,state,image } = setup(event==='downloadGrant' ? 'imageDownload' : 'imageUpload','private',dir,!event.endsWith('Grant'))
      state.sequence = event
      const plan = (offset=0)=>run('plan_dual_links',{ slot:0,offset })
      if (event.endsWith('Grant')) { expect((await plan()).code).toBe('PERMISSION_DENIED'); return }
      const local = event==='onlyDownload' || event==='none' ? [] : Array.from({ length:event==='next' ? 5 : 1 },(_,i)=>'private-'+i+'.png')
      for (const name of local) writeFileSync(join(input,name),new Uint8Array(image))
      const raw = 'https://raw.githubusercontent.com/example/notes/topic/shared/sample.png'
      const urls = [...local.map(name=>'input/'+name),...(['onlyUpload','none'].includes(event) ? [] : [raw]),...(event==='missing' ? ['missing.png'] : [])]
      const body = '# Review\n\n'+urls.map(url=>'![a]('+url+')').join('\n\n')+'\n'
      writeFileSync(draft,body); c.live.markdown=body; c.ref.version=c.call('get_active_document').data.version
      const count = ()=>request.mock.calls.filter(([r])=>r.create || r.update).length
      await run('list_image_sources'); await run('list_repository',{ slot:0 })
      const preview = await plan(), output = preview.outputs[0]
      expect(preview.status).toBe('SUCCEEDED'); expect(JSON.stringify(preview)).not.toMatch(/private-0|ink-links-|missing.png/)
      expect(count()).toBe(0); expect(readdirSync(downloads)).toEqual([])
      if (event==='none') { expect(output.planId).toBeUndefined(); return }
      if (event==='next') {
        expect(output.details.next).toBe(4)
        expect((await plan(4)).outputs[0].details.reports.map((r:{ ready:number })=>r.ready)).toEqual([0,1]); return
      }
      expect(output.result).toBe('DUAL_LINKS_PLANNED')
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const args = { planId:output.planId,candidateHash:output.sha256,ownerEpoch:c.call('get_edit_state').data.ownerEpoch }
      if (event==='tamper') args.candidateHash='0'.repeat(64)
      if (event==='unknown') state.lost = true
      if (event==='ime' || event==='revoke') c.port.inputClear = async()=>{
        if (!existsSync(index)) return true
        if (event==='revoke') c.sessions.reclaim()
        return event!=='ime'
      }
      const result = await run('execute_dual_links',args)
      expect(c.write).not.toHaveBeenCalled(); expect(readFileSync(draft,'utf8')).toBe(body)
      if (event==='tamper') { expect(result.code).toBe('STALE_PLAN'); expect(count()).toBe(0); return }
      if (event==='ime' || event==='revoke') { expect(result.status).toBe('PARTIAL'); expect(count()).toBe(0); return }
      if (event==='unknown') { expect(result.status).toBe('UNCERTAIN'); expect(count()).toBe(1); return }
      expect(result.status).toBe(event==='missing' ? 'PARTIAL' : 'SUCCEEDED')
      expect(count()).toBe(event==='onlyDownload' ? 0 : 1)
      expect(readdirSync(downloads)).toHaveLength(event==='onlyUpload' ? 0 : 1)
      expect(result.outputs.at(-1).result).toBe('DUAL_LINKS_CHECKED')
      if (event==='repeat') {
        await run('list_repository',{ slot:0 })
        const again = (await plan()).outputs[0]
        expect(again.details.reports[0].entries[0].state).toBe('reuse')
        expect(again.details.reports[1].entries[0].willReuse).toBe(true)
        const second = await run('execute_dual_links',{ ...args,planId:again.planId,candidateHash:again.sha256 })
        expect(second.status).toBe('SUCCEEDED'); expect(count()).toBe(1)
      }
    } finally { if (dirname(dir)===base && realpathSync(dir)===dir) rmSync(dir,{recursive:true}) }
  })
})

describe('paged draft uploads',()=>{
  it.each(['two','reuse','external','parent','lost','outside','empty','changed','expiry','relist','ime','visibility','reclaim','tamper','next'])('follows only commits from the reviewed page: %s',async event=>{
    const base = realpathSync(tmpdir()), dir = mkdtempSync(join(base,'ink-publish-')), input = join(dir,'input')
    const draft = join(dir,'draft.md'), index = join(dir,'image','image-assets.json')
    try {
      mkdirSync(input); mkdirSync(join(dir,'image'))
      const { c,run,request,state,image } = setup('imageUpload','private',dir)
      state.sequence = event
      const list = Array.from({ length:event==='next' ? 6 : 2 },(_,i)=>'private-'+i+'.png')
      for (const file of list) writeFileSync(join(input,file),new Uint8Array(image))
      writeFileSync(join(dir,'not-approved.png'),new Uint8Array(image))
      const urls = event === 'empty' ? [] : [...list.map(file=>'input/'+file),'input/'+list[0],...(event === 'outside' ? ['not-approved.png'] : [])]
      const body = '![remote](https://example.org/p.png)\n\n'+urls.map(url=>'![a]('+url+')').join('\n\n')+'\n'
      writeFileSync(draft,body); c.live.markdown=body; c.ref.version=c.call('get_active_document').data.version
      const count = ()=>request.mock.calls.filter(([r])=>r.create || r.update).length
      await run('list_image_sources')
      const plan = (offset=0)=>run('plan_batch_image_upload',{ offset,slot:0,method:event==='reuse' ? 'reuse-identical' : 'new' })
      const preview = await plan(), output = preview.outputs[0]
      expect(preview.status).toBe('SUCCEEDED'); expect(JSON.stringify(preview)).not.toMatch(/private-0|private-1|ink-publish-|not-approved/)
      expect(output.details.total).toBe(new Set(urls).size); expect(count()).toBe(0)
      if (event==='empty') { expect(output.planId).toBeUndefined(); return }
      if (event==='next') {
        expect(output.details).toMatchObject({ next:4,ready:4 })
        expect((await plan(4)).outputs[0].details).toMatchObject({ offset:4,next:null,ready:2 }); return
      }
      expect(output.details.ready).toBe(2); expect(await c.sessions.handoff(c.id)).toBe(true)
      const args = { candidateHash:output.sha256,planId:output.planId,ownerEpoch:c.call('get_edit_state').data.ownerEpoch }
      if (event==='changed') writeFileSync(join(input,list[0]),'new')
      if (event==='visibility') state.private = false
      if (event==='tamper') args.candidateHash = 'a'.repeat(64)
      if (event==='relist') await run('list_image_sources')
      if (event==='lost') state.lost = true
      if (event==='expiry') c.expire()
      if (event==='ime' || event==='reclaim') c.port.inputClear = async()=>{
        if (!existsSync(index)) return true
        if (event==='reclaim') c.sessions.reclaim()
        return event !== 'ime'
      }
      const result = await run('execute_batch_image_upload',args)
      expect(readFileSync(draft,'utf8')).toBe(body); expect(c.write).not.toHaveBeenCalled()
      expect(request.mock.calls.some(([r])=>r.update)).toBe(false)
      if (['changed','expiry','relist','visibility','tamper'].includes(event)) {
        expect(result.code ?? result.reason).toBeTruthy(); expect(count()).toBe(0); return
      }
      if (event === 'parent' || event === 'lost') { expect(count()).toBe(1); expect(result.status).toBe('UNCERTAIN'); return }
      if (['external','ime','reclaim'].includes(event)) { expect(count()).toBe(1); expect(result.status).toBe('PARTIAL'); return }
      expect(result.status).toBe(event==='outside' ? 'PARTIAL' : 'SUCCEEDED')
      expect(count()).toBe(event==='reuse' ? 1 : 2)
      expect(result.outputs.at(-1).details).toMatchObject({ completed:2,failed:event==='outside' ? 1 : 0 })
      expect(readFileSync(index,'utf8')).not.toContain('not-approved')
    } finally { if (dirname(dir)===base && realpathSync(dir)===dir) rmSync(dir,{recursive:true}) }
  })
})

describe('authorized local image uploads',()=>{
  it.each(['new','reuse','collision','relist','changed','policy','visibility','ime','reclaim','busy','lost','corrupt','damagedIndex'])('binds the source, effective policy and verified remote result: %s',async event=>{
    const base = realpathSync(tmpdir()), dir = mkdtempSync(join(base,'ink-upload-')), input = join(dir,'input')
    const file = join(input,'private-name.png'), index = join(dir,'image','image-assets.json')
    try {
      mkdirSync(input); mkdirSync(join(dir,'image'))
      const { c,run,request,state,image } = setup('imageUpload','private',dir)
      writeFileSync(file,new Uint8Array(image))
      const transfers = () => request.mock.calls.filter(([v])=>v.create || v.update).length
      const resourceId = (await run('list_image_sources')).items[0].resourceId
      const params = { resourceId,slot:0,method:event === 'new' ? 'new' : 'reuse-identical' }
      expect((await run('plan_repository_create',{ slot:0,name:'paper.md',target:'markdown' })).code).toBe('PERMISSION_DENIED')
      expect((await run('plan_image_upload',{ ...params,slot:1 })).code).toBe('PERMISSION_DENIED')
      let review = await run('plan_image_upload',params)
      expect(review.outputs[0]).toMatchObject({ result:'IMAGE_UPLOAD_PLANNED',details:{ willReuse:false,visibility:'private' } })
      expect(JSON.stringify(review)).not.toMatch(/private-name|ink-upload-/)
      expect(existsSync(index)).toBe(false)
      if (event === 'reuse' || event === 'collision') {
        state.existing = review.outputs[0].details.file.slice('shared/'.length)
        state.corrupt = event === 'collision'
        review = await run('plan_image_upload',params)
        if (state.corrupt) { expect(review.reason).toBe('RESOURCE_CHANGED'); expect(transfers()).toBe(0); return }
        expect(review.outputs[0].details.willReuse).toBe(true)
      }
      expect(transfers()).toBe(0)
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const { planId,sha256 } = review.outputs[0]
      const args = { planId,candidateHash:sha256,ownerEpoch:c.call('get_edit_state').data.ownerEpoch }
      if (event === 'relist') await run('list_image_sources')
      if (event === 'changed') writeFileSync(file,'changed')
      if (event === 'policy') state.disabled = true
      if (event === 'visibility') state.private = false
      if (event === 'ime') c.port.inputClear = async()=>false
      if (event === 'reclaim') c.sessions.reclaim()
      if (event === 'busy') state.blockIndex = true
      if (event === 'lost') state.lost = true
      if (event === 'corrupt') state.mismatch = true
      if (event === 'damagedIndex') writeFileSync(index,'invalid')
      const result = await run('execute_image_upload',args)
      if (event === 'new' || event === 'reuse') {
        const count = event === 'new' ? 1 : 0
        expect(result.status).toBe('SUCCEEDED')
        expect(result.outputs).toMatchObject([{ sha256,details:{ uploadTransfers:count,link:result.link } },{ result:'IMAGE_INDEX_VERIFIED',sha256 }])
        const disk = JSON.parse(readFileSync(index,'utf8'))
        expect(disk.assets).toMatchObject([{ sha256,locations:[{ locator:file },{ locator:result.link,remoteBranch:'topic',remoteVersion:'4'.repeat(40) }] }])
        expect((await run('execute_image_upload',args)).code).toBe('STALE_PLAN')
        expect(transfers()).toBe(count)
      } else if (event === 'busy' || event === 'lost' || event === 'corrupt') {
        expect(transfers()).toBe(1)
        if (event === 'busy') {
          expect(result.status).toBe('PARTIAL')
          expect(result.outputs[0].details.link).toContain('/blob/')
          expect(readFileSync(index+'.tmp','utf8')).toBe('busy')
        } else expect(result.status).toBe('UNCERTAIN')
        expect(existsSync(index)).toBe(false)
      } else {
        expect(transfers()).toBe(0)
        expect(result.code ?? result.reason).toMatch(/STALE_PLAN|RESOURCE_CHANGED|PERMISSION_DENIED|IME_ACTIVE|EDIT_OWNERSHIP_REQUIRED|ACCESS_UNVERIFIED/)
        if (event === 'damagedIndex') expect(readFileSync(index,'utf8')).toBe('invalid')
        else expect(existsSync(index)).toBe(false)
      }
      expect(c.write).not.toHaveBeenCalled()
    } finally { if (dirname(dir) === base && realpathSync(dir) === dir) rmSync(dir,{ recursive:true }) }
  })
})

describe('scoped GitHub writes',()=>{
  it('never upgrades create to update through an extra field or accepts an invalid condition',()=>{
    const body = { message:'x',content:'YQ==',branch:'topic',sha:'4'.repeat(40) }
    expect(JSON.parse(contentsBody({ create:body })!)).not.toHaveProperty('sha')
    expect(JSON.parse(contentsBody({ update:body })!)).toEqual(body)
    expect(()=>contentsBody({ update:{ ...body,sha:'' } })).toThrow()
  })
  it.each(['create','update','picture','public','denied','changed','digest','branch','blob','mode','ime','reclaim','relist','lost','mismatch','disk','expired'])('guards and verifies the selected destination: %s',async event=>{
    const create = ['create','public','picture','denied'].includes(event)
    const { c,run,state,request,image } = setup(create ? 'repositoryCreate' : 'repositoryUpdate',event === 'public' ? 'public' : 'private')
    state.private = event !== 'public'
    const picture = event === 'picture'
    if (picture) {
      c.live.markdown = '![a](data:image/png;base64,'+image.toString('base64')+')'
      c.live.revision++
      c.ref.version = c.call('get_active_document').data.version
    }
    const item = (await run('list_repository',{ slot:0 })).items[1]
    const source = picture ? { target:'image',targets:[{ resourceId:c.call('inspect_resources',c.ref).data.items[0].resourceId }] } : { target:'markdown' }
    const plan = create ? 'plan_repository_create' : 'plan_repository_update'
    const execute = create ? 'create_repository_file' : 'update_repository_file'
    const destination = create ? { slot:0,name:picture ? 'new.png' : 'new.md' } : { resourceId:item.resourceId }
    const writes = () => request.mock.calls.map(([v])=>v).filter(v=>v.create || v.update)
    if (event === 'denied') {
      expect((await run('plan_repository_update',{ resourceId:item.resourceId,...source })).code).toBe('PERMISSION_DENIED')
      for (const name of ['../x.md','.git.md','a/b.md','x.png','1.md','alias.md','x.md\n']) {
        const failed = await run(plan,{ ...source,slot:0,name })
        expect(failed.code ?? failed.reason).toMatch(/TARGET_UNSAFE|ACCESS_UNVERIFIED/)
      }
      expect(writes()).toHaveLength(0); return
    }
    const review = await run(plan,{ ...destination,...source })
    expect(writes()).toHaveLength(0)
    expect(review.outputs[0]).toMatchObject({ result:'REPOSITORY_WRITE_PLANNED',details:{ slot:0,file:'shared/'+(create ? destination.name : '1.md') } })
    const { planId,sha256 } = review.outputs[0]
    const args = { planId,candidateHash:sha256,ownerEpoch:opaque() }
    expect((await run(execute,args)).code).toBe('EDIT_OWNERSHIP_REQUIRED')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    args.ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    if (event === 'digest') args.candidateHash = '0'.repeat(64)
    if (event === 'reclaim') c.sessions.reclaim()
    if (event === 'changed') state.private = false
    if (event === 'branch') state.commit = '8'.repeat(40)
    if (event === 'blob') state.changedBlob = true
    if (event === 'mode') state.executable = true
    if (event === 'ime') c.port.inputClear = async () => false
    if (event === 'relist') await run('list_repository',{ slot:0 })
    if (event === 'lost') state.lost = true
    if (event === 'mismatch') state.mismatch = true
    if (event === 'disk') c.conflict()
    if (event === 'expired') c.expire()
    const result = await run(execute,args)
    if (['create','update','picture','public','lost','mismatch'].includes(event)) {
      expect(writes()).toHaveLength(1)
      expect(state.published).toEqual((picture ? image : Buffer.from(c.live.markdown)).toString('base64'))
      if (create) expect(writes()[0].create).not.toHaveProperty('sha')
      else expect(writes()[0].update).toMatchObject({ sha:'4'.repeat(40),branch:'topic' })
      if (event === 'lost' || event === 'mismatch') expect(result).toMatchObject({ status:'UNCERTAIN',reason:'OUTCOME_UNKNOWN' })
      else {
        expect(result.outputs[0]).toMatchObject({ result:create ? 'REPOSITORY_CREATED' : 'REPOSITORY_UPDATED',sha256 })
        expect(result.link).toContain('example/notes/blob/'+'9'.repeat(40)+'/shared/')
      }
      expect((await run(execute,args)).code).toBe('STALE_PLAN')
      expect(writes()).toHaveLength(1)
    } else {
      expect(writes()).toHaveLength(0)
      expect(result.reason ?? result.code).toMatch(/RESOURCE_CHANGED|PERMISSION_DENIED|STALE_PLAN|IME_ACTIVE|EDIT_OWNERSHIP_REQUIRED|ACCESS_UNVERIFIED|SOURCE_DISK_CONFLICT|STALE_SOURCE|APPROVAL_EXPIRED/)
    }
    expect(c.write).not.toHaveBeenCalled()
  })
})

describe('selected repository share manifests',()=>{
  it.each(['success','public','privateLeak','source','dest','visibility','digest','ime','reclaim','lost','relist'])('binds both ends and reports actual effects: %s',async event=>{
    const { c,run,request,state } = setup('repositoryShare',event === 'public' || event === 'privateLeak' ? 'public' : 'private')
    state.private = event !== 'public'
    const first = await run('list_repository',{ slot:0 }), second = await run('list_repository',{ slot:1 })
    const targets = [{ resourceId:first.items[0].resourceId },{ resourceId:second.items[1].resourceId }]
    expect((await run('plan_repository_share',{ slot:0,targets })).code).toBe('PERMISSION_DENIED')
    expect((await run('plan_repository_share',{ slot:1,targets:[targets[0],targets[0]] })).code).toBe('INVALID_REQUEST')
    const review = await run('plan_repository_share',{ slot:1,targets })
    const count = () => request.mock.calls.filter(([input])=>!!input.create).length
    expect(count()).toBe(0)
    if (event === 'privateLeak') { expect(review.code).toBe('PERMISSION_DENIED'); return }
    expect(review.outputs[0]).toMatchObject({ result:'SHARE_PLANNED',details:{ count:2,slot:1,sources:2 } })
    const { planId,sha256 } = review.outputs[0]
    const args = { planId,candidateHash:sha256,ownerEpoch:opaque() }
    expect((await run('publish_repository_share',args)).code).toBe('EDIT_OWNERSHIP_REQUIRED')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    args.ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    if (event === 'digest') args.candidateHash = '0'.repeat(64)
    if (event === 'reclaim') c.sessions.reclaim()
    if (event === 'source') state.commit = '8'.repeat(40)
    if (event === 'dest') state.destCommit = '8'.repeat(40)
    if (event === 'visibility') state.destPrivate = false
    if (event === 'ime') c.port.inputClear = async () => false
    if (event === 'lost') state.lost = true
    if (event === 'relist') await run('list_repository',{ slot:0 })
    const result = await run('publish_repository_share',args)
    if (['success','public','lost'].includes(event)) {
      expect(count()).toBe(1)
      if (event === 'lost') expect(result).toMatchObject({ status:'UNCERTAIN',reason:'OUTCOME_UNKNOWN' })
      else {
        expect(result.outputs[0]).toMatchObject({ result:'MANIFEST_VERIFIED',sha256 })
        expect(result.link).toContain('example/other/blob/'+'9'.repeat(40)+'/shared/share-')
        const text = Buffer.from(state.published,'base64').toString('utf8')
        expect(text).toContain('example/notes/blob/'+state.commit+'/shared/sample.png')
        expect(text).toContain('example/other/blob/'+state.destCommit+'/shared/1.md')
        expect(text).not.toMatch(/hidden-|secret|private-path/)
      }
      expect((await run('publish_repository_share',args)).code).toBe('STALE_PLAN')
      expect(count()).toBe(1)
    } else {
      expect(count()).toBe(0)
      expect(result.reason ?? result.code).toBe(event === 'source' || event === 'dest' ? 'RESOURCE_CHANGED' :
        event === 'reclaim' ? 'EDIT_OWNERSHIP_REQUIRED' : event === 'visibility' ? 'PERMISSION_DENIED' : event === 'ime' ? 'IME_ACTIVE' : 'STALE_PLAN')
    }
  })
})

describe('scoped repository reads',() => {
  it('reports read access separately from push and visibility, without probing unselected repositories',async () => {
    const { run,request } = setup('repositoryCheck')
    expect((await run('list_repositories')).outputs[0].details.items).toEqual([
      { slot:0,repository:'example/notes',branch:null,directory:'shared',auth:'stored' } ])
    expect((await run('check_repository',{ slot:1 })).code).toBe('PERMISSION_DENIED')
    expect((await run('list_repository',{ slot:0 })).code).toBe('PERMISSION_DENIED')
    expect(request).not.toHaveBeenCalled()
    const checked = await run('check_repository',{ slot:0 })
    expect(checked.outputs[0]).toMatchObject({ result:'REPOSITORY_READ_VERIFIED',details:{ visibility:'private',branch:'topic',directoryReadable:true,pushReported:false } })
    expect(request.mock.calls.every(([input]) => !input.create)).toBe(true)
  })
  it('reports missing local credentials without a request and never upgrades earlier gallery permissions',async () => {
    const { state,run,request } = setup()
    state.configured = false
    expect((await run('check_repository',{ slot:0 })).outputs[0].result).toBe('CREDENTIAL_MISSING')
    expect(request).not.toHaveBeenCalled()
    expect((await setup('gallery').run('list_repositories')).code).toBe('PERMISSION_DENIED')
  })
  it('pages a private listing and reassembles exact bounded bytes, never following links or interpreting Markdown',async () => {
    const { c,run,md,image } = setup()
    const list = await run('list_repository',{ slot:0 })
    expect(list.items).toHaveLength(64)
    expect(list.items[0].name).toBe('shared/sample.png')
    expect(c.call('get_task_status',{ taskId:list.taskId,offset:list.nextOffset }).data.items).toHaveLength(2)
    const picture = await run('read_repository_file',{ resourceId:list.items[0].resourceId })
    expect(picture.base64).toBe(image.toString('base64'))
    const doc = await run('read_repository_file',{ resourceId:list.items[1].resourceId })
    expect(doc.outputs[0].sha256).toBe(createHash('sha256').update(new Uint8Array(md)).digest('hex'))
    let page = doc, text = ''
    for (;;) {
      text += page.base64
      if (page.nextOffset == null) break
      page = c.call('get_task_status',{ taskId:doc.taskId,offset:page.nextOffset }).data
    }
    expect(text).toBe(md.toString('base64'))
    expect(c.call('get_task_status',{ taskId:picture.taskId }).error.code).toBe('STALE_PLAN')
    expect(c.call('get_task_status',{ taskId:doc.taskId,offset:md.length }).error.code).toBe('INVALID_REQUEST')
  })
  it.each(['foreign','relist','branch','visibility','changed','invalid','listOnly'])('rejects stale or unauthorized bytes: %s',async event => {
    const { run,state } = setup(event === 'listOnly' ? 'repositoryList' : 'repositoryRead')
    const list = await run('list_repository',{ slot:0 })
    const query = { resourceId:list.items[0].resourceId }
    if (event === 'foreign') { expect((await setup().run('read_repository_file',query)).code).toBe('STALE_PLAN'); return }
    if (event === 'relist') await run('list_repository',{ slot:0 })
    if (event === 'branch') state.commit = 'a'.repeat(40)
    if (event === 'visibility') state.private = false
    if (event === 'changed') state.cancel = true
    if (event === 'invalid') state.corrupt = true
    const read = await run('read_repository_file',query)
    expect(read.base64).toBeUndefined()
    expect(read.reason ?? read.code).toBe(event === 'listOnly' ? 'PERMISSION_DENIED' : event === 'relist' ? 'STALE_PLAN' :
      event === 'branch' || event === 'visibility' ? 'RESOURCE_CHANGED' : 'ACCESS_UNVERIFIED')
  })
})
