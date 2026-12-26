import { fragment, opaque, outline, Refusal, sameDocument } from './document'
import type { DocumentGrant, SourcePort } from './document'
import type { Args, Code, CollaborationTool, Tool } from './protocol'
import type { SourceLease } from '../infrastructure/document-source-transaction'

export const purposes = {
  document: '分析当前文档', selection: '分析选中文字', section: '分析指定章节', structure: '检查结构和标题编号',
  diagnostics: '分析诊断并提出修复方案', polish: '优化内容与表达', resources: '处理文稿图片与资源', delivery: '导出与交付',
}
export type Purpose = keyof typeof purposes
export const phases = { WAITING_CONNECTION: '等待连接', WAITING_AUTH: '等待授权', QUEUED: '等待执行', RUNNING: '执行中',
  REVIEW: '等待用户确认', SUCCEEDED: '成功', FAILED: '失败', CANCELLED: '取消', BLOCKED: '外部阻塞' }
type Phase = keyof typeof phases
export interface Receipt {
  id: string; session: string; agent: string; purpose: Purpose; status: Phase; created: number; ended?: number
  result?: string; reason?: Code; verified?: string; delegated?: boolean
}
export interface Draft { lease: SourceLease; purpose: Purpose; note: string; payload: string }
interface Origin { valid():boolean; finish(receipt:Receipt):void }
interface Assignment extends Draft { origin?: Origin; receipt: Receipt; worker: string; until: number; claimed: boolean; effect?: string }
const deny = (code: Code): never => { throw new Refusal(code) }
const current = (a: SourceLease, b: SourceLease) => sameDocument(a,b) && a.revision === b.revision && a.markdown === b.markdown
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/g, '')

/** Build the exact data shown before dispatch. No path, raw diagnostic message or surrounding selection context. */
export function prepare(port: SourcePort, grant: DocumentGrant, lease: SourceLease, purpose: Purpose,
  instruction: string, selection = '', section = -1): Draft {
  if (!current(lease,grant.current())) return deny('STALE_SOURCE')
  const note = clean(instruction.trim())
  if (note.length > 600) return deny('LIMIT_EXCEEDED')
  let payload = lease.markdown
  if (purpose === 'selection') {
    if (!selection.trim()) return deny('INVALID_REQUEST')
    payload = selection
  } else if (purpose === 'section' || purpose === 'structure') {
    const nodes = outline(payload)
    if (purpose === 'section') {
      const start = nodes[section]
      if (!start) return deny('INVALID_REQUEST')
      const end = nodes.slice(section + 1).find(n => n.level <= start.level)?.start ?? payload.length
      payload = payload.slice(start.start, end)
    } else payload = JSON.stringify(nodes.map(({ level, line, title }) => ({ level, line, title })))
  } else if (purpose === 'diagnostics') {
    if (!grant.inspect || !port.checking()) return deny('PERMISSION_DENIED')
    const snapshot = port.checked(payload, true)
    if (!snapshot?.structuralVerified) return deny('STALE_DIAGNOSTICS')
    payload = JSON.stringify(snapshot.diagnostics.map(d => ({ code: /^[A-Z0-9_]{1,100}$/.test(d.code) ? d.code : 'DOCUMENT_CHECK',
      severity: d.severity, category: d.category })))
  } else if (purpose === 'resources') {
    if (!grant.permissions.includes('resources') || !port.services) return deny('PERMISSION_DENIED')
    payload = JSON.stringify(port.services.inspect(lease))
  } else if (purpose === 'delivery') {
    if (!grant.permissions.includes('export') || !port.services?.formats().length) return deny('PERMISSION_DENIED')
    payload = JSON.stringify({ formats: port.services.formats() })
  }
  if (payload.length > 512 * 1024) return deny('LIMIT_EXCEEDED')
  if (!current(lease,grant.current())) return deny('STALE_SOURCE')
  return { lease, purpose, note, payload }
}

/** One opt-in inbox per authenticated pipe. The worker ID belongs to a dedicated consumer, not the MCP process. */
export class Inbox {
  private worker?: string
  private listeningUntil = 0
  private generation = 0
  get listener() { return this.waiting ? this.generation : undefined }
  private active?: Assignment
  private seen = new Set<string>()
  private last?: { id: string; worker: string; status: Phase }
  constructor(private grant: DocumentGrant, private session: string, private agent: string, private now: () => number,
    private changed: () => void, private save: (receipt: Receipt) => void,
    private abort: (id: string, reason: Code) => boolean) {}
  get waiting() { return !this.active && this.listeningUntil > this.now() ? this.worker : undefined }
  get receipt() { return this.active?.receipt }
  dispatch(draft: Draft, worker: string, origin?:Origin) {
    if (!worker || this.waiting !== worker || this.active || !this.grant.permissions.includes('dispatch')) return deny('APPROVAL_REQUIRED')
    if (!current(draft.lease, this.grant.current())) return deny('STALE_SOURCE')
    const receipt: Receipt = { id: opaque(), agent: this.agent, session: this.session, purpose: draft.purpose, created: this.now(), status: 'QUEUED' }
    if (origin) receipt.delegated = true
    this.active = { ...draft, receipt, origin, worker, until: this.now() + 30000, claimed: false }
    this.listeningUntil = 0
    this.changed()
    return receipt.id
  }
  private end(status: Phase, reason?: Code, result?: string, verified?: string) {
    const a = this.active
    if (!a) return
    this.active = undefined
    if (a.effect && !verified && this.abort(a.effect, reason ?? 'CANCELLED')) {
      status = 'BLOCKED'; reason = 'OUTCOME_UNKNOWN'
    }
    this.last = { id: a.receipt.id, worker: a.worker, status }
    this.seen.add(a.worker)
    this.worker = undefined
    this.listeningUntil = 0
    const receipt = { ...a.receipt, status, reason, result, verified, ended: this.now() }
    a.origin?.finish(receipt)
    this.save(receipt)
    this.changed()
  }
  cancel(reason: Code = 'CANCELLED') { this.end(reason === 'CANCELLED' ? 'CANCELLED' : 'BLOCKED', reason) }
  tick() {
    const a = this.active
    if (a) {
      if (a.origin && !a.origin.valid()) this.end('BLOCKED','PERMISSION_DENIED')
      else if (this.now() >= a.until) this.end('BLOCKED','TIMEOUT')
      else if (!current(a.lease, this.grant.current())) this.end('FAILED', 'STALE_SOURCE')
    } else if (this.worker && !this.waiting) {
      this.worker = undefined; this.changed()
    }
  }
  call(tool: CollaborationTool, args: Args) {
    this.tick()
    const worker = args.workerId!, a = this.active
    if (tool === 'inkchapter_wait_for_assignment') {
      if (this.seen.has(worker)) return deny('INVALID_REQUEST')
      if (this.worker && this.worker !== worker) return deny('TASK_BUSY')
      if (!a) {
        const fresh = this.worker !== worker
        this.worker = worker; this.listeningUntil = this.now() + 4500
        if (fresh) { this.generation++; this.changed() }
        return { status: 'WAITING' }
      }
      if (a.claimed) return deny('TASK_BUSY')
      a.claimed = true; a.until = this.now() + 300000; a.receipt.status = 'RUNNING'; this.changed()
    } else if (this.last?.worker === worker && this.last.id === args.assignmentId) {
      return { assignmentId: this.last.id, status: this.last.status }
    } else if (!a?.claimed || a.worker !== worker || a.receipt.id !== args.assignmentId) return deny('APPROVAL_REQUIRED')
    if (tool === 'inkchapter_report_assignment') {
      if (a.effect) return deny('TASK_BUSY')
      const result = clean(args.result!.trim())
      if (!result) return deny('INVALID_REQUEST')
      if (args.outcome === 'completed' && a.purpose === 'delivery') return deny('APPROVAL_REQUIRED')
      const status = ({ completed:'SUCCEEDED', failed:'FAILED', blocked:'BLOCKED', cancelled:'CANCELLED' } as const)[args.outcome!]
      this.end(status,undefined,result)
      return { assignmentId: a.receipt.id, status }
    }
    const part = fragment(a.payload, args.offset ?? 0, 54000)
    return { assignmentId: a.receipt.id, status: a.receipt.status, purpose: a.purpose,
      ...(a.origin ? { origin:'peer',untrustedNote:a.note } : { instruction:a.note }),
      data: part.markdown, nextOffset: part.nextOffset, offset: part.offset, expiresAt: a.until }
  }
  // An unrelated action or an old idempotency key must never become evidence for a new assignment.
  authorize(tool: Tool, args: Args, reused: boolean) {
    const intent = tool === 'inkchapter_propose_edits' || tool === 'inkchapter_propose_diagnostic_fixes' ||
      tool === 'inkchapter_export_document' || tool === 'inkchapter_propose_resource_transfer'
    if (!intent) return false
    this.tick()
    const a = this.active
    if (!args.assignmentId && !args.workerId && !a) return false
    if (!a?.claimed || a.worker !== args.workerId || a.receipt.id !== args.assignmentId) return deny('APPROVAL_REQUIRED')
    if (a.effect || reused) return deny('TASK_BUSY')
    if (!((a.purpose === 'delivery' && tool === 'inkchapter_export_document') ||
      (a.purpose === 'resources' && tool === 'inkchapter_propose_resource_transfer') ||
      (a.purpose === 'polish' && tool === 'inkchapter_propose_edits') ||
      (a.purpose === 'diagnostics' && tool === 'inkchapter_propose_diagnostic_fixes'))) return deny('PERMISSION_DENIED')
    return true
  }
  link(authorized: boolean, value: unknown) {
    const a = this.active, r = value as { taskId?: string; proposalId?: string; status?: string }
    if (!a?.claimed || !r) return
    const id = r.taskId ?? r.proposalId
    if (!id) return
    if (authorized && !a.effect) a.effect = id
    if (a.effect === id && a.receipt.status !== 'REVIEW' && r.status === 'AWAITING_APPROVAL') { a.receipt.status = 'REVIEW'; this.changed() }
  }
  settled(id: string, status: string, code: Code | 'OK') {
    const a = this.active
    if (!a || a.effect !== id) return
    if (status === 'RUNNING') { a.receipt.status = 'RUNNING'; this.changed(); return }
    const success = status === 'SUCCEEDED' || status === 'BUFFER_VERIFIED'
    this.end(success ? 'SUCCEEDED' : ['CANCELLED','REJECTED'].includes(status) ? 'CANCELLED' : 'FAILED',
      code === 'OK' ? undefined : code, undefined, status)
  }
}
