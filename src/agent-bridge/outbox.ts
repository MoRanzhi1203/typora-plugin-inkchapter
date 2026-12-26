import { selectedText } from '../modules/document-selection'
import { fragment, opaque, Refusal, type DocumentGrant, type SourcePort } from './document'
import { prepare, type Draft, type Inbox, type Receipt } from './assignments'
import type { Args, Tool } from './protocol'

type Target = { inbox:Inbox; listener:number; grant:DocumentGrant; name:string; expires:number }
type Plan = { id:string; target:Target; draft:Draft; expires:number; next:number | null; version:string; section:number; generation:number }
type Status = Pick<Receipt,'status'|'reason'|'verified'>

/** Sender-side handles never expose a pipe, worker, receiver receipt or another session's response text. */
export class Outbox {
  private targets = new Map<string,Target>()
  private pending?: Plan
  private active?: { inbox:Inbox; assignment:string; id:string }
  private results = new Map<string,Status>()
  constructor(private port:SourcePort,private grant:DocumentGrant,private now:()=>number,
    private live:()=>boolean,private available:()=>Target[]) {}
  get busy() { return !!this.active }
  close() {
    const a = this.active
    if (a && a.inbox.receipt?.id === a.assignment) a.inbox.cancel('HOST_OFFLINE')
    this.targets.clear(); this.pending = undefined; this.results.clear()
  }
  private status(id:string,cancel:boolean) {
    const a = this.active
    if (a?.id === id && a.inbox.receipt?.id === a.assignment) {
      a.inbox.tick()
      if (cancel && a.inbox.receipt?.id === a.assignment) a.inbox.cancel()
      if (a.inbox.receipt?.id === a.assignment) return { dispatchId:id,status:a.inbox.receipt.status,verified:null,reason:null }
    }
    const row = this.results.get(id)
    if (!row) throw new Refusal('STALE_PLAN')
    return { dispatchId:id,status:row.status,verified:row.verified ?? null,reason:row.reason ?? null }
  }
  private preview(plan:Plan,offset:number) {
    if (offset !== plan.next) throw new Refusal('INVALID_REQUEST')
    const part = fragment(plan.draft.payload,offset,52000)
    plan.next = part.nextOffset
    return { planId:plan.id,status:plan.next === null ? 'PLANNED' : 'PREVIEW',expiresAt:plan.expires,
      purpose:plan.draft.purpose,note:plan.draft.note,data:part.markdown,offset,nextOffset:plan.next }
  }
  private build(target:Target,lease:Draft['lease'],purpose:Draft['purpose'],note:string,section:number) {
    const other = target.grant
    if (other.inboxOnly || !other.permissions.includes('receivePeer') || !other.permissions.includes('dispatch') ||
      (purpose === 'diagnostics' || purpose === 'structure' || purpose === 'section') && (!other.inspect || !this.grant.inspect) ||
      purpose === 'resources' && !other.permissions.includes('resources') ||
      purpose === 'delivery' && !other.permissions.includes('export')) throw new Refusal('PERMISSION_DENIED')
    other.current(lease)
    return prepare(this.port,this.grant,lease,purpose,note,purpose === 'selection' ? selectedText(lease) : '',section)
  }
  call(tool:Tool,args:Args) {
    if (!this.live() || this.grant.inboxOnly || !this.grant.permissions.includes('sendPeer')) throw new Refusal('PERMISSION_DENIED')
    this.grant.current()
    if (args.dispatchId) return this.status(args.dispatchId,tool === 'inkchapter_cancel_dispatch')
    const lease = this.grant.snapshot(args), candidates = this.available()
    if (tool === 'inkchapter_list_dispatch_targets') {
      this.targets.clear()
      return { items:candidates.map(target => {
        target.grant.current(lease)
        const targetId = opaque()
        this.targets.set(targetId,target)
        return { targetId,reportedName:target.name }
      }) }
    }
    const plan = this.pending
    const target = args.targetId ? this.targets.get(args.targetId) : plan?.target
    if (!target || !candidates.some(t => t.inbox === target.inbox && t.listener === target.listener)) throw new Refusal('STALE_PLAN')
    const generation = this.port.actions?.generation ?? 0
    if (tool === 'inkchapter_plan_dispatch') {
      this.pending = undefined
      if ((args.purpose === 'section') !== !!args.sectionId) throw new Refusal('INVALID_REQUEST')
      const section = args.sectionId ? this.grant.sectionIndex(args.sectionId) : -1
      const draft = this.build(target,lease,args.purpose!,args.note ?? '',section)
      this.pending = { id:opaque(),target,draft,section,version:args.version!,generation,next:0,expires:Math.min(target.expires,this.now()+30000) }
      return this.preview(this.pending,0)
    }
    if (!plan || plan.id !== args.planId || plan.expires <= this.now() || plan.version !== args.version ||
      plan.generation !== generation || plan.draft.lease.revision !== lease.revision || plan.draft.lease.markdown !== lease.markdown) throw new Refusal('STALE_PLAN')
    const draft = this.build(target,lease,plan.draft.purpose,plan.draft.note,plan.section)
    if (draft.payload !== plan.draft.payload) { this.pending = undefined; throw new Refusal('STALE_PLAN') }
    if (tool === 'inkchapter_read_dispatch') return this.preview(plan,args.offset!)
    if (tool !== 'inkchapter_dispatch_assignment' || plan.next !== null) throw new Refusal('APPROVAL_REQUIRED')
    this.pending = undefined
    const id = opaque(), inbox = target.inbox
    if (!this.live() || plan.expires <= this.now() || target.listener !== inbox.listener) throw new Refusal('STALE_PLAN')
    const assignment = inbox.dispatch(draft,inbox.waiting!,{ valid:this.live,finish:({status,reason,verified}) => {
      this.active = undefined
      this.results.set(id,{status,reason,verified})
      if (this.results.size > 20) this.results.delete(this.results.keys().next().value!)
    } })
    this.active = { id,inbox,assignment }
    return this.status(id,false)
  }
}
