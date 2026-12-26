import type { DocumentProtection } from '../document-utilities/document-protection'
import type { RecoveryEntry, Source } from '../infrastructure/document-recovery-store'
import { decodeSnapshot, describe, digest } from '../infrastructure/document-version-io'
import { opaque, Refusal } from './document'
import { appendChunk, replacementCandidate, type Assembly } from './replacement'
import type { Args, Tool } from './protocol'

interface Choice { planId:string; index:string; candidateHash:string; next:string; selected?:RecoveryEntry; role?:Source; diskHash:string; expiresAt:number; generation:number }
export function resolutionTool(tool: Tool) {
  return tool === 'inkchapter_restore_recovery' || tool === 'inkchapter_keep_recovery' ||
    tool === 'inkchapter_merge_recovery' || tool === 'inkchapter_apply_recovery'
}
/** Preparation here is read-only. DocumentProtection.prepare itself backs up bytes,
 * so it is entered only inside an authorized, synchronous application transaction. */
export class RecoveryResolution {
  private choice?: Choice
  private parts?: Assembly & { id:string; index:string; record?:string; expiresAt:number }
  constructor(private now: () => number) {}
  clear() { this.choice = this.parts = undefined }
  ready(index: string, generation: number) {
    return !!this.choice && this.choice.index === index && this.choice.expiresAt > this.now() && this.choice.generation === generation
  }
  plan(service: DocumentProtection, args: Args, tool: Tool, selected: RecoveryEntry | undefined, generation: number) {
    if (selected?.incomplete || service.failure) throw new Refusal('ACCESS_UNVERIFIED')
    const index = args.recoveryVersion!, { lease,disk } = service.preview(), source = lease.markdown
    this.choice = undefined
    if (tool !== 'inkchapter_merge_recovery') this.parts = undefined
    let next = source
    if (tool === 'inkchapter_merge_recovery') {
      if (!args.offset && !args.proposalId) this.parts = { id:opaque(),index,record:args.recoveryId,expiresAt:this.now() + 120000,
        parts:[],received:0,total:args.totalLength! }
      const parts = this.parts
      if (!parts || parts.index !== index || parts.record !== args.recoveryId || parts.expiresAt <= this.now() ||
          (args.offset || args.proposalId) && parts.id !== args.proposalId) throw new Refusal('STALE_PLAN')
      if (!appendChunk(parts,{ ...args,overwrite:'current-buffer' })) {
        return { status:'RECEIVING',proposalId:parts.id,nextOffset:parts.received,totalLength:parts.total }
      }
      this.parts = undefined
      next = parts.parts.join('')
    } else if (tool === 'inkchapter_restore_recovery') {
      const role = args.role as Source
      if (!selected && role !== 'disk' || selected && !selected.record.parts[role]) throw new Refusal('INVALID_REQUEST')
      if ((selected?.record.parts[role]?.size ?? disk.bytes.length) > 2097152) throw new Refusal('LIMIT_EXCEEDED')
      const bytes = selected ? service.store.read(selected,role) : disk.bytes
      if (!describe(bytes).text) throw new Refusal('ACCESS_UNVERIFIED')
      next = role === 'disk' || role === 'base' ? decodeSnapshot(bytes) : bytes.toString('utf8')
    } else if (tool !== 'inkchapter_keep_recovery') throw new Refusal('INVALID_REQUEST')
    if (source.length > 524288 || next.length > 524288) throw new Refusal('LIMIT_EXCEEDED')
    if (next !== source) replacementCandidate(source,[{ start:0,end:source.length,before:source,after:next }])
    const planId = opaque(), candidateHash = digest(next), expiresAt = this.now() + 60000
    this.choice = { planId,index,candidateHash,next,selected,role:args.role as Source | undefined,diskHash:disk.version.sha,expiresAt,generation }
    return { status:'PLANNED',planId,candidateHash,expiresAt,generation,beforeHash:digest(source),diskHash:disk.version.sha,
      changed:next !== source,length:next.length,saveRequired:describe(next).text !== disk.version.text }
  }
  apply(service: DocumentProtection, args: Args, generation: number, current: () => boolean) {
    const choice = this.choice
    if (!choice || !this.ready(args.recoveryVersion!,generation) || choice.planId !== args.planId ||
        choice.candidateHash !== args.candidateHash) throw new Refusal('STALE_PLAN')
    this.clear()
    const preview = service.preview(), { selected,next } = choice
    if (preview.disk.version.sha !== choice.diskHash || selected && choice.role &&
        digest(service.store.read(selected,choice.role)) !== selected.record.parts[choice.role]?.sha) throw new Refusal('RESOURCE_CHANGED')
    const authorized = () => current() && choice.expiresAt > this.now()
    if (!authorized()) throw new Refusal('EDIT_OWNERSHIP_REQUIRED')
    try {
      const plan = service.prepare(preview,next,selected,authorized)
      const resolution = service.apply(plan)
      return { expected:next, resolution, diskHash:choice.diskHash, candidateHash:choice.candidateHash, status:'BUFFER_VERIFIED', bufferVerified:true, disk:'DISK_UNCONFIRMED' }
    } catch { throw new Refusal('READBACK_FAILED') }
  }
}
