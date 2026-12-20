import { distinctTransfers } from '../image-management/document-image-batch'
import { boundedImageReferences } from '../image-management/image-asset-model'
import type { PolicyEditor } from '../image-management/image-policy-edit'
import type { DirectoryResolver } from './image-directories'
import type { SelectedDownload } from './selected-download'
import type { Output,TaskPlan } from './tasks'
import type { Args } from './protocol'
import { opaque,Refusal } from './document'
import { sha } from './local-target'

type Row = { index:number; source:'repository'|'web'; child?:SelectedDownload; planId?:string; hash?:string; reason?:string }
type Batch = { id:string; version:string; generation:number; baseline:string; hash:string; expires:number; rows:Row[]; next:number|null }
const stale = ():never=>{ throw new Refusal('STALE_PLAN') }
const size = 4
const canSkip = (error:unknown):error is Refusal=>error instanceof Refusal &&
  ['ACCESS_UNVERIFIED','TARGET_UNSAFE','LIMIT_EXCEEDED','RESOURCE_CHANGED'].includes(error.code)

/** Each page owns its child plans. A changed buffer, lost authority, unknown result or IME stops the page immediately. */
export class DocumentDownloads {
  private pending?:Batch
  constructor(private now:()=>number,private paired=false) {}
  release() { this.pending = undefined }
  plan(args:Args,generation:number,baseline:string,dir:DirectoryResolver,policy:()=>PolicyEditor|undefined,
    repository?:SelectedDownload,web?:SelectedDownload):TaskPlan {
    const version = args.version!, saved = args.planId ? this.pending : undefined
    if (args.planId && (!saved || args.planId !== saved.id || args.candidateHash !== saved.hash || saved.generation !== generation ||
        saved.baseline !== baseline || saved.version !== version || saved.expires <= this.now())) stale()
    return { preview:()=>({ title:'批量下载正文图片',lines:[],canRun:true }),run:async ctx=>{
      this.release(); ctx.check()
      const progress = ()=>ctx.check()
      if (!saved) {
        const refs = boundedImageReferences(ctx.lease)
        if (!refs) throw new Refusal('LIMIT_EXCEEDED')
        const all = distinctTransfers(refs.flatMap(({ resolved },index)=>{
          const rawDestination = resolved.remoteUrl
          return rawDestination && /^https?:\/\//i.test(rawDestination) ? [{ rawDestination,index,isLocal:false,isRemote:true }] : []
        }),'download')
        const offset = args.offset ?? 0
        if (!this.paired && offset > all.length) throw new Refusal('INVALID_REQUEST')
        const selected = all.slice(offset,offset+size), next = offset+size < all.length ? offset+size : null
        const rows:Row[] = [], summary = []
        let expires = this.now()+60000
        for (const { rawDestination,index } of selected) {
          ctx.check(); ctx.progress(rows.length,selected.length)
          let github = false
          try { github = /(^|\.)(github\.com|githubusercontent\.com)$/.test(new URL(rawDestination).hostname) } catch { /* rejected by adapter */ }
          const row:Row = { index,source:github ? 'repository' : 'web' }
          rows.push(row)
          try {
            const child = (github ? repository : web)?.fork()
            if (!child) throw new Refusal('ACCESS_UNVERIFIED')
            const request = { ...args,targets:[{ resourceId:opaque() }] }
            const plan = child.plan(request,generation,baseline,dir,policy,{ lease:ctx.lease,indices:[index] })
            const outputs:Output[] = []
            const result = await plan.run({ ...ctx,progress,verified:o=>outputs.push(o) })
            const receipt = outputs[0], item = result?.items?.[0]
            if (!receipt?.planId || !receipt.sha256 || !receipt.expiresAt || !item || !('bytes' in item)) return stale()
            expires = Math.min(expires,receipt.expiresAt)
            row.child = child; row.planId = receipt.planId; row.hash = receipt.sha256
            summary.push({ index,source:row.source,state:item.state,bytes:item.bytes })
          } catch (error) {
            ctx.check()
            if (!canSkip(error)) throw error
            row.reason = error.code; summary.push({ index,source:row.source,reason:error.code })
          }
        }
        ctx.check()
        const ready = rows.filter(r=>r.child).length
        const details = { total:all.length,offset,next,ready,entries:summary }
        if (!ready) { ctx.verified({ result:'IMAGE_BATCH_INSPECTED',details }); return }
        if (expires <= this.now()) stale()
        const hash = sha(new Uint8Array(Buffer.from(JSON.stringify([details,rows.map(r=>r.hash)])))), id = opaque()
        this.pending = { id,version,generation,baseline,hash,expires,rows,next }
        ctx.verified({ result:'IMAGE_BATCH_PLANNED',details,planId:id,expiresAt:expires,sha256:hash })
        return
      }
      const created = new Map<string,string>()
      let failed = 0, completed = 0
      for (const [n,row] of saved.rows.entries()) {
        ctx.check(); ctx.progress(n,saved.rows.length)
        if (this.now() >= saved.expires) stale()
        const details = { index:row.index,source:row.source }
        let effect = false
        try {
          if (!row.child) {
            ctx.verified({ result:'IMAGE_BATCH_SKIPPED',details:{ ...details,reason:row.reason } }); failed++; continue
          }
          const request = { ...args,planId:row.planId,candidateHash:row.hash }
          const task = row.child.plan(request,generation,baseline,dir,policy,{ lease:ctx.lease,indices:[row.index] },created)
          await task.run({ ...ctx,progress,effect:()=>{ ctx.effect(); effect = true },verified:o=>{
            ctx.verified({ ...o,details:{ ...o.details,...details } }); effect = false
          } })
          completed++
        } catch (error) {
          if (effect || !canSkip(error)) throw error
          ctx.check(); failed++
          ctx.verified({ result:'IMAGE_BATCH_FAILED',details:{ ...details,reason:error.code } })
        }
      }
      ctx.progress(saved.rows.length,saved.rows.length)
      ctx.verified({ result:'IMAGE_BATCH_CHECKED',details:{ failed,completed,next:saved.next } })
      if (failed) throw new Refusal('ACCESS_UNVERIFIED')
    } }
  }
}
