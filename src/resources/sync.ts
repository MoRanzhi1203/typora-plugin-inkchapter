import { randomUUID } from 'crypto'
import { digest } from '../infrastructure/document-version-io'
import { baseFile, ensureCopy, markdown, safeContent, workingFile } from './documents'
import type { Documents } from './documents'
import { associate, materialize } from './assets'
import { documentKey } from './libraries'
import type { DocumentRow, WorkingCopy } from './libraries'
import { cancelled, compareVersions } from './model'
import type { Revision, SyncState } from './model'
import type { GitHubStore } from './github-store'
import { LocalStore } from './local-store'
import { errorCode } from './index'

/** Only merge disjoint edits to corresponding complete lines, including their original delimiters. */
export function mergeLines(base:string,local:string,remote:string) {
  const split = (s:string) => s.split(/(?<=\n)/)
  const a = split(base), b = split(local), c = split(remote)
  if (a.length !== b.length || a.length !== c.length) return
  const result:string[] = []
  for (let i = 0; i < a.length; i++) {
    if (b[i] !== a[i] && c[i] !== a[i] && b[i] !== c[i]) return
    result.push(b[i] !== a[i] ? b[i] : c[i])
  }
  return result.join('')
}
export interface Conflict {
  directory:string
  base:string
  local:string
  remote:string
  merged?:string
  blob:string
}
export class Sync {
  constructor(readonly docs:Documents) {}
  private async state(work:WorkingCopy,state:SyncState,conflict?:string) {
    await this.docs.index.change(({ data,resources }) => {
      const current = data.work.find(w => w.file === work.file)
      const entry = resources.find(x => x.id === work.id)
      if (!current || !entry || current.blob !== work.blob) throw Error('STALE_PLAN')
      if (conflict) current.conflict = conflict
      entry.state = state
    })
  }
  async inspect(row:DocumentRow,signal:AbortSignal) {
    const work = this.docs.work(row)
    if (!work) throw Error('MISSING_FILE')
    const lib = this.docs.libraries.get(row.library)
    const bytes = this.docs.local(this.docs.location(work))
    const store = await this.docs.libraries.remote(lib,signal)
    const remote = await store.stat(work.path)
    const state = compareVersions(work,digest(bytes),remote && { blob:remote.version })
    return { work,lib,bytes,store,remote,state }
  }
  private async attachments(work:WorkingCopy,bytes:Buffer,store:GitHubStore,signal:AbortSignal,done:(step:string)=>Promise<void>) {
    const file = workingFile(work).split('/')
    if (file.length < 4) throw Error('INDEX_INVALID')
    return materialize(markdown(bytes),work.path,store,signal,done,{
      local:this.docs.index.storage,prefix:file.slice(0,3).join('/'),working:file.slice(3).join('/'),
    },this.docs.index)
  }
  async sync(row:DocumentRow,signal:AbortSignal) {
    const lib = this.docs.libraries.get(row.library)
    return this.docs.index.transaction('同步',documentKey(lib,row.path),signal,async done => {
      const initial = this.docs.work(row)
      if (!initial) throw Error('MISSING_FILE')
      await this.state(initial,'syncing')
      try {
        const { work,bytes,store,remote,state } = await this.inspect(row,signal)
        if (!remote || state === 'clean') {
          await this.state(work,state)
          return state
        }
        const guard = () => {
          cancelled(signal)
          if (digest(this.docs.local(this.docs.location(work))) !== digest(bytes)) throw Error('LOCAL_CONFLICT')
        }
        if (state === 'local') {
          safeContent(markdown(bytes))
          // Sync publishes only the reviewed Markdown. A new local image needs explicit upload.
          const plan = await this.attachments(work,bytes,store,signal,done)
          guard()
          const saved = await store.put(row.path,bytes,work.blob,guard)
          await done('远端已更新 '+saved.version)
          await this.docs.record(lib,store,saved,bytes,row.id,work)
          await associate(this.docs.index,row.id,lib,row.path,plan,'original')
          return 'clean'
        }
        const next = await store.read(row.path,remote.version)
        safeContent(markdown(next))
        guard()
        if (state === 'both' && digest(next) !== digest(bytes)) {
          const folder = 'recovery/'+randomUUID()
          const base = await this.docs.index.storage.read(baseFile(work.hash),work.hash)
          for (const [name,payload] of [['base',base],['local',bytes],['remote',next]] as const)
            await this.docs.index.storage.put(folder+'/'+name+'.md',payload)
          await this.docs.index.storage.put(folder+'/version',Buffer.from(remote.version))
          await this.state(work,'conflict',folder)
          await done('三份冲突副本已保存')
          return 'conflict'
        }
        if (digest(next) !== digest(bytes) && this.docs.host.active(this.docs.location(work))) {
          await this.state(work,'remote')
          return 'remote'
        }
        const plan = await this.attachments(work,next,store,signal,done)
        guard()
        if (digest(next) !== digest(bytes)) {
          if (this.docs.host.active(this.docs.location(work))) throw Error('BUSY')
          await ensureCopy(this.docs.index.storage,baseFile(work.hash),bytes)
          guard()
          await this.docs.index.storage.put(workingFile(work),next,work.hash)
          await done('本地已更新')
        }
        await this.docs.record(lib,store,remote,next,row.id,work)
        await associate(this.docs.index,row.id,lib,row.path,plan,'original')
        return 'clean'
      } catch (e) {
        const code = errorCode(e)
        await this.state(initial,['GITHUB_NETWORK_ERROR','GITHUB_TIMEOUT'].includes(code) ? 'offline' :
          code === 'REMOTE_CONFLICT' ? 'conflict' : 'failed')
        throw e
      }
    })
  }
  async conflict(row:DocumentRow):Promise<Conflict> {
    const directory = this.docs.work(row)?.conflict
    if (!directory || !/^recovery\/[a-f0-9-]+$/.test(directory)) throw Error('MISSING_FILE')
    const read = async (file:string) => markdown(await this.docs.index.storage.read(directory+'/'+file))
    const [base,local,remote,blob] = await Promise.all(['base.md','local.md','remote.md','version'].map(read))
    return { directory,base,local,remote,blob,merged:mergeLines(base,local,remote) }
  }
  async resolve(row:DocumentRow,choice:'local'|'remote'|'merged',signal:AbortSignal,preview?:Conflict) {
    const lib = this.docs.libraries.get(row.library)
    return this.docs.index.transaction('处理冲突',documentKey(lib,row.path),signal,async done => {
      const proof = await this.conflict(row), { work,store,remote,bytes } = await this.inspect(row,signal)
      if (preview && (proof.directory !== preview.directory || proof.blob !== preview.blob ||
          proof.local !== preview.local || proof.remote !== preview.remote || proof.base !== preview.base ||
          proof[choice] !== preview[choice])) throw Error('STALE_PLAN')
      const selected = proof[choice]
      if (selected === undefined || remote?.version !== proof.blob || digest(proof.local) !== digest(bytes) ||
          work.hash !== digest(proof.base)) throw Error('STALE_PLAN')
      if (digest(await store.read(row.path,proof.blob)) !== digest(proof.remote)) throw Error('STALE_PLAN')
      const next = Buffer.from(selected)
      safeContent(selected)
      const guard = () => {
        cancelled(signal)
        if (digest(this.docs.local(this.docs.location(work))) !== digest(proof.local)) throw Error('LOCAL_CONFLICT')
      }
      if (selected !== proof.local && this.docs.host.active(this.docs.location(work))) throw Error('BUSY')
      const plan = await this.attachments(work,next,store,signal,done)
      guard()
      const saved = choice === 'remote' ? remote : await store.put(row.path,next,proof.blob,guard)
      await done('目标版本 '+saved.version)
      guard()
      if (selected !== proof.local && this.docs.host.active(this.docs.location(work))) throw Error('BUSY')
      if (selected !== proof.local) await this.docs.index.storage.put(workingFile(work),next,digest(proof.local))
      await this.docs.record(lib,store,saved,next,row.id,work)
      await associate(this.docs.index,row.id,lib,row.path,plan,'original')
    })
  }
  async versions(row:DocumentRow,signal:AbortSignal,page = 1) {
    const lib = this.docs.libraries.get(row.library), store = await this.docs.libraries.remote(lib,signal)
    return { store,items:await store.history(row.path,page) }
  }
  async historical(row:DocumentRow,store:GitHubStore,version:Revision,directory?:string) {
    const bytes = await store.at(version).read(row.path)
    const text = markdown(bytes)
    if (directory) {
      safeContent(text)
      await new LocalStore(directory).put(version.commit.slice(0,12)+'-'+row.path.split('/').pop(),bytes)
    }
    return text
  }
  async restore(row:DocumentRow,store:GitHubStore,version:Revision,signal:AbortSignal) {
    const text = await this.historical(row,store,version)
    const lib = this.docs.libraries.get(row.library)
    return this.docs.publish({ lib,file:row.path,expected:row.version },Buffer.from(text),signal,() => cancelled(signal),row.id)
  }
}
