import { randomUUID } from 'crypto'
import { GitHubResources, validProfile } from '../image-management/github-resources'
import type { ImageCredentialStore } from '../image-management/image-credential-store'
import type { ImageRemoteProfile } from '../image-management/image-settings'
import { digest } from '../infrastructure/document-version-io'
import { GitHubStore } from './github-store'
import { ResourceIndex } from './index'
import { readRegular } from './local-store'
import { cancelled, checkPath, compareVersions, resource } from './model'
import type { Resource, SyncState, Version } from './model'

export interface LibraryInput {
  name:string
  owner:string
  repository:string
  branch:string
  root:string
  auth:'cli'|'anonymous'|'stored'
}
export interface Library extends LibraryInput {
  id:string
  provider:'github'
  scope:string
  visibility:'public'
  writable:boolean
  updated:number
  revision:string
}
export interface DocumentRow extends Version {
  id:string
  library:string
  head:string
  modified?:number
  cached:boolean
  state:SyncState
  images?:number
}
export interface WorkingCopy {
  id:string
  library:string
  path:string
  file:string
  hash:string
  blob:string
  commit:string
  conflict?:string
}
export interface LibraryData { libraries:Library[]; work:WorkingCopy[] }
export type Index = ResourceIndex<LibraryData>
export type Page = { head:string; folders:string[]; files:Version[] }
export type Connect = (input:LibraryInput,signal:AbortSignal,guard:()=>void)=>Promise<GitHubStore>
export function githubConnection(store:ImageCredentialStore, profiles:()=>ImageRemoteProfile[]):Connect {
  return async (input,signal,guard) => {
    const existing = () => profiles().find(p => p.enabled && p.visibility !== 'private' &&
      p.owner === input.owner && p.repository === input.repository && (!p.branch || p.branch === input.branch) &&
      (!p.remoteDirectory || p.remoteDirectory === input.root || input.root.startsWith(p.remoteDirectory+'/')))
    const match = input.auth === 'stored' ? existing() : undefined
    if (input.auth === 'stored' && !match) throw Error('GITHUB_AUTH')
    const profile:ImageRemoteProfile = {
      owner:input.owner, repository:input.repository, remoteProfileId:match?.remoteProfileId ?? 'documents',
      credentialReferenceId:match?.credentialReferenceId ?? '', branch:input.branch, remoteDirectory:input.root,
      enabled:true, provider:'github',visibility:'public',urlStrategy:'raw',customUrlBase:'',
    }
    const binding = JSON.stringify(match)
    const current = () => {
      guard()
      cancelled(signal)
      if (match && JSON.stringify(existing()) !== binding) throw Error('STALE_PLAN')
    }
    const api = new GitHubResources(store,signal,current,undefined,
      input.auth === 'anonymous' ? 'anonymous' : input.auth === 'cli')
    if (!validProfile(profile)) throw Error('INVALID_REQUEST')
    const repo = await api.repository(profile)
    if (repo.private) throw Error('VISIBILITY_CHANGED')
    if (repo.writable) repo.account = await api.account(profile)
    return new GitHubStore(api,repo,current)
  }
}

export function address(lib:Library, file:string) { return [lib.root,checkPath(file)].filter(Boolean).join('/') }
export const documentKey = (lib:Library,file:string) => digest(JSON.stringify([lib.scope,lib.branch,address(lib,file)]))
export function identify(items:Resource[], lib:Library, path:string, version:string, head:string, id?:string) {
  const target = address(lib,path)
  const matches = (rep:Resource['replicas'][number]) => rep.provider === 'github' &&
    rep.scope === lib.scope && rep.branch === lib.branch && rep.path === target
  const bound = items.find(item => item.replicas.some(matches))
  if (bound && id && id !== bound.id) throw Error('REMOTE_CONFLICT')
  const entry = bound ?? items.find(item => item.id === id) ?? resource('markdown',id)
  if (!items.includes(entry)) items.push(entry)
  const previous = entry.replicas.find(matches)
  if (previous?.blob === version) previous.available = true
  if (previous?.blob !== version) {
    if (previous) entry.modified = Date.now()
    entry.cached = false
    entry.replicas = entry.replicas.filter(rep => !matches(rep))
    entry.replicas.push({ provider:'github',scope:lib.scope,branch:lib.branch,path:target,blob:version,commit:head,available:true })
  }
  return entry
}
function validate(input:LibraryInput):LibraryInput {
  const { owner,repository,name,branch,root,auth } = input
  if (!/^[\w-]{1,100}$/.test(owner) || !/^[\w.-]{1,100}$/.test(repository) || /^\.+$/.test(repository) ||
      !name.trim() || name.length > 80 || branch.length > 255 || root.length > 512 ||
      !['cli','anonymous','stored'].includes(auth) || /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(name+branch))
    throw Error('INVALID_REQUEST')
  return { owner,repository,name:name.trim(),branch,root:checkPath(root,true),auth }
}
export class Libraries {
  readonly index:Index
  constructor(root:string, readonly connect:Connect, readonly active:()=>boolean, readonly notify:(items:Resource[])=>void) {
    this.index = new ResourceIndex<LibraryData>(root,()=>({ libraries:[],work:[] }))
  }
  list() { return this.index.read().data.libraries }
  get(id:string) {
    const lib = this.list().find(item => item.id === id)
    if (!lib || !this.active()) throw Error('NOT_CONNECTED')
    validate(lib)
    return lib
  }
  async configure(input:LibraryInput,signal:AbortSignal,id?:string) {
    const fields = validate(input), old = id ? this.get(id) : undefined
    const guard = () => {
      cancelled(signal)
      if (!this.active() || (old && this.get(old.id).revision !== old.revision)) throw Error('STALE_PLAN')
    }
    const store = await this.connect(fields,signal,guard)
    await store.list('')
    guard()
    const lib:Library = { ...fields, provider:'github', visibility:'public', id:old?.id ?? randomUUID(),
      branch:store.branch, scope:store.scope, writable:store.capabilities.writable, updated:0, revision:randomUUID() }
    await this.index.change(({ data }) => {
      guard()
      if (old && (old.scope !== lib.scope || old.branch !== lib.branch || old.root !== lib.root) &&
          data.work.some(w => w.library === old.id)) throw Error('LOCAL_CONFLICT')
      if (data.libraries.some(l => l.id !== lib.id && l.scope === lib.scope && l.branch === lib.branch && l.root === lib.root))
        throw Error('LOCAL_CONFLICT')
      data.libraries = [...data.libraries.filter(l => l.id !== lib.id),lib]
    })
    return lib
  }
  async detach(lib:Library) {
    await this.index.change(({ data }) => {
      if (this.get(lib.id).revision !== lib.revision) throw Error('STALE_PLAN')
      data.libraries = data.libraries.filter(l => l.id !== lib.id)
    })
  }
  async remote(lib:Library,signal:AbortSignal) {
    const guard = () => {
      cancelled(signal)
      if (this.get(lib.id).revision !== lib.revision) throw Error('STALE_PLAN')
    }
    guard()
    const store = await this.connect(validate(lib),signal,guard)
    guard()
    if (store.scope !== lib.scope || store.branch !== lib.branch) throw Error('ACCESS_UNVERIFIED')
    return store
  }
  async rememberDate(row:DocumentRow,modified:number) {
    const lib = this.get(row.library)
    if (!Number.isFinite(modified)) throw Error('INVALID_REQUEST')
    await this.index.change(({ resources }) => {
      const replica = resources.find(item => item.id === row.id)?.replicas.find(x => x.provider === 'github' &&
        x.scope === lib.scope && x.branch === lib.branch && x.path === address(lib,row.path))
      if (!replica || replica.blob !== row.version) throw Error('STALE_PLAN')
      replica.modified = modified
    })
  }
  async browse(lib:Library,folder:string,signal:AbortSignal,offline = false) {
    checkPath(folder,true)
    if (this.get(lib.id).revision !== lib.revision) throw Error('STALE_PLAN')
    const key = 'list/'+lib.revision+'/'+folder
    const store = offline ? undefined : await this.remote(lib,signal)
    const saved = await this.index.cached(key,store?.head)
    if (!saved && !store) throw Error('OFFLINE')
    const page:Page = saved ? JSON.parse(saved.toString('utf8')) : { head:store!.head,...await store!.list(folder) }
    if (!saved) await this.index.cache(key,page.head,Buffer.from(JSON.stringify(page)))
    const rows:DocumentRow[] = []
    await this.index.change(({ resources,data,cache }) => {
      cancelled(signal)
      const current = data.libraries.find(l => l.id === lib.id)
      if (!this.active() || current?.revision !== lib.revision) throw Error('STALE_PLAN')
      if (store) { current.updated = Date.now(); current.writable = store.capabilities.writable }
      for (const file of page.files) {
        if (!/\.md$/i.test(file.path)) continue
        const entry = identify(resources,lib,file.path,file.version,page.head)
        const work = data.work.find(w => w.library === lib.id && w.path === file.path)
        const cached = cache.some(item => item.key === documentKey(lib,file.path) && item.version === file.version)
        let state:SyncState = offline ? 'offline' : 'untracked'
        if (work && !offline) {
          const local = readRegular(this.index.storage.resolve(work.file))
          state = compareVersions(work,local?.version.sha,{ blob:file.version })
          if (state === 'both' && work.conflict) state = 'conflict'
          entry.state = state
        }
        entry.cached = cached
        const modified = entry.replicas.find(x => x.scope === lib.scope && x.branch === lib.branch &&
          x.path === address(lib,file.path) && x.blob === file.version)?.modified
        rows.push({ ...file,id:entry.id,library:lib.id,head:page.head,cached,state,modified,
          images:entry.hash ? entry.relations.length : undefined })
      }
      if (!offline) for (const work of data.work) {
        if (work.library !== lib.id || work.path.split('/').slice(0,-1).join('/') !== folder ||
            rows.some(row => row.path === work.path)) continue
        const entry = resources.find(r => r.id === work.id)
        if (entry) entry.state = 'deleted'
        rows.push({ path:work.path,id:work.id,library:lib.id,head:page.head,version:work.blob,
          size:0,cached:false,state:'deleted' })
      }
    })
    this.notify(this.index.read().resources)
    return { rows,folders:page.folders }
  }
}

export function filterDocuments(rows:DocumentRow[],query:string,state:string,sort:'name'|'modified') {
  return rows.filter(row => (!state || row.state === state) && row.path.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a,b) => (sort === 'modified' ? (b.modified ?? 0)-(a.modified ?? 0) : 0) ||
      a.path.localeCompare(b.path,'zh-CN',{ numeric:true }))
}
