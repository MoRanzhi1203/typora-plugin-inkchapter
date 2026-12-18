import * as fs from 'node:fs'
vi.mock('fs', async importActual => ({ ...await importActual<typeof import('fs')>() }))
import * as storageIO from 'fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentRecoveryStore, exportRecoveryCopy } from './document-recovery-store'
import { describe, digest, documentId } from './document-version-io'

const dirs: string[]=[]
function make() {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ic-recovery-'));dirs.push(dir)
  const root=path.join(dir,'records'), store=new DocumentRecoveryStore(root)
  const ctx={name:'draft.md',document:documentId(path.join(dir,'draft.md')),generation:1,revision:3,session:'session'}
  return {dir,root,store,ctx}
}
afterEach(()=>{vi.restoreAllMocks(); for(const dir of dirs.splice(0)) fs.rmSync(dir,{recursive:true,force:true})})
it('keeps raw encoding, EOF and Base64 and verifies every restore independently of the live document',()=>{
  const {store,root,ctx,dir}=make()
  const local='![x](data:image/png;base64,'+'A'.repeat(1024*1024)+')\n',disk=Buffer.from('\ufeff'+local.replace('\n','\r\n'))
  const a=store.capture(ctx,{local,disk,base:disk})
  expect(describe(disk).text).toBe(describe(local).text); expect(describe(disk).sha).not.toBe(describe(local).sha)
  expect(describe(local).text).not.toBe(describe(local.trimEnd()).text)
  expect(describe('x\r').text).not.toBe(describe('x\n').text)
  expect(describe(Buffer.from([255,254,0])).text).toBeNull()
  expect(fs.readdirSync(a.directory)).toHaveLength(4)
  expect(fs.readFileSync(path.join(a.directory,'record'),'utf8')).not.toContain('data:image')
  const recovered=new DocumentRecoveryStore(root).list().entries[0]
  const bytes=store.read(recovered,'disk');expect(digest(bytes)).toBe(digest(disk))
  const file=exportRecoveryCopy(dir,'disk',bytes);expect(digest(fs.readFileSync(file))).toBe(digest(disk))
  expect(exportRecoveryCopy(dir,'disk',bytes)).not.toBe(file)
})
it('reconstructs a fully committed set interrupted before its record, never trusts missing data or corrupt metadata',()=>{
  const {store,root,ctx}=make(), saved=store.capture(ctx,{local:'A',disk:'B'})
  const index=path.join(saved.directory,'record');fs.unlinkSync(index)
  expect(new DocumentRecoveryStore(root).list().entries[0].record).toEqual(saved.record)
  fs.unlinkSync(index);fs.unlinkSync(path.join(saved.directory,digest('A')))
  expect(store.list()).toMatchObject({entries:[],interrupted:1})
  fs.writeFileSync(index,'{}');expect(store.list()).toMatchObject({entries:[],damaged:1});expect(()=>store.read(saved,'disk')).toThrow()
})
it.each(['ENOSPC','EACCES','EEXIST'])('never advertises failed %s snapshots, preserves the earlier copy',code=>{
  const {store,ctx}=make(), old=store.capture(ctx,{local:'local',disk:'external'})
  const spy=vi.spyOn(storageIO,'openSync').mockImplementationOnce(()=>{throw Object.assign(Error('injected'),{code})})
  expect(()=>store.capture(ctx,{local:'new local',disk:'new external'})).toThrow()
  spy.mockRestore();expect(store.read(old,'disk').toString()).toBe('external')
  expect(store.list().entries).toHaveLength(1)
})
it('protects shared unresolved bytes under a zero budget, rejects traversal and redirected storage',async()=>{
  const {store,root,ctx,dir}=make()
  expect(()=>store.capture({...ctx,document:'../escape'},{local:'bad'})).toThrow()
  fs.mkdirSync(root);fs.symlinkSync(dir,path.join(root,ctx.document),'junction')
  expect(()=>store.capture(ctx,{local:'bad'})).toThrow();fs.unlinkSync(path.join(root,ctx.document))
  const old=store.capture(ctx,{local:'old',disk:'outside'}), current=store.capture(ctx,{local:'new',disk:'outside'},undefined,old)
  expect(fs.statSync(path.join(old.directory,digest('outside'))).nlink).toBe(2)
  expect(()=>store.remove(current)).toThrow();store.resolve(old)
  await store.prune(()=>true,Date.now(),0)
  expect(store.list().entries.map(x=>x.record.id)).toEqual([current.record.id])
  expect(store.read(current,'disk').toString()).toBe('outside')
})

it('keeps the earlier snapshot and rejects a failed private blob flush even after restart', () => {
  const { store, ctx, root } = make()
  const first = store.capture(ctx, { local: 'draft', disk: 'outside' })
  const sync = storageIO.fsyncSync
  const flush = vi.spyOn(storageIO, 'fsyncSync').mockImplementation(fd => {
    if (fs.fstatSync(fd).size === Buffer.byteLength('external revision two')) throw Error('EIO')
    sync(fd)
  })
  expect(() => store.capture(ctx, { local: 'draft', disk: 'external revision two' }, undefined, first)).toThrow()
  flush.mockRestore()
  const restart = new DocumentRecoveryStore(root)
  const result = restart.list()
  expect(result.entries.map(e => e.record)).toEqual([first.record])
  expect(result.interrupted).toBe(1)
  expect(restart.read(first, 'disk').toString()).toBe('outside')
})
