import { randomUUID } from 'crypto'
import type { ImageAssetRecord } from '../image-management/image-asset-index'

export type ResourceKind = 'markdown' | 'image'
export type SyncState = 'untracked' | 'clean' | 'local' | 'remote' | 'both' | 'syncing' | 'failed' | 'conflict' | 'offline' | 'deleted'
export type Delivery = 'original' | 'project' | 'public' | 'embedded' | 'text'
export interface Replica {
  provider: 'working' | 'project' | 'library' | 'github' | 'offline' | 'cache'
  scope: string
  branch?: string
  path: string
  hash?: string
  blob?: string
  commit?: string
  modified?: number
  available: boolean
}
export interface Relation {
  id: string
  reference: string
  form: 'relative' | 'absolute' | 'url' | 'inline'
  available: boolean
  remote: boolean
  required: boolean
  duplicate: boolean
}
export interface Resource {
  id: string
  kind: ResourceKind
  hash?: string
  created: number
  modified: number
  replicas: Replica[]
  relations: Relation[]
  state: SyncState
  cached: boolean
}
export function resource(kind: ResourceKind, id: string = randomUUID()): Resource {
  const now = Date.now()
  return { id, kind, created:now, modified:now, replicas:[], relations:[], state:'untracked', cached:false }
}

/** Project the existing gallery without migrating it or treating a cache as an original. */
export function galleryResource(item: ImageAssetRecord): Resource {
  return { ...resource('image',item.assetId), hash:item.sha256, created:Date.parse(item.createdAt),
    modified:Date.parse(item.updatedAt), cached:item.locations.some(l => l.type === 'cache' && l.availability === 'available'),
    replicas:item.locations.map(l => ({ provider:l.type, scope:l.remoteProfileId ?? l.bindingId ?? '',
      branch:l.remoteBranch ?? undefined, path:l.remotePath ?? l.locator, hash:l.sha256,
      blob:l.remoteVersion ?? undefined, available:l.availability === 'available' })) }
}

export type Query = Partial<Pick<Resource,'id'|'kind'|'hash'|'state'|'cached'>> & {
  path?:string; scope?:string; related?:string; branch?:string
}
export function query(resources: readonly Resource[], q:Query) {
  return resources.filter(item =>
    (!q.id || item.id === q.id) && (!q.kind || item.kind === q.kind) &&
    (!q.hash || item.hash === q.hash || item.replicas.some(x => x.hash === q.hash)) &&
    (!q.state || item.state === q.state) && (q.cached == null || item.cached === q.cached) &&
    (!q.related || item.relations.some(x => x.id === q.related)) &&
    (!(q.path || q.scope || q.branch) || item.replicas.some(x =>
      (!q.path || x.path === q.path) && (!q.scope || x.scope === q.scope) && (!q.branch || x.branch === q.branch))))
}

export function compareVersions(base: { hash:string; blob:string } | undefined, local:string | undefined,
  remote: { blob:string; hash?:string } | undefined): SyncState {
  if (!base) return 'untracked'
  if (!remote) return 'deleted'
  if (!local) return 'failed'
  if (local === remote.hash) return 'clean'
  const changed = remote.blob !== base.blob
  return local === base.hash ? changed ? 'remote' : 'clean' : changed ? 'both' : 'local'
}

export type Version = { path:string; size:number; version:string }
export type Revision = { commit:string; tree:string; date:string; message:string }
export interface ResourceStore {
  readonly capabilities: { writable:boolean; history:boolean; remove:boolean; atomicMove:boolean }
  list(directory:string):Promise<{ files:Version[]; folders:string[] }>
  stat(file:string):Promise<Version | undefined>
  read(file:string, expected?:string):Promise<Buffer>
  /** Absence of a version always means create-only. */
  put(file:string, bytes:Buffer, expected?:string):Promise<Version>
  remove?(file:string, expected:string):Promise<void>
  history?(file:string, page:number):Promise<Revision[]>
}

export function checkPath(value:string, directory = false) {
  if (!value && directory) return value
  if (!value || value.length > 2048 || value.split('/').some(part => !part || part.length > 255 ||
    part.startsWith('.') || /[. ]$/.test(part) || part.trim() !== part ||
    /[\\:*?"<>|#%\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(part) ||
    /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) throw Error('INVALID_PATH')
  return value
}
export const limit = 8 * 1024 * 1024
export function checkSize(bytes:number) {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > limit) throw Error('LIMIT_EXCEEDED')
}
export function cancelled(signal?:AbortSignal) {
  if (signal?.aborted) throw Error('CANCELLED')
}
