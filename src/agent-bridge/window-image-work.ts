import { opaque,Refusal } from './document'
import type { Args } from './protocol'
import type { TaskPlan } from './tasks'

const methods = ['upload','download','conversion'] as const
export type WindowImageMethod = typeof methods[number]
export type WindowImagePort = (method:WindowImageMethod)=>{ signal:AbortSignal; stop():void }|undefined
type Handle = { method:WindowImageMethod; signal:AbortSignal; generation:number; version:string; expires:number }
const stale = ():never=>{ throw new Refusal('STALE_PLAN') }

/** Standalone work belongs to the window. Never resolve another bridge connection's task ID. */
export class WindowImageWork {
  private handles = new Map<string,Handle>()
  constructor(private now:()=>number) {}
  release() { this.handles.clear() }
  plan(args:Args,generation:number,port:WindowImagePort):TaskPlan {
    const version = args.version!, id = args.resourceId
    return { preview:()=>({ title:'本窗口图片任务',lines:[],canRun:true }),run:async ctx=>{
      ctx.check()
      if (!id) {
        this.release()
        const expires = this.now()+30000
        const items = methods.flatMap(method=>{
          const task = port(method)
          if (!task || task.signal.aborted) return []
          const resourceId = opaque()
          this.handles.set(resourceId,{ method,signal:task.signal,generation,version,expires })
          return [{ resourceId,kind:method,state:method === 'upload' ? 'queue' as const : 'running' as const }]
        })
        ctx.verified({ result:'WINDOW_IMAGES_INSPECTED',expiresAt:expires })
        return { items }
      }
      const selected = this.handles.get(id) ?? stale()
      const current = () => {
        const work = port(selected.method)
        if (this.handles.get(id) !== selected || selected.method !== args.method || selected.version !== version ||
            selected.generation !== generation || selected.expires <= this.now() || selected.signal.aborted || work?.signal !== selected.signal) return stale()
        return work
      }
      current(); await ctx.beforeEffect!(); ctx.check()
      const work = current()
      this.handles.delete(id)
      ctx.effect(); work.stop()
      if (!selected.signal.aborted) throw new Refusal('OUTCOME_UNKNOWN')
      ctx.verified({ result:'CANCELLATION_REQUESTED',details:{ method:selected.method,rollback:false } })
    } }
  }
}
