import { inflateRawSync } from 'node:zlib'
import { deliverImageDocument } from './image-share-package'
import { it, expect, vi } from 'vitest'
import * as path from 'path'
import * as fs from 'fs/promises'
import * as os from 'os'
import { rgbaPng } from '../../test/fixtures/rgba-png'
import { parseMarkdownImageReferences } from './image-asset-model'
import { imageLocations, DEFAULT_IMAGE_SETTINGS } from './image-settings'
import { inspect } from './image-validation'
import { saveImageCopies, prepareInsertedImages } from './gallery-transfer'
import type { GitHubImageSession } from './github-image-session'
import type { Repository } from './github-resources'

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'ic-save-'))
  const project = path.join(root,'文章 配图'), gallery = path.join(root,'图库'), file = path.join(root,'合成.md')
  await fs.mkdir(gallery)
  await fs.writeFile(path.join(gallery,'.inkchapter-image-library.json'), JSON.stringify({createdBy:'inkchapter',schemaVersion:1}))
  const images = [1,2,3].map(x=>inspect(rgbaPng(1,[[x,53,7,255]])))
  await fs.writeFile(path.join(root,'first.png'),new Uint8Array(images[0].bytes))
  const inline = (i:number) => 'data:image/png;base64,'+images[i].bytes.toString('base64')
  const link = 'https://raw.githubusercontent.com/example/test/main/a.png'
  const markdown = ['first.png',inline(1),inline(2),link,'first.png',link,inline(1)].map((url,i)=>
    (i%2 ? '<img alt="图示" src="'+url+'" style="width:60%">' : '![图示]('+url+' "提示")')+'\r\n\r\n[图 '+(i+1)+' 标题](#fig-'+i+' "ic:figure")').join('\r\n\r\n')
  await fs.writeFile(file,markdown)
  const rows = parseMarkdownImageReferences(markdown,file)
  const cloud = { private:false,writable:true,branch:'main',profile:{repository:'test',owner:'example',remoteDirectory:'images'} } as Repository
  const upload = vi.fn(async (_:Repository,key:string,bytes:Buffer,before:()=>Promise<void>) => {
    await before()
    expect(key).toBe('images/'+inspect(bytes).hash+'.png')
    return { link:'https://raw.githubusercontent.com/example/test/main/'+key, blob:'a'.repeat(40), reused:false }
  })
  const session = { selected:()=>cloud, upload, browse:vi.fn(async()=>({files:[]})) } as unknown as GitHubImageSession
  const options = { project, gallery, cloud, session, current:()=>true, signal:new AbortController().signal,
    confirm:vi.fn(()=>true), report:vi.fn(), refresh:async()=>true, readRemote:vi.fn(async()=>images[0]), validate:vi.fn(async()=>{}) }
  return { rows, options, images, file, markdown, upload, close:()=>fs.rm(root,{recursive:true,force:true}) }
}

it.each([1,2,3,4,5,6,7])('saves three resources for seven references, leaving the source untouched (mask %i)',async mask => {
  const { rows, options, images, file, markdown, upload, close } = await fixture()
  try {
    const locations = imageLocations.filter((_,i)=>mask & (1<<i))
    const result = await saveImageCopies(rows,{ ...options,locations })
    expect(result.failed).toEqual([])
    expect(result.proofs.size).toBe(7)
    expect(new Set(result.proofs.values()).size).toBe(3)
    expect(options.confirm).toHaveBeenCalledWith(expect.stringContaining('7 处引用 · 3 个资源'))
    expect(options.readRemote).toHaveBeenCalledOnce()
    expect(options.validate).toHaveBeenCalledTimes(3)
    expect(upload).toHaveBeenCalledTimes(mask&4 ? 3 : 0)
    for (const [i,dir] of [options.project,path.join(options.gallery,'images')].entries()) {
      if (!(mask & (1<<i))) { await expect(fs.stat(dir)).rejects.toMatchObject({code:'ENOENT'}); continue }
      expect(await fs.readdir(dir)).toHaveLength(3)
      for (const {hash,bytes} of images) expect(await fs.readFile(path.join(dir,hash+'.png'))).toEqual(bytes)
    }
    expect(await fs.readFile(file,'utf8')).toBe(markdown)
  } finally { await close() }
})

it('requires approval before any copy and preserves local successes on independent cloud failure',async () => {
  const { rows, options, file, markdown, upload, close } = await fixture()
  try {
    options.confirm.mockReturnValueOnce(false)
    const save = () => saveImageCopies(rows,{ ...options,locations:imageLocations })
    expect((await save()).text).toContain('取消')
    expect(upload).not.toHaveBeenCalled()
    await expect(fs.stat(options.project)).rejects.toMatchObject({code:'ENOENT'})
    upload.mockRejectedValueOnce(Error('GITHUB_LIMIT'))
    const result = await save()
    expect(result.failed).toEqual([rows[0],rows[3],rows[4],rows[5]])
    expect(result.proofs.get(rows[0].referenceId)?.copies).toEqual({project:'verified',gallery:'verified',cloud:'failed'})
    expect(await fs.readFile(file,'utf8')).toBe(markdown)
  } finally { await close() }
})

it('retries only the failed resource and destination pairs, rejecting changed source bytes',async()=>{
  const {rows,options,images,upload,close} = await fixture()
  try {
    const subset = rows.slice(0,2)
    await fs.mkdir(options.project)
    const conflict = path.join(options.project,images[1].hash+'.png')
    await fs.writeFile(conflict,new Uint8Array(images[2].bytes))
    upload.mockRejectedValueOnce(Error('GITHUB_LIMIT'))
    const input = {...options,locations:['project','cloud'] as const}
    const first = await saveImageCopies(subset,input)
    expect(first.failed).toEqual(subset)
    upload.mockClear()
    const retry = () => saveImageCopies(first.failed,{...input,retry:first.proofs})
    const next = await retry()
    expect(next.text).toContain('共 2 · 已处理 2')
    expect(upload).toHaveBeenCalledOnce()
    expect(upload.mock.calls[0][2]).toEqual(images[0].bytes)
    expect(next.failed).toEqual([rows[1]])
    expect(await fs.readFile(conflict)).toEqual(images[2].bytes)
    await fs.writeFile(path.join(path.dirname(options.project),'first.png'),new Uint8Array(images[2].bytes))
    await expect(retry()).rejects.toThrow('图片内容已变化')
    expect(upload).toHaveBeenCalledOnce()
  } finally { await close() }
})

it.each(['mixed','inline','cloud','zip'] as const)('delivers %s from the live snapshot with no unrelated files or source writes',async mode => {
  const { options, file, markdown, images, upload, close } = await fixture()
  try {
    const directory = path.dirname(file)
    const source = '未保存的编辑内容\r\n\r\n' + markdown + '\r\n\r\n见[图 4](#fig-3 "ic:ref")\r\n'
    const result = await deliverImageDocument({ ...options, mode, markdown:source, file, directory, source:'当前编辑内容' })
    expect(result).toMatchObject({resources:3,references:7})
    expect(upload).toHaveBeenCalledTimes(mode === 'cloud' ? 2 : 0)
    expect(options.readRemote).toHaveBeenCalledOnce()
    expect(options.confirm).toHaveBeenCalledWith(expect.stringContaining('当前编辑内容'))
    const data = await fs.readFile(result!.target)
    let text = data.toString('utf8')
    if (mode === 'zip') {
      const entries = new Map<string,Buffer>()
      for (let i=0; data.readUInt32LE(i)===0x04034b50;) {
        const n = data.readUInt16LE(i+26), start = i+30+n+data.readUInt16LE(i+28), end = start+data.readUInt32LE(i+18)
        entries.set(data.toString('utf8',i+30,i+30+n),inflateRawSync(new Uint8Array(data.subarray(start,end))))
        i = end
      }
      expect(entries.size).toBe(4)
      text = entries.get('合成.md')!.toString('utf8')
      for (const image of images) expect(entries.get('assets/'+image.hash+'.png')).toEqual(image.bytes)
    }
    const refs = parseMarkdownImageReferences(text,file)
    expect(refs).toHaveLength(7)
    expect(refs.filter(r=>r.resolved.kind==='data')).toHaveLength(mode==='mixed'?3:mode==='inline'?7:0)
    expect(refs.filter(r=>r.resolved.kind==='remote')).toHaveLength(mode==='mixed'?4:mode==='cloud'?7:0)
    expect(text).toContain('未保存的编辑内容\r\n')
    expect(text).toContain('style="width:60%"')
    expect(text).toContain('见[图 4](#fig-3 "ic:ref")\r\n')
    expect(text).not.toContain('first.png')
    expect(text).not.toContain(directory)
    expect(await fs.readFile(file,'utf8')).toBe(markdown)
    await expect(deliverImageDocument({ ...options, mode, markdown, file, directory, source:'已保存版本' })).rejects.toThrow('副本已存在')
    expect(await fs.readFile(result!.target)).toEqual(data)
  } finally { await close() }
})

it('cannot publish on declined disclosure, a stale snapshot, or a sensitive address', async () => {
  const { options, file, markdown, upload, close } = await fixture()
  try {
    const directory = path.dirname(file), before = await fs.readdir(directory)
    const input = { ...options, mode:'cloud' as const, file, markdown, directory, source:'当前编辑内容' as const }
    options.confirm.mockReturnValueOnce(false)
    expect(await deliverImageDocument(input)).toBeUndefined()
    await expect(deliverImageDocument({ ...input,refresh:async()=>false })).rejects.toThrow('文档或图库配置已变化')
    await expect(deliverImageDocument({ ...input,markdown:markdown+'\n![敏感](https://example.test/a?token=fixture)' })).rejects.toThrow('认证信息')
    expect(upload).not.toHaveBeenCalled()
    expect(await fs.readdir(directory)).toEqual(before)
  } finally { await close() }
})

it('distinguishes missing, verified, untested and mismatched copies without healing them during a check',async () => {
  const { options, rows, images, close } = await fixture()
  try {
    const input = { ...options,cloud:undefined }
    const selected = [rows[1]]
    const check = async () => (await saveImageCopies(selected,{...input,locations:[]})).proofs.get(rows[1].referenceId)!.copies
    expect(await check()).toEqual({project:'missing',gallery:'missing',cloud:'unknown'})
    expect(options.confirm).not.toHaveBeenCalled()
    await saveImageCopies(selected,{...input,locations:['project','gallery']})
    expect(await check()).toEqual({project:'verified',gallery:'verified',cloud:'unknown'})
    const target = path.join(input.project,images[1].hash+'.png')
    await fs.writeFile(target,new Uint8Array(images[2].bytes))
    expect(await check()).toEqual({project:'failed',gallery:'verified',cloud:'unknown'})
    expect(await fs.readFile(target)).toEqual(images[2].bytes)
  } finally { await close() }
})

it('previews existing read-only public copies as reusable only after anonymous comparison',async () => {
  const { options, file, markdown, images, upload, close } = await fixture()
  try {
    options.cloud.writable = false
    const files = images.slice(1).map(i=>({path:'images/'+i.hash+'.png',size:i.bytes.length,blob:'b'.repeat(40)}))
    const browse = vi.fn(async()=>({files,preview:async (f:typeof files[number])=>images[files.indexOf(f)+1]}))
    Object.assign(options.session,{browse})
    const fetcher = vi.fn(async (url:string) => new Response(new Uint8Array(images.find(i=>url.includes(i.hash))!.bytes),{headers:{'content-type':'image/png'}}))
    vi.stubGlobal('fetch',fetcher)
    await deliverImageDocument({...options,file,markdown,mode:'cloud',directory:path.dirname(file),source:'已保存版本'})
    expect(options.confirm).toHaveBeenCalledWith(expect.stringContaining('复用公开链接 3 · 待上传 0'))
    expect(browse).toHaveBeenCalledOnce()
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(upload).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals(); await close() }
})

it('embeds a recovered private reference in mixed mode even when another object has a public twin',async () => {
  const { options, file, markdown, images, upload, close } = await fixture()
  try {
    const inaccessible = 'https://raw.githubusercontent.com/example/old/main/old.png'
    const result = await deliverImageDocument({...options,file,markdown:markdown+'\n\n![旧图]('+inaccessible+')',mode:'mixed',
      directory:path.dirname(file),source:'已保存版本',privateSource:u=>u===inaccessible,readFallback:async()=>images[0]})
    const shared = await fs.readFile(result!.target,'utf8')
    expect(shared).toContain('![旧图](data:image/png;base64,')
    expect(shared).not.toContain(inaccessible)
    expect(upload).not.toHaveBeenCalled()
  } finally { await close() }
})

it.each(['gallery','inline','remote-url','local-relative'] as const)('keeps %s as the active reference independently of physical copies',async referenceMode=>{
  const {file,images,options,upload,close}=await fixture()
  try {
    const md='![新图](data:image/png;base64,'+images[0].bytes.toString('base64')+' "图名")'
    const settings={...DEFAULT_IMAGE_SETTINGS,enabled:true,referenceMode,saveLocations:[...imageLocations],autoUpload:true,uploadService:'github' as const}
    const result=await prepareInsertedImages(md,file,parseMarkdownImageReferences(md,file),settings,options,true)
    await result.verify()
    expect(upload).toHaveBeenCalledOnce()
    expect(result.markdown).toContain(' "图名")')
    const ref=parseMarkdownImageReferences(result.markdown,file)[0]
    if (referenceMode==='inline') expect(result.markdown).toBe(md)
    else if (referenceMode==='remote-url') expect(ref.resolved.remoteUrl).toContain(images[0].hash)
    else expect(ref.resolved.fsPath).toBe(path.join(referenceMode==='gallery'?path.join(options.gallery,'images'):options.project,images[0].hash+'.png'))
  } finally {await close()}
})

it('falls back after a failed public insertion and refuses a changed copy or stale source',async()=>{
  const {file,images,options,upload,close}=await fixture()
  try {
    const md='![图](data:image/png;base64,'+images[0].bytes.toString('base64')+')'
    const settings={...DEFAULT_IMAGE_SETTINGS,enabled:true,referenceMode:'remote-url' as const,saveLocations:[...imageLocations],autoUpload:true,uploadService:'github' as const}
    upload.mockRejectedValueOnce(Error('PUBLIC_UPLOAD_UNVERIFIED'))
    const result=await prepareInsertedImages(md,file,parseMarkdownImageReferences(md,file),settings,options,true)
    expect(result.warning).toContain('已上传')
    const ref=parseMarkdownImageReferences(result.markdown,file)[0]
    expect(ref.resolved.fsPath).toContain(options.gallery)
    await fs.writeFile(ref.resolved.fsPath!,new Uint8Array(images[2].bytes))
    await expect(result.verify()).rejects.toThrow('内容已变化')
    await expect(prepareInsertedImages(md,file,parseMarkdownImageReferences(md,file),settings,{...options,current:()=>false},true)).rejects.toThrow('已变化')
    expect(upload).toHaveBeenCalledOnce()
  } finally {await close()}
})

it('never treats an inserted local path as permission to publish; manual timing retains the embedded file',async()=>{
  const {file,images,options,upload,close}=await fixture()
  try {
    const local='![图](first.png)',inline='![图](data:image/png;base64,'+images[2].bytes.toString('base64')+')'
    const settings={...DEFAULT_IMAGE_SETTINGS,enabled:true,referenceMode:'remote-url' as const,saveLocations:['cloud' as const],autoUpload:true,uploadService:'github' as const}
    const pathOnly=await prepareInsertedImages(local,file,parseMarkdownImageReferences(local,file),settings,options)
    expect(pathOnly.markdown).toEqual(local)
    const manual=await prepareInsertedImages(inline,file,parseMarkdownImageReferences(inline,file),{...settings,autoUpload:false},options,true)
    expect(manual.markdown).toEqual(inline)
    await expect(prepareInsertedImages(local,file,parseMarkdownImageReferences(local,file),settings,options,true)).rejects.toThrow('核对')
    expect(upload).not.toHaveBeenCalled()
    expect(options.session.browse).not.toHaveBeenCalled()
  } finally {await close()}
})

it('retains a verified public-only copy across reloads and merges a later local extraction without inventing a path',async()=>{
  const { ImageAssetService } = await import('./image-asset-service')
  const { resolveImageDataPaths } = await import('./image-data-paths')
  const { rows,options,file,images,close } = await fixture()
  try {
    const root=path.dirname(file), paths=resolveImageDataPaths(root,{settings:DEFAULT_IMAGE_SETTINGS,
      env:{localAppData:path.join(root,'local'),tempDir:path.join(root,'temp')}})
    const assets = new ImageAssetService(paths)
    options.cloud.profile.remoteProfileId='demo'
    const selected = [rows[1],rows[6]]
    const save = () => saveImageCopies(selected,{...options,assets,locations:['cloud']})
    expect((await save()).failed).toEqual([])
    expect((await save()).failed).toEqual([])
    const reload = new ImageAssetService(paths), records=await reload.list()
    expect(records).toHaveLength(1)
    expect(records[0].localPath).toBeNull()
    expect(records[0].sha256).toBe(images[1].hash)
    expect(records[0].locations).toMatchObject([{type:'github',remoteProfileId:'demo',remoteVersion:'a'.repeat(40)}])
    expect((await saveImageCopies(selected,{...options,assets:reload,locations:['gallery']})).failed).toEqual([])
    expect((await assets.list()).map(a=>a.locations.map(l=>l.type))).toEqual([['github','library']])
    const {readLocal}=await import('./image-inline')
    const restored=await assets.localRecovery(file,readLocal)(records[0].locations[0].locator)
    expect(restored?.hash).toBe(images[1].hash)
    expect(restored?.bytes).toEqual(images[1].bytes)
  } finally { await close() }
})
