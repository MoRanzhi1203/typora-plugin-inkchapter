import type { imagePlacementCandidate,ImagePlacementSelection } from '../image-management/image-placement-candidate'
import { decodedDimensions, exceedsInlineLimit } from '../image-management/image-validation'
import { identity } from './local-target'
import { opaque,Refusal } from './document'
import type { ImageSources } from './image-sources'
import type { Args } from './protocol'
import type { TaskPlan } from './tasks'

interface Selection extends ImagePlacementSelection { source:string }
interface Plan extends Selection {
  id:string; version:string; generation:number; baseline:string; hash:string; imageHash:string; expires:number
}
const stale = ():never => { throw new Refusal('STALE_PLAN') }
export function placementTool(tool:string) {
  return tool === 'inkchapter_plan_image_insert' || tool === 'inkchapter_plan_image_replace' || tool === 'inkchapter_execute_image_placement'
}

/** Keep only the selection and digests. Rebuild the exact candidate under the current owner. */
export class ImagePlacement {
  private pending?:Plan
  constructor(private now:()=>number) {}
  release() { this.pending = undefined }
  plan(args:Args,generation:number,baseline:string,sources:ImageSources,absolute:boolean,candidate:typeof imagePlacementCandidate,
    occurrence?:number,check?:(file:string)=>void):TaskPlan {
    const saved = args.planId ? this.pending : undefined, version = args.version!
    if (args.planId && (!saved || saved.id !== args.planId || saved.hash !== args.candidateHash || saved.version !== version ||
        saved.generation !== generation || saved.baseline !== baseline || saved.expires <= this.now())) stale()
    const selection = saved ?? { source:args.resourceId!,target:args.target!,line:args.index,name:args.name,occurrence }
    if (selection.target === 'absolute' && !absolute) throw new Refusal('PERMISSION_DENIED')
    return { preview:()=>({ title:'插入或替换图片',lines:[],canRun:true }),run:async ctx=>{
      this.release(); ctx.check()
      const { source,target } = selection
      check?.(sources.resolve(source,version,generation).file)
      const image = sources.read(source,version,generation)
      if (saved && saved.imageHash !== image.hash) throw new Refusal('RESOURCE_CHANGED')
      if (target === 'inline' && exceedsInlineLimit(image.bytes.length)) throw new Refusal('LIMIT_EXCEEDED')
      const uri = 'data:image/'+image.format+';base64,'+image.bytes.toString('base64')
      const dimensions = await decodedDimensions(uri,ctx.signal)
      ctx.check()
      // Inside commit the transaction owns the epoch; its callback rechecks only the selected asset.
      const verify = (resolved:string|null) => {
        check?.(image.file)
        if (resolved) check?.(resolved)
        if (resolved && resolved !== image.file && identity(resolved) !== identity(image.file)) throw new Refusal('RESOURCE_CHANGED')
        if (saved && saved.expires <= this.now()) stale()
        if (sources.read(source,version,generation).hash !== image.hash) throw new Refusal('RESOURCE_CHANGED')
      }
      const result = candidate(ctx.lease,selection,image.file,uri)
      if (typeof result === 'string') throw new Refusal(result)
      verify(result.resolved)
      const { next,hash,line } = result
      if (saved) {
        if (saved.hash !== hash) stale()
        await ctx.commit(next,()=>verify(result.resolved))
        return
      }
      const id = opaque(), expires = Math.min(this.now()+60000,sources.expires(source,version,generation))
      this.pending = { ...selection,id,version,generation,baseline,hash,imageHash:image.hash,expires }
      ctx.verified({ result:'IMAGE_PLACEMENT_PLANNED',planId:id,expiresAt:expires,sha256:hash,
        details:{ target,line,operation:occurrence === undefined ? 'insert' : 'replace',imageHash:image.hash,...dimensions } })
    } }
  }
}
