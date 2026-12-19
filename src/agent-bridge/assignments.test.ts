import { describe, expect, it, vi } from 'vitest'
import { opaque } from './document'
import type { SourcePort } from './document'
import { protocol, valid } from './protocol'
import type { Permission } from './protocol'
import { Sessions } from './session'
import type { Purpose } from './assignments'
import { configuration, identify } from './agents'

function setup(choice: 'inbox' | 'read' | 'propose' = 'inbox', extra: Permission[] = []) {
  let now = 10, seq = 0, reply: any
  const lease = { key: 'private/test.md', renderer: opaque(), editor: {}, generation: 1, revision: 1,
    markdown: '# First\nHidden body.\n## 1. Second\nSelected.\n# Last\nPrivate.' }
  const run = vi.fn(async () => {}), commit = vi.fn()
  const port: SourcePort = { read: () => ({ ...lease }), checking: () => false, checked: () => null,
    writer: { baseline: () => 'base', identity: () => ['a','b'], commit },
    services: { formats: () => ['html'], actions: () => [], gallery: () => [], share: () => false,
      inspect: () => [{ line: 2, kind: 'local', syntax: 'inline', status: 'known' }],
      plan: () => ({ preview: () => ({ title: 'export', lines: [], canRun: true }), run }) } }
  const id = opaque(), workerId = opaque()
  const sessions = new Sessions(port, { send: (_,m) => { reply = m }, close() {}, update() {}, reserve: (_,__,done) => done(true) },opaque(),() => now)
  const send = (args: object) => sessions.receive(id,{ protocol, requestId: opaque(), ...args })
  send({ kind: 'hello', label: 'codex-mcp-client', version: '1.2.3' })
  send({ kind: 'pair', challenge: reply.challenge, seq: ++seq, inbox: true })
  sessions.decide(id,choice,['dispatch',...extra])
  const token = reply.token
  const call = (tool: string, args = {}) => {
    send({ kind: 'call', seq: ++seq, token, tool: 'inkchapter_' + tool, args })
    return reply
  }
  const wait = () => call('wait_for_assignment',{ workerId })
  const preview = (purpose: Purpose) => sessions.prepare(id,purpose,{ ...lease },'review','Selected.',1)
  const start = (purpose: Purpose) => {
    wait()
    const assignmentId = sessions.dispatch(id,preview(purpose).revision)
    expect(wait().data.assignmentId).toBe(assignmentId)
    return { assignmentId, workerId }
  }
  return { id, workerId, lease, sessions, port, run, commit, call, wait, preview, start,
    advance(ms: number) { now += ms; sessions.tick() } }
}

describe('scoped collaboration', () => {
  it('requires a live worker and discloses only the approved slice once', () => {
    const f = setup()
    expect(() => f.preview('document')).toThrow('HOST_OFFLINE')
    expect(f.call('get_active_document').error.code).toBe('PERMISSION_DENIED')
    expect(f.call('get_capabilities').data.available).toEqual(['inkchapter_get_capabilities','inkchapter_wait_for_assignment','inkchapter_get_assignment','inkchapter_report_assignment'])
    for (let n = 0; n < 110; n++) f.wait()
    expect(f.sessions.audit.length).toBeLessThan(10)
    const preview = f.preview('selection')
    expect(preview.payload).toBe('Selected.')
    const assignmentId = f.sessions.dispatch(f.id,preview.revision)
    expect(() => f.sessions.dispatch(f.id,preview.revision)).toThrow('APPROVAL_REQUIRED')
    expect(f.call('wait_for_assignment',{ workerId: opaque() }).error.code).toBe('TASK_BUSY')
    expect(f.wait().data.data).toBe('Selected.')
    const ref = { assignmentId, workerId: f.workerId }
    expect(f.call('get_assignment',{ ...ref,workerId: opaque() }).error.code).toBe('APPROVAL_REQUIRED')
    const report = (result: string) => f.call('report_assignment',{ ...ref,outcome: 'completed',result })
    expect(report('first').data.status).toBe('SUCCEEDED')
    expect(report('late').data.status).toBe('SUCCEEDED')
    expect(f.sessions.history.map(r => r.result)).toEqual(['first'])
    expect(f.wait().error.code).toBe('INVALID_REQUEST')
    f.sessions.drop(f.id)
    expect(f.sessions.history[0].result).toBeUndefined()
  })
  it('limits a chapter to its own descendants and structure to headings', () => {
    const f = setup('read')
    f.wait()
    expect(f.preview('section').payload).toBe('## 1. Second\nSelected.\n')
    expect(f.preview('structure').payload).not.toContain('Hidden')
    expect(f.call('get_capabilities').data.available).not.toContain('inkchapter_cancel_task')
    for (const purpose of ['diagnostics','delivery','resources'] as const) expect(() => f.preview(purpose)).toThrow('PERMISSION_DENIED')
    const draft = f.preview('document')
    f.advance(5000)
    f.wait()
    expect(() => f.sessions.dispatch(f.id,draft.revision)).toThrow('APPROVAL_REQUIRED')
  })
  it.each(['cancel','change','timeout','disconnect'])('rejects late results after %s', reason => {
    const f = setup(), ref = f.start('selection')
    if (reason === 'disconnect') f.sessions.drop(f.id,'CANCELLED',true)
    else if (reason === 'cancel') f.sessions.cancel(f.id,ref.assignmentId)
    else if (reason === 'change') f.lease.revision++
    else f.advance(300001)
    if (reason !== 'disconnect') f.call('report_assignment',{ ...ref, outcome: 'completed', result: 'late' })
    expect(f.sessions.history[0].status).toBe(reason === 'cancel' ? 'CANCELLED' : reason === 'change' ? 'FAILED' : 'BLOCKED')
    expect(f.sessions.history[0].result).toBeUndefined()
    expect(f.commit).not.toHaveBeenCalled()
  })
  it('cannot claim delivery with prose, reuse a client ID or approve a cancelled export', () => {
    const f = setup('read',['export']), doc = f.call('get_active_document').data
    const args = { docId: doc.id,version: doc.version,format: 'html',clientId: opaque() }
    const old = f.call('export_document',args).data
    f.call('cancel_task',{ taskId: old.taskId })
    const ref = f.start('delivery')
    expect(f.call('report_assignment',{ ...ref,outcome: 'completed',result: 'done' }).error.code).toBe('APPROVAL_REQUIRED')
    expect(f.call('export_document',{ ...args,...ref }).error.code).toBe('TASK_BUSY')
    expect(f.call('export_document',{ ...args,clientId: opaque() }).error.code).toBe('APPROVAL_REQUIRED')
    const job = f.call('export_document',{ ...args,...ref,clientId: opaque() }).data
    const pending = f.sessions.list()[0]
    expect(pending.assignment?.status).toBe('REVIEW')
    f.sessions.cancel(f.id,ref.assignmentId)
    f.sessions.task(f.id,pending.task!.revision,'accept')
    expect(f.call('get_task_status',{taskId: job.taskId}).data.status).toBe('CANCELLED')
    expect(f.run).not.toHaveBeenCalled()
  })
  it('requires the assigned worker and local approval for edits', () => {
    const f = setup('propose'), doc = f.call('get_active_document').data, ref = f.start('polish')
    const args = { docId: doc.id,version: doc.version, ...ref, changes: [{ start: 8,end: 14,before: 'Hidden',after: 'Edited' }] }
    expect(valid('inkchapter_propose_edits',args)).toBe(true)
    expect(f.call('invoke_action',{ docId: doc.id, version: doc.version, generation: 1, schemaVersion: 1,
      capabilityId: 'toc.insert', input: {} }).error.code).toBe('PERMISSION_DENIED')
    expect(f.call('propose_edits',{ ...args, workerId: opaque() }).error.code).toBe('APPROVAL_REQUIRED')
    const { proposalId } = f.call('propose_edits',args).data
    f.call('request_apply',{ proposalId })
    const revision = f.sessions.list()[0].review!.revision
    f.lease.revision++
    f.sessions.tick()
    f.sessions.approve(f.id,revision,true)
    expect(f.commit).not.toHaveBeenCalled()
    expect(f.sessions.history[0].reason).toBe('STALE_SOURCE')
  })
  it('paginates escaped text without losing non-BMP characters or exceeding the response frame', () => {
    const f = setup()
    f.lease.markdown = '📚\\"'.repeat(25000)
    const ref = f.start('document')
    let result = '', offset = 0
    do {
      const msg = f.call('get_assignment',{ ...ref,offset })
      expect(Buffer.byteLength(JSON.stringify(JSON.stringify(msg)))).toBeLessThan(65536)
      result += msg.data.data; offset = msg.data.nextOffset
    } while (offset !== null)
    expect(result).toBe(f.lease.markdown)
  })
  it('uses product-specific configuration and does not promote unknown peers', () => {
    const entry = 'D:\\Ink Chapter\\bridge.cjs', route = opaque()
    expect(JSON.parse(configuration('trae',entry,route)).mcpServers.inkchapter.args).toEqual([entry,route,'--trae'])
    expect(identify('codex-mcp-client','1').id).toBeUndefined()
    expect(identify('codex-mcp-client','1','trae').name).toBe('TRAE CLI')
    expect(identify('codex-mcp-client','1','codex').name).toBe('Codex')
    expect(configuration('dsh',entry,route)).toContain('@deepseek-ai/dsh-mcp-client')
    expect(identify('unknown-codex','1').id).toBeUndefined()
  })
})
