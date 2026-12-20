import type { RepositoryAccess,RepositoryChoice } from '../image-management/repository-access'
import type { RemoteItem } from '../image-management/github-resources'
import { inspect } from '../image-management/image-validation'
import { opaque,Refusal } from './document'
import { sha } from './local-target'
import type { Args,TaskTool } from './protocol'
import type { TaskPlan } from './tasks'

type Listed = { generation:number; expires:number; item:RemoteItem; choice:RepositoryChoice }
const denied = ():never => { throw new Refusal('ACCESS_UNVERIFIED') }
export function repositoryTool(tool:string) { return tool.endsWith('_repositories') || tool.endsWith('_repository') || tool.endsWith('_repository_file') }

/** Each slot is a local selection, not an index into an arbitrary client list.
 * Expose only approved scopes, filenames and verified, pinned file bytes. */
export class Repositories {
  private choices:RepositoryChoice[]
  private files = new Map<string,Listed>()
  private content?:{ bytes:Buffer; id:string; expires:number }
  constructor(private access:()=>RepositoryAccess|undefined,selected:RepositoryChoice[],private now:()=>number) {
    if (!selected.length || selected.length > 12 || new Set(selected.map(c=>c.slot)).size !== selected.length) denied()
    this.choices = selected.map(c => ({ ...c }))
    this.check()
  }
  check() {
    try {
      const catalog = this.access() ?? denied()
      for (const choice of this.choices) catalog.resolve(choice)
      return catalog
    } catch { return denied() }
  }
  dispose() { this.files.clear(); this.content = undefined }
  private chunk(id:string,offset=0) {
    const content = this.content
    if (!content || id !== content.id || content.expires <= this.now()) throw new Refusal('STALE_PLAN')
    if (offset < 0 || offset >= content.bytes.length) throw new Refusal('INVALID_REQUEST')
    const end = Math.min(content.bytes.length,offset+18432)
    return { offset,base64:content.bytes.subarray(offset,end).toString('base64'),nextOffset:end < content.bytes.length ? end : null }
  }
  plan(tool:TaskTool,args:Args,generation:number):TaskPlan {
    const catalog = this.check()
    const scopes = tool === 'inkchapter_list_repositories', reading = tool === 'inkchapter_read_repository_file'
    const selected = reading ? this.files.get(args.resourceId!) : undefined
    if (reading && (!selected || selected.generation !== generation || selected.expires <= this.now())) throw new Refusal('STALE_PLAN')
    const choice = selected?.choice ?? this.choices.find(c => c.slot === args.slot)
    if (!scopes && !choice) throw new Refusal('PERMISSION_DENIED')
    return { preview:() => ({ title:'GitHub 只读检查',lines:[],canRun:true }),run:async ctx => {
      const check = () => { ctx.check(); this.check() }
      check()
      if (scopes) {
        const items = this.choices.map(c => {
          const p = catalog.resolve(c)
          return { slot:c.slot,repository:p.owner+'/'+p.repository,branch:p.branch || null,directory:p.remoteDirectory,auth:c.cli ? 'cli' : 'stored' }
        })
        ctx.verified({ result:'REPOSITORY_SCOPES',details:{ items } })
        return
      }
      try {
        const auth = choice ?? denied(), profile = catalog.resolve(auth), api = catalog.client(auth,ctx.signal,check)
        const configured = await catalog.status(auth)
        check()
        if (configured === false) {
          if (tool !== 'inkchapter_check_repository') return denied()
          ctx.verified({ result:'CREDENTIAL_MISSING',details:{ configured,reachable:false } })
          return
        }
        const repo = await api.repository(profile)
        const details = { slot:auth.slot,configured,branch:repo.branch,visibility:repo.private ? 'private' : 'public',
          pushReported:repo.writable,commit:repo.commit }
        if (reading) {
          const { item } = selected!
          if (repo.id !== item.repo.id || repo.commit !== item.repo.commit || repo.branch !== item.repo.branch || repo.private !== item.repo.private)
            throw new Refusal('RESOURCE_CHANGED')
          const { bytes } = await api.read(repo,item.path,item.blob)
          if (item.size !== bytes.length) throw new Refusal('RESOURCE_CHANGED')
          const format = item.kind === 'image' ? inspect(bytes).format : 'markdown'
          if (format === 'markdown' && new TextDecoder('utf-8',{ fatal:true }).decode(bytes).includes('\0')) return denied()
          check()
          const id = opaque()
          this.content = { bytes,id,expires:this.now()+180000 }
          ctx.verified({ result:'REPOSITORY_FILE_VERIFIED',bytes:bytes.length,sha256:sha(new Uint8Array(bytes)),details:{ ...details,format } })
          return { chunk:offset => this.chunk(id,offset) }
        }
        if (tool === 'inkchapter_check_repository') {
          await api.checkDirectory(repo)
          check()
          ctx.verified({ result:'REPOSITORY_READ_VERIFIED',details:{ ...details,directoryReadable:true } })
          return
        }
        if (tool !== 'inkchapter_list_repository') return denied()
        const entries = await api.list(repo)
        check()
        if (entries.length > 512 || entries.some(e => e.size < 0 || Buffer.byteLength(e.path) > 512)) throw new Refusal('LIMIT_EXCEEDED')
        for (const [id,row] of this.files) if (row.choice.slot === auth.slot || row.expires <= this.now()) this.files.delete(id)
        const expires = this.now()+180000
        const items = entries.map(item => {
          const resourceId = opaque()
          this.files.set(resourceId,{ choice:auth,generation,expires,item })
          return { resourceId,group:auth.slot,name:item.path,bytes:item.size,kind:item.kind,state:details.visibility }
        })
        ctx.verified({ result:'REPOSITORY_LIST_VERIFIED',details,expiresAt:expires })
        return { items }
      } catch (error) {
        if (error instanceof Refusal) throw error
        check()
        return denied()
      }
    } }
  }
}
