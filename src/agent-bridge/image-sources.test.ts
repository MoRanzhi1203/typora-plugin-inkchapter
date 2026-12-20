import { describe,expect,it,vi } from 'vitest'
import { dirname,join } from 'path'
import { linkSync,mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { client } from './session-fixture'
import { assetServices } from './assets'
import { opaque } from './document'
import type { Permission } from './protocol'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
function setup(root:string,permissions:Permission[]=['sourceImages','copyImages'],surface?:Element) {
  const services = assetServices({ installed:()=>false,convert:()=>undefined,library:()=>undefined })
  const c = client('read',{ services },false,false,permissions,join(root,'draft.md'),undefined,undefined,{ sourceRoot:join(root,'photos') },undefined,surface)
  const run = async (tool:string,args:Record<string,unknown>={}) => {
    const first = c.call(tool,{ ...c.ref,clientId:opaque(),...args })
    if (first.error) return first.error
    const status = () => c.call('get_task_status',{ taskId:first.data.taskId })
    await vi.waitFor(()=>expect(status().data?.status).not.toBe('RUNNING'),{ interval:5 })
    const value = status()
    expect(JSON.stringify(value)).not.toContain('ink-input-')
    return value.error ?? value.data
  }
  return { c,run }
}

describe('private local image handles',()=>{
  it.each(['read','relist','other','file','directory','expired','paged','denied','invalid','changedDraft'])('checks every selection and page: %s',async event=>{
    const base = realpathSync(tmpdir()), root = mkdtempSync(join(base,'ink-input-')), folder = join(root,'photos'), file = join(folder,'样图.png')
    try {
      mkdirSync(folder); mkdirSync(join(folder,'sub'))
      const bytes = event === 'paged' ? Buffer.concat([new Uint8Array(png.subarray(0,-12)),new Uint8Array(38000),new Uint8Array(png.subarray(-12))]) : png
      writeFileSync(file,event === 'invalid' ? 'text' : new Uint8Array(bytes))
      writeFileSync(join(folder,'sub','nested.png'),new Uint8Array(png))
      writeFileSync(join(folder,'private.txt'),'private')
      writeFileSync(join(root,'secret.png'),new Uint8Array(png)); linkSync(join(root,'secret.png'),join(folder,'linked.png'))
      const { c,run } = setup(root,event === 'denied' ? ['resources'] : ['sourceImages'])
      const list = await run('list_image_sources')
      if (event === 'denied') { expect(list.code).toBe('PERMISSION_DENIED'); return }
      expect(list.items.map((r:{name:string})=>r.name)).toEqual(['样图.png'])
      const args = { resourceId:list.items[0].resourceId }
      expect((await run('copy_image',{ ...args,method:'original' })).code).toBe('PERMISSION_DENIED')
      if (event === 'other') { expect((await setup(root).run('read_image_source',args)).reason).toBe('STALE_PLAN'); return }
      if (event === 'relist') await run('list_image_sources')
      if (event === 'file') writeFileSync(file,'other')
      if (event === 'directory') { renameSync(folder,join(root,'old')); mkdirSync(folder); writeFileSync(file,new Uint8Array(png)) }
      if (event === 'expired') { c.expire(); c.expire() }
      const result = await run('read_image_source',args)
      if (['file','directory','expired','relist','invalid'].includes(event)) {
        expect(result.base64).toBeUndefined()
        expect(result.reason ?? result.code).toMatch(/RESOURCE_CHANGED|STALE_PLAN|TASK_FAILED/); return
      }
      expect(result.outputs[0]).toMatchObject({ result:'IMAGE_BYTES_VERIFIED',bytes:bytes.length,details:{ format:'png' } })
      if (event === 'changedDraft') {
        c.live.revision++
        expect(c.call('get_task_status',{ taskId:result.taskId }).error.code).toBe('STALE_SOURCE'); return
      }
      let chunk = result,encoded = ''
      for (;;) {
        encoded += chunk.base64
        if (chunk.nextOffset == null) break
        chunk = c.call('get_task_status',{ taskId:result.taskId,offset:chunk.nextOffset }).data
      }
      expect(encoded).toBe(bytes.toString('base64'))
      expect(c.call('get_task_status',{ taskId:result.taskId,offset:bytes.length }).error.code).toBe('INVALID_REQUEST')
    } finally { if (dirname(root) === base && realpathSync(root) === root) rmSync(root,{ recursive:true }) }
  })
  it.each(['success','mismatch','swapped','blocked','detached'])('only rasterizes the matching live element: %s',async event=>{
    const url = 'https://example.org/rendered.png', draw = vi.fn()
    const img = { isConnected:event !== 'detached',complete:true,naturalWidth:1,naturalHeight:1,
      currentSrc:event === 'mismatch' ? 'https://example.org/other.png' : url,closest:()=>null,getAttribute:()=>url }
    vi.stubGlobal('document',{ querySelectorAll:()=>[img],createElement:()=>({ getContext:()=>({ drawImage:draw }),toDataURL:()=>{
      if (event === 'blocked') throw Error('blocked canvas')
      if (event === 'swapped') img.currentSrc = 'https://example.org/other.png'
      return 'data:image/png;base64,'+png.toString('base64')
    } }) })
    try {
      const surface = { contains:(el:unknown)=>el===img,isConnected:true } as unknown as Element
      const { c,run } = setup(realpathSync(tmpdir()),['copyImages'],surface)
      c.live.markdown = '![web]('+url+')'; c.live.revision++
      c.ref.version = c.call('get_active_document').data.version
      const resourceId = c.call('inspect_resources',c.ref).data.items[0].resourceId
      const result = await run('copy_image',{ method:'rendered',resourceId })
      if (event === 'success') expect(result.base64).toBe(png.toString('base64'))
      else {
        expect(result.base64).toBeUndefined()
        expect(result.reason).toBe(event === 'blocked' ? 'ACCESS_UNVERIFIED' : event === 'swapped' ? 'RESOURCE_CHANGED' : event === 'detached' ? 'CAPABILITY_UNAVAILABLE' : 'TARGET_UNSAFE')
      }
      if (event === 'mismatch' || event === 'detached') expect(draw).not.toHaveBeenCalled()
    } finally { vi.unstubAllGlobals() }
  })
  it.each(['local','inline','changed','remote','decode'])('copies verified Markdown without touching the clipboard: %s',async event=>{
    const base = realpathSync(tmpdir()), root = mkdtempSync(join(base,'ink-input-')), file = join(root,'photo.png')
    try {
      writeFileSync(file,new Uint8Array(png))
      const uri = 'data:image/png;base64,'+png.toString('base64')
      const { c,run } = setup(root,['copyImages'])
      c.live.markdown = '![原图]('+(event === 'remote' ? 'https://example.org/a.png' : event === 'inline' ? uri : 'photo.png')+')'
      c.live.revision++; c.ref.version = c.call('get_active_document').data.version
      vi.stubGlobal('Image',class { naturalWidth=1; naturalHeight=1; async decode(){
        if (event === 'changed') writeFileSync(file,'replaced')
        if (event === 'decode') throw Error('invalid')
      } })
      const resourceId = c.call('inspect_resources',c.ref).data.items[0].resourceId
      const result = await run('copy_image',{ method:'inline-markdown',resourceId })
      if (event === 'local' || event === 'inline') {
        expect(result.outputs[0]).toMatchObject({ result:'INLINE_MARKDOWN_VERIFIED',details:{ format:'text/markdown;charset=utf-8' } })
        expect(Buffer.from(result.base64,'base64').toString()).toBe('![原图]('+uri+')')
      } else {
        expect(result.status).toBe('FAILED'); expect(result.base64).toBeUndefined()
      }
      expect(c.write).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
      if (dirname(root) === base && realpathSync(root) === root) rmSync(root,{ recursive:true })
    }
  })
  it('copies only the authorized document image and strips signed query information',async()=>{
    const base = realpathSync(tmpdir()), root = mkdtempSync(join(base,'ink-input-'))
    try {
      writeFileSync(join(root,'sample.png'),new Uint8Array(png))
      const { c,run } = setup(root,['copyImages'])
      c.live.markdown = '![local](sample.png)\n\n![picture](data:image/png;base64,'+png.toString('base64')+')\n\n![ref](https://example.org/a.png?sig=hidden)'
      c.live.revision++; c.ref.version = c.call('get_active_document').data.version
      const ids = c.call('inspect_resources',c.ref).data.items.map((item:{resourceId:string})=>item.resourceId)
      const copy = (i:number,method='original') => run('copy_image',{ resourceId:ids[i],method })
      const first = await copy(0)
      expect(first.base64).toBe(png.toString('base64'))
      expect((await copy(1)).base64).toBe(first.base64)
      expect(c.call('get_task_status',{ taskId:first.taskId }).error.code).toBe('STALE_PLAN')
      const info = await copy(2,'info')
      expect(info.outputs[0].details).toMatchObject({ alt:'ref',origin:'https://example.org' })
      expect(JSON.stringify(info)).not.toContain('hidden')
      expect((await copy(2)).reason).toBe('TARGET_UNSAFE')
      expect((await run('list_image_sources')).code).toBe('PERMISSION_DENIED')
      expect(c.write).not.toHaveBeenCalled()
    } finally { if (dirname(root) === base && realpathSync(root) === root) rmSync(root,{ recursive:true }) }
  })
})
