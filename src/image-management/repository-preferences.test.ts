import { it,expect,vi } from 'vitest'
import { repositoryPreferences } from './repository-preferences'
import { resolveImageSettings,EMPTY_IMAGE_REMOTE_PROFILE } from './image-settings'
import type { ImageSettings } from './image-settings'

export function profileFixture() {
  const base = {...EMPTY_IMAGE_REMOTE_PROFILE,owner:'example',repository:'notes',remoteProfileId:'internal',credentialReferenceId:'vault-key',enabled:true}
  let settings = resolveImageSettings({enabled:true,initialized:true,autoUpload:true,uploadService:'github',defaultRemoteProfileId:'hidden',
    remoteProfiles:[base,{...base,repository:'hidden',remoteProfileId:'hidden'}]})
  const store = {configurationRevision:3,get:()=>settings,commitImage:vi.fn((next:ImageSettings,guard:()=>void)=>{
    guard();settings=next;store.configurationRevision++
  })}
  const refresh = vi.fn(), api = repositoryPreferences(store,refresh)
  return {store,api,refresh,grant:api.bind('example/notes example/new')}
}
it('limits disclosure, preserves credentials and never retargets an existing credential',()=>{
  const {store,grant,refresh} = profileFixture(), other = store.get().remoteProfiles[1]
  const apply = (method:string,slot:number)=>grant.review({method,slot,...(['create','save'].includes(method) && {branch:'',directory:'img'})}).apply(()=>{},()=>{})
  expect(JSON.stringify(grant.inspect())).not.toMatch(/hidden|internal|vault-key/)
  expect(apply('select',0).profiles[0].selected).toBe(true)
  expect(store.get()).toMatchObject({uploadService:'none',autoUpload:false})
  expect(apply('save',0).profiles[0].directory).toBe('img')
  expect(store.get().remoteProfiles[0].credentialReferenceId).toBe('vault-key')
  expect(apply('create',1).profiles[1]).toMatchObject({slot:2,selected:true,repository:'example/new'})
  expect(store.get().remoteProfiles[2].credentialReferenceId).not.toBe('vault-key')
  expect(apply('clear',2).profiles).toHaveLength(1)
  expect(store.get().remoteProfiles[1]).toEqual(other);expect(refresh).toHaveBeenCalledTimes(4)
})
it.each(['bad','a/..','a/b/c','a/b,A/B','a/ghp_secret','a/profile?token=x','a/b@main'])('rejects malformed grants: %s',name=>{
  expect(()=>profileFixture().api.bind(name)).toThrow()
})
it.each(['../old','https://example.com','/base','one//two','a?token=1','ghp_secret','a\u202eb','a\\hidden'])('rejects ambiguous subdirectories: %s',directory=>{
  expect(()=>profileFixture().grant.review({method:'create',slot:0,branch:'',directory})).toThrow()
})
it('refuses foreign profiles, stale configuration, repeated publish, and replacement during commit',()=>{
  const {grant,store} = profileFixture(), dispatch = vi.fn()
  expect(()=>grant.review({method:'clear',slot:1})).toThrow()
  const a = grant.review({method:'clear',slot:0})
  store.configurationRevision++
  expect(()=>a.apply(()=>{},dispatch)).toThrow()
  const b = grant.review({method:'select',slot:0})
  store.commitImage.mockImplementationOnce((_,guard)=>{store.configurationRevision++;guard()})
  expect(()=>b.apply(()=>{},dispatch)).toThrow()
  expect(dispatch).not.toHaveBeenCalled()
  const c = grant.review({method:'select',slot:0})
  c.apply(()=>{},dispatch);expect(()=>c.apply(()=>{},dispatch)).toThrow();expect(dispatch).toHaveBeenCalledTimes(1)
})
