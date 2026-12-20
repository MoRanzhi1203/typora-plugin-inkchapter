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

function setup(permission:Permission='repositoryRead') {
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  const md = Buffer.from('文档内容'.repeat(4000))
  const profile = { ...EMPTY_IMAGE_REMOTE_PROFILE,owner:'example',repository:'notes',remoteDirectory:'shared',enabled:true,
    credentialReferenceId:'hidden-reference',remoteProfileId:'hidden-profile' }
  const state = { commit:'1'.repeat(40),private:true,configured:true,cancel:false,corrupt:false }
  const root = '2'.repeat(40), folder = '3'.repeat(40), blob = '4'.repeat(40)
  const credentials = { backend:'windows-dpapi',status:async () => ({ configured:state.configured }),
    read:async () => ({ ok:true,secret:'hidden-secret' }) } as unknown as ImageCredentialStore
  const request = vi.fn<typeof githubContentsRequest>(async input => {
    if (input.create || !input.path.startsWith('/repos/example/notes')) throw Error('invalid')
    if (state.cancel) profile.remoteDirectory = 'different'
    const suffix = input.path.slice('/repos/example/notes'.length)
    const ok = (json:unknown) => ({ status:200,json })
    if (!suffix) return ok({ full_name:'example/notes',id:72,archived:false,permissions:{ push:false },private:state.private,
      visibility:state.private ? 'private' : 'public',default_branch:'topic' })
    if (suffix === '/branches/topic') return ok({ name:'topic',commit:{ sha:state.commit,commit:{ tree:{ sha:root } } } })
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
  const c = client('read',{ services },false,false,permission,'fixture/a.md',undefined,undefined,{},[{ ...access.choices()[0],cli:false }])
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
