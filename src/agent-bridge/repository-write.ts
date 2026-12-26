import type { RepositoryChoice,RepositoryAccess } from '../image-management/repository-access'
import type { Repository,RemoteItem } from '../image-management/github-resources'
import type { TaskPlan,TaskServices,TaskContext } from './tasks'
import type { Args } from './protocol'
import { Refusal,opaque } from './document'
import { sha } from './local-target'

export type Listed = { generation:number; expires:number; item:RemoteItem; choice:RepositoryChoice }
type Intent = 'create'|'update'
type Source = { kind:'image'|'markdown'; index?:number }
type Planned = { id:string; hash:string; generation:number; baseline:string; version:string; expires:number;
  choice:RepositoryChoice; intent:Intent; repo:Repository; file:string; source:Source; remoteId?:string }

function payload(ctx:TaskContext,source:Source,file:string,image:TaskServices['uploadImage']) {
  const ext = file.split('.').pop()!.toLowerCase()
  if (source.kind === 'image') {
    if (!image || source.index == null) throw new Refusal('CAPABILITY_UNAVAILABLE')
    const data = image(ctx.lease,source.index)
    const format = ext === 'jpg' ? 'jpeg' : ext === 'svg' ? 'svg+xml' : ext
    if (data.format !== format) throw new Refusal('TARGET_UNSAFE')
    return data
  }
  const text = ctx.lease.markdown
  if (!['md','markdown','mdown'].includes(ext) || !text || text.includes('\0')) throw new Refusal('TARGET_UNSAFE')
  if (Buffer.byteLength(text) > 8*1024*1024) throw new Refusal('LIMIT_EXCEEDED')
  const bytes = Buffer.from(text,'utf8')
  if (bytes.toString('utf8') !== text) throw new Refusal('INVALID_REQUEST')
  return { bytes,hash:sha(new Uint8Array(bytes)),format:'markdown' }
}

/** Only this connection's listed regular files in a locally managed directory may be replaced. */
export class RepositoryWrites {
  private saved?:Planned
  constructor(private catalog:()=>RepositoryAccess,private choices:RepositoryChoice[],private files:Map<string,Listed>,private now:()=>number) {}
  release() { this.saved = undefined }
  plan(intent:Intent,args:Args,generation:number,baseline:string,index:number|undefined,image:TaskServices['uploadImage']):TaskPlan {
    const saved = args.planId ? this.saved : undefined
    if (args.planId && (!saved || saved.id !== args.planId || saved.hash !== args.candidateHash || saved.intent !== intent ||
      saved.version !== args.version || saved.generation !== generation || saved.baseline !== baseline || saved.expires <= this.now())) throw new Refusal('STALE_PLAN')
    const remoteId = saved?.remoteId ?? args.resourceId
    const row = remoteId ? this.files.get(remoteId) : undefined
    if (intent === 'update' && (!row || row.generation !== generation || row.expires <= this.now())) throw new Refusal('STALE_PLAN')
    const choice = saved?.choice ?? row?.choice ?? this.choices.find(c=>c.slot === args.slot)
    if (!choice || !choice[intent] || row && row.choice !== choice) throw new Refusal('PERMISSION_DENIED')
    const source:Source = saved?.source ?? { kind:args.target === 'image' ? 'image' : 'markdown',index }
    if ((source.kind === 'image') !== (source.index != null)) throw new Refusal('INVALID_REQUEST')
    const catalog = this.catalog(), profile = catalog.resolve(choice), dir = profile.remoteDirectory
    const name = saved?.file.split('/').pop() ?? row?.item.path.split('/').pop() ?? args.name
    if (!name || !/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,110}\.(?:md|mdown|markdown|png|jpe?g|gif|webp|svg)$/iu.test(name) ||
      Buffer.byteLength(name)>255 || dir.split('/').some(p=>p.startsWith('.'))) throw new Refusal('TARGET_UNSAFE')
    const file = [dir,name].filter(Boolean).join('/')
    if (row && (!dir || row.item.path !== file || row.item.kind !== source.kind)) throw new Refusal('TARGET_UNSAFE')
    return { preview:()=>({ title:'GitHub 文件',lines:[],canRun:true }),run:async ctx=>{
      this.release()
      const check = () => {
        ctx.check()
        if (saved && saved.expires <= this.now() || row && (row.expires <= this.now() || this.files.get(remoteId!) !== row)) throw new Refusal('STALE_PLAN')
      }
      try {
        check()
        const { bytes,hash,format } = payload(ctx,source,file,image)
        if (saved && saved.hash !== hash) throw new Refusal('RESOURCE_CHANGED')
        const api = catalog.client(choice,ctx.signal,check), repo = await api.repository(profile)
        const visibility = repo.private ? 'private' : 'public'
        if (!repo.writable || visibility !== choice[intent]) throw new Refusal('PERMISSION_DENIED')
        const expected = saved?.repo ?? row?.item.repo
        if (expected && (expected.id !== repo.id || expected.commit !== repo.commit || expected.tree !== repo.tree ||
          expected.private !== repo.private || expected.branch !== repo.branch)) throw new Refusal('RESOURCE_CHANGED')
        await api.verifyTarget(repo,file,row?.item)
        check()
        const details = { intent,slot:choice.slot,branch:repo.branch,visibility,file,format,baseCommit:repo.commit,...(row && { priorBlob:row.item.blob }) }
        if (!saved) {
          const id = opaque(), expires = Math.min(this.now()+60000,row?.expires ?? Infinity)
          this.saved = { id,expires,hash,choice,repo,file,source,intent,generation,baseline,version:args.version!,remoteId }
          ctx.verified({ result:'REPOSITORY_WRITE_PLANNED',planId:id,expiresAt:expires,bytes:bytes.length,sha256:hash,details })
          return
        }
        const send = async () => {
          check(); await ctx.beforeEffect!(); check()
          if (source.kind === 'image' && payload(ctx,source,file,image).hash !== hash) throw new Refusal('RESOURCE_CHANGED')
          ctx.effect()
        }
        const result = row ? await api.update(row.item,bytes,send) : await api.create(repo,file,bytes,send,true)
        check()
        ctx.verified({ result:row ? 'REPOSITORY_UPDATED' : 'REPOSITORY_CREATED',sha256:hash,bytes:bytes.length,details:{ ...details,blob:result.blob } })
        return { link:result.link }
      } catch (error) {
        if (error instanceof Refusal) throw error
        check(); throw new Refusal('ACCESS_UNVERIFIED')
      }
    } }
  }
}
