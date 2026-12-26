import type { Receipt } from './assignments'
import type { Args, Code, Permission, Tool } from './protocol'
import { opaque, Refusal } from './document'

export type Audit = { time: number; session: string; action: string; result: Code | 'OK'; ms: number }

/** The settings page owns the whole window. Remote views never take a session selector. */
export class SessionRecords {
  private preview?: { ticket: string; expires: number; kind: 'audit' | 'results'; ids: string[] }
  private ids = new WeakMap<object,string>()
  constructor(private session: string, private permissions: readonly Permission[], private audit: Audit[], private results: Receipt[],
    private now: () => number) {}
  private key(row: object) {
    let id = this.ids.get(row)
    if (!id) this.ids.set(row,id = opaque())
    return id
  }
  call(tool: Tool, args: Args) {
    const results = tool === 'inkchapter_get_assignment_results' || tool === 'inkchapter_clear_assignment_results'
    const clear = tool === 'inkchapter_clear_bridge_audit' || tool === 'inkchapter_clear_assignment_results'
    const kind = results ? 'results' : 'audit', canClear = this.permissions.includes('recordsClear')
    if (!this.permissions.includes('recordsRead') || results && !this.permissions.includes('dispatch') || clear && !canClear) {
      throw new Refusal('PERMISSION_DENIED')
    }
    const own = (row: Audit | Receipt) => row.session === this.session
    const all = results ? this.results : this.audit
    if (clear) {
      const preview = this.preview
      if (!preview || preview.ticket !== args.recordsVersion || preview.kind !== kind || preview.expires <= this.now()) throw new Refusal('STALE_PLAN')
      this.preview = undefined
      const current = all.filter(own)
      if (current.length !== preview.ids.length || current.some((row,i) => this.key(row) !== preview.ids[i])) throw new Refusal('STALE_PLAN')
      for (let i = all.length - 1; i >= 0; i--) if (own(all[i])) all.splice(i,1)
      if (all.some(own)) throw new Refusal('READBACK_FAILED')
      return { status:'CLEARED', kind, removed:current.length }
    }
    if (results && args.receiptId) {
      const row = this.results.find(row => own(row) && row.id === args.receiptId)
      if (!row) throw new Refusal('STALE_PLAN')
      return { status:'DETAIL', receiptId:row.id, result:row.result ?? null, verified:row.verified ?? null }
    }
    const items = results ? this.results.filter(own).map(({ id,purpose,status,created,ended,reason,verified,result }) =>
      ({ receiptId:id,purpose,status,created,ended,reason,verified,hasText:!!result })) :
      this.audit.filter(own).map(({ time,action,result,ms }) => ({ time,action,result,ms }))
    if (canClear) this.preview = { kind, ticket:opaque(), expires:this.now() + 30000, ids:all.filter(own).map(row => this.key(row)) }
    return { status:'LIST', kind, items, ...(canClear && { recordsVersion:this.preview!.ticket }) }
  }
}
