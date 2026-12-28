import * as fs from 'fs'
import * as path from 'path'
import { randomUUID } from 'crypto'
import { digest } from '../infrastructure/document-version-io'
import { directory, LocalStore, readRegular } from './local-store'
import { cancelled, query } from './model'
import type { Query, Resource } from './model'

interface Operation {
  id:string
  kind:string
  target:string
  started:number
  pid?:number
  done:string[]
  state:'running'|'failed'|'cancelled'|'complete'
  error?:string
}
interface CacheEntry { key:string; hash:string; bytes:number; touched:number; version:string }
export interface Catalog<T> {
  schema:1
  resources:Resource[]
  operations:Operation[]
  cache:CacheEntry[]
  data:T
}

const known = /^(?:GITHUB_(?:LIMIT|AUTH|BRANCH|NETWORK_ERROR|TIMEOUT|RESOURCE|REPOSITORY|DIRECTORY|WRITE_UNKNOWN|READ_DENIED|RESPONSE_TOO_LARGE)|LOCAL_CONFLICT|REMOTE_CONFLICT|INVALID_PATH|HOST_PATH_LIMIT|LIMIT_EXCEEDED|ACCESS_UNVERIFIED|CANCELLED|REMOTE_READ_ONLY|READBACK_FAILED|VISIBILITY_CHANGED|MISSING_FILE|UNSUPPORTED_MARKDOWN_ENCODING|STALE_PLAN|UNSAFE_CONTENT|ASSET_MISSING|NOT_CONNECTED|INDEX_INVALID|INDEX_BUSY|UNSAVED|INVALID_REQUEST|UNSUPPORTED_IMAGE|CONFLICT|OFFLINE|PARTIAL|BUSY)$/
export function errorCode(error:unknown) {
  const reason = error instanceof Error ? error.message : ''
  if (known.test(reason)) return reason
  return ['EEXIST','EPERM','EBUSY','EACCES'].includes((error as NodeJS.ErrnoException)?.code ?? '') ? 'BUSY' : 'IO_FAILED'
}

export function operationError(error:unknown,signal:AbortSignal) {
  const code = errorCode(error)
  return signal.aborted && code !== 'GITHUB_WRITE_UNKNOWN' ? 'CANCELLED' : code
}

/** Independent renderers compare the complete disk version before publication.
 * Cache objects are disposable. Work, bases and recovery copies are outside cache/. */
export class ResourceIndex<T> {
  readonly storage:LocalStore
  private tail = Promise.resolve()
  constructor(readonly root:string, private initial:()=>T, private quota = 64 * 1024 * 1024) {
    this.storage = new LocalStore(directory(root,true))
  }
  private snapshot() {
    const sample = readRegular(this.storage.resolve('catalog.json'))
    if (!sample) return { version:undefined, value:{ schema:1, resources:[], cache:[], operations:[], data:this.initial() } as Catalog<T> }
    const value:Catalog<T> = JSON.parse(sample.bytes.toString('utf8'))
    if (value?.schema !== 1 || !Array.isArray(value.resources) || !Array.isArray(value.operations) ||
        !Array.isArray(value.cache) || !value.data) throw Error('INDEX_INVALID')
    return { version:sample.version.sha, value }
  }
  read() { return this.snapshot().value }
  find(filter:Query) { return query(this.read().resources,filter) }
  change(update:(draft:Catalog<T>)=>void) {
    const task = this.tail.then(async () => {
      const { value,version } = this.snapshot()
      update(value)
      const bytes = Buffer.from(JSON.stringify(value))
      try { await this.storage.put('catalog.json',bytes,version) }
      catch (e) { if (errorCode(e) === 'LOCAL_CONFLICT') throw Error('INDEX_BUSY'); throw e }
    })
    this.tail = task.catch(() => {})
    return task
  }
  async transaction<R>(kind:string,target:string,signal:AbortSignal,
    run:(checkpoint:(step:string)=>Promise<void>)=>Promise<R>) {
    cancelled(signal)
    const id = randomUUID()
    await this.change(draft => {
      if (draft.operations.some(item => item.state === 'running' && item.target === target)) throw Error('BUSY')
      const completed = draft.operations.filter(item => item.state === 'complete').slice(-49)
      draft.operations = [...draft.operations.filter(item => item.state !== 'complete'),...completed,
        { id,kind,target,started:Date.now(),pid:process.pid,state:'running',done:[] }]
    })
    const update = (apply:(item:Operation)=>void) => this.change(draft => {
      const item = draft.operations.find(row => row.id === id)
      if (item?.state !== 'running') throw Error('STALE_PLAN')
      apply(item)
    })
    try {
      const result = await run(async step => {
        await update(item => { item.done.push(step) })
        cancelled(signal)
      })
      await update(item => { item.state = 'complete' })
      return result
    } catch (e) {
      await update(item => {
        item.state = signal.aborted ? 'cancelled' : 'failed'
        item.error = operationError(e,signal)
      })
      throw e
    }
  }
  /** Explicit reconciliation, never replay an in-flight remote mutation. */
  async acknowledge(id:string) {
    await this.change(draft => {
      const item = draft.operations.find(op => op.id === id)
      if (!item) throw Error('STALE_PLAN')
      if (item.state === 'running' && item.pid) {
        let alive = true
        try { process.kill(item.pid,0) } catch (error) { alive = (error as NodeJS.ErrnoException).code !== 'ESRCH' }
        if (alive) throw Error('BUSY')
      }
      item.state = 'complete'
    })
  }
  private object(hash:string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw Error('INDEX_INVALID')
    return 'cache/' + hash
  }
  async cached(key:string, version?:string) {
    const item = this.read().cache.find(entry => entry.key === key)
    if (!item || (version !== undefined && version !== item.version)) return
    try { return await this.storage.read(this.object(item.hash),item.hash) }
    catch { return undefined }
  }
  async cache(key:string, version:string, bytes:Buffer) {
    if (bytes.length > this.quota) return
    const hash = digest(bytes), file = this.object(hash)
    const current = await this.storage.stat(file)
    if (current?.version !== hash) {
      try { await this.storage.put(file,bytes,current?.version) }
      catch (error) {
        // Another list can publish the same content-addressed object between stat and create.
        if (errorCode(error) !== 'LOCAL_CONFLICT' || (await this.storage.stat(file))?.version !== hash) throw error
      }
    }
    await this.evict(key,{ key,version,hash,bytes:bytes.length,touched:Date.now() })
  }
  async evict(key:string, add?:CacheEntry) {
    const removed = new Set<string>()
    await this.change(draft => {
      const entries = draft.cache.filter(item => item.key !== key)
      for (const item of draft.cache) if (item.key === key) removed.add(item.hash)
      if (add) entries.push(add)
      let total = entries.reduce((sum,item) => sum + item.bytes,0)
      while (total > this.quota || entries.length > 2048) {
        const first = entries.shift()!
        total -= first.bytes
        removed.add(first.hash)
      }
      draft.cache = entries
      for (const item of entries) removed.delete(item.hash)
    })
    for (const hash of removed) {
      const target = this.storage.resolve(this.object(hash))
      if (fs.existsSync(path.dirname(target)) && readRegular(target)?.version.sha === hash &&
        !this.read().cache.some(entry => entry.hash === hash)) fs.unlinkSync(target)
    }
  }
}
