import type { HostUpdateReminder, UpdateAction, UpdateState } from '../infrastructure/host-update-reminder'
import { opaque, Refusal, type DocumentGrant, type SourcePort } from './document'
import type { Args, Tool } from './protocol'

interface Plan {
  planId:string; expiresAt:number; version:string; generation:number; action:UpdateAction; before:UpdateState
}
export class HostSettings {
  private plan?: Plan
  constructor(private source: SourcePort, private grant: DocumentGrant, private service: HostUpdateReminder, private now: () => number) {}
  release() { this.plan = undefined }
  async call(tool: Tool, args: Args, live: (action?: UpdateAction) => void, dispatch: () => void) {
    const generation = this.source.actions?.generation ?? 0
    const guard = (action?: UpdateAction) => {
      live(action)
      if (!this.grant.permissions.includes('hostRead') || this.grant.inboxOnly ||
          action && !this.grant.permissions.includes(action === 'check' ? 'hostCheck' : 'hostWrite')) throw new Refusal('PERMISSION_DENIED')
      if (this.source.hostUpdates?.() !== this.service || generation !== (this.source.actions?.generation ?? 0)) throw new Refusal('CAPABILITY_UNAVAILABLE')
      this.grant.snapshot(args)
    }
    const scope = 'typora-profile'
    if (tool !== 'inkchapter_apply_host_settings') {
      const action = args.method as UpdateAction | undefined
      guard(action)
      const before = await this.service.inspect()
      guard(action)
      if (!action) return { status:'INSPECTED',scope,...before }
      if (action === 'suppress' && before.original !== null && !before.suppressed) throw new Refusal('RESOURCE_CHANGED')
      const planId = opaque(), expiresAt = this.now() + 30000
      this.plan = { planId,expiresAt,generation,version:args.version!,before,action }
      return { status:'PLANNED',scope,action,planId,expiresAt,before,network:action === 'check',mayOpenDialog:action === 'check' }
    }
    const plan = this.plan
    guard()
    if (!plan || plan.planId !== args.planId || plan.version !== args.version || generation !== plan.generation ||
        this.now() >= plan.expiresAt) throw new Refusal('STALE_PLAN')
    const { action,before } = plan
    guard(action)
    this.plan = undefined
    const after = await this.service.perform(action,async () => {
      guard(action)
      if (!await this.source.inputClear?.()) throw new Refusal('IME_ACTIVE')
      guard(action)
    },state => {
      guard(action)
      if (this.now() >= plan.expiresAt) throw new Refusal('STALE_PLAN')
      if (state.native !== before.native || state.original !== before.original) throw new Refusal('RESOURCE_CHANGED')
      dispatch()
    })
    guard(action)
    if (action === 'check') return { status:'CHECK_REQUESTED',scope,action,after }
    const original = before.original === 'default' ? null : before.original === 'true'
    const expected = action === 'suppress' ? false : before.suppressed ? original : before.native
    const lease = action === 'restore' ? null : before.original ?? String(before.native ?? 'default')
    if (after.native !== expected || after.original !== lease) throw new Refusal('READBACK_FAILED')
    return { status:'PREFERENCE_VERIFIED',scope,action,after }
  }
}
