import { capabilities, display, DocumentGrant, opaque, Refusal, sameDocument } from './document'
import type { SourcePort } from './document'
import { exact, failure, idPattern, isObject, protocol, valid } from './protocol'
import type { Code, Tool } from './protocol'
import type { SourceLease } from '../infrastructure/document-source-transaction'

export type Audit = { time: number; session: string; action: string; result: Code | 'OK'; ms: number }
export interface Transport {
  send(id: string, body: object): void
  close(id: string): void
  update(): void
}
interface Peer {
  label: string; session: string; started: number; expires: number; challenge?: string
  pending?: { lease: SourceLease; requestId: string }
  token?: string; grant?: DocumentGrant; next: number; requests: Set<string>
}
const key = (s: unknown): s is string => typeof s === 'string' && idPattern.test(s)
export class Sessions {
  private peers = new Map<string, Peer>()
  readonly audit: Audit[] = []
  constructor(private source: SourcePort, private io: Transport, private host: string, private now = Date.now) {}
  list() {
    return [...this.peers].map(([id, p]) => ({ id, label: p.label, started: p.started, inspect: p.grant?.inspect,
      document: p.pending ? display(p.pending.lease) : p.grant ? p.grant.name : '', pending: !!p.pending, connected: !!p.grant }))
  }
  private record(p: Peer, action: string, result: Audit['result'], start = this.now()) {
    this.audit.push({ time: this.now(), session: p.session, action, result, ms: this.now() - start })
    if (this.audit.length > 100) this.audit.shift()
  }
  drop(id: string, reason: Code = 'CANCELLED', remote = false) {
    const peer = this.peers.get(id)
    if (peer) {
      this.peers.delete(id)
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
        } catch { this.drop(id, 'DOC_NOT_AUTHORIZED') }
      }
    }
  }
  decide(id: string, choice: 'deny' | 'read' | 'inspect') {
    const p = this.peers.get(id)
    if (!p?.pending) return
    const { lease, requestId } = p.pending
    p.pending = undefined
    let refusal: Code = 'PERMISSION_DENIED'
    try {
      if (p.expires <= this.now()) refusal = 'TIMEOUT'
      else if (!sameDocument(lease, this.source.read())) refusal = 'DOC_NOT_AUTHORIZED'
      else if (choice !== 'deny') {
        p.grant = new DocumentGrant(this.source, lease, this.host, choice === 'inspect')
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
  receive(id: string, value: unknown) {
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
      const data = p.grant ? p.grant.call(tool, value.args) : capabilities(false)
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
