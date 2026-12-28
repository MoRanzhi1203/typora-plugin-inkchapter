import { afterEach, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { gitBlob } from '../image-management/github-resources'
import type { Repository } from '../image-management/github-resources'
import { GitHubStore } from './github-store'
import { asBytes, digest } from '../infrastructure/document-version-io'
import { Documents, managedStatus, markdown, safeContent, workingFile } from './documents'
import { Libraries } from './libraries'
import type { Connect, LibraryInput } from './libraries'
import { planAssets, deliver } from './assets'
import { Sync, mergeLines } from './sync'
import { batch } from './batch'

const roots:string[] = []
const signal = new AbortController().signal
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const source = '\ufeff# 标题\r\n\r\n~~~md\r\n![示例](bad.png)\r\n~~~\r\n'
const spec:LibraryInput = { name:'论文',owner:'example',repository:'source',branch:'main',root:'',auth:'cli' }
const file = '项目/文稿.md'
function temp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'ink-docs-'))
  roots.push(root)
  return root
}
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root,{recursive:true,force:true}) })
async function setup() {
  const storage = new Map<string,Map<string,Buffer>>()
  const open = vi.fn(), check = vi.fn(), active = vi.fn(() => false)
  function remote(input:LibraryInput) {
    const scope = input.repository
    if (!storage.has(scope)) storage.set(scope,new Map())
    const values = storage.get(scope)!
    const stat = (name:string) => {
      const bytes = values.get(name)
      return bytes && { path:name, version:gitBlob(bytes), size:bytes.length }
    }
    return { scope,branch:input.branch,capabilities:{ writable:true },get head(){ return digest([...values.values()].join()) },
      list:async () => ({ folders:[],files:[...values.keys()].map(stat) }), stat:async (name:string) => stat(name),
      read:async (name:string,expected?:string) => {
        if (!stat(name) || (expected && stat(name)?.version !== expected)) throw Error('REMOTE_CONFLICT')
        return values.get(name)!
      },
      put:async (name:string,bytes:Buffer,expected?:string,guard?:()=>void) => {
        guard?.()
        if (stat(name)?.version !== expected) throw Error('REMOTE_CONFLICT')
        values.set(name,Buffer.from(asBytes(bytes)))
        return stat(name)!
      },
      remove:async (name:string,expected:string) => {
        if (stat(name)?.version !== expected) throw Error('REMOTE_CONFLICT')
        values.delete(name)
      },
    }
  }
  const libs = new Libraries(temp(),(async (input:LibraryInput) => remote(input)) as unknown as Connect,()=>true,()=>{})
  const lib = await libs.configure(spec,signal)
  const docs = new Documents(libs,{ open,active,check })
  const row = await docs.publish({lib,file},Buffer.from(source),signal,()=>{})
  return { libs,lib,docs,row,values:storage.get(spec.repository)!,storage,open,active,check,sync:new Sync(docs) }
}

it('preserves BOM, CRLF, fenced images and unsynced edits across reopen, never overwrites ordinary downloads',async () => {
  const { docs,row,values,open } = await setup()
  const target = temp(), copy = await docs.download(row,signal,target)
  expect(fs.readFileSync(copy,'utf8')).toBe(source)
  await expect(docs.download(row,signal,target)).rejects.toThrow('LOCAL_CONFLICT')
  const local = await docs.open(row,signal)
  fs.appendFileSync(local,'unsynced')
  expect(await docs.open(row,signal)).toBe(local)
  expect(open).toHaveBeenCalledWith(local)
  expect(fs.readFileSync(local,'utf8')).toBe(source+'unsynced')
  expect(values.get(file)?.toString()).toBe(source)
})
it('detects both sides changing, saves three copies, rejects stale resolution, and never inserts markers',async () => {
  const { docs,row,values,sync } = await setup()
  const local = await docs.open(row,signal)
  fs.writeFileSync(local,source+'local')
  values.set(file,Buffer.from(source+'remote'))
  expect(await sync.sync(row,signal)).toBe('conflict')
  expect(await sync.conflict(row)).toMatchObject({ base:source,local:source+'local',remote:source+'remote' })
  expect(fs.readFileSync(local,'utf8')).toBe(source+'local')
  values.set(file,Buffer.from('new'))
  await expect(sync.resolve(row,'remote',signal)).rejects.toThrow('STALE_PLAN')
  expect(fs.readFileSync(local,'utf8')).toBe(source+'local')
  expect(values.get(file)?.toString()).toBe('new')
})
it('rejects an unsaved host lease, then pushes, pulls only while closed, and keeps local on remote deletion',async () => {
  const { docs,row,values,sync,check,active } = await setup()
  const local = await docs.open(row,signal)
  fs.writeFileSync(local,'local')
  check.mockImplementationOnce(() => { throw Error('UNSAVED') })
  await expect(sync.sync(row,signal)).rejects.toThrow('UNSAVED')
  expect(values.get(file)?.toString()).toBe(source)
  expect(await sync.sync(row,signal)).toBe('clean')
  expect(values.get(file)?.toString()).toBe('local')
  values.set(file,Buffer.from('remote'))
  active.mockReturnValue(true)
  expect(await sync.sync(row,signal)).toBe('remote')
  expect(fs.readFileSync(local,'utf8')).toBe('local')
  active.mockReturnValue(false)
  expect(await sync.sync(row,signal)).toBe('clean')
  values.delete(file)
  expect(await sync.sync(row,signal)).toBe('deleted')
  expect(fs.readFileSync(local,'utf8')).toBe('remote')
})
it('refuses same-name different bytes and deletes the source only after successful verified copy',async () => {
  const { docs,row,values,libs,storage } = await setup()
  const lib = await libs.configure({ ...spec,repository:'other' },signal)
  const other = storage.get('other')!
  other.set(file,Buffer.from('other'))
  await expect(docs.move(row,{lib,file},signal)).rejects.toThrow('REMOTE_CONFLICT')
  expect(values.has(file)).toBe(true)
  const next = await docs.move(row,{lib,file:'new.md'},signal)
  expect(values.has(file)).toBe(false)
  expect(other.get('new.md')?.toString()).toBe(source)
  expect(next.id).toBe(row.id)
})
it('parses mixed images once per content and restores relative files without touching the source or shared assets',async () => {
  const { docs,lib,values } = await setup()
  const dir = temp(), local = path.join(dir,'article.md')
  const text = source+'![图](图%20片.png)\r\n<img src="图 片.png">\r\n'+'!['+'A](data:image/png;base64,'+pixel+')\r\n'+
    '\x60![code](skip.png)\x60\r\n\\![escape](no.png)\r\n'
  fs.writeFileSync(path.join(dir,'图 片.png'),asBytes(Buffer.from(pixel,'base64')))
  fs.writeFileSync(local,text)
  const plan = planAssets(text,local)
  expect(plan.rows.map(r => r.link.duplicate)).toEqual([false,true,true])
  const row = await docs.upload({lib,file:'one/report.md'},local,plan,'project',signal)
  expect(fs.readFileSync(local,'utf8')).toBe(text)
  expect([...values.keys()].filter(k => k.endsWith('.png'))).toHaveLength(1)
  const copy = await docs.download(row,signal,temp())
  expect(fs.readFileSync(copy,'utf8')).toContain(source)
  expect(fs.readdirSync(path.join(path.dirname(copy),'assets'))).toHaveLength(1)
  expect(docs.index.find({ related:plan.rows[0].link.id })).toHaveLength(1)
  await docs.remove(row,signal)
  expect([...values.keys()].filter(k => k.endsWith('.png'))).toHaveLength(1)
})
it('keeps shared definitions and code when generating an embedded delivery copy',async () => {
  const root = temp()
  fs.writeFileSync(path.join(root,'x.png'),asBytes(Buffer.from(pixel,'base64')))
  const text = '![图][image]\n\n[ordinary][image]\n\n[image]: x.png\n'
  const plan = planAssets(text,path.join(root,'a.md'))
  const result = await deliver(plan,'embedded','a.md',{} as never,signal,()=>{},async()=>{})
  expect(result).toBe('![图](data:image/png;base64,'+pixel+')\n\n[ordinary][image]\n\n[image]: x.png\n')
})
it('refuses unsafe markup, secrets, binary or malformed text, and permits an empty document',() => {
  expect(markdown(Buffer.alloc(0))).toBe('')
  expect(() => markdown(Buffer.from([0xff]))).toThrow()
  expect(() => markdown(Buffer.from('a\0b'))).toThrow()
  for (const text of ['<script>bad()</script>','<img onerror="bad()">','file:///synthetic/report.md','password='+'a'.repeat(16)])
    expect(() => safeContent(text)).toThrow('UNSAFE_CONTENT')
  expect(() => safeContent('![x](https://example.org/a.png)')).not.toThrow()
})
it('merges disjoint whole lines and refuses ambiguous insertions and same-line conflicts',() => {
  expect(mergeLines('a\r\nb\r\n','A\r\nb\r\n','a\r\nB\r\n')).toBe('A\r\nB\r\n')
  expect(mergeLines('a','b','c')).toBeUndefined()
  expect(mergeLines('a','b\na','c')).toBeUndefined()
})
it('accounts for successful, failed and skipped records without leaking errors',async () => {
  const controller = new AbortController()
  const result = await batch([1,2,3],controller.signal,async i => {
    if (i === 2) { controller.abort(); throw Error('sensitive') }
  },()=>{})
  expect(result).toEqual({ total:3,successful:[1],failed:[{ item:2,reason:'CANCELLED' }],skipped:[3] })
})

it('pulls checked images before a remote edit and never publishes a missing or divergent local image',async () => {
  const { docs,row,values,sync } = await setup()
  const local = await docs.open(row,signal)
  const next = source+'![图](new.png)\r\n'
  values.set(file,Buffer.from(next))
  await expect(sync.sync(row,signal)).rejects.toThrow('ASSET_MISSING')
  expect(fs.readFileSync(local,'utf8')).toBe(source)
  values.set('项目/new.png',Buffer.from(pixel,'base64'))
  expect(await sync.sync(row,signal)).toBe('clean')
  const image = path.join(path.dirname(local),'new.png')
  expect(fs.readFileSync(image).toString('base64')).toBe(pixel)
  fs.writeFileSync(image,'other')
  fs.appendFileSync(local,'local')
  await expect(sync.sync(row,signal)).rejects.toThrow('LOCAL_CONFLICT')
  expect(values.get(file)?.toString()).toBe(next)
  expect(fs.readFileSync(image,'utf8')).toBe('other')
  expect(fs.readFileSync(local,'utf8')).toBe(next+'local')
})
it('rejects a replaced conflict preview even when the newer proof itself is consistent',async () => {
  const { docs,row,values,sync } = await setup()
  const local = await docs.open(row,signal)
  fs.writeFileSync(local,source+'local')
  values.set(file,Buffer.from(source+'remote'))
  expect(await sync.sync(row,signal)).toBe('conflict')
  const preview = await sync.conflict(row)
  values.set(file,Buffer.from(source+'later'))
  expect(await sync.sync(row,signal)).toBe('conflict')
  await expect(sync.resolve(row,'local',signal,preview)).rejects.toThrow('STALE_PLAN')
  expect(values.get(file)?.toString()).toBe(source+'later')
  await sync.resolve(row,'remote',signal,await sync.conflict(row))
  expect(fs.readFileSync(local,'utf8')).toBe(source+'later')
  expect(docs.work(row)?.conflict).toBeUndefined()
})
it('retains verified commit dates only for the matching blob and working copy',async () => {
  const { libs,row,lib,values } = await setup()
  await libs.rememberDate(row,123456)
  expect((await libs.browse(lib,'项目',signal)).rows[0].modified).toBe(123456)
  values.set(file,Buffer.from('changed'))
  expect((await libs.browse(lib,'项目',signal)).rows[0].modified).toBeUndefined()
  await expect(libs.rememberDate(row,123456)).rejects.toThrow('STALE_PLAN')
})

it('recognizes a saved work file after a renderer restart without opening the library or creating local state',async () => {
  const { docs,row,libs,lib } = await setup()
  const root = docs.index.root, other = path.join(temp(),'absent')
  expect(managedStatus(other,path.join(root,'else.md'))).toBeUndefined()
  expect(fs.existsSync(other)).toBe(false)
  const local = await docs.open(row,signal), work = docs.work(row)!
  expect(work.file.split('/').slice(1,3).map(s => s.length)).toEqual([16,16])
  expect(workingFile({ ...work,file:'work/'+work.id+'/'+work.id+'/old.md' })).toContain('old.md')
  expect(() => workingFile({ ...work,id:'wrong' })).toThrow('INDEX_INVALID')
  expect(managedStatus(root,local)).toEqual({library:lib.name,path:file,pending:false})
  fs.appendFileSync(local,'saved edit')
  await libs.detach(lib)
  expect(managedStatus(root,local)).toEqual({library:undefined,path:file,pending:true})
  expect(fs.readFileSync(local,'utf8')).toBe(source+'saved edit')
})

it('embeds only authorized same-root GitHub images via the pinned store, preserving unrelated URLs and literal code',async () => {
  const commit = 'c'.repeat(40), image = Buffer.from(pixel,'base64')
  const api = { browse:vi.fn(async () => ({ folders:[],files:[{ path:'docs/图.png',blob:gitBlob(image),size:image.length }] })),
    read:vi.fn(async () => ({ bytes:image,blob:gitBlob(image) })) }
  const repo = { profile:{ owner:'sample',repository:'images',visibility:'public',remoteDirectory:'docs' },
    branch:'main',commit,private:false } as Repository
  const store = new GitHubStore(api as never,repo,()=>{})
  const base = 'https://raw.githubusercontent.com/sample/images/'
  const url = base+commit+'/docs/%E5%9B%BE.png'
  expect(store.imagePath(url)).toBe('图.png')
  expect(store.imagePath(base+'main/docs/%E5%9B%BE.png')).toBe('图.png')
  for (const other of [base+'main/other/x.png',base+'old/docs/x.png',base+'main/docs/a.md',
    base+'main/docs/../private/x.png','https://example.org/docs/x.png']) expect(store.imagePath(other)).toBeUndefined()
  const body = '![one]('+url+')\n![two]('+url+')\n![external](https://example.org/a.png)\n~~~\n![code]('+url+')\n~~~\n'
  const plan = planAssets(body,path.join(temp(),'x.md'))
  const result = await deliver(plan,'embedded','x.md',store,signal,()=>{},async()=>{})
  expect(api.read).toHaveBeenCalledTimes(1)
  expect(result).toBe(body.replace(url,'data:image/png;base64,'+pixel).replace(url,'data:image/png;base64,'+pixel))
  expect(plan.source).toBe(body)
})

it('moves the confirmed remote copy without hiding local edits or reassigning a retained destination',async () => {
  const { docs,lib,row,values,sync } = await setup()
  const local = await docs.open(row,signal)
  fs.appendFileSync(local,'local')
  const moved = await docs.move(row,{lib,file:'renamed.md'},signal)
  expect(docs.index.find({id:row.id})[0].state).toBe('local')
  expect((await sync.inspect(moved,signal)).state).toBe('local')
  expect(values.get('renamed.md')?.toString()).toBe(source)
  await docs.remove(moved,signal)
  const other = await docs.publish({lib,file:'independent.md'},Buffer.from('new'),signal,()=>{})
  await expect(docs.move(other,{lib,file:'renamed.md'},signal)).rejects.toThrow('LOCAL_CONFLICT')
  expect(values.get('independent.md')?.toString()).toBe('new')
  expect(values.has('renamed.md')).toBe(false)
  expect(fs.readFileSync(local,'utf8')).toBe(source+'local')
})
