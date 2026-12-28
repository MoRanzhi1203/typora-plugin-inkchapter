import * as path from 'path'
import { randomUUID } from 'crypto'
import { asBytes, digest } from '../infrastructure/document-version-io'
import { decodeProjectMarkdown } from '../image-management/image-project-scan'
import { gitBlob } from '../image-management/github-resources'
import { associate, deliver, materialize } from './assets'
import type { AssetPlan, PublicUpload } from './assets'
import type { Delivery } from './model'
import { address, documentKey, identify } from './libraries'
import type { DocumentRow, Libraries, Library, LibraryData, WorkingCopy } from './libraries'
import { LocalStore, readRegular } from './local-store'
import { fileKey } from '../infrastructure/document-file-watch'
import { cancelled, checkPath, checkSize, compareVersions } from './model'
import type { Version } from './model'
import type { GitHubStore } from './github-store'

export function markdown(bytes:Buffer) {
  checkSize(bytes.length)
  return decodeProjectMarkdown(asBytes(bytes))
}
export function documentPath(file:string) {
  if (!/\.md$/i.test(checkPath(file))) throw Error('INVALID_PATH')
  return file
}
export function safeContent(text:string) {
  if (/(?:github_pat_|gh[pousr]_|sk-(?:proj-)?)[\w-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:password|token|api[_-]?key|authorization)\s*[:=]\s*["']?[\w./+-]{8,}|https?:\/\/[^/\s]+:[^/\s]+@|(?:file:\/\/|\b[a-z]:[\\/]|\/(?:Users|home)\/)[^\s]*|<\s*(?:script|iframe|embed|object|base|link|style|form|meta)\b|<[^>]+\son[a-z]+\s*=|(?:javascript|vbscript)\s*:/i.test(text))
    throw Error('UNSAFE_CONTENT')
}
export interface Host {
  check(file:string,bytes:Buffer):void
  open(file:string):Promise<void>
  active(file:string):boolean
}
export type Choice = { lib:Library; file:string; expected?:string }
export const baseFile = (hash:string) => {
  if (!/^[a-f0-9]{64}$/.test(hash)) throw Error('INDEX_INVALID')
  return 'bases/'+hash+'.md'
}
export async function ensureCopy(store:LocalStore,file:string,bytes:Buffer) {
  const old = await store.stat(file)
  if (!old) return store.put(file,bytes)
  if (old.version !== digest(bytes)) throw Error('LOCAL_CONFLICT')
  return old
}
export function workingFile(work:WorkingCopy) {
  const [area,identity,copy] = work.file.split('/')
  if (area !== 'work' || !/^[\w-]+$/.test(work.id) || !/^[a-f0-9-]{16,36}$/.test(copy) ||
      (identity !== work.id && identity !== digest(work.id).slice(0,16))) throw Error('INDEX_INVALID')
  return documentPath(work.file)
}

/** A native folder switch can reload the plugin before the user reopens the panel. */
export function managedStatus(root:string,file:string | undefined | null) {
  if (!file || !fileKey(file).startsWith(fileKey(path.join(root,'work'))+path.sep)) return
  const sample = readRegular(path.join(root,'catalog.json'))
  if (!sample) return
  const catalog = JSON.parse(sample.bytes.toString('utf8')) as { schema:number; data:LibraryData }
  if (catalog.schema !== 1) throw Error('INDEX_INVALID')
  const work = catalog.data.work.find(w => fileKey(path.join(root,workingFile(w))) === fileKey(file))
  if (!work) return
  const library = catalog.data.libraries.find(l => l.id === work.library)
  return { library:library?.name, path:work.path, pending:readRegular(path.resolve(file))?.version.sha !== work.hash }
}

export class Documents {
  constructor(readonly libraries:Libraries,readonly host:Host) {}
  get index() { return this.libraries.index }
  work(row:DocumentRow) {
    return this.index.read().data.work.find(w => w.id === row.id && w.library === row.library && w.path === row.path)
  }
  location(work:WorkingCopy) { return this.index.storage.resolve(workingFile(work)) }
  async current(row:DocumentRow,signal:AbortSignal) {
    const lib = this.libraries.get(row.library)
    const store = await this.libraries.remote(lib,signal)
    const current = await store.stat(documentPath(row.path))
    if (!current || current.version !== row.version) throw Error('REMOTE_CONFLICT')
    return { lib,store,current }
  }
  async content(row:DocumentRow,signal:AbortSignal,offline = false) {
    const lib = this.libraries.get(row.library)
    const key = documentKey(lib,row.path)
    const cache = await this.index.cached(key,row.version)
    if (cache && gitBlob(cache) === row.version) return cache
    if (offline) throw Error('OFFLINE')
    const { store } = await this.current(row,signal)
    const bytes = await store.read(row.path,row.version)
    markdown(bytes)
    await this.index.cache(key,row.version,bytes)
    return bytes
  }
  local(file:string) {
    documentPath(path.basename(file))
    const sample = readRegular(file)
    if (!sample) throw Error('MISSING_FILE')
    markdown(sample.bytes)
    this.host.check(file,sample.bytes)
    return sample.bytes
  }
  async upload(target:Choice,file:string,plan:AssetPlan,delivery:Delivery,signal:AbortSignal,publish?:PublicUpload) {
    const guard = () => {
      cancelled(signal)
      if (markdown(this.local(file)) !== plan.source) throw Error('STALE_PLAN')
    }
    guard()
    return this.publish(target,Buffer.from(plan.source),signal,guard,undefined,{ plan,delivery,publish })
  }
  async publish(target:Choice,bytes:Buffer,signal:AbortSignal,guard:()=>void,id?:string,
    upload?:{ plan:AssetPlan; delivery:Delivery; publish?:PublicUpload }) {
    const { lib,file,expected } = target
    documentPath(file)
    if (!upload || ['original','text'].includes(upload.delivery)) safeContent(markdown(bytes))
    else {
      const preview = upload.plan.rows.reduceRight((s,{ref}) => s.slice(0,ref.tokenStart)+s.slice(ref.tokenEnd),upload.plan.source)
      safeContent(preview)
    }
    const key = documentKey(lib,file)
    return this.index.transaction(expected ? '更新' : '上传',key,signal,async done => {
      const store = await this.libraries.remote(lib,signal)
      if ((await store.stat(file))?.version !== expected) throw Error('REMOTE_CONFLICT')
      guard()
      cancelled(signal)
      if (upload) {
        const next = await deliver(upload.plan,upload.delivery,file,store,signal,guard,done,upload.publish)
        safeContent(next)
        bytes = Buffer.from(next)
      }
      const saved = await store.put(file,bytes,expected,guard)
      await done('正文 '+saved.version)
      const row = await this.record(lib,store,saved,bytes,id)
      if (upload) await associate(this.index,row.id,lib,file,upload.plan,upload.delivery)
      return row
    })
  }
  async record(lib:Library,store:GitHubStore,saved:Version,bytes:Buffer,id?:string,work?:WorkingCopy) {
    if (saved.version !== gitBlob(bytes)) throw Error('READBACK_FAILED')
    const hash = digest(bytes), key = documentKey(lib,saved.path)
    await this.index.cache(key,saved.version,bytes)
    if (work) await ensureCopy(this.index.storage,baseFile(hash),bytes)
    let row!:DocumentRow
    await this.index.change(({ resources,data }) => {
      if (this.libraries.get(lib.id).revision !== lib.revision) throw Error('STALE_PLAN')
      const entry = identify(resources,lib,saved.path,saved.version,store.head,id)
      const replica = entry.replicas.find(x => x.scope === lib.scope && x.branch === lib.branch && x.path === address(lib,saved.path))!
      replica.hash = hash
      entry.hash = hash
      entry.cached = true
      entry.modified = Date.now()
      if (work) {
        const previous = data.work.find(w => w.library === lib.id && w.path === saved.path)
        if (previous && previous.file !== work.file) throw Error('LOCAL_CONFLICT')
        Object.assign(work,{ hash,blob:saved.version,commit:store.head,conflict:undefined })
        data.work = [...data.work.filter(w => w !== previous),work]
        entry.replicas = entry.replicas.filter(x => x.provider !== 'working' || x.path !== work.file)
        entry.replicas.push({ provider:'working',scope:lib.id,path:work.file,hash,available:true })
        entry.state = 'clean'
      }
      row = { ...saved,library:lib.id,id:entry.id,head:store.head,state:entry.state,cached:true,modified:entry.modified }
    })
    this.libraries.notify(this.index.read().resources)
    return row
  }
  async download(row:DocumentRow,signal:AbortSignal,directory?:string) {
    const lib = this.libraries.get(row.library), old = this.work(row)
    if (old && !directory) {
      const actual = this.location(old)
      if (!readRegular(actual)) throw Error('MISSING_FILE')
      return actual
    }
    return this.index.transaction(directory?'下载':'工作副本',documentKey(lib,row.path),signal,async done => {
      const { store,current } = await this.current(row,signal)
      const bytes = await store.read(row.path,current.version)
      safeContent(markdown(bytes))
      const files = directory ? new LocalStore(directory,signal) : this.index.storage
      // Keep room for content-addressed image names under the Windows renderer path limit.
      const prefix = directory ? '' : 'work/'+digest(row.id).slice(0,16)+'/'+randomUUID().replace(/-/g,'').slice(0,16)
      const file = path.posix.join(prefix,row.path)
      if (prefix && process.platform === 'win32' && files.resolve(file).length >= 260) throw Error('HOST_PATH_LIMIT')
      if (await files.stat(file)) throw Error('LOCAL_CONFLICT')
      const plan = await materialize(markdown(bytes),row.path,store,signal,done,{ local:files,prefix },this.index)
      cancelled(signal)
      await files.put(file,bytes)
      await done('本地正文 '+digest(bytes))
      const work = directory ? undefined : { id:row.id,library:lib.id,path:row.path,file,hash:digest(bytes),blob:row.version,commit:store.head }
      await this.record(lib,store,current,bytes,row.id,work)
      await associate(this.index,row.id,lib,row.path,plan,'original')
      return files.resolve(file)
    })
  }
  async open(row:DocumentRow,signal:AbortSignal) {
    const file = await this.download(row,signal)
    cancelled(signal)
    this.libraries.get(row.library)
    await this.host.open(file)
    return file
  }
  async remove(row:DocumentRow,signal:AbortSignal) {
    const lib = this.libraries.get(row.library)
    await this.index.transaction('删除文档',documentKey(lib,row.path),signal,async done => {
      const { store } = await this.current(row,signal)
      await store.remove(row.path,row.version)
      await done('远端删除 '+store.head)
      await this.markRemoved(row,lib)
    })
  }
  async markRemoved(row:DocumentRow,lib:Library) {
    await this.index.change(({ resources }) => {
      const item = resources.find(x => x.id === row.id)
      if (!item) return
      const target = item.replicas.find(x => x.scope === lib.scope && x.branch === lib.branch && x.path === address(lib,row.path))
      if (target?.blob === row.version) target.available = false
      item.state = 'deleted'
    })
  }
  async move(row:DocumentRow,target:Choice,signal:AbortSignal,copyOnly = false) {
    const source = this.libraries.get(row.library)
    const dest = documentPath(target.file)
    if (documentKey(source,row.path) === documentKey(target.lib,dest)) throw Error('INVALID_REQUEST')
    const checkDestination = () => {
      if (this.index.read().data.work.some(w => w.library === target.lib.id && w.path === dest)) throw Error('LOCAL_CONFLICT')
    }
    checkDestination()
    return this.index.transaction(copyOnly?'复制':'移动',documentKey(source,row.path),signal,async done => {
      const { store } = await this.current(row,signal)
      const bytes = await store.read(row.path,row.version)
      safeContent(markdown(bytes))
      const other = await this.libraries.remote(target.lib,signal)
      if (await other.stat(dest)) throw Error('REMOTE_CONFLICT')
      const plan = await materialize(markdown(bytes),row.path,store,signal,done,{ remote:other,file:dest },this.index)
      const saved = await other.put(dest,bytes)
      await done('目标已创建 '+saved.version)
      if (digest(await other.read(dest,saved.version)) !== digest(bytes)) throw Error('READBACK_FAILED')
      await done('目标已校验')
      const next = await this.record(target.lib,other,saved,bytes,row.id)
      await associate(this.index,row.id,target.lib,dest,plan,'original')
      if (!copyOnly) {
        const fresh = await this.current(row,signal)
        const targetNow = await this.libraries.remote(target.lib,signal)
        if ((await targetNow.stat(dest))?.version !== saved.version) throw Error('REMOTE_CONFLICT')
        checkDestination()
        await fresh.store.remove(row.path,row.version)
        await done('源文档已删除')
        await this.markRemoved(row,source)
        await this.index.change(({ data,resources }) => {
          const work = data.work.find(w => w.library === source.id && w.path === row.path)
          if (data.work.some(w => w.library === target.lib.id && w.path === dest)) throw Error('LOCAL_CONFLICT')
          if (work) { work.library = target.lib.id; work.path = dest }
          const item = resources.find(r => r.id === row.id)
          if (item) item.state = work
            ? compareVersions(work,readRegular(this.location(work))?.version.sha,{ blob:saved.version })
            : 'untracked'
        })
      }
      return next
    })
  }
}
