import { describe,expect,it,vi } from 'vitest'
import { dirname,join } from 'path'
import { existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { createHash } from 'crypto'
import { client } from './session-fixture'
import { assetServices } from './assets'
import { opaque } from './document'
import { convertImageReferences } from '../image-management/image-inline'
import { parseMarkdownImageReferences } from '../image-management/image-asset-model'
const payload = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='

describe('numbered inline copy',()=>{
  it.each(['ok','preexisting','race','outside','hardlink','remote','denied','disabled','config','image','ime','reclaim','disk','expire','badName','tamper'])('never edits or replaces the original: %s',async event=>{
    const base = realpathSync(tmpdir()), dir = mkdtempSync(join(base,'ink-share-')), root = join(dir,'paper')
    const file = join(root,'draft.md'), image = join(root,'sample.gif'), dest = join(root,'分享.md')
    const src = event === 'remote' ? 'https://example.org/picture.gif' : event === 'outside' ? '../outside.gif' : 'sample.gif'
    const text = '# 稿件\n\n![甲][p] ![乙][p]\n\n[p]: '+src+' "title"\n'
    let revision = '1', enabled = true, onDecode = ()=>{}
    const owner = {}, render = (md:string)=>md.replace('# 稿件','# 1 稿件')
    vi.stubGlobal('Image',class { naturalWidth=1; naturalHeight=1; async decode(){ onDecode() } removeAttribute(){} })
    try {
      mkdirSync(root); writeFileSync(file,text); writeFileSync(join(dir,'outside.gif'),payload,'base64')
      if (event === 'hardlink') linkSync(join(dir,'outside.gif'),image)
      else writeFileSync(image,payload,'base64')
      if (event === 'preexisting') writeFileSync(dest,'keep')
      const services = assetServices({ installed:()=>false,library:()=>undefined,convert:()=>enabled ? convertImageReferences : undefined,
        copies:{ numbering:kind=>kind === 'object-md' ? { owner,render } : undefined,exportRevision:()=>revision } })
      const c = client('operate',{ services },false,false,event === 'denied' ? ['export'] : ['imageShare'],file)
      c.live.markdown = text; c.ref.version = c.call('get_active_document').data.version
      const run = async (tool:string,params:object)=>{
        const first = c.call(tool,{ ...c.ref,clientId:opaque(),...params })
        if (first.error) return first.error
        const status = ()=>c.call('get_task_status',{ taskId:first.data.taskId }).data
        await vi.waitFor(()=>expect(['RUNNING','CANCELLING']).not.toContain(status().status),{ interval:5 })
        return status()
      }
      const plan = await run('plan_inline_share',{ name:event === 'badName' ? '../outside.md' : '分享.md' })
      if (['preexisting','outside','hardlink','remote','denied','badName'].includes(event)) {
        expect(plan.code ?? plan.reason).toMatch(/PERMISSION_DENIED|TARGET_UNSAFE|TASK_FAILED/)
        if (event === 'preexisting') expect(readFileSync(dest,'utf8')).toBe('keep')
        else expect(existsSync(dest)).toBe(false)
        expect(existsSync(join(dir,'outside.md'))).toBe(false); return
      }
      expect(plan.status).toBe('SUCCEEDED'); expect(existsSync(dest)).toBe(false)
      const { planId,sha256 } = plan.outputs[0], execute = 'create_inline_share'
      expect(plan.outputs[0]).toMatchObject({ result:'INLINE_SHARE_PLANNED',details:{ count:2 } })
      expect((await run(execute,{ planId,candidateHash:sha256,ownerEpoch:opaque() })).code).toBe('EDIT_OWNERSHIP_REQUIRED')
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const args = { planId,candidateHash:event === 'tamper' ? '0'.repeat(64) : sha256,ownerEpoch:c.call('get_edit_state').data.ownerEpoch }
      if (event === 'image') writeFileSync(image,'external')
      if (event === 'disk') c.conflict()
      if (event === 'disabled') enabled = false
      if (event === 'config') revision = '2'
      if (event === 'expire') c.expire()
      if (event === 'ime') c.port.inputClear = async()=>false
      onDecode = ()=>{
        if (event === 'race') writeFileSync(dest,'keep')
        if (event === 'reclaim') c.sessions.reclaim()
      }
      const result = await run(execute,args)
      expect(readFileSync(file,'utf8')).toBe(text); expect(c.write).not.toHaveBeenCalled()
      if (event === 'ok') {
        expect(result.outputs[0]).toMatchObject({ result:'FILE_VERIFIED',sha256,relative:'分享.md' })
        const body = readFileSync(dest,'utf8'), refs = parseMarkdownImageReferences(body,dest)
        expect(body.startsWith('# 1 稿件')).toBe(true)
        expect(createHash('sha256').update(body).digest('hex')).toBe(sha256)
        expect(refs).toHaveLength(2)
        expect(refs.every(r=>r.resolved.decoded === 'data:image/gif;base64,'+payload)).toBe(true)
        expect((await run(execute,args)).code).toBe('STALE_PLAN')
      } else {
        expect(result.code ?? result.reason).toBeTruthy()
        if (event === 'ime') expect(result.reason).toBe('IME_ACTIVE')
        if (event === 'race') expect(readFileSync(dest,'utf8')).toBe('keep')
        else expect(existsSync(dest)).toBe(false)
      }
    } finally {
      vi.unstubAllGlobals()
      if (dirname(dir) === base && realpathSync(dir) === dir) rmSync(dir,{ recursive:true })
    }
  })
})
