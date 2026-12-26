import { afterEach, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { tmpdir } from 'os'
import { DocumentProtection } from '../document-utilities/document-protection'
import { SourceDiskGuard } from '../infrastructure/source-disk-guard'
import { DocumentRecoveryStore } from '../infrastructure/document-recovery-store'
import { commitSource } from '../infrastructure/document-source-transaction'
import { documentId } from '../infrastructure/document-version-io'
import { opaque } from './document'
import { Sessions } from './session'
import { agentWriter } from './writer'
import type { SourceSession } from '../modules/source-session'
import { protocol } from './protocol'

const dispose: (() => void)[] = []
afterEach(() => { while (dispose.length) dispose.pop()!() })
function fixture(allow = true, effect?: 'recoveryExport' | 'recoveryDelete' | 'recoveryResolve', save = false) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(),'ink-recovery-'))), key = path.join(dir,'draft.md')
  dispose.push(() => fs.rmSync(dir,{ recursive:true,force:true }))
  fs.writeFileSync(key,'baseline\r\n')
  const live = { key,renderer:opaque(),editor:{},generation:1,revision:1,markdown:'baseline\r\n' }
  const read = () => ({ ...live }), store = new DocumentRecoveryStore(path.join(dir,'private'))
  const write = vi.fn((next: string) => { live.markdown = next; live.revision++ })
  const protection = new DocumentProtection(new SourceDiskGuard(),store,{ read,writable:owner => !!owner?.(),
    commit:(lease,next,authorizeRecovery,owner) => commitSource(lease,'recovery',next,{ read,authorized:() => !!owner?.(),authorizeRecovery,write }),
    invalidate:() => live.revision++,notify() {},refresh() {} })
  protection.bind(key,live.markdown); dispose.push(() => protection.dispose())
  live.markdown = 'edited\n'
  const ctx = { document:documentId(key),name:'draft.md',session:'private',generation:1,revision:1 }
  const id = opaque()
  let seq = 0, reply: any
  const nativeSave = vi.fn(async () => { fs.writeFileSync(key,live.markdown.replace(/\r?\n/g,'\r\n')); return true })
  if (save) {
    vi.stubGlobal('document',{ body:{ classList:{ contains:() => false } } })
    dispose.push(() => { vi.unstubAllGlobals() })
    Object.assign(live,{ root:{ isConnected:true } })
  }
  const writer = save ? agentWriter({ disk:protection.guard, protection, userLocked:() => false, isCurrent:() => true,
    binding:() => ({ activePath:key }),saveFromOwner:nativeSave } as unknown as SourceSession) : undefined
  const sessions = new Sessions({ read,recovery:() => protection,checking:() => false,checked:() => null,
    inputClear:async () => true,lockEditor:() => ({ current:() => true,release() {} }),
    writer:writer ?? { identity:() => ['one','two'],recoveryGate:() => {},baseline:() => { throw Error('conflict') },commit:() => { throw Error('unexpected write') } } },
    { send:(_,data) => { reply = data },close() {},update() {}, reserve:(_,__,reply) => reply(true) },live.renderer)
  const send = (body: object,clear = true) => { sessions.receive(id,{ protocol,requestId:opaque(),...body },clear); return reply }
  const hello = send({ kind:'hello',label:'client' })
  send({ kind:'pair',seq:++seq,challenge:hello.challenge })
  sessions.decide(id,save ? 'save' : effect ? 'operate' : 'read',effect ? [effect] : allow ? ['recoveryRead'] : [])
  const token = reply.token
  const call = (name: string,args = {},clear = true) => send({ kind:'call',tool:'inkchapter_' + name,args,token,seq:++seq },clear)
  const { id:docId,version } = call('get_active_document').data
  return { key,live,ctx,store,protection,call,write,sessions,nativeSave,handoff:() => sessions.handoff(id),ref:{ docId,version },list:(args = {}) => call('list_recovery',{ docId,version,...args }),
    compare:(recoveryVersion: string, args = {}) => call('compare_recovery',{ docId,version,recoveryVersion,left:'local',right:'disk',...args }) }
}

it.each(['disk','keep','merge','history'] as const)('protects both versions before resolving %s under the delegated lease', async mode => {
  const f = fixture(true,'recoveryResolve')
  if (mode === 'history') f.store.capture(f.ctx,{ local:'old draft',disk:'old disk' })
  const { recoveryVersion,items } = f.list().data, ref = { ...f.ref,recoveryVersion }
  const count = f.store.inspect(f.ctx.document).entries.length
  expect(await f.handoff()).toBe(false)
  let plan
  if (mode === 'merge') {
    const partial = f.call('merge_recovery',{ ...ref,totalLength:6,offset:0,chunk:'mer' }).data
    expect(partial.status).toBe('RECEIVING')
    expect(await f.handoff()).toBe(false)
    expect(f.call('merge_recovery',{ ...ref,proposalId:partial.proposalId,totalLength:6,offset:3,chunk:'ged' }).error.code).toBe('STALE_PLAN')
    const restarted = f.call('merge_recovery',{ ...ref,totalLength:6,offset:0,chunk:'mer' }).data
    plan = f.call('merge_recovery',{ ...ref,proposalId:restarted.proposalId,totalLength:6,offset:3,chunk:'ged' }).data
  } else if (mode === 'keep') plan = f.call('keep_recovery',ref).data
  else plan = f.call('restore_recovery',{ ...ref,role:mode === 'disk' ? 'disk' : 'local',
    ...(mode === 'history' && { recoveryId:items[0].recoveryId }) }).data
  expect(plan.status).toBe('PLANNED')
  const args = { ...ref,planId:plan.planId,candidateHash:plan.candidateHash,ownerEpoch:opaque() }
  expect(f.call('apply_recovery',args).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
  expect(f.store.inspect(f.ctx.document).entries).toHaveLength(count)
  expect(await f.handoff()).toBe(true)
  args.ownerEpoch = f.call('get_edit_state').data.ownerEpoch
  const receipt = f.call('apply_recovery',args)
  expect(receipt.data).toMatchObject({ status:'BUFFER_VERIFIED',resolution:mode === 'disk' ? 'resolved' : 'pending-save' })
  expect(receipt.data).not.toHaveProperty('expected')
  expect(f.live.markdown).toBe(({ history:'old draft',disk:'baseline\r\n',keep:'edited\n',merge:'merged' })[mode])
  expect(fs.readFileSync(f.key,'utf8')).toBe('baseline\r\n')
  const backup = f.store.inspect(f.ctx.document).entries.find(row => row.record.parts.before)!
  expect(f.store.read(backup,'before').toString()).toBe('edited\n')
  expect(f.store.read(backup,'disk').toString()).toBe('baseline\r\n')
  expect(f.call('apply_recovery',args).ok).toBe(false)
  expect(f.write).toHaveBeenCalledTimes(mode === 'keep' ? 0 : 1)
})
it.each(['allowed','conflict','ungranted'] as const)('rechecks reviewed disk and separate save permission: %s', async mode => {
  const f = fixture(true,'recoveryResolve',mode !== 'ungranted')
  fs.writeFileSync(f.key,'external\r\n'); f.protection.check()
  const { version } = f.call('get_active_document').data
  const ref = { ...f.ref,version }, { recoveryVersion } = f.call('list_recovery',ref).data
  const { planId,candidateHash } = f.call('keep_recovery',{ ...ref,recoveryVersion }).data
  expect(await f.handoff()).toBe(true)
  const ownerEpoch = f.call('get_edit_state').data.ownerEpoch
  const receipt = f.call('apply_recovery',{ ...ref,ownerEpoch,planId,candidateHash,recoveryVersion }).data
  expect(receipt.resolution).toBe('pending-save')
  expect(f.nativeSave).not.toHaveBeenCalled()
  if (mode === 'conflict') fs.writeFileSync(f.key,'later')
  const clientId = opaque(), request = { ...ref,version:receipt.version,ownerEpoch,clientId }
  const save = f.call('save_document',request)
  if (mode !== 'allowed') {
    expect(save.error.code).toBe(mode === 'conflict' ? 'SOURCE_DISK_CONFLICT' : 'PERMISSION_DENIED')
    expect(f.nativeSave).not.toHaveBeenCalled()
    return
  }
  expect(save.data.status).toBe('SAVE_PENDING')
  await vi.waitFor(() => expect(f.call('get_save_status',{ clientId }).data.status).toBe('DISK_VERIFIED'))
  expect(f.nativeSave).toHaveBeenCalledOnce()
  expect(fs.readFileSync(f.key,'utf8')).toBe('edited\r\n')
  expect(f.protection.warning).toBe(false)
  const records = f.store.inspect(f.ctx.document)
  expect(records.entries.length).toBeGreaterThan(0)
  expect(records.entries.every(entry => entry.resolved)).toBe(true)
  expect(f.protection.guard.baseBytes?.toString()).toBe('edited\r\n')
})
it.each(['ime','disk','reclaim','tamper'] as const)('stops before backup or reload on %s', async mode => {
  const f = fixture(true,'recoveryResolve'), ref = { ...f.ref,recoveryVersion:f.list().data.recoveryVersion }
  const plan = f.call('restore_recovery',{ ...ref,role:'disk' }).data
  expect(await f.handoff()).toBe(true)
  const args = { ...ref,planId:plan.planId,candidateHash:plan.candidateHash,ownerEpoch:f.call('get_edit_state').data.ownerEpoch }
  if (mode === 'tamper') args.candidateHash = '0'.repeat(64)
  if (mode === 'disk') fs.writeFileSync(f.key,'external revision')
  if (mode === 'reclaim') f.sessions.reclaim()
  expect(f.call('apply_recovery',args,mode !== 'ime').ok).toBe(false)
  expect(f.write).not.toHaveBeenCalled()
  expect(f.store.inspect(f.ctx.document).entries).toHaveLength(0)
  expect(f.call('get_edit_state').data.mine).toBe(false)
})
it('refuses a merged draft that introduces a protected resource', () => {
  const f = fixture(true,'recoveryResolve'), chunk = '![unapproved](private.png)'
  expect(f.call('merge_recovery',{ ...f.ref,recoveryVersion:f.list().data.recoveryVersion,offset:0,totalLength:chunk.length,chunk }).error.code).toBe('PROTECTED_SOURCE')
})
it('exports both exact versions once and never saves the document or grants deletion', () => {
  const f = fixture(true,'recoveryExport'), { recoveryVersion } = f.list().data
  const input = { ...f.ref,recoveryVersion,role:'both',target:'document-directory' }
  const preview = f.call('export_recovery',input).data
  expect(preview.status).toBe('PLANNED')
  expect(fs.readdirSync(path.dirname(f.key))).toEqual(['draft.md'])
  const args = { ...input,planId:preview.planId }
  expect(f.call('export_recovery',{ ...args,role:'disk' }).error.code).toBe('STALE_PLAN')
  const receipt = f.call('export_recovery',args).data
  expect(receipt.status).toBe('FILE_VERIFIED')
  expect(receipt.outputs.map((row: { relative:string }) => fs.readFileSync(path.join(path.dirname(f.key),row.relative),'utf8'))).toEqual(['edited\n','baseline\r\n'])
  expect(f.call('export_recovery',args).error.code).toBe('RESOURCE_CHANGED')
  expect(fs.readdirSync(path.dirname(f.key))).toHaveLength(3)
  expect(fs.readFileSync(f.key,'utf8')).toBe('baseline\r\n')
  expect(f.call('get_capabilities').data.available).not.toContain('inkchapter_delete_recovery')
})
it('retains the first verified copy and does not replay after a mid-export version change', () => {
  const f = fixture(true,'recoveryExport'), { recoveryVersion } = f.list().data
  const input = { ...f.ref,recoveryVersion,role:'both',target:'document-directory' }
  const args = { ...input,planId:f.call('export_recovery',input).data.planId }
  const preview = f.protection.preview.bind(f.protection)
  vi.spyOn(f.protection,'preview').mockImplementation(() => {
    if (fs.readdirSync(path.dirname(f.key)).some(name => name.startsWith('InkChapter-local-'))) f.live.revision++
    return preview()
  })
  const receipt = f.call('export_recovery',args).data
  expect(receipt.status).toBe('OUTCOME_UNKNOWN')
  expect(receipt.outputs.map((row: { role:string }) => row.role)).toEqual(['local'])
  expect(f.call('export_recovery',args).ok).toBe(false)
  expect(fs.readdirSync(path.dirname(f.key))).toHaveLength(2)
})
it('keeps an externally changed or unresolved record, then removes only the verified resolved record', () => {
  const f = fixture(true,'recoveryDelete'), row = f.store.capture(f.ctx,{ local:'earlier' })
  const select = () => {
    const { recoveryVersion,items } = f.list().data
    return { ...f.ref,recoveryVersion,recoveryId:items.find((item: { parts:{ size:number }[] }) => item.parts[0].size === 7).recoveryId }
  }
  expect(f.call('delete_recovery',select()).error.code).toBe('PERMISSION_DENIED')
  f.store.resolve(row)
  const old = select(), preview = f.call('delete_recovery',old).data
  expect(preview.permanent).toBe(true)
  const sibling = f.store.capture(f.ctx,{ local:'other' })
  expect(f.call('delete_recovery',{ ...old,planId:preview.planId }).error.code).toBe('RESOURCE_CHANGED')
  const fresh = select(), planId = f.call('delete_recovery',fresh).data.planId
  expect(f.call('delete_recovery',{ ...fresh,planId }).data.status).toBe('REMOVED')
  expect(fs.existsSync(row.directory)).toBe(false)
  expect(f.store.read(sibling,'local').toString()).toBe('other')
  expect(f.call('delete_recovery',{ ...fresh,planId }).error.code).toBe('RESOURCE_CHANGED')
})
it('will not remove a damaged or altered resolved record', () => {
  const f = fixture(true,'recoveryDelete'), row = f.store.capture(f.ctx,{ local:'earlier' })
  f.store.resolve(row)
  const { recoveryVersion,items } = f.list().data, args = { ...f.ref,recoveryVersion,recoveryId:items[0].recoveryId }
  const { planId } = f.call('delete_recovery',args).data
  fs.writeFileSync(path.join(row.directory,row.record.parts.local!.sha),'changed')
  expect(f.call('delete_recovery',{ ...args,planId }).error.code).toBe('RESOURCE_CHANGED')
  expect(fs.existsSync(row.directory)).toBe(true)
})
it('does not let reading snapshots authorize an export or deletion', () => {
  const f = fixture(), { recoveryVersion } = f.list().data
  expect(f.call('export_recovery',{ ...f.ref,recoveryVersion,role:'local',target:'document-directory' }).error.code).toBe('PERMISSION_DENIED')
  expect(f.call('delete_recovery',{ ...f.ref,recoveryVersion,recoveryId:opaque() }).error.code).toBe('PERMISSION_DENIED')
})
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
