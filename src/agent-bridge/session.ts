import { capabilities, display, DocumentGrant, opaque, Refusal, sameDocument } from './document'
import type { SourcePort } from './document'
import { Operations } from './operations'
import { ResourceTasks } from './tasks'
import { tasks, edits, exact, failure, idPattern, isObject, protocol, valid } from './protocol'
import type { Code, Tool, Permission, TaskTool } from './protocol'
import type { SourceLease } from '../infrastructure/document-source-transaction'

export type Audit = { time: number; session: string; action: string; result: Code | 'OK'; ms: number }
export interface Transport {
  send(id: string, body: object): void
  close(id: string): void
  update(): void
  reserve?(id: string, keys: [string, string], result: (ok: boolean) => void): void
}
interface Peer {
  label: string; session: string; started: number; expires: number; challenge?: string
  pending?: { lease: SourceLease; requestId: string }
  reserving?: boolean; operations?: Operations; tasks?: ResourceTasks
  token?: string; grant?: DocumentGrant; next: number; requests: Set<string>
}
const key = (s: unknown): s is string => typeof s === 'string' && idPattern.test(s)
export class Sessions {
  private peers = new Map<string, Peer>()
  readonly audit: Audit[] = []
  constructor(private source: SourcePort, private io: Transport, private host: string, private now = Date.now) {}
  list() {
    return [...this.peers].map(([id, p]) => ({ id, label: p.label, started: p.started, inspect: p.grant?.inspect, propose: p.grant?.propose, review: p.operations?.review(),
      permissions: p.grant?.permissions, task: p.tasks?.review(),
      document: p.pending ? display(p.pending.lease) : p.grant ? p.grant.name : '', pending: !!p.pending && !p.reserving, connected: !!p.grant }))
  }
  private record(p: Peer, action: string, result: Audit['result'], start = this.now()) {
    this.audit.push({ time: this.now(), session: p.session, action, result, ms: this.now() - start })
    if (this.audit.length > 100) this.audit.shift()
  }
  drop(id: string, reason: Code = 'CANCELLED', remote = false) {
    const peer = this.peers.get(id)
    if (peer) {
      this.peers.delete(id)
      peer.tasks?.dispose()
      this.record(peer, 'disconnect', reason)
      this.io.update()
    }
    if (!remote) this.io.close(id)
  }
  reset() { for (const id of this.peers.keys()) this.drop(id) }
  tick() {
    // Read once per window, not once per session.
    let lease: SourceLease | undefined
    for (const [id, p] of this.peers) {
      if (p.expires <= this.now()) { this.drop(id, 'TIMEOUT'); continue }
      if (p.pending || p.grant) {
        try {
          lease ??= this.source.read()
          if (p.pending && !sameDocument(p.pending.lease, lease)) throw new Error()
          p.grant?.current(lease)
          p.operations?.tick()
          p.tasks?.tick()
        } catch { this.drop(id, 'DOC_NOT_AUTHORIZED') }
      }
    }
  }
  task(id: string, revision: string, option: Parameters<ResourceTasks['decide']>[1], index?: number) {
    const peer = this.peers.get(id)
    if (!peer?.tasks || peer.reserving) return
    const decide = () => { void peer.tasks?.decide(revision, option, index) }
    if (option !== 'accept') return decide()
    if (!this.io.reserve || !peer.grant || !this.source.writer || peer.tasks.review()?.revision !== revision) return
    try {
      const keys = this.source.writer.identity(peer.grant.current())
      peer.reserving = true
      this.io.reserve(id, keys, ok => {
        peer.reserving = false
        if (this.peers.get(id) !== peer) return
        if (!ok) return this.drop(id, 'HOST_AMBIGUOUS')
        decide()
      })
    } catch { this.drop(id, 'DOC_NOT_AUTHORIZED') }
  }
  select(id: string, revision: string, index: number) {
    this.peers.get(id)?.operations?.select(revision, index)
  }
  approve(id: string, revision: string, accept: boolean) {
    const peer = this.peers.get(id)
    if (!peer) return
    const alive = () => this.peers.get(id) === peer && peer.expires > this.now()
    if (!accept) return peer.operations?.decide(revision, false, alive)
    if (!this.io.reserve || !peer.grant || !this.source.writer || peer.reserving) return
    const review = peer.operations?.review()
    if (!review || review.revision !== revision) return
    try {
      const keys = this.source.writer.identity(peer.grant.current())
      peer.reserving = true
      this.io.reserve(id, keys, ok => {
        peer.reserving = false
        if (!alive()) return
        if (!ok) return this.drop(id, 'HOST_AMBIGUOUS')
        peer.operations?.decide(revision, true, alive)
      })
    } catch { this.drop(id, 'DOC_NOT_AUTHORIZED') }
  }
  decide(id: string, choice: 'deny' | 'read' | 'inspect' | 'propose', permissions: Permission[] = []) {
    const peer = this.peers.get(id)
    if (!peer?.pending || peer.reserving) return
    if (choice === 'deny' || (choice !== 'propose' && !permissions.length)) return this.complete(id, choice)
    if (!this.io.reserve || !this.source.writer) return this.complete(id, 'deny')
    try {
      const keys = this.source.writer.identity(peer.pending.lease)
      peer.reserving = true
      this.io.reserve(id, keys, ok => {
        if (this.peers.get(id) === peer) this.complete(id, ok ? choice : 'deny', 'HOST_AMBIGUOUS', permissions)
      })
      this.io.update()
    } catch (error) { this.complete(id, 'deny', error instanceof Refusal ? error.code : 'DOCUMENT_UNBOUND') }
  }
  private complete(id: string, choice: 'deny' | 'read' | 'inspect' | 'propose', denied: Code = 'PERMISSION_DENIED', permissions: Permission[] = []) {
    const p = this.peers.get(id)
    if (!p?.pending) return
    const { lease, requestId } = p.pending
    p.pending = undefined
    p.reserving = false
    let refusal: Code = denied
    try {
      if (p.expires <= this.now()) refusal = 'TIMEOUT'
      else if (!sameDocument(lease, this.source.read())) refusal = 'DOC_NOT_AUTHORIZED'
      else if (choice !== 'deny') {
        p.grant = new DocumentGrant(this.source, lease, this.host, choice !== 'read', choice === 'propose', permissions)
        if (permissions.length && this.source.services) p.tasks = new ResourceTasks(this.source, p.grant, this.now,
          () => this.io.update(), () => this.peers.get(id) === p && p.expires > this.now(),
          (action, result) => this.record(p, action, result))
        if (p.grant.propose) p.operations = new Operations(this.source, p.grant, this.now,
          (action, result) => this.record(p, action, result), () => this.io.update())
        p.expires = this.now() + 15 * 60000
        p.token = opaque() + opaque()
        this.record(p, choice, 'OK')
        this.io.send(id, { requestId, token: p.token })
        this.io.update()
        return
      }
    } catch { refusal = 'DOCUMENT_UNBOUND' }
    this.io.send(id, failure(requestId, refusal))
    this.drop(id, refusal)
  }
  receive(id: string, value: unknown, inputClear = true) {
    const p = this.peers.get(id), start = this.now()
    const reject = (code: Code) => {
      if (isObject(value) && key(value.requestId)) this.io.send(id, failure(value.requestId, code))
      this.drop(id, code)
    }
    if (!isObject(value) || !key(value.requestId)) return reject('INVALID_REQUEST')
    const { requestId, kind } = value
    if (value.protocol !== protocol) return reject('PROTOCOL_UNSUPPORTED')
    if (!p) {
      if (kind !== 'hello' || !exact(value, ['kind','requestId','protocol','label']) || typeof value.label !== 'string' ||
          !/^[\w .-]{1,48}$/.test(value.label)) return reject('AUTH_REQUIRED')
      if (this.peers.size >= 8) return reject('LIMIT_EXCEEDED')
      const challenge = opaque()
      this.peers.set(id, { label: value.label, challenge, session: opaque(), started: start, expires: start + 30000,
        next: 1, requests: new Set([requestId]) })
      this.io.send(id, { requestId, protocol, challenge })
      return
    }
    if (p.expires <= start) return reject('TIMEOUT')
    if (p.requests.has(requestId) || value.seq !== p.next++ || p.pending) return reject('INVALID_REQUEST')
    if (p.requests.size >= 4096) return reject('LIMIT_EXCEEDED')
    p.requests.add(requestId)
    if (kind === 'pair') {
      if (!p.challenge || value.challenge !== p.challenge || !exact(value, ['kind','requestId','protocol','challenge','seq'])) return reject('AUTH_REQUIRED')
      p.challenge = undefined
      try { p.pending = { requestId, lease: this.source.read() } } catch { return reject('DOCUMENT_UNBOUND') }
      this.io.update()
      return
    }
    if (kind !== 'call' || !exact(value, ['kind','requestId','protocol','seq','tool','args','token']) || !valid(value.tool, value.args)) return reject('INVALID_REQUEST')
    const tool = value.tool as Tool
    if (p.grant ? value.token !== p.token : value.token !== null || tool !== 'inkchapter_get_capabilities') return reject('AUTH_REQUIRED')
    try {
      if (!inputClear) throw new Refusal('IME_ACTIVE')
      if (tool in edits && !p.operations) throw new Refusal('PERMISSION_DENIED')
      if (tool in tasks && !p.tasks) throw new Refusal('PERMISSION_DENIED')
      const data = tool in tasks ? p.tasks!.call(tool as TaskTool, value.args) : tool in edits ? p.operations!.call(tool, value.args) : p.grant ? p.grant.call(tool, value.args) : capabilities(false)
      this.record(p, tool, 'OK', start)
      this.io.send(id, { ok: true, requestId, data })
    } catch (e) {
      const code = e instanceof Refusal ? e.code : 'DOCUMENT_UNBOUND'
      this.record(p, tool, code, start)
      this.io.send(id, failure(requestId, code))
      if (code === 'DOCUMENT_UNBOUND' || code === 'DOC_NOT_AUTHORIZED') this.drop(id, code)
    }
  }
}
