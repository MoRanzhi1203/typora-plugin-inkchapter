import { describe, expect, it } from 'vitest'
import { CapabilityRegistry } from '../core/capability-registry'
import { bindModuleQueries } from '../core/module-actions'
import { ModuleManager } from '../core/module-manager'
import { numberedCopyAction } from '../modules/numbered-copy'
import { foldActions } from '../modules/code-fold-actions'
import { opaque } from './document'
import type { SourcePort } from './document'
import type { DocumentDiagnosticsSnapshot } from '../document-utilities/diagnostics-types'
import { protocol, valid } from './protocol'
import { Sessions } from './session'

function fixture() {
  let now = 100, seq = 1
  const host = opaque(), id = opaque(), closed: string[] = []
  const lease = { key: 'drafts/a.md', renderer: host, editor: {}, generation: 1, revision: 1, markdown: '# Private draft' }
  const source: SourcePort = { read: () => ({ ...lease }), checking: () => false, checked: () => null }
  const sent: Record<string, any>[] = []
  const sessions = new Sessions(source, { send: (_, m) => sent.push(m), close: i => closed.push(i), update() {} }, host, () => now)
  const send = (args: object, client = id) => {
    const index = sent.length
    sessions.receive(client, { protocol, requestId: opaque(), ...args })
    return sent[index]
  }
  const hello = send({ kind: 'hello', label: 'codex' })
  const pair = () => send({ kind: 'pair', challenge: hello.challenge, seq: seq++ })
  let token: string | null = null
  const call = (name: string, args = {}, overrides = {}) => send({ kind: 'call', tool: 'inkchapter_' + name, args, token, seq: seq++, ...overrides })
  function grant(inspect = true, modules = false) {
    pair()
    sessions.decide(id, inspect ? 'inspect' : 'read',modules ? ['moduleInspect'] : [])
    token = sent[sent.length - 1].token
    const result = call('get_active_document').data
    return { docId: result.id, version: result.version }
  }
  return { id, host, lease, source, sessions, hello, sent, closed, send, pair, call, grant, advance: (ms: number) => { now += ms } }
}

describe('scoped actions', () => {
  it.each([true,false])('only discloses a numbered copy with inspect and an explicit scope: %s', inspect => {
    const f = fixture(), registry = f.source.actions = new CapabilityRegistry()
    const stop = new AbortController()
    registry.bind({ id: 'headings', version: '1', required: {} },[numberedCopyAction(() => true, () => '## 2. Title')],stop.signal)
    const ref = f.grant(inspect), generation = registry.generation
    const invoke = (input: object) => f.call('invoke_action',{ ...ref, generation, schemaVersion: 1, capabilityId: 'heading.copy', input })
    expect(invoke({}).error.code).toBe(inspect ? 'INVALID_REQUEST' : 'PERMISSION_DENIED')
    const result = invoke({ scope: 'document' })
    if (inspect) expect(result.data.result.text).toBe('## 2. Title')
    else expect(result.error.code).toBe('PERMISSION_DENIED')
    stop.abort()
    expect(invoke({ scope: 'document' }).error.code).toBe('STALE_PLAN')
  })
  it.each([true,false])('separates module inspection from document access: %s', modules => {
    const f = fixture(), actions = f.source.actions = new CapabilityRegistry()
    const manager = new ModuleManager([],actions,{ probes: {} },'1',new Set())
    const close = bindModuleQueries(actions,manager,'1')
    const ref = f.grant(!modules,modules)
    const { items, generation } = f.call('list_actions',ref).data
    const invoke = (input = {}) => f.call('invoke_action',{ ...ref, generation, schemaVersion: 1, capabilityId: 'module.catalog', input })
    if (modules) {
      expect(items).toHaveLength(4)
      expect(invoke().data.result).toEqual({ assembly: 'full', items: [] })
      expect(invoke({ grant: 'manage' }).error.code).toBe('INVALID_REQUEST')
      expect(f.call('get_outline',ref).error.code).toBe('PERMISSION_DENIED')
      close()
      expect(invoke().error.code).toBe('STALE_PLAN')
    } else {
      expect(items).toEqual([])
      expect(invoke().error.code).toBe('PERMISSION_DENIED')
    }
  })
  function setup(inspect: boolean) {
    const f = fixture(), registry = new CapabilityRegistry(), abort = new AbortController()
    let folded = 1
    const actions = foldActions(() => ({ foldState: () => ({ blocks: 3, folded }), codeBlock: () => undefined,
      setCodeFolded: () => false, setAllCodeFolded: () => { folded = 3 } }))
    registry.bind({ id: 'code-fold', version: '1', required: {} }, actions, abort.signal)
    f.source.actions = registry
    const ref = f.grant(inspect)
    const args = { ...ref, generation: registry.generation, schemaVersion: 1, capabilityId: 'code.fold.state', input: {} }
    return { ...f, ref, args, abort }
  }
  it('never upgrades a read grant, even if the action name and generation are known', () => {
    const f = setup(false)
    expect(f.call('get_capabilities').data.available).not.toContain('inkchapter_list_actions')
    expect(f.call('list_actions',f.ref).data.items).toEqual([])
    expect(f.call('invoke_action',f.args).error.code).toBe('PERMISSION_DENIED')
    expect(f.call('read_document',f.ref).ok).toBe(true)
  })
  it('checks both versions, input and authority on every call and invalidates old pages', () => {
    const f = setup(true)
    expect(f.call('get_capabilities').data.available).toContain('inkchapter_list_actions')
    const list = f.call('list_actions',f.ref).data
    expect(list.items.map((a: { id: string }) => a.id)).toEqual(['code.fold.state','code.copy'])
    expect(f.call('list_actions',{ ...f.ref, offset: 1 }).error.code).toBe('STALE_PLAN')
    const invoke = (extra = {}) => f.call('invoke_action',{ ...f.args, ...extra })
    expect(invoke({ schemaVersion: 2 }).error.code).toBe('VERSION_INCOMPATIBLE')
    expect(invoke({ input: { folded: true } }).error.code).toBe('INVALID_REQUEST')
    expect(invoke({ capabilityId: 'code.fold.set', input: { folded: true } }).error.code).toBe('PERMISSION_DENIED')
    expect(invoke().data).toMatchObject({ ...f.ref, generation: list.generation, result: { folded: 1, blocks: 3 } })
    f.abort.abort()
    expect(invoke().error.code).toBe('STALE_PLAN')
    expect(f.call('list_actions',{ ...f.ref, offset: 1, generation: list.generation }).error.code).toBe('STALE_PLAN')
    expect(f.call('get_capabilities').data.available).not.toContain('inkchapter_invoke_action')
    f.lease.revision++
    expect(invoke().error.code).toBe('STALE_SOURCE')
    expect(f.closed).toEqual([])
  })
})

describe('connection-bound access', () => {
  it('reveals no document at discovery and accepts no request for permission via tool arguments', () => {
    const f = fixture()
    const caps = f.call('get_capabilities')
    expect(caps.data.available).toEqual(['inkchapter_get_capabilities'])
    expect(JSON.stringify(caps)).not.toContain('draft')
    expect(f.call('get_active_document').error.code).toBe('AUTH_REQUIRED')
    expect(f.closed).toEqual([f.id])
  })
  it('rejects copied challenges, even with the same client label', () => {
    const f = fixture(), other = opaque()
    f.send({ kind: 'hello', label: 'codex' }, other)
    expect(f.send({ kind: 'pair', challenge: f.hello.challenge, seq: 1 }, other).error.code).toBe('AUTH_REQUIRED')
    expect(f.closed).toEqual([other])
  })
  it.each(['timeout','switch'])('replies to the pending pairing before an automatic %s disconnect',event=>{
    const f=fixture()
    f.pair()
    if (event==='timeout') f.advance(30000)
    else f.lease.generation++
    f.sessions.tick()
    expect(f.sent[1].error.code).toBe(event==='timeout'?'TIMEOUT':'DOC_NOT_AUTHORIZED')
    expect(f.sessions.list()).toEqual([])
  })
  it('expires pending prompts and never approves an intervening switch', () => {
    for (const timeout of [true, false]) {
      const f = fixture()
      f.pair()
      if (timeout) f.advance(30000)
      else f.lease.generation++
      f.sessions.decide(f.id, 'inspect')
      expect(f.sent[1].error.code).toBe(timeout ? 'TIMEOUT' : 'DOC_NOT_AUTHORIZED')
      expect(f.sessions.list()).toEqual([])
    }
  })
  it('rejects replays, invalid credentials, unsupported versions and abandoned sessions', () => {
    for (const [overrides, code] of [[{ seq: 2 }, 'INVALID_REQUEST'], [{ token: opaque() }, 'AUTH_REQUIRED'],
      [{ protocol: '2.0' }, 'PROTOCOL_UNSUPPORTED'], [{}, 'TIMEOUT']] as const) {
      const f = fixture(), ref = f.grant()
      if (code === 'TIMEOUT') f.advance(900000)
      expect(f.call('read_document', ref, overrides).error.code).toBe(code)
      expect(f.sessions.list()).toHaveLength(0)
    }
    const f = fixture(), ref = f.grant(), requestId = opaque()
    expect(f.call('read_document', ref, { requestId }).ok).toBe(true)
    expect(f.call('read_document', ref, { requestId }).error.code).toBe('INVALID_REQUEST')
  })
  it('does not carry a grant through Save As, same-name paths, A-B-A, renderer or editor replacement', () => {
    for (const change of [{ key: 'other/a.md' }, { key: 'drafts/b.md' }, { generation: 3 }, { editor: {} }, { renderer: opaque() }]) {
      const f = fixture(), ref = f.grant()
      Object.assign(f.lease, change)
      expect(f.call('read_document', ref).error.code).toBe('DOC_NOT_AUTHORIZED')
    }
  })
  it('revokes on disconnect and never logs the draft, credentials, client paths or arguments', () => {
    const f = fixture(), ref = f.grant(false)
    expect(f.call('get_outline', ref).error.code).toBe('PERMISSION_DENIED')
    expect(f.call('get_capabilities').data.available).not.toContain('inkchapter_read_section')
    expect(f.call('read_document', ref).ok).toBe(true)
    f.sessions.reset()
    expect(f.call('read_document', ref).error.code).toBe('AUTH_REQUIRED')
    const log = JSON.stringify(f.sessions.audit)
    for (const v of [f.lease.key, f.lease.markdown, f.sent[1].token, f.hello.challenge, ref.version]) expect(log).not.toContain(v)
  })
})

describe('read snapshots', () => {
  it('bounds escaped UTF-8 and rejects split surrogate pairs and cross-version assembly', () => {
    const f = fixture()
    f.lease.markdown = '🖋' + '墨\n"\u0001\\'.repeat(22000)
    const ref = f.grant()
    expect(f.call('read_document', { ...ref, offset: 1 }).error.code).toBe('INVALID_REQUEST')
    let offset = 0, text = ''
    do {
      const r = f.call('read_document', { ...ref, offset })
      expect(Buffer.byteLength(JSON.stringify(JSON.stringify(r)))).toBeLessThan(65536)
      text += r.data.markdown
      offset = r.data.nextOffset
    } while (offset !== null)
    expect(text).toBe(f.lease.markdown)
    f.lease.markdown += '!'
    expect(f.call('read_document', ref).error.code).toBe('STALE_SOURCE')
    expect(f.call('get_active_document').data.version).not.toBe(ref.version)
  })
  it('uses source headings, omits literal fences and keeps duplicate sections distinct', () => {
    const f = fixture()
    f.lease.markdown = '# A\r\n~~~\r\n# ignored\r\n~~~\r\n## B\r\none\r\n## B\r\ntwo'
    const ref = f.grant(), nodes = f.call('get_outline', ref).data.items
    expect(nodes).toHaveLength(3)
    expect(nodes[2].parentId).toBe(nodes[0].sectionId)
    expect(f.call('read_section', { ...ref, sectionId: nodes[1].sectionId }).data.markdown).toBe('## B\r\none\r\n')
    expect(f.call('read_section', { ...ref, sectionId: nodes[2].sectionId }).data.markdown).toBe('## B\r\ntwo')
  })
  it('distinguishes missing, stale and degraded checks and never exposes diagnostic metadata', () => {
    const f = fixture(), ref = f.grant()
    expect(f.call('get_diagnostics', ref).error.code).toBe('CAPABILITY_UNAVAILABLE')
    f.source.checking = () => true
    expect(f.call('get_diagnostics', ref).error.code).toBe('STALE_DIAGNOSTICS')
    const snap = { structuralVerified: false, diagnostics: [{ severity: 'warning', category: 'heading', code: 'TEST',
      message: 'sensitive', metadata: { path: 'private' } }] } as unknown as DocumentDiagnosticsSnapshot
    f.source.checked = () => snap
    const result = f.call('get_diagnostics', ref)
    expect(result.data.status).toBe('degraded')
    expect(result.data.items).toEqual([{ severity: 'warning', category: 'heading', code: 'TEST' }])
    f.source.checked = () => ({ ...snap })
    expect(f.call('get_diagnostics', ref).error.code).toBe('STALE_DIAGNOSTICS')
  })
  it('rejects a source changing inside a recheck, including same-text revision changes', () => {
    const f = fixture(), ref = f.grant()
    f.source.checking = () => true
    f.source.checked = () => { f.lease.revision++; return null }
    expect(f.call('get_diagnostics', ref).error.code).toBe('STALE_SOURCE')
  })
  it('rejects unknown tools, surplus paths, missing IDs, nesting, arrays and invalid coordinates', () => {
    const ref = { docId: opaque(), version: opaque() }
    for (const args of [null, [], {}, { ...ref, path: '../draft' }, { ...ref, docId: ['file'] },
      ...[-1, 1.2, NaN, Infinity, '2', { nested: [] }].map(offset => ({ ...ref, offset }))]) {
      expect(valid('inkchapter_read_document', args)).toBe(false)
    }
    expect(valid('inkchapter_request_apply', {})).toBe(false)
    expect(valid('inkchapter_get_diagnostics', { ...ref, severity: 'all' })).toBe(false)
  })
})
