import { describe, expect, it, vi } from 'vitest'
import { commitSource } from '../infrastructure/document-source-transaction'
import type { DocumentDiagnosticsSnapshot } from '../document-utilities/diagnostics-types'
import { planAgentFixes } from '../document-utilities/agent-fix-plan'
import { Refusal, opaque } from './document'
import type { SourcePort } from './document'
import { candidate } from './patches'
import { valid, protocol } from './protocol'
import { Sessions } from './session'

const source = '# Draft\r\n\r\nFirst note.\r\n\r\nSecond note.\r\n'
const replace = (before: string, after: string, input = source) => ({ start: input.indexOf(before), end: input.indexOf(before) + before.length, before, after })
const changes = [replace('First', 'One'), replace('Second', 'Two')]
function client(scope: 'propose' | 'inspect' | 'read' = 'propose') {
  const id = opaque(), window = opaque()
  let seq = 0, now = 100, disk = 'base', error = false, delayed = false, done = (_ok: boolean) => {}
  const live = { key: 'fixture/a.md', renderer: window, generation: 1, revision: 3, editor: {}, markdown: source }
  const write = vi.fn((next: string) => { live.markdown = next; live.revision++ })
  const port: SourcePort = { read: () => ({ ...live }), checked: () => null, checking: () => false,
    writer: { identity: () => ['file', 'physical'], baseline: () => disk,
      commit(lease, next, approve) {
        try { commitSource(lease, 'agent', next, { read: () => error && write.mock.calls.length ? { ...live, markdown: '?' } : port.read(),
          authorized: () => true, authorizeAgent: approve, write }) }
        catch (e) { if (e instanceof Error && e.message === 'SOURCE_READBACK_FAILED') throw new Refusal('READBACK_FAILED'); throw e }
      } } }
  let response: any
  const sessions = new Sessions(port, { send(_, m) { response = m }, close() {}, update() {},
    reserve(_, _keys, reply) { if (delayed) done = reply; else reply(true) } }, window, () => now)
  const send = (data: object) => {
    response = null
    sessions.receive(id, { requestId: opaque(), protocol, ...(seq ? { seq } : {}), ...data })
    seq++
    return response
  }
  const { challenge } = send({ kind: 'hello', label: 'client' })
  send({ kind: 'pair', challenge })
  sessions.decide(id, scope)
  const token = response.token
  const call = (tool: string, args = {}) => send({ kind: 'call', tool: 'inkchapter_' + tool, args, token })
  const { id: docId, version } = call('get_active_document').data, ref = { docId, version }
  const propose = () => call('propose_edits', { ...ref, changes })
  const request = () => {
    const arg = { proposalId: propose().data.proposalId }
    expect(call('request_apply', arg).data.status).toBe('AWAITING_APPROVAL')
    return arg
  }
  const review = () => sessions.list()[0]?.review!
  const approve = (revision = review().revision, accept = true) => sessions.approve(id, revision, accept)
  return { id, sessions, live, port, ref, call, propose, request, review, approve, write,
    expire() { now += 120000 }, conflict() { disk = 'external' }, corrupt() { error = true },
    delay() { delayed = true }, release() { done(true) } }
}

describe('exact edits and authority', () => {
  it.each(['read', 'inspect'] as const)('keeps %s grants read only', scope => {
    const c = client(scope)
    expect(c.propose().error.code).toBe('PERMISSION_DENIED')
    expect(c.write).not.toHaveBeenCalled()
  })
  it('does not accept extra approval fields, unbounded changes, or mismatched before text', () => {
    const c = client()
    expect(valid('inkchapter_request_apply', { proposalId: opaque(), approved: true })).toBe(false)
    for (const bad of [[], Array(25).fill(changes[0]), [{ ...changes[0], path: 'a' }], [{ ...changes[0], after: 'a'.repeat(2401) }]]) {
      expect(valid('inkchapter_propose_edits', { ...c.ref, changes: bad })).toBe(false)
    }
    expect(c.call('propose_edits', { ...c.ref, changes: [{ ...changes[0], before: 'Other' }] }).error.code).toBe('STALE_SOURCE')
  })
  it('requires a dedicated approval at the actual write boundary', () => {
    const c = client()
    expect(() => commitSource({ ...c.live }, 'agent', 'different', { read: c.port.read, authorized: () => true,
      authorizeRecovery: () => true, write: c.write })).toThrow('APPROVAL_REQUIRED')
    expect(c.write).not.toHaveBeenCalled()
  })
  it('protects literal blocks, markup, numbering, captions, CRLF and surrogate boundaries', () => {
    for (const input of ['---\nname: First\n---', '~~~js\nFirst\n~~~', '$$\nFirst\n$$', '<pre>\nFirst\n</pre>',
      '## 1. First','First\n===','图 1 First','![First](a.png)', 'inline $First$', '    First', 'x \u0060First\u0060']) {
      expect(() => candidate(input, [replace('First','X',input)], false)).toThrow()
    }
    const custom = 'Plate 1 First\n\nAnother paragraph'
    expect(() => candidate(custom, [replace('First', 'X', custom)], false, { figure: 'Plate' })).toThrow()
    expect(() => candidate('First\n', [replace('First', 'X', 'First\n')], false)).toThrow()
    for (const bad of [[...changes].reverse(), [changes[0], changes[0]], [replace(source,'replace everything')],
      [replace('First','# Title')], [replace('First','\n~~~')], [replace('First','\u202e')]]) expect(() => candidate(source, bad, false)).toThrow()
    for (const text of ['a\r\nb', 'a🖋b']) expect(() => candidate(text, [{ start: 2, end: 2, before: '', after: 'X' }], false)).toThrow()
  })
  it('selects independent patches, invalidates the former button and commits only once', () => {
    const c = client(), arg = c.request(), first = c.review()
    expect(c.call('request_apply', arg).data.candidateHash).toBe(first.candidateHash)
    c.sessions.select(c.id, first.revision, 0)
    c.approve(first.revision)
    expect(c.write).not.toHaveBeenCalled()
    const preview = c.call('preview_edits', arg).data
    expect(preview.candidateHash).not.toBe(first.candidateHash)
    expect(preview.changes).toMatchObject([changes[1]])
    const revision = c.review().revision
    c.approve(revision); c.approve(revision)
    for (const tool of ['request_apply', 'get_operation_status', 'cancel_operation']) {
      expect(c.call(tool, arg).data).toMatchObject({ status: 'BUFFER_VERIFIED', disk: 'DISK_UNCONFIRMED', saveRequested: false })
    }
    expect(c.write).toHaveBeenCalledTimes(1)
    expect(c.live.markdown).toBe(source.replace('Second', 'Two'))
    expect(c.propose().error.code).toBe('STALE_SOURCE')
    expect(JSON.stringify(c.sessions.audit)).not.toMatch(/First|Second|fixture|Two/)
  })
  it.each(['decline','cancel','revoke','expiry','undo','switch','disk','disconnected','reselect'])('blocks %s even after opening preview', mode => {
    const c = client(), arg = c.request(), { revision } = c.review()
    if (mode === 'decline') c.approve(revision, false)
    if (mode === 'cancel') c.call('cancel_operation', arg)
    if (mode === 'revoke') c.sessions.drop(c.id)
    if (mode === 'expiry') c.expire()
    if (mode === 'undo') c.live.revision++
    if (mode === 'switch') c.live.generation++
    if (mode === 'disk') c.conflict()
    if (mode === 'disconnected' || mode === 'reselect') {
      c.delay(); c.approve(revision)
      if (mode === 'disconnected') c.sessions.reset()
      else c.sessions.select(c.id, revision, 1)
      c.release()
    }
    c.approve(revision)
    expect(c.write).not.toHaveBeenCalled()
    expect(c.live.markdown).toBe(source)
  })
  it('uses the existing repair planner and refuses a changed diagnostic snapshot', () => {
    const c = client()
    c.live.markdown = 'No terminal newline'
    const r = c.call('get_active_document').data
    const snap = { documentKey: 'fixture/a.md', structuralVerified: true, revision: 2,
      diagnostics: [{ id: 'd', documentKey: 'fixture/a.md', code: 'DOCUMENT_TERMINAL_NEWLINE_MISSING' }] } as unknown as DocumentDiagnosticsSnapshot
    c.port.checked = () => snap; c.port.checking = () => true; c.port.planner = () => planAgentFixes
    const op = c.call('propose_diagnostic_fixes', { docId: r.id, version: r.version })
    expect(op.data?.status).toBe('PREVIEW_READY')
    const arg = { proposalId: op.data.proposalId }
    expect(c.call('preview_edits', arg).data.changes[0].after).toBe('\n')
    c.call('request_apply', arg)
    const revision = c.review().revision
    c.port.checked = () => ({ ...snap })
    c.approve(revision)
    expect(c.call('get_operation_status', arg).data.reason).toBe('STALE_DIAGNOSTICS')
    expect(c.write).not.toHaveBeenCalled()
  })
  it('never replays or compensates after uncertain readback', () => {
    const c = client(), arg = c.request()
    c.corrupt(); c.approve()
    expect(c.call('request_apply', arg).data.status).toBe('READBACK_FAILED')
    expect(c.call('cancel_operation', arg).data.bufferVerified).toBe(false)
    expect(c.write).toHaveBeenCalledTimes(1)
    expect(c.live.markdown).toBe(source.replace('First', 'One').replace('Second', 'Two'))
  })
})
