import { createHash } from 'crypto'
import type { SourceEffect } from '../core/capability-registry'
import type { Rotation } from '../infrastructure/section-rotation'
import { fragment, opaque, Refusal } from './document'
import type { DocumentGrant, SourcePort } from './document'
import { appendChunk, replacementCandidate, type Assembly } from './replacement'
import { candidate, describeChanges } from './patches'
import { messages, structural, structureIds, isHeadingWrite, isObjectWrite, isObjectProposal, imageOwner, nameOwner } from './protocol'
import type { Args, Code, Patch, Tool } from './protocol'
import type { DocumentDiagnosticsSnapshot } from '../document-utilities/diagnostics-types'

type Phase = 'RECEIVING' | 'UNCHANGED' | 'PREVIEW_READY' | 'AWAITING_APPROVAL' | 'APPROVED' | 'APPLYING' | 'BUFFER_VERIFIED' |
  'REJECTED' | 'EXPIRED' | 'CANCELLED' | 'STALE' | 'READBACK_FAILED' | 'FAILED'
type Context = { replacement?: boolean; assembly?: Assembly; languageOnly?: boolean; rotation?: Rotation; docId: string; version: string; baseline: string; groups: Patch[][]; selected: boolean[]
  snapshot: DocumentDiagnosticsSnapshot | null; diagnostic: boolean; code?: string; diagnostics?: Args['diagnostics']; mode?: Args['mode']; structure?: Args; effect?: SourceEffect }
type Operation = { replacement?: boolean; proposalId: string; version: string; summary: string; expiresAt: number; status: Phase; reason?: Code
  ledger?: SourceEffect['ledger']; adoptions?: readonly number[]; ownershipOnly?: boolean; naming?: boolean
  hash: string; count: number; skipped?: number; deferred?: number; context?: Context; approval?: string; revision: string }
// A rule extension is a prose planner; it never inherits the structural exemption.
const structured = (args?: Args) => !!imageOwner(args?.capabilityId) || isHeadingWrite(args?.capabilityId) || isObjectWrite(args?.capabilityId) || structureIds.some(id => id === args?.capabilityId)
// The local reviewer sees the exact diff; never echo a signed URL, file path or inline payload to MCP.
const imageChange = (id:unknown) => id === 'object.reuse-image' || !!imageOwner(id)
const maskImage = <T extends Patch>(p: T) => ({ ...p, before: '[图片原文]', after: '[图片修改]' })
const large = (patches: Patch[]) => Buffer.byteLength(JSON.stringify(patches)) > 12000
const flatten = (groups: Patch[][], selected: boolean[]) => groups.filter((_, i) => selected[i]).flat().sort((a, b) => a.start - b.start)
function prepare(markdown: string, changes: Patch[], ctx: Pick<Context,'replacement' | 'structure' | 'effect' | 'diagnostic' | 'rotation' | 'languageOnly'>, port: SourcePort) {
  if (ctx.replacement) return replacementCandidate(markdown,changes)
  if (ctx.structure?.capabilityId === 'document.properties') {
    const next = ctx.effect?.properties?.next, p = changes[0]
    if (!next || changes.length !== 1 || p.start > p.end || p.end > markdown.length ||
        markdown.slice(p.start,p.end) !== p.before || markdown.slice(0,p.start)+p.after+markdown.slice(p.end) !== next ||
        !ctx.effect?.current()) throw new Refusal('PROTECTED_SOURCE')
    return {next,hash:createHash('sha256').update(JSON.stringify([markdown,next,ctx.effect.proof])).digest('hex')}
  }
  const claims = isObjectWrite(ctx.structure?.capabilityId) && ctx.effect?.adoptions
  const caption = nameOwner(ctx.structure?.capabilityId) && ctx.effect?.caption
  const ledger = ctx.structure?.capabilityId === 'heading.reconcile' && ctx.effect?.ledger
  if (!changes.length && (claims && claims.length || caption || ledger)) {
    // Metadata-only changes bind the reviewed scope and the original store version.
    const hash = createHash('sha256').update(JSON.stringify([markdown,ctx.effect!.proof,claims,caption,ledger])).digest('hex')
    return { next:markdown, hash }
  }
  const body = ctx.effect?.body
  if (body && (body.binding ? !body.binding.reference || ctx.structure?.capabilityId !== 'object.insert-reference'
    : ctx.structure?.capabilityId !== 'object.edit-body')) throw new Refusal('PROTECTED_SOURCE')
  return candidate(markdown,changes,ctx.diagnostic || structured(ctx.structure),port.captions?.(),ctx.rotation,ctx.languageOnly,body)
}
const errorCode = (error: unknown): Code => error instanceof Refusal ? error.code : 'INTERNAL_ERROR'

/** Owned by one authenticated connection. Only one pending candidate; retain bounded, text-free terminal receipts. */
export class Operations {
  private history = new Map<string, Operation>()
  private active?: Operation
  constructor(private port: SourcePort, private grant: DocumentGrant, private now: () => number,
    private record: (action: string, result: Code | 'OK', id?: string) => void, private changed: () => void) {}

  private finish(op: Operation, status: Phase, reason?: Code) {
    if (op !== this.active) return
    op.status = status
    op.reason = reason
    op.context = undefined
    op.approval = undefined
    this.active = undefined
    this.record(status, reason ?? 'OK', op.proposalId)
    op.summary = ''
    if (status === 'BUFFER_VERIFIED' && op.ledger) this.port.feedback?.(reason ? '归属记录未确认，请重新检查。' : '已核对标题编号归属，正文未变。',!!reason)
    else if (status === 'BUFFER_VERIFIED' && op.naming) this.port.feedback?.(reason ? '名称保存结果未确认，请先检查题注文件。' : '题注名称已保存并回读，正文未变。',!!reason)
    else if (status === 'BUFFER_VERIFIED' && op.ownershipOnly) this.port.feedback?.(reason ? '题注归属未确认，请先检查。' : '已接管题注，正文未变。',!!reason)
    else if (status === 'BUFFER_VERIFIED' && reason) this.port.feedback?.('正文已更新，编号归属未确认。请核对后再操作。',true)
    else if (status === 'BUFFER_VERIFIED') this.port.feedback?.('已应用所选修改，可使用撤销。尚未核实磁盘保存。', false)
    else if (reason && status !== 'REJECTED' && status !== 'CANCELLED') this.port.feedback?.(messages[reason], true)
    this.changed()
  }
  private fail(op: Operation, code: Code) {
    const status = code === 'APPROVAL_EXPIRED' ? 'EXPIRED' : code === 'READBACK_FAILED' ? 'READBACK_FAILED' :
      ['STALE_SOURCE','STALE_DIAGNOSTICS','STALE_PLAN','DOC_NOT_AUTHORIZED','SOURCE_DISK_CONFLICT'].includes(code) ? 'STALE' : 'FAILED'
    this.finish(op, status, code)
  }
  private receipt(op: Operation) {
    return { proposalId: op.proposalId, sourceVersion: op.version, status: op.status, reason: op.reason,
      ...(op.replacement && { replacement:true }),
      ...(op.context?.assembly && { nextOffset:op.context.assembly.received,totalLength:op.context.assembly.total }),
      ...(op.ledger && { ledger:op.ledger,ledgerVerified:op.status === 'BUFFER_VERIFIED' && !op.reason }),
      ...(op.naming && { captionVerified:op.status === 'BUFFER_VERIFIED' && !op.reason }),
      ...(op.context?.effect?.caption && { caption:op.context.effect.caption }),
      ...(op.adoptions?.length && { adoptionLines: op.adoptions, ownershipOnly: !!op.ownershipOnly }),
      ...(op.deferred !== undefined && { deferredDiagnostics:op.deferred }),
      candidateHash: op.hash, selectedChanges: op.count, ...(op.skipped !== undefined && { skippedDiagnostics: op.skipped }), expiresAt: op.expiresAt,
      bufferVerified: op.status === 'BUFFER_VERIFIED', disk: 'DISK_UNCONFIRMED', saveRequested: false }
  }
  private plan(markdown: string, snapshot: DocumentDiagnosticsSnapshot | null, { code, diagnostics, mode }: Args) {
    const planner = this.port.planner?.()
    if (!planner || !this.port.checking()) throw new Refusal('CAPABILITY_UNAVAILABLE')
    if (!snapshot || snapshot.structuralVerified !== true) throw new Refusal('STALE_DIAGNOSTICS')
    if ((code || mode) && diagnostics) throw new Refusal('INVALID_REQUEST')
    const selection = diagnostics && this.grant.selectedDiagnostics(snapshot,diagnostics)
    const result = planner(markdown, snapshot, code, selection, mode === 'allSafe' || mode === 'safeBatch', mode === 'safeBatch')
    if ('error' in result) throw new Refusal(result.error!)
    if (selection && result.groups.length !== selection.length) throw new Refusal('CAPABILITY_UNAVAILABLE')
    return result
  }
  private validate(op: Operation, disk = true) {
    const ctx = op.context
    if (!ctx || op !== this.active || op.expiresAt <= this.now()) throw new Refusal('APPROVAL_EXPIRED')
    const lease = this.grant.snapshot(ctx), markdown = lease.markdown
    if (ctx.replacement && !this.grant.permissions.includes('replaceDocument')) throw new Refusal('PERMISSION_DENIED')
    if (ctx.structure) {
      if (ctx.effect && !ctx.effect.current()) throw new Refusal('STALE_PLAN')
      let fresh: SourceEffect | undefined
      const proposal = this.grant.structure(ctx.structure, effect => { fresh = effect })
      if (fresh?.proof !== ctx.effect?.proof || JSON.stringify(fresh?.body) !== JSON.stringify(ctx.effect?.body) ||
          JSON.stringify(fresh?.ledger) !== JSON.stringify(ctx.effect?.ledger) || JSON.stringify(fresh?.adoptions) !== JSON.stringify(ctx.effect?.adoptions) ||
          JSON.stringify(proposal.patches) !== JSON.stringify(ctx.groups[0]))
        throw new Refusal('STALE_PLAN')
      ctx.effect = fresh
    }
    if (ctx.diagnostic) {
      if (this.port.checked(markdown) !== ctx.snapshot) throw new Refusal('STALE_DIAGNOSTICS')
      const fresh = this.plan(markdown, ctx.snapshot, ctx)
      if (fresh.languageOnly !== ctx.languageOnly || JSON.stringify(fresh.groups) !== JSON.stringify(ctx.groups)) throw new Refusal('STALE_DIAGNOSTICS')
    }
    if (disk && this.port.writer!.baseline(lease) !== ctx.baseline) throw new Refusal('SOURCE_DISK_CONFLICT')
    return lease
  }
  cancelLinked(id: string, reason: Code) {
    const op = this.active
    if (op?.proposalId !== id) return false
    if (op.status === 'APPLYING') return true
    this.finish(op, 'CANCELLED', reason)
    return false
  }
  tick() {
    const op = this.active
    if (!op || op.status === 'APPLYING') return
    try { this.validate(op, false) } catch (error) { this.fail(op, errorCode(error)) }
  }
  private remember(op: Operation) {
    this.active = op
    this.history.set(op.proposalId,op)
    if (this.history.size > 32) this.history.delete(this.history.keys().next().value!)
  }
  private replace(args: Args) {
    if (!this.grant.propose || this.grant.inboxOnly || !this.grant.permissions.includes('replaceDocument')) throw new Refusal('PERMISSION_DENIED')
    this.tick()
    let op = this.active
    if (!args.proposalId) {
      if (op) throw new Refusal('TASK_BUSY')
      if (args.offset !== 0) throw new Refusal('INVALID_REQUEST')
      const lease = this.grant.snapshot(args)
      if (lease.markdown.length > 524288) throw new Refusal('LIMIT_EXCEEDED')
      op = { proposalId:opaque(),version:args.version!,summary:'替换整篇正文（不保存）',status:'RECEIVING',hash:'',count:0,
        revision:opaque(),expiresAt:this.now() + 300000,replacement:true,
        context:{ docId:args.docId!,version:args.version!,baseline:this.port.writer!.baseline(lease),groups:[],selected:[],
          snapshot:null,diagnostic:false,replacement:true,assembly:{ parts:[],received:0,total:args.totalLength! } } }
    } else if (!op || op.proposalId !== args.proposalId || op.status !== 'RECEIVING') throw new Refusal('STALE_PLAN')
    const ctx = op.context!, upload = ctx.assembly!
    if (args.version !== ctx.version || args.docId !== ctx.docId) throw new Refusal('STALE_SOURCE')
    const complete = appendChunk(upload,args)
    if (!args.proposalId) this.remember(op)
    if (!complete) return this.receipt(op)
    try {
      const { markdown } = this.validate(op)
      const after = upload.parts.join('')
      ctx.assembly = undefined
      if (after === markdown) { this.finish(op,'UNCHANGED'); return this.receipt(op) }
      ctx.groups = [[{ start:0,end:markdown.length,before:markdown,after }]]
      ctx.selected = [true]
      op.hash = replacementCandidate(markdown,ctx.groups[0]).hash
      op.status = 'PREVIEW_READY'; op.count = 1; op.expiresAt = this.now() + 120000
      return { ...this.receipt(op),summary:op.summary,paged:true }
    } catch (error) { this.fail(op,errorCode(error)); throw error }
  }
  call(tool: Tool, args: Args) {
    if (tool === 'inkchapter_propose_replacement') return this.replace(args)
    const structure = structural(tool, args) ? args : undefined
    if (structure || tool === 'inkchapter_propose_edits' || tool === 'inkchapter_propose_diagnostic_fixes') {
      this.tick()
      if (this.active) throw new Refusal('LIMIT_EXCEEDED')
      const lease = this.grant.snapshot(args)
      if (lease.markdown.length > 512 * 1024) throw new Refusal('LIMIT_EXCEEDED')
      const baseline = this.port.writer!.baseline(lease)
      const diagnostic = tool === 'inkchapter_propose_diagnostic_fixes'
      const snapshot = this.port.checked(lease.markdown)
      const plan = diagnostic ? this.plan(lease.markdown, snapshot, args) : undefined
      let effect: SourceEffect | undefined
      const action = structure && this.grant.structure(structure, planned => { effect = planned })
      const naming = !!nameOwner(args.capabilityId)
      const ledger = args.capabilityId === 'heading.reconcile' ? effect?.ledger : undefined
      if (args.capabilityId === 'heading.reconcile' && (!ledger || action?.patches.length)) throw new Refusal('STALE_PLAN')
      const numbered = isHeadingWrite(args.capabilityId) || isObjectWrite(args.capabilityId) || naming || !!ledger
      if (naming && (!effect?.caption || action?.patches.length)) throw new Refusal('STALE_PLAN')
      if (action && (numbered || args.capabilityId === 'document.properties' || imageOwner(args.capabilityId))) {
        if (numbered && !effect?.current()) throw new Refusal('STALE_PLAN')
        if (!action.patches.length && !(ledger && (ledger.added || ledger.updated || ledger.removed)) && !effect?.adoptions?.length && effect?.caption?.before === effect?.caption?.after) return { status: 'UNCHANGED', docId: args.docId, version: args.version,
          capabilityId: args.capabilityId, schemaVersion: args.schemaVersion, generation: args.generation,
          bufferVerified: false, selectedChanges: 0, result: action }
      }
      const groups = action ? [action.patches] : plan?.groups ?? args.changes!.map(p => [p])
      const selected = groups.map(() => true)
      const changes = diagnostic || structure ? flatten(groups, selected) : args.changes!
      const rotation = structure && this.grant.rotation(structure,lease.markdown.length)
      const languageOnly = plan?.languageOnly
      const { hash } = prepare(lease.markdown,changes,{ diagnostic,structure,effect,rotation,languageOnly },this.port)
      this.grant.snapshot(args)
      const ctx = { languageOnly, rotation, docId: args.docId!, version: args.version!, baseline, groups, selected, snapshot, diagnostic, structure, effect, code: args.code, diagnostics: args.diagnostics, mode: args.mode }
      const op: Operation = { proposalId: opaque(), version: ctx.version, summary: diagnostic ? '墨章诊断修复' : action?.summary ?? args.summary ?? '正文修改',
        expiresAt: this.now() + 120000, status: 'PREVIEW_READY', hash,
        deferred: args.mode === 'safeBatch' ? plan?.deferred : undefined,
        ledger, adoptions: effect?.adoptions, naming, ownershipOnly: !changes.length && !naming, count: naming || ledger ? 1 : changes.length || effect?.adoptions?.length || 0, skipped: plan?.skipped, context: ctx, revision: opaque() }
      this.remember(op)
      return { ...this.receipt(op), summary: op.summary, ...(action && { docId: ctx.docId, version: ctx.version,
        generation: args.generation, capabilityId: args.capabilityId, schemaVersion: args.schemaVersion,
        ...(rotation && large(changes) ? { paged:true } : { result: imageChange(args.capabilityId) ? { summary: action.summary, patches: action.patches.map(maskImage) } : action }) }) }
    }
    const op = this.history.get(args.proposalId!)
    if (!op) throw new Refusal('APPROVAL_REQUIRED')
    this.tick()
    if (tool === 'inkchapter_get_operation_status') return this.receipt(op)
    if (tool === 'inkchapter_cancel_operation') {
      if (op === this.active && op.status !== 'APPLYING') this.finish(op, 'CANCELLED', 'CANCELLED')
      return this.receipt(op)
    }
    if (op.status === 'RECEIVING') throw new Refusal('APPROVAL_REQUIRED')
    if (op !== this.active || !op.context) return this.receipt(op)
    const ctx = op.context
    try {
      const lease = this.validate(op)
      if (tool === 'inkchapter_preview_edits') {
        const changes = flatten(ctx.groups,ctx.selected)
        const info = { ...this.receipt(op), summary: op.summary, protection: 'VERIFIED',
          diagnostics: ctx.snapshot?.structuralVerified ? 'verified' : 'degraded' }
        if (ctx.replacement && changes.length || ctx.rotation && large(changes)) {
          const { start,end,before,after } = changes[0]
          const page = fragment(before + after,args.offset ?? 0,52000)
          return { ...info, paged:true, start,end, beforeLength:before.length, afterLength:after.length, ...page }
        }
        if (args.offset) throw new Refusal('INVALID_REQUEST')
        return { ...info, changes: describeChanges(lease.markdown,changes).map(p =>
          imageChange(ctx.structure?.capabilityId) ? { ...maskImage(p), section: '' } : p) }
      }
      if (tool !== 'inkchapter_request_apply') throw new Refusal('INVALID_REQUEST')
      if (op.status === 'PREVIEW_READY') { op.status = 'AWAITING_APPROVAL'; this.changed() }
      return this.receipt(op)
    } catch (error) {
      if (tool !== 'inkchapter_preview_edits' || errorCode(error) !== 'INVALID_REQUEST') this.fail(op, errorCode(error))
      throw error
    }
  }
  review() {
    const op = this.active, ctx = op?.context
    if (!op || !ctx || op.status !== 'AWAITING_APPROVAL') return
    let source: string
    try { source = this.grant.snapshot(ctx).markdown } catch { return }
    const patches = ctx.groups.flat(), details = describeChanges(source, patches)
    let index = 0
    return { ...this.receipt(op), revision: op.revision, summary: op.summary,
      diagnostics: ctx.snapshot?.structuralVerified ? ctx.snapshot.diagnostics.length : null,
      groups: ctx.groups.map((group, i) => ({ selected: ctx.selected[i], changes: group.map(() => details[index++]) })) }
  }
  select(revision: string, index: number) {
    const op = this.active, ctx = op?.context
    if (!op || !ctx || op.revision !== revision || op.status !== 'AWAITING_APPROVAL' || !(index in ctx.selected)) return
    try {
      const lease = this.validate(op)
      const chosen = ctx.selected.slice()
      chosen[index] = !chosen[index]
      const changes = flatten(ctx.groups, chosen)
      op.count = changes.length || (chosen[0] ? op.naming || op.ledger ? 1 : op.adoptions?.length ?? 0 : 0)
      op.hash = op.count ? prepare(lease.markdown,changes,ctx,this.port).hash : ''
      op.approval = undefined
      op.revision = opaque()
      ctx.selected = chosen
      this.changed()
    } catch (error) { this.fail(op, errorCode(error)) }
  }
  get reviewing() { return this.active?.status === 'AWAITING_APPROVAL' }
  cancelPending() {
    if (this.active && this.active.status !== 'APPLYING') this.finish(this.active,'CANCELLED','EDIT_OWNERSHIP_REQUIRED')
  }
  execute(args: Args, current: () => boolean) {
    const op = this.history.get(args.proposalId!)
    if (!op || args.candidateHash !== op.hash) throw new Refusal('APPROVAL_REQUIRED')
    if (op !== this.active || op.status !== 'PREVIEW_READY' || !op.context) throw new Refusal('STALE_PLAN')
    if (op.context.version !== args.version || op.context.docId !== args.docId) throw new Refusal('STALE_SOURCE')
    if (isObjectProposal(op.context.structure?.capabilityId)) throw new Refusal('APPROVAL_REQUIRED')
    const expected = this.commit(op,op.context,current,current)
    return { receipt: this.receipt(op), expected }
  }
  decide(revision: string, accept: boolean, connected: () => boolean) {
    const op = this.active, ctx = op?.context
    if (!op || !ctx || op.status !== 'AWAITING_APPROVAL' || op.revision !== revision) return
    if (!accept) return this.finish(op, 'REJECTED', 'APPROVAL_DENIED')
    if (!op.count) return
    this.commit(op,ctx,connected)
  }
  private commit(op: Operation, ctx: Context, connected: () => boolean, delegated?: () => boolean) {
    const revision = op.revision
    try {
      const lease = this.validate(op)
      const changes = flatten(ctx.groups,ctx.selected)
      const draft = prepare(lease.markdown,changes,ctx,this.port)
      if (draft.hash !== op.hash || !connected()) throw new Refusal('APPROVAL_EXPIRED')
      const nonce = op.approval = opaque()
      op.status = 'APPROVED'
      this.record(delegated ? 'delegated' : 'approve', 'OK')
      op.status = 'APPLYING'
      const write = () => this.grant.commit(lease, draft.next, (original, next) => {
        if (op.approval !== nonce) return false
        op.approval = undefined
        if (ctx.structure && this.port.actions?.generation !== ctx.structure.generation || ctx.effect && !ctx.effect.current()) return false
        return connected() && op === this.active && revision === op.revision && op.expiresAt > this.now() &&
          original === lease && next === draft.next && op.hash === draft.hash && this.port.writer!.baseline(lease) === ctx.baseline
      }, delegated, ctx.rotation, ctx.languageOnly ? changes : undefined, ctx.effect?.body)
      if (ctx.structure?.capabilityId === 'document.properties') ctx.effect!.properties!.apply(write)
      else write()
      if (op.approval) throw new Refusal('APPROVAL_REQUIRED')
      let reason: Code | undefined
      if (ctx.effect) {
        try {
          if (this.port.actions?.generation !== ctx.structure?.generation || !ctx.effect.verified(draft.next,connected)) reason = 'OUTCOME_UNKNOWN'
        } catch { reason = 'OUTCOME_UNKNOWN' }
      }
      this.finish(op, 'BUFFER_VERIFIED',reason)
      return draft.next
    } catch (error) {
      this.fail(op, errorCode(error))
      if (delegated) throw error
    }
  }
}
