import { createHash } from 'crypto'
import { opaque,Refusal } from './document'
import type { RepositoryPreferences } from '../image-management/repository-preferences'
import type { Args } from './protocol'
import type { TaskPlan } from './tasks'

type Bound = ReturnType<RepositoryPreferences['bind']>
interface Review {
  id:string; hash:string; version:string; baseline:string; expires:number; generation:number
  operation:ReturnType<Bound['review']>
}
const stale = ():never=>{ throw new Refusal('STALE_PLAN') }
export class ProfileTasks {
  private pending?:Review
  private grant:Bound
  constructor(private service:RepositoryPreferences,targets:string,private clear:boolean,private now:()=>number) {
    try { this.grant = service.bind(targets) } catch { throw new Refusal('TARGET_UNSAFE') }
  }
  release() { this.pending = undefined }
  plan(args:Args,generation:number,baseline:string,current:()=>RepositoryPreferences|undefined):TaskPlan {
    const saved = args.planId ? this.pending : undefined, version = args.version!
    if (!!args.planId!==!!args.ownerEpoch || args.planId && (!saved || saved.id!==args.planId || saved.hash!==args.candidateHash ||
        saved.version!==version || saved.generation!==generation || saved.baseline!==baseline || saved.expires<=this.now())) stale()
    if (args.method==='clear' && !this.clear) throw new Refusal('PERMISSION_DENIED')
    return { preview:()=>({title:'本机仓库设置',canRun:true,lines:[]}),run:async ctx=>{
      const check = ()=>{
        ctx.check()
        if (current()!==this.service) throw new Refusal('CAPABILITY_UNAVAILABLE')
        if (saved && saved.expires<=this.now()) stale()
      }
      check()
      try {
        if (!saved && !args.method) {
          ctx.verified({result:'PROFILES_INSPECTED',details:this.grant.inspect()})
          return
        }
        this.release()
        if (!saved) {
          const operation = this.grant.review({method:args.method!,slot:args.slot!,branch:args.branch,directory:args.directory})
          const id = opaque(), expires = this.now()+60000
          const hash = createHash('sha256').update(JSON.stringify([id,operation.revision,operation.details])).digest('hex')
          this.pending = {id,hash,version,baseline,expires,generation,operation}
          ctx.verified({result:'PROFILE_PLANNED',planId:id,sha256:hash,expiresAt:expires,details:operation.details})
          return
        }
        await ctx.beforeEffect!(); check()
        const details = saved.operation.apply(check,ctx.effect)
        check()
        if (JSON.stringify(details)!==JSON.stringify(saved.operation.details.after)) throw new Refusal('READBACK_FAILED')
        ctx.verified({result:'PROFILE_SETTINGS_VERIFIED',details})
      } catch (error) {
        if (error instanceof Refusal) throw error
        throw new Refusal(saved ? 'RESOURCE_CHANGED' : 'INVALID_REQUEST')
      }
    } }
  }
}
