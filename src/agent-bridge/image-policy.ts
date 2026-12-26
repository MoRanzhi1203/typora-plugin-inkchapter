import type { PolicyEditor,PolicyReview } from '../image-management/image-policy-edit'
import type { Args } from './protocol'
import type { TaskPlan } from './tasks'
import { opaque,Refusal } from './document'

type Review = { initialize:boolean; adopt:boolean; locations:boolean; id:string; target:string; version:string; generation:number; expires:number; baseline:string;
  editor:PolicyEditor; review:PolicyReview }
export interface PolicyAccess { initialize:boolean; adopt:boolean; document:boolean; folder:boolean; global:boolean; locations:boolean; automation:boolean }
export interface PolicyJob { initialize:boolean; adopt:boolean; generation:number; target:'document'|'folder'|'global'; epoch?:string; automation:boolean; locations:boolean }

/** Only the last reviewed policy in this connection is eligible for publication. */
export class PolicyTasks {
  private pending?:Review
  constructor(private editor:()=>PolicyEditor|undefined,private now:()=>number,private directory?:import('./image-directories').DirectoryResolver) {}
  release() { this.pending = undefined }
  plan(args:Args,generation:number,baseline:string,access:PolicyAccess):{ job:PolicyJob; plan:TaskPlan } {
    const target = args.target, editor = this.editor()
    if (!editor) throw new Refusal('CAPABILITY_UNAVAILABLE')
    if ((target !== 'document' && target !== 'folder' && target !== 'global') || !access[target]) throw new Refusal('PERMISSION_DENIED')
    const applying = !!args.planId, saved = applying ? this.pending : undefined
    const current = () => this.editor()?.service === editor.service
    if (applying && (!saved || saved.id !== args.planId || saved.target !== target || saved.version !== args.version ||
      saved.baseline !== baseline || saved.generation !== generation || saved.expires <= this.now() || saved.editor.service !== editor.service))
      throw new Refusal('STALE_PLAN')
    const initialize = saved?.initialize ?? args.method === 'initialize'
    const adopt = saved?.adopt ?? (initialize && args.settings?.allowNonEmpty === true)
    if (initialize && (target !== 'global' || !access.initialize || !access.automation || !access.locations || adopt && !access.adopt))
      throw new Refusal('PERMISSION_DENIED')
    const locations = saved?.locations ?? (target === 'global' && Object.keys(args.settings!).some(k => k.endsWith('Root') || k === 'libraryMode'))
    if (locations && (!access.locations || !this.directory)) throw new Refusal('PERMISSION_DENIED')
    if (target === 'global' && !editor.global) throw new Refusal('CAPABILITY_UNAVAILABLE')
    const job:PolicyJob = { generation,target,locations,initialize,adopt,epoch:args.ownerEpoch,automation:saved?.review.transfer ?? false }
    const plan:TaskPlan = {
      preview:() => ({ title:'图片配置',lines:[],canRun:true }),
      run:async ctx => {
        this.release()
        const check = () => {
          ctx.check()
          if (!current() || saved && saved.expires <= this.now()) throw new Refusal('STALE_PLAN')
        }
        check()
        try {
          if (saved) {
            await saved.review.apply({ prepare:async () => { check(); await ctx.beforeEffect!() },dispatch:() => { check(); ctx.effect() },
              verified:result => ctx.verified({ result }) })
            check()
            ctx.verified({ result:'IMAGE_SCOPE_VERIFIED',details:saved.review.details })
          } else {
            const review = target === 'global'
              ? await editor.global!(editor,ctx.lease.key,args.method!,args.settings!,current,role => {
                if (!locations || !this.directory) throw new Refusal('PERMISSION_DENIED')
                return this.directory(role)
              })
              : await editor.review(editor,ctx.lease.key,target,args.method!,args.settings!,current)
            check()
            if (review.transfer && !access.automation) throw new Refusal('PERMISSION_DENIED')
            const id = opaque(), expires = this.now() + 60000
            this.pending = { id,expires,editor,review,locations,initialize,adopt,version:args.version!,baseline,generation,target }
            ctx.verified({ result:'IMAGE_SCOPE_PLANNED',planId:id,expiresAt:expires,details:review.details })
          }
        } catch (error) {
          if (error instanceof Refusal) throw error
          if (error instanceof Error && error.message === 'ADOPTION_REQUIRED') throw new Refusal('PERMISSION_DENIED')
          if (error instanceof Error && error.message === 'LIMIT_EXCEEDED') throw new Refusal('LIMIT_EXCEEDED')
          if (error instanceof Error && error.message === 'INVALID_POLICY_INPUT') throw new Refusal('INVALID_REQUEST')
          throw new Refusal('RESOURCE_CHANGED')
        }
      },
    }
    return { plan,job }
  }
}
