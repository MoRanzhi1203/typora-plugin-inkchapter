import { afterEach, expect, it } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { tmpdir } from 'os'
import { DocumentProtection } from '../document-utilities/document-protection'
import { SourceDiskGuard } from '../infrastructure/source-disk-guard'
import { DocumentRecoveryStore } from '../infrastructure/document-recovery-store'
import { documentId } from '../infrastructure/document-version-io'
import { opaque } from './document'
import { Sessions } from './session'
import { protocol } from './protocol'

const dispose: (() => void)[] = []
afterEach(() => { while (dispose.length) dispose.pop()!() })
function fixture(allow = true) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(),'ink-recovery-'))), key = path.join(dir,'draft.md')
  dispose.push(() => fs.rmSync(dir,{ recursive:true,force:true }))
  fs.writeFileSync(key,'baseline\r\n')
  const live = { key,renderer:opaque(),editor:{},generation:1,revision:1,markdown:'baseline\r\n' }
  const read = () => ({ ...live }), store = new DocumentRecoveryStore(path.join(dir,'private'))
  const protection = new DocumentProtection(new SourceDiskGuard(),store,{ read,writable:() => false,
    commit:() => { throw Error('unexpected write') },invalidate:() => live.revision++,notify() {},refresh() {} })
  protection.bind(key,live.markdown); dispose.push(() => protection.dispose())
  live.markdown = 'edited\n'
  const ctx = { document:documentId(key),name:'draft.md',session:'private',generation:1,revision:1 }
  const id = opaque()
  let seq = 0, reply: any
  const sessions = new Sessions({ read,recovery:() => protection,checking:() => false,checked:() => null },
    { send:(_,data) => { reply = data },close() {},update() {} },live.renderer)
  const send = (body: object) => { sessions.receive(id,{ protocol,requestId:opaque(),...body }); return reply }
  const hello = send({ kind:'hello',label:'client' })
  send({ kind:'pair',seq:++seq,challenge:hello.challenge })
  sessions.decide(id,'read',allow ? ['recoveryRead'] : [])
  const token = reply.token
  const call = (name: string,args = {}) => send({ kind:'call',tool:'inkchapter_' + name,args,token,seq:++seq })
  const { id:docId,version } = call('get_active_document').data
  return { key,live,ctx,store,call,list:(args = {}) => call('list_recovery',{ docId,version,...args }),
    compare:(recoveryVersion: string, args = {}) => call('compare_recovery',{ docId,version,recoveryVersion,left:'local',right:'disk',...args }) }
}

it('denies ordinary read grants and exposes no unapproved history', () => {
  const f = fixture(false)
  expect(f.call('get_capabilities').data.available).not.toContain('inkchapter_list_recovery')
  expect(f.list().error.code).toBe('PERMISSION_DENIED')
})
it('does not repair interrupted records or disclose other paths, raw metadata or previous record handles', () => {
  const f = fixture()
  f.store.capture({ ...f.ctx,document:documentId(path.join(path.dirname(f.key),'other','draft.md')) },{ local:'foreign' })
  const row = f.store.capture(f.ctx,{ local:'previous',disk:'outside' })
  const record = path.join(row.directory,'record')
  fs.unlinkSync(record)
  const first = f.list().data
  expect(first.items).toHaveLength(1)
  expect(first.items[0].incomplete).toBe(true)
  expect(JSON.stringify(first)).not.toMatch(/previous|foreign|outside|private|draft.md/)
  const recoveryId = first.items[0].recoveryId
  expect(f.compare(first.recoveryVersion,{ recoveryId }).data.left.text).toContain('previous')
  expect(fs.existsSync(record)).toBe(false)
  const next = f.list().data
  expect(f.compare(next.recoveryVersion,{ recoveryId }).error.code).toBe('RESOURCE_CHANGED')
  expect(f.compare(next.recoveryVersion,{ recoveryId:row.record.id }).error.code).toBe('RESOURCE_CHANGED')
})
it('compares live baseline and disk, and invalidates immediately on in-place edits and file replacement', () => {
  const f = fixture(), version = f.list().data.recoveryVersion
  const diff = f.compare(version,{ left:'base',right:'local' }).data
  expect(diff.left.text).toContain('baseline'); expect(diff.right.text).toContain('edited')
  expect(diff.identical).toBe(false)
  fs.writeFileSync(f.key,'outside')
  expect(f.compare(version).error.code).toBe('RESOURCE_CHANGED')
  fs.renameSync(f.key,f.key + '.old'); fs.writeFileSync(f.key,'outside')
  expect(f.list().error.code).toBe('RESOURCE_CHANGED')
  expect(f.live.markdown).toBe('edited\n')
})
it('re-verifies selected bytes and splits long Unicode comparison rows into bounded frames', () => {
  const f = fixture(), input = '中文😀'.repeat(7500)
  const row = f.store.capture(f.ctx,{ local:input,disk:'short' })
  const { recoveryVersion,items } = f.list().data, recoveryId = items[0].recoveryId
  let text = '', pageId: string | null = null, count = 0
  do {
    const reply = f.compare(recoveryVersion,{ recoveryId,...(pageId && { pageId }) })
    expect(Buffer.byteLength(JSON.stringify(JSON.stringify(reply)))).toBeLessThan(65536)
    expect(reply.data.left.text).not.toMatch(/[\uD800-\uDFFF]/u)
    text += reply.data.left.text; pageId = reply.data.nextPageId
    expect(++count).toBeLessThan(15)
  } while (pageId)
  expect(count).toBeGreaterThan(1); expect(text).toContain(input)
  fs.writeFileSync(path.join(row.directory,row.record.parts.local!.sha),'tampered')
  expect(f.compare(recoveryVersion,{ recoveryId }).error.code).toBe('RESOURCE_CHANGED')
})
