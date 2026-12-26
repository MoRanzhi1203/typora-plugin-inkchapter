import { DocumentDownloads } from './document-downloads'
import { DocumentUploads } from './document-uploads'
import { Refusal,opaque } from './document'
import { sha } from './local-target'
import type { Args } from './protocol'
import type { Output,TaskPlan } from './tasks'
import type { DirectoryResolver } from './image-directories'
import type { ImageSources } from './image-sources'
import type { PolicyEditor } from '../image-management/image-policy-edit'
import type { Repositories } from './repositories'
import type { SelectedDownload } from './selected-download'

type Direction = 'download'|'upload'
type Part = { direction:Direction; planId:string; digest:string }
type Review = { id:string; hash:string; version:string; baseline:string; generation:number; expires:number; parts:Part[]; blocked:number; next:number|null }
const stale = ():never=>{ throw new Refusal('STALE_PLAN') }

/** Transfer remote references first: an upload can move the branch inspected by the download pass. */
export class DualLinks {
  private review?:Review
  private downloads = new DocumentDownloads(()=>this.now(),true)
  private uploads = new DocumentUploads(()=>this.now(),true)
  constructor(private now:()=>number) {}
  release() { this.review = undefined; this.downloads.release(); this.uploads.release() }
  plan(args:Args,generation:number,baseline:string,dir:DirectoryResolver,sources:ImageSources,policy:()=>PolicyEditor|undefined,
    remote:Repositories,web?:SelectedDownload):TaskPlan {
    const saved = args.planId ? this.review : undefined, version = args.version!
    if (args.planId && (!saved || args.planId!==saved.id || args.candidateHash!==saved.hash || saved.baseline!==baseline ||
        saved.version!==version || saved.generation!==generation || saved.expires<=this.now())) stale()
    const make = (direction:Direction,request:Args)=>direction === 'download' ?
      this.downloads.plan({ ...request,target:'authorized' },generation,baseline,dir,policy,remote.downloads,web) :
      this.uploads.plan({ ...request,method:'reuse-identical' },generation,baseline,sources,policy,remote.uploads)
    return { preview:()=>({ title:'检查与补齐图片双链',lines:[],canRun:true }),run:async ctx=>{
      ctx.check()
      if (!saved) {
        this.release()
        const parts:Part[] = [], reports = []
        let expires = this.now()+60000, next:number|null = null, blocked = 0, total = 0
        for (const direction of ['download','upload'] as const) {
          const outputs:Output[] = []
          await make(direction,args).run({ ...ctx,verified:o=>outputs.push(o) })
          ctx.check()
          const receipt = outputs[0], facts = receipt?.details
          if (!facts || !Array.isArray(facts.entries)) return stale()
          total = Math.max(total,Number(facts.total))
          if (typeof facts.next==='number') next = facts.next
          reports.push({ direction,...facts })
          blocked += facts.entries.length-Number(facts.ready)
          if (!facts.ready) continue
          if (!receipt.planId || !receipt.sha256 || !receipt.expiresAt) return stale()
          expires = Math.min(expires,receipt.expiresAt)
          parts.push({ direction,planId:receipt.planId,digest:receipt.sha256 })
        }
        if (args.offset! > total) throw new Refusal('INVALID_REQUEST')
        const details = { reports,next,blocked }
        if (!parts.length) { ctx.verified({ result:'DUAL_LINKS_INSPECTED',details }); return }
        if (expires <= this.now()) stale()
        const hash = sha(new Uint8Array(Buffer.from(JSON.stringify([details,parts.map(p=>p.digest)])))), id = opaque()
        this.review = { id,hash,version,baseline,generation,expires,parts,blocked,next }
        ctx.verified({ result:'DUAL_LINKS_PLANNED',details,planId:id,sha256:hash,expiresAt:expires })
        return
      }
      this.review = undefined
      let partial = saved.blocked > 0
      try {
        for (const part of saved.parts) {
          ctx.check()
          if (this.now() >= saved.expires) stale()
          let finished = false
          const task = make(part.direction,{ ...args,planId:part.planId,candidateHash:part.digest })
          try {
            await task.run({ ...ctx,verified:o=>{
              finished = o.result === 'IMAGE_BATCH_CHECKED' || o.result === 'UPLOAD_BATCH_CHECKED'
              ctx.verified({ ...o,details:{ ...o.details,direction:part.direction } })
            } })
          } catch (error) {
            if (!finished || !(error instanceof Refusal) || error.code !== 'ACCESS_UNVERIFIED') throw error
            partial = true
          }
        }
        ctx.check(); ctx.verified({ result:'DUAL_LINKS_CHECKED',details:{ partial,next:saved.next,blocked:saved.blocked } })
        if (partial) throw new Refusal('ACCESS_UNVERIFIED')
      } finally { this.release() }
    } }
  }
}
