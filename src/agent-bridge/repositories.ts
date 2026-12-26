import type { RepositoryAccess,RepositoryChoice } from '../image-management/repository-access'
import type { Repository } from '../image-management/github-resources'
import { inspect } from '../image-management/image-validation'
import { opaque,Refusal } from './document'
import { sha } from './local-target'
import type { Args,TaskTool } from './protocol'
import type { TaskPlan,TaskServices } from './tasks'
import { SelectedDownload } from './selected-download'
import { SelectedUpload } from './selected-upload'
import { RepositoryWrites,type Listed } from './repository-write'

const denied = ():never => { throw new Refusal('ACCESS_UNVERIFIED') }
export function repositoryTool(tool:string) { return tool.endsWith('_dual_links') || tool.endsWith('_image_localization') || tool.endsWith('_image_download') || tool.endsWith('_image_upload') || tool === 'inkchapter_plan_repository_create' || tool === 'inkchapter_plan_repository_update' || tool.endsWith('_repository_share') || tool.endsWith('_repositories') || tool.endsWith('_repository') || tool.endsWith('_repository_file') }

/** Each slot is a local selection, not an index into an arbitrary client list.
 * Expose only approved scopes, filenames and verified, pinned file bytes. */
export class Repositories {
  private writes:RepositoryWrites
  readonly uploads:SelectedUpload
  readonly downloads:SelectedDownload
  private share?:{ name:string; ids:string[]; choice:RepositoryChoice; repo:Repository; id:string; hash:string;
    expires:number; version:string; generation:number; baseline:string }
  private choices:RepositoryChoice[]
  private files = new Map<string,Listed>()
  private content?:{ bytes:Buffer; id:string; expires:number }
  constructor(private access:()=>RepositoryAccess|undefined,selected:RepositoryChoice[],private now:()=>number,private privateOnly=false) {
    if (!selected.length || selected.length > 12 || new Set(selected.map(c=>c.slot)).size !== selected.length) denied()
    this.choices = selected.map(c => ({ ...c }))
    this.downloads = new SelectedDownload(()=>this.check(),this.files,this.now)
    this.uploads = new SelectedUpload(()=>this.check(),this.choices,this.now)
    this.writes = new RepositoryWrites(()=>this.check(),this.choices,this.files,this.now)
    this.check()
  }
  check() {
    try {
      const catalog = this.access() ?? denied()
      for (const choice of this.choices) catalog.resolve(choice)
      return catalog
    } catch { return denied() }
  }
  release() { this.share = undefined; this.writes.release(); this.uploads.release(); this.downloads.release() }
  private sharePlan(args:Args,generation:number,baseline:string):TaskPlan {
    const saved = args.planId ? this.share : undefined
    if (args.planId && (!saved || saved.id !== args.planId || saved.generation !== generation || saved.version !== args.version ||
      saved.hash !== args.candidateHash || saved.baseline !== baseline || saved.expires <= this.now())) throw new Refusal('STALE_PLAN')
    const choice = saved?.choice ?? this.choices.find(c => c.slot === args.slot)
    if (!choice?.share) throw new Refusal('PERMISSION_DENIED')
    const ids = saved?.ids ?? args.targets!.map(t => t.resourceId)
    if (new Set(ids).size !== ids.length) throw new Refusal('INVALID_REQUEST')
    const rows = ids.map(id => {
      const row = this.files.get(id)
      if (!row || row.generation !== generation || row.expires <= this.now()) throw new Refusal('STALE_PLAN')
      return row
    })
    const files = rows.map(row=>row.item)
    if (new Set(files.map(f=>JSON.stringify([f.repo.id,f.repo.commit,f.path]))).size !== files.length) throw new Refusal('INVALID_REQUEST')
    if (choice.share === 'public' && files.some(f=>f.repo.private)) throw new Refusal('PERMISSION_DENIED')
    return { preview:()=>({ title:'跨仓清单',lines:[],canRun:true }),run:async ctx=>{
      this.release()
      const check = () => {
        ctx.check()
        if (saved && this.now() >= saved.expires || rows.some((r,i)=>r.expires <= this.now() || this.files.get(ids[i]) !== r))
          throw new Refusal('STALE_PLAN')
      }
      const catalog = this.check(), api = catalog.client(choice,ctx.signal,check)
      try {
        const dest = await api.repository(catalog.resolve(choice))
        if (!dest.writable || (dest.private ? 'private' : 'public') !== choice.share) throw new Refusal('PERMISSION_DENIED')
        if (saved && (dest.id !== saved.repo.id || dest.branch !== saved.repo.branch || dest.commit !== saved.repo.commit))
          throw new Refusal('RESOURCE_CHANGED')
        await api.checkDirectory(dest)
        const sources = new Set(rows.map(r=>r.item.repo))
        for (const repo of sources) {
          const row = rows.find(r=>r.item.repo === repo)!
          const fresh = await catalog.client(row.choice,ctx.signal,check).recheck(repo)
          if (fresh.commit !== repo.commit) throw new Refusal('RESOURCE_CHANGED')
        }
        check()
        const bytes = Buffer.from(catalog.shareIndex(dest,files),'utf8'), hash = sha(new Uint8Array(bytes))
        const name = saved?.name ?? 'share-' + opaque() + '.md'
        const file = [dest.profile.remoteDirectory,name].filter(Boolean).join('/')
        const details = { slot:choice.slot,branch:dest.branch,visibility:choice.share,name,count:ids.length,sources:sources.size }
        if (!saved) {
          const id = opaque(), expires = Math.min(this.now()+60000,...rows.map(r=>r.expires))
          this.share = { name,ids,choice,repo:dest,id,hash,expires,version:args.version!,generation,baseline }
          ctx.verified({ result:'SHARE_PLANNED',planId:id,expiresAt:expires,sha256:hash,bytes:bytes.length,details })
          return { items:rows.map((row,i)=>({ resourceId:ids[i],name:row.item.path,group:row.choice.slot,
            kind:row.item.kind,bytes:row.item.size,state:row.item.repo.private ? 'private' : 'public' })) }
        }
        if (hash !== saved.hash) throw new Refusal('RESOURCE_CHANGED')
        const result = await api.create(dest,file,bytes,async () => {
          check(); await ctx.beforeEffect!(); check(); ctx.effect()
        },true)
        check()
        ctx.verified({ result:'MANIFEST_VERIFIED',sha256:hash,bytes:bytes.length,details })
        return { link:result.link }
      } catch (error) {
        if (error instanceof Refusal) throw error
        check(); return denied()
      }
    } }
  }
  dispose() { this.release(); this.files.clear(); this.content = undefined }
  private chunk(id:string,offset=0) {
    const content = this.content
    if (!content || id !== content.id || content.expires <= this.now()) throw new Refusal('STALE_PLAN')
    if (offset < 0 || offset >= content.bytes.length) throw new Refusal('INVALID_REQUEST')
    const end = Math.min(content.bytes.length,offset+18432)
    return { offset,base64:content.bytes.subarray(offset,end).toString('base64'),nextOffset:end < content.bytes.length ? end : null }
  }
  plan(tool:TaskTool,args:Args,generation:number,baseline:string,index?:number,image?:TaskServices['uploadImage']):TaskPlan {
    if (tool === 'inkchapter_plan_repository_create' || tool === 'inkchapter_create_repository_file') return this.writes.plan('create',args,generation,baseline,index,image)
    if (tool === 'inkchapter_plan_repository_update' || tool === 'inkchapter_update_repository_file') return this.writes.plan('update',args,generation,baseline,index,image)
    if (tool.endsWith('_repository_share')) return this.sharePlan(args,generation,baseline)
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
          return { slot:c.slot,...(c.share && { share:c.share }),...(c.create && { create:c.create }),...(c.update && { update:c.update }),...(c.upload && { upload:c.upload }),repository:p.owner+'/'+p.repository,branch:p.branch || null,directory:p.remoteDirectory,auth:c.cli ? 'cli' : 'stored' }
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
        if (this.privateOnly && !repo.private) return denied()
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
        if (this.share?.ids.some(id=>this.files.get(id)?.choice.slot === auth.slot)) this.release()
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
