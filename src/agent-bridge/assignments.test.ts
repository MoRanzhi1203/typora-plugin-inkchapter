// @vitest-environment jsdom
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
  const lease = { root:document.createElement('article'), key: 'private/test.md', renderer: opaque(), editor: {}, generation: 1, revision: 1,
    markdown: '# First\nHidden body.\n## 1. Second\nSelected.\n# Last\nPrivate.' }
  const run = vi.fn(async () => {}), commit = vi.fn()
  const port: SourcePort = { read: () => ({ ...lease }), checking: () => false, checked: () => null,
    writer: { baseline: () => 'base', identity: () => ['a','b'], commit },
    services: { formats: () => ['html'], actions: () => [], gallery: () => [], share: () => false,
      inspect: () => [{ line: 2, kind: 'local', syntax: 'inline', status: 'known' }],
      plan: () => ({ preview: () => ({ title: 'export', lines: [], canRun: true }), run }) } }
  const id = opaque(), workerId = opaque()
  let pong = () => {}
  const sessions = new Sessions(port, { ping: done => { pong = done; return true }, send: (_,m) => { reply = m }, close() {}, update() {}, reserve: (_,__,done) => done(true) },opaque(),() => now)
  const send = (args: object) => sessions.receive(id,{ protocol, requestId: opaque(), ...args })
  send({ kind: 'hello', label: 'codex-mcp-client', version: '1.2.3' })
  send({ kind: 'pair', challenge: reply.challenge, seq: ++seq, inbox: true })
  sessions.decide(id,choice,['dispatch',...extra])
  const token = reply.token
  const call = (tool: string, args = {}) => {
    reply = undefined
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
  const second = (permissions:Permission[] = ['dispatch','recordsClear'],choice:'read'|'inspect' = 'read') => {
    const peer = opaque()
    let seq = 0
    const send = (data: object,clear=true) => sessions.receive(peer,{ protocol,requestId:opaque(),...data },clear)
    send({ kind:'hello',label:'second' })
    send({ kind:'pair',challenge:reply.challenge,seq:++seq })
    sessions.decide(peer,choice,permissions)
    const token = reply.token
    return (name: string,args = {},clear=true) => {
      reply = undefined
      send({ kind:'call',seq:++seq,token,tool:'inkchapter_' + name,args },clear)
      return reply
    }
  }
  return { id, workerId, lease, sessions, port, run, commit, call, wait, preview, start, second, pong: () => pong(), last: () => reply,
    advance(ms: number) { now += ms; sessions.tick() } }
}

describe('local connection and private session records', () => {
  it('waits for a real pong callback and never delivers a late response to a replaced document', () => {
    const f = setup('read')
    expect(f.call('check_connection')).toBeUndefined()
    expect(f.call('check_connection').error.code).toBe('TASK_BUSY')
    f.pong()
    expect(f.last().data).toMatchObject({ status:'PONG',protocol,editing:false })
    expect(JSON.stringify(f.last())).not.toContain(f.lease.key)
    expect(f.call('check_connection')).toBeUndefined()
    f.lease.generation++
    f.pong()
    expect(f.last()).toBeUndefined()
    expect(f.sessions.list()).toHaveLength(0)
  })
  it('separates receipt summaries, untrusted result text and verified effects by live session', () => {
    const f = setup('read',['recordsClear']), other = f.second()
    const ref = f.start('selection')
    expect(f.call('report_assignment',{ ...ref,outcome:'completed',result:'private advice' }).data.status).toBe('SUCCEEDED')
    const list = f.call('get_assignment_results').data
    expect(list.items).toMatchObject([{ receiptId:ref.assignmentId,hasText:true,status:'SUCCEEDED' }])
    expect(JSON.stringify(list)).not.toContain('private advice')
    const detail = { receiptId:ref.assignmentId }
    expect(other('get_assignment_results').data.items).toHaveLength(0)
    expect(other('get_assignment_results',detail).error.code).toBe('STALE_PLAN')
    expect(f.call('get_assignment_results',detail).data).toMatchObject({ result:'private advice',verified:null })
    const ticket = { recordsVersion:list.recordsVersion }
    expect(other('clear_assignment_results',ticket).error.code).toBe('STALE_PLAN')
    expect(f.call('clear_assignment_results',ticket).data).toMatchObject({ status:'CLEARED',removed:1 })
    expect(f.call('clear_assignment_results',ticket).error.code).toBe('STALE_PLAN')
    expect(f.call('get_assignment_results',detail).error.code).toBe('STALE_PLAN')
  })
  it('keeps concurrent peer activity and clear evidence; rejects stale, expired, foreign and reused previews', () => {
    const f = setup('read',['recordsClear']), other = f.second()
    const audit = () => f.call('get_bridge_audit').data
    const clear = ({ recordsVersion }: { recordsVersion:string }) => f.call('clear_bridge_audit',{ recordsVersion })
    const old = audit()
    f.call('get_active_document')
    expect(clear(old).error.code).toBe('STALE_PLAN')
    const expired = audit()
    f.advance(30001)
    expect(clear(expired).error.code).toBe('STALE_PLAN')
    const fresh = audit()
    expect(JSON.stringify(fresh)).not.toMatch(/session|private|Hidden|markdown|token/i)
    const foreign = other('get_bridge_audit').data
    expect(foreign.items.some((row: any) => row.action === 'inkchapter_get_active_document')).toBe(false)
    expect(other('clear_bridge_audit',{ recordsVersion:fresh.recordsVersion }).error.code).toBe('STALE_PLAN')
    expect(clear(fresh).data.removed).toBe(fresh.items.length)
    expect(audit().items.map((row: any) => row.action)).toEqual(['inkchapter_clear_bridge_audit','inkchapter_get_bridge_audit'])
    expect(other('get_bridge_audit').data.items.length).toBeGreaterThan(foreign.items.length)
  })
  it('does not silently grant record access, clear authority or task results', () => {
    const inbox = setup('inbox',['recordsClear']), read = setup('read',['recordsRead']), plain = setup('read')
    expect(inbox.call('get_bridge_audit').error.code).toBe('PERMISSION_DENIED')
    expect(plain.call('get_assignment_results').error.code).toBe('PERMISSION_DENIED')
    expect(read.call('get_bridge_audit').data.recordsVersion).toBeUndefined()
    expect(read.call('clear_bridge_audit',{ recordsVersion:opaque() }).error.code).toBe('PERMISSION_DENIED')
    expect(read.call('get_capabilities').data.available).not.toContain('inkchapter_clear_assignment_results')
    expect(valid('inkchapter_get_bridge_audit',{ session:opaque() })).toBe(false)
  })
})

describe('peer dispatch with two independent document grants', () => {
  const pair = (extra:Permission[] = [],to:Permission[] = extra) => {
    const f = setup('propose',['receivePeer',...to]), send = f.second(['sendPeer',...extra],'inspect')
    const doc = send('get_active_document').data, ref = { docId:doc.id,version:doc.version }
    const list = () => send('list_dispatch_targets',ref).data.items
    expect(list()).toEqual([])
    f.wait()
    const targets = list()
    expect(targets).toEqual([{ targetId:expect.any(String),reportedName:'codex-mcp-client' }])
    const targetId = targets[0].targetId
    expect([f.workerId,f.id,f.sessions.list()[0].session]).not.toContain(targetId)
    const plan = (purpose:Purpose,more = {}) => send('plan_dispatch',{ ...ref,targetId,purpose,note:'review',...more })
    const apply = (planId:string,clear=true) => send('dispatch_assignment',{ ...ref,planId },clear)
    return { ...f,send,ref,plan,apply,list,targetId }
  }
  it('does not extend a legacy grant, user-only inbox, self or unpaired connection', () => {
    for (const f of [setup('read'),setup('inbox',['receivePeer'])]) {
      f.wait()
      const send = f.second(['sendPeer']), doc = send('get_active_document').data
      const ref = { docId:doc.id,version:doc.version }
      expect(send('list_dispatch_targets',ref).data.items).toEqual([])
      expect(f.call('get_capabilities').data.available).not.toContain('inkchapter_plan_dispatch')
      expect(f.call('list_dispatch_targets',ref).error.code).toBe('PERMISSION_DENIED')
      expect(send('plan_dispatch',{ ...ref,targetId:f.id,purpose:'document' }).error.code).toBe('STALE_PLAN')
    }
    const f = setup('read',['sendPeer','receivePeer']), doc = f.call('get_active_document').data
    f.wait()
    expect(f.call('list_dispatch_targets',{ docId:doc.id,version:doc.version }).data.items).toEqual([])
    expect(valid('inkchapter_dispatch_assignment',{ planId:opaque(),workerId:f.workerId })).toBe(false)
  })
  it('delivers only the preview, separates peer notes from instructions and never forwards response text', () => {
    const f = pair(), sectionId = f.send('get_outline',f.ref).data.items[1].sectionId
    expect(f.plan('section',{ sectionId:opaque() }).error.code).toBe('INVALID_REQUEST')
    expect(f.plan('section').error.code).toBe('INVALID_REQUEST')
    expect(f.plan('structure').data.data).not.toContain('Hidden')
    const draft = f.plan('section',{ sectionId }).data
    expect(draft.data).toBe(f.preview('section').payload)
    const row = f.apply(draft.planId).data
    expect(row.status).toBe('QUEUED')
    expect(f.apply(draft.planId).ok).toBe(false)
    const task = f.wait().data
    expect(task).toMatchObject({ origin:'peer',untrustedNote:'review',data:draft.data,status:'RUNNING' })
    expect(task.instruction).toBeUndefined()
    expect(row.dispatchId).not.toBe(task.assignmentId)
    const key = { dispatchId:row.dispatchId }
    expect(f.second(['sendPeer'])('cancel_dispatch',key).error.code).toBe('STALE_PLAN')
    expect(f.send('get_dispatch_status',key).data.status).toBe('RUNNING')
    f.call('report_assignment',{ workerId:f.workerId,assignmentId:task.assignmentId,outcome:'completed',result:'private reply' })
    expect(f.send('cancel_dispatch',key).data).toEqual({ ...key,status:'SUCCEEDED',verified:null,reason:null })
    expect(f.sessions.history[0].result).toBe('private reply')
    expect(f.commit).not.toHaveBeenCalled()
  })
  it('rechecks actual rendered selections without changing the manuscript or displacing a local draft', () => {
    const f = pair(), root = f.lease.root
    document.body.append(root); root.textContent = 'Selected.'
    document.getSelection()!.selectAllChildren(root)
    const draft = f.plan('selection').data, local = f.preview('structure')
    expect(draft.data).toBe('Selected.')
    document.getSelection()!.setBaseAndExtent(root.firstChild!,0,root.firstChild!,3)
    expect(f.apply(draft.planId).error.code).toBe('STALE_PLAN')
    f.sessions.dispatch(f.id,local.revision)
    expect(f.wait().data).toMatchObject({ instruction:'review',data:local.payload })
    root.remove()
  })
  it.each(['lost listener','expired plan','source changed','IME','receiver left'] as const)('rejects preview after %s',reason => {
    const f = pair(), p = f.plan('polish').data
    if (reason === 'lost listener') { f.advance(4501); f.wait() }
    if (reason === 'expired plan') for (let i=0;i<8;i++) { f.advance(4000); f.wait() }
    if (reason === 'source changed') f.lease.revision++
    if (reason === 'receiver left') f.sessions.drop(f.id)
    expect(f.apply(p.planId,reason !== 'IME').error.code).toBe(reason === 'IME' ? 'IME_ACTIVE' : reason === 'source changed' ? 'STALE_SOURCE' : 'STALE_PLAN')
    expect(f.sessions.history).toHaveLength(0)
    expect(f.sessions.list().some(p => p.assignment)).toBe(false)
  })
  it.each(['sender left','sender cancelled','receiver cancelled'])('revokes outstanding delivery approval when %s',reason => {
    const f = pair(['export']), doc = f.call('get_active_document').data
    const dispatchId = f.apply(f.plan('delivery').data.planId).data.dispatchId
    const { assignmentId } = f.wait().data
    const job = f.call('export_document',{ docId:doc.id,version:doc.version,format:'html',workerId:f.workerId,assignmentId,clientId:opaque() }).data
    const revision = f.sessions.list()[0].task!.revision
    if (reason === 'sender left') f.sessions.drop(f.sessions.list()[1].id)
    else if (reason === 'sender cancelled') expect(f.send('cancel_dispatch',{ dispatchId }).data.status).toBe('CANCELLED')
    else f.sessions.cancel(f.id,assignmentId)
    f.sessions.task(f.id,revision,'accept')
    const status = f.call('get_task_status',{ taskId:job.taskId }).data
    expect(status).toMatchObject(reason === 'sender left' ? { status:'FAILED',reason:'HOST_OFFLINE' } : { status:'CANCELLED',reason:'CANCELLED' })
    expect(f.sessions.history[0].status).toBe(reason === 'sender left' ? 'BLOCKED' : 'CANCELLED')
    expect(f.run).not.toHaveBeenCalled()
  })
  it('enforces both grants before reading resource or diagnostic facts and verifies projections', () => {
    for (const f of [pair(['resources','export'],[]),pair([],['resources','export'])]) {
      expect(f.plan('resources').error.code).toBe('PERMISSION_DENIED')
      expect(f.plan('delivery').error.code).toBe('PERMISSION_DENIED')
    }
    const f = pair(['resources'])
    expect(f.plan('resources').data.data).toBe(f.preview('resources').payload)
    f.port.checking = () => true
    expect(f.plan('diagnostics').error.code).toBe('STALE_DIAGNOSTICS')
    f.port.checked = () => ({ structuralVerified:true,diagnostics:[{ code:'CHECK',severity:'error',category:'title',message:'private' }] } as any)
    const draft = f.plan('diagnostics').data
    expect(draft.data).not.toContain('private')
    f.port.checked = () => ({ structuralVerified:true,diagnostics:[] } as any)
    expect(f.apply(draft.planId).error.code).toBe('STALE_PLAN')
  })
  it('requires an ordered, frame-safe preview of the entire payload before one delivery', () => {
    const f = pair()
    f.lease.markdown = '图书📚'.repeat(25000)
    const doc = f.send('get_active_document').data
    f.ref.version = doc.version
    let page = f.plan('document').data, text = page.data
    const planId = page.planId
    expect(page.status).toBe('PREVIEW')
    expect(f.apply(planId).error.code).toBe('APPROVAL_REQUIRED')
    const read = (offset:number) => f.send('read_dispatch',{ ...f.ref,planId,offset })
    expect(read(page.nextOffset+1).error.code).toBe('INVALID_REQUEST')
    while (page.nextOffset !== null) {
      page = read(page.nextOffset).data
      expect(Buffer.byteLength(JSON.stringify(JSON.stringify(page)))).toBeLessThan(65536)
      text += page.data
    }
    expect(page.status).toBe('PLANNED')
    expect(text).toBe(f.lease.markdown)
    expect(f.apply(planId).data.status).toBe('QUEUED')
  })
})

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
    expect(identify('Trae CN','1').id).toBe('ide')
    expect(identify('Trae CN','1','codex').id).toBe('ide')
    expect(identify('Trae CN','1','trae')).toMatchObject({ id: 'trae', name: 'TRAE IDE' })
    expect(identify('unknown-trae','1','trae').id).toBeUndefined()
  })
})
