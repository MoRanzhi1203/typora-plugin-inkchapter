import { describe,expect,it,vi } from 'vitest'
import { createHash } from 'crypto'
import { EMPTY_IMAGE_REMOTE_PROFILE } from '../image-management/image-settings'
import { repositoryAccess } from '../image-management/repository-access'
import type { ImageCredentialStore } from '../image-management/image-credential-store'
import type { githubContentsRequest } from '../image-management/github-connection-test'
import type { Permission } from './protocol'
import { client } from './session-fixture'
import { assetServices } from './assets'
import { opaque } from './document'

function setup(permission:Permission='repositoryRead',destination:'private'|'public'='private') {
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  const md = Buffer.from('文档内容'.repeat(4000))
  const profile = { ...EMPTY_IMAGE_REMOTE_PROFILE,owner:'example',repository:'notes',remoteDirectory:'shared',enabled:true,
    credentialReferenceId:'hidden-reference',remoteProfileId:'hidden-profile' }
  const sharing = permission === 'repositoryShare'
  const state = { published:'',created:'',destPrivate:destination === 'private',destCommit:'7'.repeat(40),lost:false,commit:'1'.repeat(40),private:true,configured:true,cancel:false,corrupt:false }
  const root = '2'.repeat(40), folder = '3'.repeat(40), blob = '4'.repeat(40)
  const credentials = { backend:'windows-dpapi',status:async () => ({ configured:state.configured }),
    read:async () => ({ ok:true,secret:'hidden-secret' }) } as unknown as ImageCredentialStore
  const request = vi.fn<typeof githubContentsRequest>(async input => {
    const other = input.path.startsWith('/repos/example/other')
    if (other && !sharing || !other && !input.path.startsWith('/repos/example/notes')) throw Error('invalid')
    if (state.cancel) profile.remoteDirectory = 'different'
    const suffix = input.path.slice('/repos/example/notes'.length)
    const ok = (json:unknown) => ({ status:200,json })
    if (!suffix) return ok({ full_name:other ? 'example/other' : 'example/notes',id:other ? 73 : 72,archived:false,
      permissions:{ push:other },private:other ? state.destPrivate : state.private,
      visibility:(other ? state.destPrivate : state.private) ? 'private' : 'public',default_branch:'topic' })
    if (input.create) {
      if (!other || !suffix.startsWith('/contents/shared/share-')) throw Error('outside')
      state.published = input.create.content
      state.created = suffix.slice('/contents/shared/'.length)
      if (state.lost) throw Error('lost response')
      return { status:201,json:{ content:{ sha:blob },commit:{ sha:'9'.repeat(40),tree:{ sha:'5'.repeat(40) } } } }
    }
    if (suffix === '/git/trees/'+'5'.repeat(40)) return ok({ sha:'5'.repeat(40),truncated:false,
      tree:[{ path:'shared',type:'tree',mode:'040000',sha:'6'.repeat(40) }] })
    if (suffix === '/git/trees/'+'6'.repeat(40)) return ok({ sha:'6'.repeat(40),truncated:false,
      tree:[{ path:state.created,type:'blob',mode:'100644',sha:blob,size:Buffer.from(state.published,'base64').length }] })
    if (state.created && suffix === '/contents/shared/'+state.created+'?ref='+'9'.repeat(40)) return ok({ path:'shared/'+state.created,
      type:'file',encoding:'base64',sha:blob,content:state.published,size:Buffer.from(state.published,'base64').length })
    if (suffix === '/branches/topic') return ok({ name:'topic',commit:{ sha:other ? state.destCommit : state.commit,commit:{ tree:{ sha:root } } } })
    if (suffix === '/git/trees/'+root) return ok({ sha:root,truncated:false,tree:[{ path:'shared',type:'tree',mode:'040000',sha:folder }] })
    if (suffix === '/git/trees/'+folder) return ok({ sha:folder,truncated:false,tree:[
      { path:'alias.md',mode:'120000',sha:blob,size:4,type:'blob' },
      ...Array.from({ length:66 },(_,i) => ({ path:i === 0 ? 'sample.png' : i+'.md',mode:'100644',type:'blob',sha:blob,size:i===0 ? image.length : md.length })) ] })
    const name = suffix.split('?')[0].slice('/contents/'.length), bytes = name.endsWith('png') ? image : md
    if (suffix === '/contents/'+name+'?ref='+state.commit) return ok({ path:name,type:'file',sha:blob,encoding:'base64',
      content:state.corrupt ? Buffer.alloc(bytes.length).toString('base64') : bytes.toString('base64'),size:bytes.length,download_url:'hidden-signed' })
    throw Error('unexpected')
  })
  const access = repositoryAccess(() => 'private-path',() => ({ enabled:true,initialized:true,remoteProfiles:[profile,
    { ...profile,repository:'other',remoteProfileId:'hidden-other' }] }),() => credentials,request)
  const services = assetServices({ installed:()=>false,convert:()=>undefined,library:()=>undefined,repositories:()=>access })
  const c = client(sharing ? 'operate' : 'read',{ services },false,false,permission,'fixture/a.md',undefined,undefined,{},[
    { ...access.choices()[0],cli:false },...(sharing ? [{ ...access.choices()[1],cli:false,share:destination }] : []) ])
  const run = async (tool:string,params:Record<string,unknown>={}) => {
    const args = { ...c.ref,clientId:opaque(),...params }
    const first = c.call(tool,args)
    if (first.error) return first.error
    const { taskId } = first.data
    const status = () => c.call('get_task_status',{ taskId }).data
    await vi.waitFor(() => expect(['RUNNING','CANCELLING']).not.toContain(status().status),{ interval:5 })
    const receipt = status()
    expect(JSON.stringify(receipt)).not.toMatch(/hidden-|private-path/)
    expect(c.call(tool,args).data.taskId).toBe(taskId)
    return receipt
  }
  return { c,run,profile,request,state,image,md }
}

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
