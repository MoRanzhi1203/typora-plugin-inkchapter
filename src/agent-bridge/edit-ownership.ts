import type { SourceLease } from '../infrastructure/document-source-transaction'
import { opaque, Refusal, sameDocument } from './document'
import type { Code } from './protocol'

export type EditState = 'USER_OWNED' | 'HANDOFF_REQUESTED' | 'HANDOFF_VALIDATING' | 'AGENT_OWNED' |
  'TRANSACTION_IN_FLIGHT' | 'RETURN_REQUESTED' | 'INVALIDATED' | 'RECOVERY_REQUIRED'
export interface EditorBarrier { readonly unlockOnly?:boolean; current(): boolean; release(): void }
export interface EditTarget {
  readonly session: string
  readonly grant: string
  readonly host: string
  readonly docId: string
  readonly generation: number
  readonly identity: readonly [string,string]
  readonly lease: SourceLease
}
const same = (a: EditTarget, b: EditTarget) => a.session === b.session && a.grant === b.grant && a.host === b.host &&
  a.docId === b.docId && a.generation === b.generation && a.identity.every((value,i) => value === b.identity[i]) && sameDocument(a.lease,b.lease)
const exact = (a: EditTarget, b: EditTarget) => same(a,b) && a.lease.revision === b.lease.revision && a.lease.markdown === b.lease.markdown
const deny = (code: Code): never => { throw new Refusal(code) }

/** One per host. The ticket and the owner epoch are different, revocable capabilities.
 * Only the local handoff UI starts validation. A remote request can never start or complete it. */
export class EditOwnership {
  private state: EditState = 'USER_OWNED'
  private owner?: EditTarget
  private ticket?: string
  private epoch?: string
  private barrier?: EditorBarrier
  private running = false
  constructor(private changed: () => void, private released?: (session: string) => void) {}
  get phase() { return this.state }
  get unlockOnly() { return !!this.barrier?.unlockOnly }
  get holder() { return this.owner?.session }
  get busy() { return this.running || !!this.owner }
  private enter(state: EditState) { this.state = state; this.changed() }
  status(session: string) {
    const mine = !!this.owner && this.holder === session
    return { state: this.state, mine, ...(mine && this.unlockOnly && { unlockOnly:true }), ...(mine && this.state === 'AGENT_OWNED' && { ownerEpoch: this.epoch }) }
  }
  request(target: EditTarget) {
    if (this.busy || this.state === 'RECOVERY_REQUIRED') return deny('EDIT_OWNERSHIP_REQUIRED')
    this.owner = target
    const ticket = this.ticket = opaque()
    this.enter('HANDOFF_REQUESTED')
    return ticket
  }
  validating(ticket: string) {
    if (this.ticket !== ticket || this.state !== 'HANDOFF_REQUESTED') return false
    this.enter('HANDOFF_VALIDATING')
    return true
  }
  pending(ticket: string) { return ticket === this.ticket && this.state === 'HANDOFF_VALIDATING' }
  accept(ticket: string, target: EditTarget, lock: () => EditorBarrier) {
    if (!this.pending(ticket) || !this.owner) return false
    if (!exact(this.owner,target)) { this.release(true); return false }
    try {
      const guard = lock()
      if (!this.pending(ticket)) { guard.release(); return false }
      this.barrier = guard
      if (!guard.current()) { this.release(true); return false }
      this.ticket = undefined
      this.epoch = opaque()
      this.enter('AGENT_OWNED')
      return true
    } catch { this.release(true); return false }
  }
  private guarded() {
    try { return this.barrier?.current() === true } catch { return false }
  }
  check(target: EditTarget) {
    if (this.running || !this.owner || this.holder !== target.session) return
    if (!exact(this.owner,target) || this.state === 'AGENT_OWNED' && !this.guarded()) this.release(true)
  }
  release(invalidated = false) {
    this.ticket = this.epoch = undefined
    if (this.running) { this.enter('RETURN_REQUESTED'); return }
    if (!this.owner && !this.barrier) return
    const session = this.holder
    this.owner = undefined
    const barrier = this.barrier
    try { barrier?.release(); this.barrier = undefined }
    catch { this.enter('RECOVERY_REQUIRED'); return }
    finally { if (session) this.released?.(session) }
    this.enter(invalidated ? 'INVALIDATED' : 'USER_OWNED')
  }
  /** Only short synchronous commits. Never hold the in-flight state over an await. */
  transact<T>(epoch: string, target: EditTarget, work: (current: () => boolean) => T,
    readback: (result: T) => { target: EditTarget; expected: string; moduleGeneration?: number }, operation?:'unlock') {
    if (this.unlockOnly && operation !== 'unlock') return deny('DOCUMENT_LOCKED')
    if (this.state === 'RECOVERY_REQUIRED') return deny('RECOVERY_REQUIRED')
    if (this.state === 'HANDOFF_REQUESTED' || this.state === 'HANDOFF_VALIDATING') return deny('HANDOFF_PENDING')
    if (this.running || !this.owner || this.state !== 'AGENT_OWNED' || this.epoch !== epoch ||
        this.holder !== target.session) return deny('EDIT_OWNERSHIP_REQUIRED')
    if (!exact(this.owner,target) || !this.guarded()) { this.release(true); return deny('STALE_SOURCE') }
    this.running = true
    this.state = 'TRANSACTION_IN_FLIGHT'
    const current = () => this.epoch === epoch && this.state === 'TRANSACTION_IN_FLIGHT' && this.guarded()
    let verified = false
    try {
      const result = work(current)
      const after = readback(result)
      const next = after.moduleGeneration
      if (next !== undefined && next !== target.generation) {
        // Only a verified module transaction may advance the assembly while holding
        // the same editor. No edit, revision, identity or grant change can ride along.
        if (next <= target.generation || !exact({ ...target, generation: next },after.target)) return deny('READBACK_FAILED')
        if (current()) {
          this.epoch = opaque()
          epoch = this.epoch
        }
      } else if (!same(target,after.target)) return deny('READBACK_FAILED')
      if (after.target.lease.markdown !== after.expected) return deny('READBACK_FAILED')
      this.owner = after.target
      verified = true
      return result
    } finally {
      this.running = false
      if (!verified) this.release(true)
      else if (!current()) this.release()
      else this.enter('AGENT_OWNED')
    }
  }
}
