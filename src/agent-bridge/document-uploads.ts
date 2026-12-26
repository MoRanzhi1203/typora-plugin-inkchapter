import { boundedImageReferences } from '../image-management/image-asset-model'
import { distinctTransfers } from '../image-management/document-image-batch'
import type { PolicyEditor } from '../image-management/image-policy-edit'
import type { ImageSources } from './image-sources'
import type { SelectedUpload,UploadSequence } from './selected-upload'
import type { Output,TaskPlan } from './tasks'
import type { Args } from './protocol'
import { opaque,Refusal } from './document'
import { sha } from './local-target'

type Step = { index:number; child?:SelectedUpload; planId?:string; digest?:string; reason?:string }
type Page = { id:string; hash:string; version:string; generation:number; baseline:string; expires:number; next:number|null; steps:Step[]; sequence:UploadSequence }
const stale = ():never=>{ throw new Refusal('STALE_PLAN') }

/** The client selects a repository, never a path. Each file must be referenced by the draft and listed in the approved source root. */
export class DocumentUploads {
  private pending?:Page
  constructor(private now:()=>number,private useLinks=false) {}
  release() { this.pending = undefined }
  plan(args:Args,generation:number,baseline:string,source:ImageSources,policy:()=>PolicyEditor|undefined,uploads:SelectedUpload):TaskPlan {
    const saved = args.planId ? this.pending : undefined, version = args.version!
    if (args.planId && (!saved || saved.id !== args.planId || saved.hash !== args.candidateHash || saved.version !== version ||
      saved.baseline !== baseline || saved.generation !== generation || saved.expires <= this.now())) stale()
    return { preview:()=>({ title:'批量上传正文图片',lines:[],canRun:true }),run:async ctx=>{
      this.release(); ctx.check()
      if (!saved) {
        const refs = boundedImageReferences(ctx.lease)
        if (!refs) throw new Refusal('LIMIT_EXCEEDED')
        const all = distinctTransfers(refs.flatMap(({ resolved },index)=>resolved.fsPath ? [{ index,rawDestination:resolved.fsPath,isLocal:true,isRemote:false }] : []),'upload')
        const offset = args.offset ?? 0
        if (!this.useLinks && offset > all.length) throw new Refusal('INVALID_REQUEST')
        const selected = all.slice(offset,offset+4), next = offset+4 < all.length ? offset+4 : null
        const sequence:UploadSequence = { created:new Map(),useLinks:this.useLinks }, steps:Step[] = [], entries = []
        let expires = this.now()+60000
        for (const { index,rawDestination } of selected) {
          ctx.check(); ctx.progress(steps.length,selected.length)
          const step:Step = { index }
          steps.push(step)
          try {
            const resourceId = source.match(rawDestination,version,generation), child = uploads.fork(), outputs:Output[] = []
            const plan = child.plan({ ...args,resourceId },generation,baseline,source,policy,sequence)
            await plan.run({ ...ctx,verified:o=>outputs.push(o) })
            const receipt = outputs[0]
            if (!receipt?.planId || !receipt.sha256 || !receipt.expiresAt) return stale()
            expires = Math.min(expires,receipt.expiresAt)
            step.child = child; step.planId = receipt.planId; step.digest = receipt.sha256
            entries.push({ index,bytes:receipt.bytes,sha256:receipt.sha256,...receipt.details })
          } catch (error) {
            ctx.check()
            if (!(error instanceof Refusal) || !['TARGET_UNSAFE','ACCESS_UNVERIFIED','LIMIT_EXCEEDED'].includes(error.code)) throw error
            step.reason = error.code; entries.push({ index,reason:error.code })
          }
        }
        ctx.check()
        const ready = steps.filter(s=>s.child).length, details = { total:all.length,offset,next,ready,entries }
        if (!ready) { ctx.verified({ result:'UPLOAD_BATCH_INSPECTED',details }); return }
        if (expires <= this.now()) stale()
        const id = opaque(), hash = sha(new Uint8Array(Buffer.from(JSON.stringify([details,sequence.head?.id,sequence.head?.commit]))))
        this.pending = { id,hash,generation,baseline,version,expires,next,steps,sequence }
        ctx.verified({ result:'UPLOAD_BATCH_PLANNED',details,planId:id,expiresAt:expires,sha256:hash })
        return
      }
      let completed = 0, failed = 0
      for (const [n,step] of saved.steps.entries()) {
        ctx.check(); ctx.progress(n,saved.steps.length)
        if (this.now() >= saved.expires) stale()
        const index = step.index
        if (!step.child) { failed++; ctx.verified({ result:'UPLOAD_BATCH_SKIPPED',details:{ index,reason:step.reason } }); continue }
        let effect = false
        try {
          const task = step.child.plan({ ...args,planId:step.planId,candidateHash:step.digest },generation,baseline,source,policy,saved.sequence)
          await task.run({ ...ctx,effect:()=>{ ctx.effect(); effect = true },verified:o=>{
            ctx.verified({ ...o,details:{ ...o.details,index } }); effect = false
          } })
          completed++
        } catch (error) {
          if (effect || !(error instanceof Refusal) || error.code !== 'ACCESS_UNVERIFIED') throw error
          ctx.check(); failed++
          ctx.verified({ result:'UPLOAD_BATCH_FAILED',details:{ index,reason:error.code } })
        }
      }
      ctx.progress(saved.steps.length,saved.steps.length)
      ctx.verified({ result:'UPLOAD_BATCH_CHECKED',details:{ completed,failed,next:saved.next } })
      if (failed) throw new Refusal('ACCESS_UNVERIFIED')
    } }
  }
}
