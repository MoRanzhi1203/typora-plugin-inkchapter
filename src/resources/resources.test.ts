import { afterEach, expect, it } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { bindBuiltins } from '../core/module-runtime'
import type { ModuleSpec } from '../core/module-runtime'
import { CapabilityRegistry } from '../core/capability-registry'
import { ImageAssetIndex } from '../image-management/image-asset-index'
import { GitHubResources } from '../image-management/github-resources'
import type { ImageRemoteProfile } from '../image-management/image-settings'
import { contentsBody } from '../image-management/github-connection-test'
import { digest } from '../infrastructure/document-version-io'
import { LocalStore } from './local-store'
import { ResourceIndex } from './index'
import { checkPath, compareVersions, galleryResource, query, resource } from './model'
import { resourceSummary } from './actions'

const roots:string[] = []
function temp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'ink-resource-'))
  roots.push(root)
  return root
}
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root,{ recursive:true,force:true }) })

it('preserves independent documents and the same logical identity across replicas and rename', () => {
  const a = resource('markdown'), b = resource('markdown'), id = a.id
  a.hash = b.hash = digest('')
  for (const scope of ['1','2']) a.replicas.push({ scope,provider:'github',branch:'main',path:'示例.md',available:true })
  a.replicas[0].path = '其他.md'
  expect(a.id).not.toBe(b.id)
  expect(query([a,b],{ hash:a.hash })).toHaveLength(2)
  expect(query([a,b],{ path:'其他.md',scope:'1',branch:'main' })[0].id).toBe(id)
  expect(query([a,b],{ path:'其他.md',scope:'2' })).toEqual([])
})

it('uses existing gallery asset identity, content deduplication and every location',async () => {
  const root = temp(), index = new ImageAssetIndex(path.join(root,'assets.json'))
  for (const locationType of ['project','library'] as const) {
    const filePath = path.join(root,locationType+'.png')
    fs.writeFileSync(filePath,'synthetic')
    await index.upsertLocalFile({ filePath, locationType })
  }
  const item = index.findBySha256(digest('synthetic'))!
  const image = galleryResource(item)
  expect(image.id).toBe(item.assetId)
  expect(image.replicas.map(x => x.provider).sort()).toEqual(['library','project'])
})

it('compares local hashes and remote blob identity in separate namespaces', () => {
  const base = { hash:'local',blob:'remote' }
  expect(compareVersions(base,'local',base)).toBe('clean')
  expect(compareVersions(base,'changed',base)).toBe('local')
  expect(compareVersions(base,'local',{ blob:'new' })).toBe('remote')
  expect(compareVersions(base,'changed',{ blob:'new' })).toBe('both')
  expect(compareVersions(base,'changed',undefined)).toBe('deleted')
  expect(compareVersions(undefined,'local',base)).toBe('untracked')
})

it('rejects traversal, hidden areas, device names, streams, junctions and hard links',async () => {
  for (const file of ['../a','c:/a','a\\b','a/.git/x','a/b.','a/CON.txt','a:stream','a/%2e%2e/b','a//b'])
    expect(() => checkPath(file)).toThrow('INVALID_PATH')
  const root = temp(), other = temp(), store = new LocalStore(root)
  fs.symlinkSync(other,path.join(root,'link'),'junction')
  await expect(store.put('link/a.md',Buffer.alloc(0))).rejects.toThrow('INVALID_PATH')
  fs.writeFileSync(path.join(other,'a.md'),'outside')
  fs.linkSync(path.join(other,'a.md'),path.join(root,'b.md'))
  await expect(store.read('b.md')).rejects.toThrow('INVALID_PATH')
  expect(fs.readFileSync(path.join(other,'a.md'),'utf8')).toBe('outside')
})

it('publishes exact bytes once, refuses stale versions, busy files and cancelled writes',async () => {
  const root = temp(), control = new AbortController(), store = new LocalStore(root,control.signal)
  const file = '测试 目录/a.md', bytes = Buffer.from('\ufeff# A\r\n~~~\r\nx\r\n~~~\r\n')
  const { version } = await store.put(file,bytes)
  expect(await store.read(file)).toEqual(bytes)
  await expect(store.put(file,Buffer.alloc(0))).rejects.toThrow('LOCAL_CONFLICT')
  await expect(store.put(file,Buffer.alloc(0),'stale')).rejects.toThrow('LOCAL_CONFLICT')
  fs.writeFileSync(store.resolve(file)+'.ink-lock','held')
  await expect(store.put(file,Buffer.alloc(0),version)).rejects.toThrow()
  control.abort()
  await expect(store.put('another.md',bytes)).rejects.toThrow('CANCELLED')
  expect(fs.readFileSync(store.resolve(file))).toEqual(bytes)
})

it('persists a partial operation without exception text and blocks simultaneous writers until reviewed',async () => {
  const root = temp(), index = new ResourceIndex(root,()=>({})), controller = new AbortController()
  const another = new ResourceIndex(root,()=>({}))
  await expect(index.transaction('upload','same',controller.signal,async done => {
    await done('image-1')
    expect(another.read().operations[0].state).toBe('running')
    await expect(another.acknowledge(another.read().operations[0].id)).rejects.toThrow('BUSY')
    await expect(another.transaction('sync','same',controller.signal,async () => 1)).rejects.toThrow('BUSY')
    throw Error('synthetic sensitive data')
  })).rejects.toThrow()
  const item = another.read().operations[0]
  expect(item).toMatchObject({ state:'failed',done:['image-1'],error:'IO_FAILED' })
  expect(JSON.stringify(another.read())).not.toContain('sensitive')
  await another.acknowledge(item.id)
  expect(index.read().operations[0].state).toBe('complete')
})

it('bounds cache and validates versions and bytes without touching recovery files',async () => {
  const index = new ResourceIndex(temp(),()=>({}),5)
  await index.storage.put('recovery/a.md',Buffer.from('keep'))
  await index.cache('a','old',Buffer.from('abc'))
  expect(await index.cached('a','other')).toBeUndefined()
  expect((await index.cached('a'))?.toString()).toBe('abc')
  await index.cache('b','new',Buffer.from('def'))
  expect(await index.cached('a')).toBeUndefined()
  fs.writeFileSync(index.storage.resolve('cache/'+digest('def')),'bad')
  expect(await index.cached('b')).toBeUndefined()
  await index.evict('b')
  expect((await index.storage.read('recovery/a.md')).toString()).toBe('keep')
})

it('whitelists deletion fields and refuses ambiguous writes', () => {
  const remove = { branch:'main',sha:'0'.repeat(40),message:'delete',extra:'discard' }
  expect(JSON.parse(contentsBody({ remove })!)).toEqual({ branch:'main',sha:remove.sha,message:'delete' })
  expect(() => contentsBody({ remove,create:{ branch:'main',message:'create',content:'' } })).toThrow()
})

it('exposes a revocable, aggregate-only local contract under a separate permission',() => {
  const registry = new CapabilityRegistry(), controller = new AbortController()
  const action = resourceSummary(() => [resource('markdown'),resource('image')])
  registry.bind({ id:'github',version:'1',required:{} },[action],controller.signal)
  const invoke = (allow:boolean) => registry.invoke(action.contract.id,1,registry.generation,{},() => allow)
  expect(() => invoke(false)).toThrow('PERMISSION_DENIED')
  expect(invoke(true)).toEqual({ documents:1,images:1,copies:0,conflicts:0 })
  controller.abort()
  expect(registry.discover(() => true).items).toEqual([])
})

it('mounts the production GitHub dependency closure before offering resource actions',() => {
  const registry = new CapabilityRegistry()
  const catalog:ModuleSpec[] = JSON.parse(fs.readFileSync('src/modules/catalog.json','utf8'))
  const close = bindBuiltins(registry,catalog,new Set(['workspace','editor']),
    { library:[],github:[resourceSummary(() => [])] },() => () => {})
  expect(registry.discover(() => true).items.map(row => row.id)).toEqual(['resource.summary'])
  close()
  expect(registry.discover(() => true).items).toEqual([])
})

it('classifies revoked, rate-limited and interrupted repository reads without leaking or retrying them',async () => {
  const profile:ImageRemoteProfile = { owner:'example',repository:'synthetic',provider:'github',branch:'main',
    enabled:true,visibility:'public',remoteProfileId:'one',credentialReferenceId:'',urlStrategy:'raw',customUrlBase:'',remoteDirectory:'' }
  for (const [status,reason] of [[401,'GITHUB_AUTH'],[429,'GITHUB_LIMIT'],[403,'GITHUB_LIMIT'],[0,'CANCELLED']] as const) {
    const controller = new AbortController()
    let count = 0
    const service = new GitHubResources({} as never,controller.signal,()=>{},async () => {
      count++
      if (!status) { controller.abort(); throw Error('ACCESS_UNVERIFIED') }
      return { status,limited:status !== 401,json:null }
    },'anonymous')
    await expect(service.repository(profile)).rejects.toThrow(reason)
    expect(count).toBe(1)
  }
})
it('preserves unknown remote write outcome even after cancellation',async () => {
  const index = new ResourceIndex(temp(),()=>({})), controller = new AbortController()
  await expect(index.transaction('write','target',controller.signal,async () => {
    controller.abort()
    throw Error('GITHUB_WRITE_UNKNOWN')
  })).rejects.toThrow('GITHUB_WRITE_UNKNOWN')
  expect(index.read().operations[0]).toMatchObject({ state:'cancelled',error:'GITHUB_WRITE_UNKNOWN' })
})
