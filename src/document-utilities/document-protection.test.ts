import { afterEach, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { SourceDiskGuard } from '../infrastructure/source-disk-guard'
import { DocumentRecoveryStore, exportRecoveryCopy, SnapshotWriteFailure } from '../infrastructure/document-recovery-store'
import { describe, sampleDisk } from '../infrastructure/document-version-io'
import { documentWatchStats, watchDocument } from '../infrastructure/document-file-watch'
import { commitSource } from '../infrastructure/document-source-transaction'
import { DocumentProtection } from './document-protection'
import { diffPage, protectionNotice } from './document-recovery-view'

const cleanups: Array<()=>void> = []
afterEach(()=>{ while (cleanups.length) cleanups.pop()!(); vi.restoreAllMocks() })
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'ic-versions-')), file = path.join(dir,'draft.md')
  cleanups.push(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const guard = new SourceDiskGuard(), store = new DocumentRecoveryStore(path.join(dir,'private'))
  const initial = '# Title\r\n\r\n~~~js\r\noriginal\r\n~~~\r\n'
  fs.writeFileSync(file,initial)
  const live = { key:file, renderer:'window', editor:{}, generation:1, revision:0, markdown:initial }
  let locked = false, composing = false, fail = false
  const read = () => ({...live}), can = () => !locked && !composing
  const host = { read, writable:can, invalidate:()=>live.revision++, refresh:vi.fn(), notify:vi.fn(),
    commit(lease: typeof live, next:string, validate:()=>boolean) {
      commitSource(lease,'recovery',next,{ read, authorized:can, authorizeRecovery:validate,
        write: data=>{ if (fail) throw Error('HOST_REJECTED'); live.markdown = data; live.revision++ } })
    } }
  const create = () => {
    const p = new DocumentProtection(guard,store,host)
    p.bind(file,live.markdown); cleanups.push(()=>p.dispose()); return p
  }
  const p = create()
  return { p,guard,store,dir,file,initial,live,host,create,lock:()=>locked=true,compose:()=>composing=true,reject:()=>fail=true }
}

it('does no disk work while typing, accepts verified native saves but distinguishes same-time byte changes and replacement',()=>{
  const {file,p,guard,initial,live} = setup()
  const reads = guard.metrics.reads
  for(let i=0;i<200;i++) { live.revision++; p.edited() }
  expect(guard.metrics.reads).toBe(reads)
  const before = fs.statSync(file)
  fs.utimesSync(file,new Date(),new Date()); p.check(); expect(p.warning).toBe(false)
  live.markdown += 'edited'; expect(p.beforeSave(live)).toBe(true)
  guard.anticipate(file,live.markdown); fs.writeFileSync(file,live.markdown); p.check()
  expect(p.store.list().entries).toHaveLength(0)
  fs.writeFileSync(file,initial); fs.utimesSync(file,before.atime,before.mtime); p.check()
  expect(p.status).toBe('external'); expect(guard.allows(file,live.markdown)).toBe(false)
  expect(guard.confirm(file,initial)).toBe(false)
})
it('shares one real watch, distinguishes delete, recreate and atomic replace, and releases it on disposal', async()=>{
  const {p,file,initial} = setup(), hit=vi.fn(), stop=watchDocument(file,hit)
  cleanups.push(stop)
  expect(documentWatchStats(file)).toMatchObject({handles:1,sessions:2})
  fs.unlinkSync(file); await vi.waitFor(()=>expect(p.status).toBe('missing'))
  fs.writeFileSync(file,'new'); await vi.waitFor(()=>expect(p.active?.record.parts.disk?.sha).toBe(describe('new').sha))
  fs.writeFileSync(file+'.tmp',initial); fs.renameSync(file+'.tmp',file)
  await vi.waitFor(()=>expect(p.status).toBe('identity'))
  expect(protectionNotice(p)?.detail).toBe('文件身份已变化。')
  expect(hit).toHaveBeenCalled(); stop(); p.dispose(); expect(documentWatchStats(file)).toEqual({handles:0,sessions:0,retries:0})
})
it.each(['\n','\r\n'])('classifies an unverified opening without altering the fenced text or either version (%j)', eol=>{
  const {file,p,guard,store,live,dir} = setup()
  p.detach()
  const original = ['# Title','','~~~js','const value = 1','~~~','','',''].join(eol)
  const rendered = original.slice(0,-eol.length).replace(/\r\n/g,'\n')
  fs.writeFileSync(file,original)
  live.markdown = rendered
  p.bind(file,rendered)
  expect(guard.base).toBeUndefined()
  expect(p.allowsNativeSave(live)).toBe(false)
  expect(p.status).toBe('unverified')
  expect(protectionNotice(p)).toMatchObject({title:'编辑版本待核对',action:'比较版本'})
  const entry = p.active!
  expect(entry.record.parts.base).toBeUndefined()
  expect(store.read(entry,'disk')).toEqual(Buffer.from(original))
  expect(store.read(entry,'local')).toEqual(Buffer.from(rendered))
  expect(fs.readFileSync(exportRecoveryCopy(dir,'disk',store.read(entry,'disk')))).toEqual(Buffer.from(original))
  expect(fs.readFileSync(exportRecoveryCopy(dir,'local',store.read(entry,'local')))).toEqual(Buffer.from(rendered))
  expect(fs.readFileSync(file)).toEqual(Buffer.from(original))

  // Explicitly adopt the verified disk text. The recovery path must restore
  // every original newline and fence before releasing the save veto.
  expect(p.apply(p.prepare(p.preview(),original,entry))).toBe('resolved')
  expect(guard.base?.sha).toBe(describe(original).sha)
  expect(p.allowsNativeSave(live)).toBe(true)
  expect(live.markdown).toBe(original)
  expect(fs.readFileSync(file)).toEqual(Buffer.from(original))
})
it('preserves a captured external version after native overwrite, dismissal, restart and removal of original',()=>{
  const {p,guard,live,file,store,create} = setup()
  live.markdown += 'unsaved'; fs.writeFileSync(file,'outside'); p.beforeSave(live)
  expect(p.status).toBe('conflict'); const saved=p.active!
  fs.writeFileSync(file,live.markdown); p.check(); expect(guard.allows(file,live.markdown)).toBe(false)
  p.dispose(); const again=create(); expect(again.warning).toBe(true)
  expect(guard.allows(file,live.markdown)).toBe(false); fs.unlinkSync(file)
  expect(store.read(saved,'disk').toString()).toBe('outside'); expect(store.read(saved,'local').toString()).toBe(live.markdown)
})
it.each(['disk','window','lock','ime','revision','session','host','damage'])('rejects %s changes after preview and preserves both versions',reason=>{
  const t=setup(), {file,p,live,store,guard}=t
  fs.writeFileSync(file,'outside'); p.check()
  const plan=p.prepare(p.preview(),'outside')
  if(reason==='disk')fs.writeFileSync(file,'newer')
  if(reason==='window')live.renderer='other'
  if(reason==='lock')t.lock()
  if(reason==='ime')t.compose()
  if(reason==='revision')live.revision++
  if(reason==='session')live.generation++
  if(reason==='host')t.reject()
  if(reason==='damage')fs.writeFileSync(path.join(plan.entry.directory,plan.entry.record.parts.result!.sha),'bad')
  expect(()=>p.apply(plan)).toThrow(); expect(live.markdown).toBe(t.initial)
  expect(store.list().entries.every(x=>!x.resolved)).toBe(true)
  expect(guard.allows(file,live.markdown)).toBe(false)
})
it.each(['disk','local','manual'])('resolves %s only after verified buffer and disk agree',mode=>{
  const {p,guard,live,file,store}=setup()
  const outside='~~~js\nnew literal\n~~~'; live.markdown+='local'; fs.writeFileSync(file,outside); p.check()
  const next= mode==='local'?live.markdown:mode==='disk'?outside:outside+'\nmerged'
  const plan=p.prepare(p.preview(),next)
  const result=p.apply(plan)
  expect(live.markdown).toBe(next); expect(fs.readFileSync(file,'utf8')).toBe(outside)
  if(mode!=='disk') {
    expect(result).toBe('pending-save'); expect(guard.allows(file,next)).toBe(false)
    fs.writeFileSync(file,next); p.check()
  }
  expect(p.status).toBe('resolved'); expect(store.list().entries.every(e=>e.resolved)).toBe(true)
  expect(guard.allows(file,next)).toBe(true); expect(()=>p.apply(plan)).toThrow()
})
it('refuses unapproved whole-document changes including a no-op',()=>{
  const {live}=setup()
  for(const text of [live.markdown,'replace']) expect(()=>commitSource(live,'recovery',text,{read:()=>live,authorized:()=>true,write:vi.fn()})).toThrow('SOURCE_WRITE_DENIED')
})
it('bounds diff rows and single-line Base64 without modifying the source',()=>{
  const big='data:image/png;base64,'+'A'.repeat(4*1024*1024), many='~~~\n$$x$$\n![](x)\n~~~\n'.repeat(10000)
  const result=diffPage(big+'\n'+many,'inserted\n'+big+'\n'+many)
  expect(result.more).toBe(true); expect(result.left.length).toBeLessThan(2000); expect(result.right).toContain('+ inserted')
  expect(result.next[0]).toBeGreaterThan(big.length); expect(sampleDisk(setup().file).version.eol).toBe('CRLF')
})

it('never resolves an independent session without an explicit record selection',()=>{
  const {p,file,live,store}=setup()
  fs.writeFileSync(file,'outside'); p.check()
  const {document,name,generation,revision}=p.active!.record
  const peer=store.capture({document,name,generation,revision,session:'peer'},{local:'other window',disk:'outside'})
  const plan=p.prepare(p.preview(),'outside')
  expect(plan.ids.has(peer.record.id)).toBe(false)
  expect(p.apply(plan)).toBe('remaining')
  expect(p.warning).toBe(true); expect(p.active?.record.id).toBe(peer.record.id)
  expect(store.list().entries.filter(e=>!e.resolved).map(e=>e.record.id)).toEqual([peer.record.id])
  expect(p.apply(p.prepare(p.preview(),live.markdown,peer))).toBe('resolved')
})
it('does not let a temporary read failure or file disappearance hide a later return to the base',()=>{
  const {p,file,initial,live}=setup()
  fs.renameSync(file,file+'.bak');p.check();expect(p.status).toBe('missing')
  fs.renameSync(file+'.bak',file);live.markdown+='new';p.check()
  expect(p.active?.record.parts.disk?.sha).toBe(describe(initial).sha)
  expect(p.warning).toBe(true)
})

it('rechecks an empty watch edge without blessing zero bytes or invalidating an in-flight native save',()=>{
  const {p,guard,live,file,store}=setup()
  live.markdown += 'saved'; p.beforeSave(live); guard.anticipate(file,live.markdown)
  fs.writeFileSync(file,'');p.check(true)
  expect(p.warning).toBe(false); expect(guard.base?.size).toBeGreaterThan(0)
  fs.writeFileSync(file,live.markdown);p.check()
  expect(p.status).toBe('normal');expect(store.list().entries).toHaveLength(0)
  fs.writeFileSync(file,'');p.check(true);p.check()
  expect(p.status).toBe('external');expect(store.read(p.active!,'disk').length).toBe(0)
})


it('settles a clean native refresh but retains both versions when the user had independent edits',()=>{
  for (const dirty of [false,true]) {
    const {p,live,file,store,initial}=setup()
    if (dirty) live.markdown+='local'
    fs.writeFileSync(file,'outside');p.check()
    expect(p.status).toBe(dirty?'conflict':'external')
    const first=p.active!, count=p.resources.captures
    p.revalidate();p.edited();p.revalidate()
    expect(p.resources.captures).toBe(count); expect(p.backedUp).toBe(true)
    live.markdown='outside';live.revision++;p.edited();p.revalidate()
    expect(p.status).toBe(dirty?'recoverable':'resolved');expect(p.warning).toBe(dirty)
    expect(store.read(first,'local').toString()).toBe(initial+(dirty?'local':''))
    expect(store.list().entries[0].resolved).toBe(!dirty)
    if(!dirty)expect(protectionNotice(p)).toBeNull()
  }
})
it('protects while UI fails, marks later edits and refuses a stale comparison after a second external change',()=>{
  const {p,live,file,host,store,guard}=setup()
  host.notify.mockImplementation(()=>{throw Error('UI')})
  live.markdown+='local';fs.writeFileSync(file,'outside');p.check()
  const first=p.active!,preview=p.preview()
  fs.writeFileSync(file,live.markdown);p.revalidate();expect(p.status).toBe('overwritten')
  expect(store.read(first,'disk').toString()).toBe('outside')
  live.markdown+='new';p.edited();expect(protectionNotice(p)?.detail).not.toContain('已同步')
  fs.writeFileSync(file,'another');p.revalidate();expect(p.status).toBe('conflict')
  expect(()=>p.prepare(preview,'outside')).toThrow();expect(guard.allows(file,live.markdown)).toBe(false)
})
it('keeps partial protection explicit and denies recovery until retry has verified every required version',()=>{
  const {p,file,live,store}=setup();live.markdown+='local'
  vi.spyOn(store,'capture').mockImplementation(()=>{throw new SnapshotWriteFailure(['local'])})
  fs.writeFileSync(file,'outside');p.check();expect(protectionNotice(p)?.hint).toContain('编辑缓冲区')
  expect(p.backedUp).toBe(false);expect(()=>p.prepare(p.preview(),'outside')).toThrow()
  vi.restoreAllMocks();p.revalidate(true);expect(p.backedUp).toBe(true)
  fs.writeFileSync(path.join(p.active!.directory,p.active!.record.parts.disk!.sha),'damaged')
  p.revalidate();expect(p.failure).toBe(true);expect(p.revalidate(true)).toBe(false)
  expect(p.failure).toBe(true);expect(()=>p.prepare(p.preview(),'outside')).toThrow()
})
it('vetoes an unannounced outside edit at the save key, before the watcher or will-save can run', () => {
  const { p, live, file, store, guard } = setup()
  live.markdown += 'local'
  expect(p.allowsNativeSave(live)).toBe(true)
  fs.writeFileSync(file, 'outside')
  expect(p.allowsNativeSave(live)).toBe(false)
  expect(p.allowsNativeSave(live)).toBe(false)
  expect(p.times.captures).toBe(1)
  expect(store.read(p.active!, 'local').toString()).toBe(live.markdown)
  expect(store.read(p.active!, 'disk').toString()).toBe('outside')
  expect(guard.allows(file, live.markdown)).toBe(false)
  expect(fs.readFileSync(file, 'utf8')).toBe('outside')
})

it.each(['disk', 'buffer', 'file'] as const)('invalidates a reviewed save when the %s changes again', kind => {
  const { p, live, file } = setup()
  live.markdown += 'local'
  fs.writeFileSync(file, 'outside')
  expect(p.allowsNativeSave(live)).toBe(false)
  expect(p.apply(p.prepare(p.preview(), 'merged'))).toBe('pending-save')
  expect(p.allowsNativeSave(live)).toBe(true)
  if (kind === 'disk') fs.writeFileSync(file, 'newer')
  if (kind === 'buffer') live.markdown += ' again'
  if (kind === 'file') live.key += '.other'
  expect(p.allowsNativeSave(live)).toBe(false)
  expect(fs.readFileSync(file, 'utf8')).toBe(kind === 'disk' ? 'newer' : 'outside')
})

it.each(['completed', 'empty', 'outside', 'command', 'plugin', 'hung', 'detached'])('distinguishes an in-flight truncate from a real conflict: %s', async scenario => {
  vi.useFakeTimers()
  try {
    const { p, guard, live, file, store } = setup()
    live.markdown += 'saved'
    expect(p.beforeSave(live)).toBe(true)
    guard.anticipate(file, live.markdown)
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    p.trackNativeSave(pending)
    fs.writeFileSync(file, scenario === 'outside' ? 'other' : '')
    vi.advanceTimersByTime(100)
    expect(p.warning).toBe(scenario === 'outside')
    expect(guard.base?.size).toBeGreaterThan(0)
    if (scenario === 'command') expect(p.allowsNativeSave(live)).toBe(false)
    if (scenario === 'plugin') expect(guard.allows(file, live.markdown)).toBe(false)
    if (scenario === 'completed') fs.writeFileSync(file, live.markdown)
    if (scenario === 'detached') p.detach()
    if (scenario === 'hung') vi.advanceTimersByTime(3000)
    if (['hung', 'command', 'plugin'].includes(scenario)) expect(p.warning).toBe(true)
    finish()
    await pending
    if (scenario === 'completed' || scenario === 'detached') {
      expect(p.warning).toBe(false)
      expect(store.list().entries).toHaveLength(0)
    } else {
      expect(p.warning).toBe(true)
      expect(store.read(p.active!, 'disk').toString()).toBe(scenario === 'outside' ? 'other' : '')
    }
    expect(p.resources.timers).toBe(0)
  } finally { vi.useRealTimers() }
})

it.each(['landed','truncated','second','burst'])('retains versions that arrive during an in-flight recovery capture: %s', async kind => {
  const { p, store, file, live, guard } = setup()
  live.markdown += 'local'
  expect(p.beforeSave(live)).toBe(true)
  guard.anticipate(file, live.markdown)
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  p.trackNativeSave(pending)
  const capture = store.capture.bind(store)
  let writes = 0
  vi.spyOn(store, 'capture').mockImplementation((...args) => {
    const entry = capture(...args)
    // The renderer cannot dispatch another watcher event during synchronous fsync.
    if (!writes++) fs.writeFileSync(file, kind === 'landed' ? live.markdown : kind === 'truncated' ? '' : 'external-2')
    else if (kind === 'burst') fs.writeFileSync(file, 'external-3')
    return entry
  })
  fs.writeFileSync(file, 'external-1')
  p.check(true)
  const versions = () => store.list().entries.map(e => store.read(e, 'disk').toString()).sort()
  const expected = ['external-1']
  if (kind === 'second' || kind === 'burst') expected.push('external-2')
  expect(versions()).toEqual(expected)
  expect(p.warning).toBe(true)
  expect(store.read(p.active!, 'local').toString()).toBe(live.markdown)
  if (kind === 'burst') {
    p.check(true)
    expected.push('external-3')
    expect(versions()).toEqual(expected)
  }
  fs.writeFileSync(file, live.markdown)
  finish(); await pending
  p.check()
  expect(p.status).toBe('overwritten')
  expect(versions()).toEqual(expected)
  expect(p.allowsNativeSave(live)).toBe(false)
})

it('keeps two physical replacements on the outgoing document even if the save settles after a switch', async () => {
  const { p, live, file, store, guard } = setup()
  live.markdown += 'draft'
  expect(p.beforeSave(live)).toBe(true)
  guard.anticipate(file, live.markdown)
  let settle!: () => void
  const pending = new Promise<void>(resolve => { settle = resolve })
  p.trackNativeSave(pending)
  function replace(value: string) {
    fs.writeFileSync(file + '.next', value)
    fs.renameSync(file + '.next', file)
  }
  replace('first')
  const capture = store.capture.bind(store)
  vi.spyOn(store, 'capture').mockImplementationOnce((...args) => {
    const first = capture(...args)
    replace('second')
    return first
  })
  p.check(true)
  const other = file + '.other'
  fs.writeFileSync(other, 'other')
  live.key = other; live.markdown = 'other'; live.generation++
  p.bind(other, live.markdown)
  settle(); await pending
  expect(p.warning).toBe(false)
  expect(fs.readFileSync(other, 'utf8')).toBe('other')
  const versions = store.list().entries
  expect(versions.map(e => store.read(e, 'disk').toString()).sort()).toEqual(['first', 'second'])
  expect(new Set(versions.map(e => e.record.physical)).size).toBe(2)
  expect(versions.every(e => store.read(e, 'local').toString().endsWith('draft'))).toBe(true)
})

it.each(['unstable', 'zero', 'deleted', 'edited', 'other-empty'] as const)(
  'preserves the last protected replacement across passive in-flight samples: %s', async kind => {
    const { p, live, store, guard, file } = setup()
    live.markdown += 'local'
    let done!: () => void
    const pending = new Promise<void>(resolve => { done = resolve })
    p.trackNativeSave(pending)
    const replace = (text: string) => {
      fs.writeFileSync(file + '.next', text)
      fs.renameSync(file + '.next', file)
    }
    replace('outside-1'); p.check(true)
    replace('outside-2'); p.check(true)
    const protectedCopy = p.active!
    expect(p.resources.captures).toBe(2)
    if (kind === 'unstable') vi.spyOn(guard, 'sample').mockImplementationOnce(() => { throw Error('UNSTABLE_READ') })
    if (kind === 'zero') fs.writeFileSync(file, '')
    if (kind === 'other-empty') replace('')
    if (kind === 'deleted' || kind === 'edited') fs.unlinkSync(file)
    if (kind === 'edited') { live.markdown += ' newer'; live.revision++; p.edited() }
    p.check(false, false, true)
    expect(p.warning).toBe(true)
    if (kind === 'edited' || kind === 'other-empty') {
      expect(p.resources.captures).toBe(3)
      expect(store.read(p.active!, 'local').toString()).toBe(live.markdown)
      done(); await pending
      return
    }
    expect(p.active).toBe(protectedCopy)
    if (kind !== 'deleted') fs.writeFileSync(file, live.markdown)
    done(); await pending
    expect(p.status).toBe(kind === 'deleted' ? 'missing' : 'overwritten')
    expect(p.resources.captures).toBe(kind === 'deleted' ? 3 : 2)
    expect(store.read(protectedCopy, 'disk').toString()).toBe('outside-2')
    expect(p.allowsNativeSave(live)).toBe(false)
  },
)

it('keeps an explicitly merged native save pending across a passive truncate', async () => {
  const { p, live, file } = setup()
  live.markdown += 'draft'
  fs.writeFileSync(file, 'outside')
  expect(p.allowsNativeSave(live)).toBe(false)
  expect(p.apply(p.prepare(p.preview(), 'merged'))).toBe('pending-save')
  expect(p.allowsNativeSave(live)).toBe(true)
  let settle!: () => void
  const pending = new Promise<void>(resolve => { settle = resolve })
  p.trackNativeSave(pending)
  fs.writeFileSync(file, '')
  p.check(false, false, true)
  expect(p.status).toBe('pending-save')
  fs.writeFileSync(file, 'merged')
  settle(); await pending
  expect(p.status).toBe('resolved')
  expect(p.warning).toBe(false)
})
