import { mkdtempSync, realpathSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { afterEach, expect, it, vi } from 'vitest'
import { editor } from 'typora'
import { exportPlan } from './export'
import { DocumentGrant,opaque,Refusal } from './document'
import type { SourcePort } from './document'
import { assetServices } from './assets'
import { ResourceTasks } from './tasks'
import { numberedPlan } from './numbered-export'
import type { TaskContext } from './tasks'
import { takePngDestination, withPngDestination } from '../infrastructure/export-destination'

const dirs: string[] = []
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllGlobals(); Reflect.deleteProperty(editor, 'export'); Reflect.deleteProperty(editor, 'localSettingBridge')
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
it.each(['ready','reclaimed','disk','ime'])('binds a fresh direct export to the document directory before execution: %s',async event=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'ink-direct-'));dirs.push(dir)
  const key=join(dir,'sample.md'),markdown='# Review',epoch=opaque()
  writeFileSync(key,markdown)
  const lease={key,markdown,renderer:opaque(),editor:{},generation:1,revision:1}
  const html='<html><body>Review</body></html>',render=vi.fn(async()=>html)
  Object.assign(editor,{export:{exportToHTML:render},localSettingBridge:{loadExportOption:()=>({})}})
  const services=assetServices({installed:f=>f==='html',convert:()=>undefined,library:()=>undefined})
  let baseline='original'
  const port:SourcePort={read:()=>({...lease}),checked:()=>null,checking:()=>false,services,
    writer:{identity:()=>['doc','file'],baseline:()=>baseline,commit(){throw Error('unexpected edit')}}}
  const grant=new DocumentGrant(port,lease,opaque(),true,true,['export'],false,true,true)
  const tasks=new ResourceTasks(port,grant,Date.now,vi.fn(),()=>true,vi.fn(),{
    check(owner,_,scope){expect(owner).toBe(epoch);expect(scope).toBe('export.create')},
    clear:async()=>event!=='ime',commit(){throw Error('unexpected edit')}})
  const doc=grant.call('inkchapter_get_active_document',{}) as {id:string;version:string}
  const args={docId:doc.id,version:doc.version,format:'html' as const,clientId:opaque(),ownerEpoch:epoch,conflict:'reject' as const}
  const start=()=>tasks.call('inkchapter_export_document',args) as {taskId:string}
  const {taskId}=start()
  expect(tasks.review()).toBeUndefined()
  if(event==='reclaimed')tasks.reclaim()
  if(event==='disk')baseline='changed'
  await vi.waitFor(()=>expect(tasks.busy).toBe(false))
  const receipt=tasks.call('inkchapter_get_task_status',{taskId}) as {status:string;outputs:{relative:string}[]}
  expect(start().taskId).toBe(taskId)
  expect(readFileSync(key,'utf8')).toBe(markdown)
  if(event!=='ready') {
    expect(receipt.status).not.toBe('SUCCEEDED');expect(render).not.toHaveBeenCalled()
    expect(readdirSync(dir)).toEqual(['sample.md']);return
  }
  expect(receipt.status).toBe('SUCCEEDED');expect(render).toHaveBeenCalledTimes(1)
  expect(receipt.outputs[0].relative).toMatch(/^InkChapter-[a-f0-9]{12}\/document\.html$/)
  expect(readFileSync(join(dir,receipt.outputs[0].relative),'utf8')).toBe(html)
})
async function setup(format: 'html' | 'pdf' | 'png') {
  const dir = mkdtempSync(join(tmpdir(), 'agent-export-')); dirs.push(dir)
  const original = join(dir, 'sample.md'); writeFileSync(original, 'original')
  const ctx = { check: vi.fn(), effect: vi.fn(), verified: vi.fn() } as unknown as TaskContext
  const plan = exportPlan(format, original, () => true)
  await plan.configure!('directory', 1, ctx)
  const preview = plan.preview().lines
  const host = { onExportSuccess: vi.fn(), exportToHTML: vi.fn() }
  Object.assign(editor, { export: host, localSettingBridge: { loadExportOption: () => ({}) } })
  return { plan, ctx, host, dir, original, preview, target: preview[1] }
}
it.each(['settings','module','changed','taken','input','corrupt','ok'])('rechecks a reviewed Markdown copy: %s', async event => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()),'ink-number-')); dirs.push(dir)
  const key = join(dir,'paper.md'), markdown = '## 原稿', copy = '## 1. 原稿'
  writeFileSync(key,markdown)
  let revision = '1', available = true, rendered = copy
  const owner = {}, ports = { exportRevision: () => revision, numbering: () => available ? { owner, render: () => rendered } : undefined }
  const lease = { key,markdown } as TaskContext['lease']
  const plan = numberedPlan('heading-md',lease,ports)
  const ctx = { lease, check: vi.fn(), verified: vi.fn(), effect: vi.fn(() => {
    if (event === 'corrupt') writeFileSync(plan.preview().lines[1],'unexpected data beyond the size of the intended copy')
  }), beforeEffect: async () => {
    if (event === 'input') throw new Refusal('IME_ACTIVE')
    if (event === 'settings') revision = '2'
    if (event === 'changed') rendered = '## 2. 原稿'
    if (event === 'module') available = false
  } } as unknown as TaskContext
  expect(plan.preview().canRun).toBe(false)
  await plan.configure!('directory',1,ctx)
  const file = plan.preview().lines[1]
  if (event === 'taken') writeFileSync(file,'existing')
  if (event === 'ok') {
    await plan.run(ctx)
    expect(readFileSync(file,'utf8')).toBe(copy)
    expect(ctx.verified).toHaveBeenCalledOnce()
  } else {
    await expect(plan.run(ctx)).rejects.toThrow(({ settings:'STALE_PLAN', module:'CAPABILITY_UNAVAILABLE',changed:'STALE_PLAN',
      taken:'TARGET_UNSAFE', input:'IME_ACTIVE', corrupt:'OUTCOME_UNKNOWN' } as Record<string,string>)[event])
    expect(ctx.verified).not.toHaveBeenCalled()
    if (event === 'taken') expect(readFileSync(file,'utf8')).toBe('existing')
    else if (event !== 'corrupt') expect(readdirSync(dir)).toEqual(['paper.md'])
  }
  expect(readFileSync(key,'utf8')).toBe(markdown)
})
it('never replaces a file introduced during rendering', async () => {
  const { plan, ctx, target, original, host } = await setup('html')
  host.exportToHTML.mockImplementation(() => { writeFileSync(target, 'other'); return '<html></html>' })
  await expect(plan.run(ctx)).rejects.toThrow('TARGET_UNSAFE')
  expect(readFileSync(target, 'utf8')).toBe('other')
  expect(readFileSync(original, 'utf8')).toBe('original')
  expect(ctx.verified).not.toHaveBeenCalled()
})
it.each(['ok','occupied','cancel','wrong-format'])('scopes a delegated Save As to one new output: %s', async fault => {
  const { plan, ctx, host, target } = await setup('pdf')
  const other = vi.fn(async (..._args:unknown[]) => ({ filePath:'manual' }))
  const bridge = { invoke:other as (...args:unknown[]) => Promise<{ filePath?:string }> }
  let chosen:string|undefined, request:Promise<unknown>|undefined, checks = 0
  ctx.beforeEffect = async () => {
    if (++checks === 2 && fault === 'cancel') throw new Refusal('IME_ACTIVE')
  }
  const start = async (options:{path:string;overwrite:boolean}) => {
    expect(options.overwrite).toBe(false)
    const dialog = 'dialog.showSaveDialog', args = { defaultPath:options.path,filters:[{extensions:[fault === 'wrong-format' ? 'docx' : 'pdf']}] }
    expect(await bridge.invoke(dialog,{ ...args,defaultPath:target })).toEqual({filePath:'manual'})
    expect(await bridge.invoke('dialog.showMessageBox',args)).toEqual({filePath:'manual'})
    if (fault === 'occupied') writeFileSync(target,'manual')
    chosen = (await bridge.invoke(dialog,args)).filePath
    if (chosen) {
      writeFileSync(chosen,'%PDF-1.5\n%%EOF',{flag:'wx'})
      host.onExportSuccess('pdf',chosen)
    }
  }
  vi.stubGlobal('window',{ JSBridge:bridge,ClientCommand:{export:(options:Parameters<typeof start>[0]) => { request = start(options) }} })
  const result = plan.run(ctx)
  if (fault === 'ok') {
    await result
    expect(readFileSync(target,'utf8')).toBe('%PDF-1.5\n%%EOF')
    expect(ctx.verified).toHaveBeenCalledOnce()
  } else {
    await expect(result).rejects.toThrow(fault === 'cancel' ? 'IME_ACTIVE' : 'TARGET_UNSAFE')
    expect(chosen).toBeUndefined()
    expect(ctx.verified).not.toHaveBeenCalled()
    if (fault === 'occupied') expect(readFileSync(target,'utf8')).toBe('manual')
  }
  await request
  expect(bridge.invoke).toBe(other)
  expect(other).toHaveBeenCalledTimes(2)
})
it('never counts a missing native callback as a successful PDF export', async () => {
  const { plan, ctx, preview, host, dir } = await setup('pdf')
  const native = vi.fn(), before = host.onExportSuccess
  vi.stubGlobal('window', { ClientCommand: { export: native } }); vi.useFakeTimers()
  const result = expect(plan.run(ctx)).rejects.toThrow('OUTCOME_UNKNOWN')
  await vi.advanceTimersByTimeAsync(91000); await result
  expect(native.mock.calls[0][0].path).toBe(preview[3])
  expect(host.onExportSuccess).toBe(before)
  expect(ctx.verified).not.toHaveBeenCalled()
  expect(readdirSync(dir)).toHaveLength(2)
})
it.each([0,1,2])('requires the complete matching PNG series before reporting success (%i)', async parts => {
  const { plan, ctx, host } = await setup('png')
  Object.assign(editor,{ localSettingBridge: { loadExportOption: () => ({ inkchapterSnapshot: true }) } })
  Object.assign(host,{ exportToImage: async (options: object) => {
    const target = takePngDestination(options)!
    const first = target().replace('.png','-001.png')
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9sAAAAASUVORK5CYII=','base64')
    writeFileSync(first,new Uint8Array(bytes))
    if (parts === 2) writeFileSync(first.replace('-001.png','-002.png'),new Uint8Array(bytes))
    if (parts) target.complete!(2)
  } })
  if (parts < 2) await expect(plan.run(ctx)).rejects.toThrow('OUTCOME_UNKNOWN')
  else await plan.run(ctx)
  expect(ctx.verified).toHaveBeenCalledTimes(parts === 2 ? 2 : 0)
})
it('does not redirect an unrelated or subsequent PNG export', () => {
  const options = {}, target = () => 'reviewed'
  const release = withPngDestination(options, target)
  expect(takePngDestination({})).toBeUndefined()
  expect(takePngDestination(options)).toBe(target)
  expect(takePngDestination(options)).toBeUndefined()
  release()
})
