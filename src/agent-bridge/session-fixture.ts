import { expect,vi } from 'vitest'
import { commitSource } from '../infrastructure/document-source-transaction'
import { Refusal,opaque,type SourcePort } from './document'
import { protocol,type Permission } from './protocol'
import { Sessions } from './session'

export const source = '# Draft\r\n\r\nFirst note.\r\n\r\nSecond note.\r\n'
export const replace = (before: string, after: string, input = source) => ({ start: input.indexOf(before), end: input.indexOf(before) + before.length, before, after })
export const changes = [replace('First', 'One'), replace('Second', 'Two')]
export function client(scope: 'save' | 'operate' | 'propose' | 'inspect' | 'read' = 'propose', modules?: Pick<SourcePort,'actions'|'modules'|'configuration'|'services'>, manage = false, view = false, settings?: Permission | Permission[], key = 'fixture/a.md', history?: NonNullable<SourcePort['writer']>['history'], open?: (file:string) => void, directories?:import('./image-directories').DirectoryChoices, selected?:import('../image-management/repository-access').RepositoryChoice[],surface?:Element, allowProperties?:(before:string,after:string)=>boolean) {
  const id = opaque(), window = opaque()
  let seq = 0, now = 100, disk = 'base', error = false, delayed = false, done = (_ok: boolean) => {}
  const live = { key, renderer: window, generation: 1, revision: 3, editor: {}, markdown: source }
  if (surface || history) Object.assign(live,{ root:surface ?? { isConnected:true } })
  const write = vi.fn((next: string) => { live.markdown = next; live.revision++ })
  const port: SourcePort = { read: () => ({ ...live }), checked: () => null, checking: () => false,
    inputClear: async () => true, lockEditor: () => ({ current: () => true, release: () => {} }),
    writer: { history, opener:() => open, identity: () => ['file', 'physical'], baseline: () => disk,
      commit(lease, next, approve, _delegated, sectionMove, fenceLanguages, reviewedBody) {
        try { commitSource(lease, 'agent', next, { sectionMove, fenceLanguages, reviewedBody, read: () => error && write.mock.calls.length ? { ...live, markdown: '?' } : port.read(),
          authorized: () => true, authorizeAgent: approve, allowProperties, write }) }
        catch (e) { if (e instanceof Error && e.message === 'SOURCE_READBACK_FAILED') throw new Refusal('READBACK_FAILED'); throw e }
      } } }
  if (modules) { Object.assign(port,modules); port.writer!.clean = () => disk === 'base' }
  let response: any
  const unlock = vi.fn(), reserve = vi.fn((_id: string, _keys: [string,string], reply: (ok: boolean) => void) => {
    if (delayed) done = reply; else reply(true)
  })
  const updates = new Set<()=>void>()
  const nextUpdate = () => new Promise<void>(resolve=>updates.add(resolve))
  const sessions = new Sessions(port, { send(_, m) { response = m }, close() {}, update() {
    for (const notify of updates) notify()
    updates.clear()
  },
    reserve, release: unlock }, window, () => now)
  const send = (data: object, clear = true) => {
    response = null
    sessions.receive(id, { requestId: opaque(), protocol, ...(seq ? { seq } : {}), ...data }, clear)
    seq++
    return response
  }
  const { challenge } = send({ kind: 'hello', label: 'client' })
  send({ kind: 'pair', challenge })
  sessions.decide(id, scope, manage ? ['moduleManage'] : view ? ['viewControl'] : Array.isArray(settings) ? settings : settings ? [settings] : [],directories,selected)
  const token = response.token
  const call = (tool: string, args = {}, clear = true) => send({ kind: 'call', tool: 'inkchapter_' + tool, args, token }, clear)
  const { id: docId, version } = call('get_active_document').data, ref = { docId, version }
  const propose = () => call('propose_edits', { ...ref, changes })
  const request = () => {
    const arg = { proposalId: propose().data.proposalId }
    expect(call('request_apply', arg).data.status).toBe('AWAITING_APPROVAL')
    return arg
  }
  const review = () => sessions.list()[0]?.review!
  const approve = (revision = review().revision, accept = true) => sessions.approve(id, revision, accept)
  return { id, sessions, live, port, ref, call, propose, request, review, approve, write, reserve, unlock, nextUpdate, reply: () => response,
    expire() { now += 120000 }, conflict() { disk = 'external' }, corrupt() { error = true },
    delay() { delayed = true }, release() { done(true) } }
}
