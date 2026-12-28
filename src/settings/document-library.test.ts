// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { Libraries, filterDocuments } from '../resources/libraries'
import type { Connect, LibraryInput } from '../resources/libraries'
import { attachDocuments } from './document-actions'
import { LibraryCenter } from './document-library'

const roots:string[] = []
const signal = new AbortController().signal
const spec:LibraryInput = { name:'论文',owner:'example',repository:'one',branch:'main',root:'docs',auth:'anonymous' }
const version = 'f'.repeat(40)
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'ink-center-'))
  roots.push(root)
  const stat = vi.fn(async (file:string) => ({ path:file,version,size:0 }))
  const connect = vi.fn(async (input:LibraryInput) => ({
    head:'a'.repeat(40), scope:input.repository, branch:input.branch, capabilities:{ writable:false },
    stat,read:async () => Buffer.alloc(0),history:async () => [{ date:'2026-01-05T12:00:00Z' }],
    list:async (folder:string) => ({
      files:['空 白.md','<img>.txt','正文.MD','image.png'].map(name => ({ path:[folder,name].filter(Boolean).join('/'),version,size:0 })),
      folders:folder ? [] : ['多级'],
    }),
  }))
  return { service:new Libraries(root,connect as unknown as Connect,()=>true,()=>{}),connect,stat }
}
afterEach(() => {
  document.body.replaceChildren()
  for (const root of roots.splice(0)) fs.rmSync(root,{ recursive:true,force:true })
})
it('separates roots and repositories, invalidates old operations and never deletes remote files on detach',async () => {
  const { service,connect } = setup()
  const a = await service.configure(spec,signal)
  const b = await service.configure({ ...spec,root:'另一个目录' },signal)
  const c = await service.configure({ ...spec,repository:'two' },signal)
  expect(service.list()).toHaveLength(3)
  const ids = await Promise.all([a,b,c].map(async lib => (await service.browse(lib,'',signal)).rows[0].id))
  expect(new Set(ids).size).toBe(3)
  await service.configure({ ...spec,name:'新名称' },signal,a.id)
  await expect(service.remote(a,signal)).rejects.toThrow('STALE_PLAN')
  connect.mockClear()
  await service.detach(c)
  expect(connect).not.toHaveBeenCalled()
  expect(service.list()).toHaveLength(2)
})
it('lists only Markdown, reads offline without connecting and filters path and state',async () => {
  const { service,connect } = setup()
  const lib = await service.configure(spec,signal)
  const page = await service.browse(lib,'多级',signal)
  expect(page.rows.map(row => row.path)).toEqual(['多级/空 白.md','多级/正文.MD'])
  connect.mockClear()
  const offline = await service.browse(lib,'多级',signal,true)
  expect(connect).not.toHaveBeenCalled()
  expect(filterDocuments(offline.rows,'多级/空','offline','name')).toHaveLength(1)
  await expect(service.browse(lib,'../other',signal)).rejects.toThrow('INVALID_PATH')
})
it('opens on demand, supports selection across folders and closes with a cancelled task',async () => {
  const { service,connect } = setup(), close = vi.fn()
  await service.configure(spec,signal)
  connect.mockClear()
  const center = new LibraryCenter(service,close)
  expect(connect).not.toHaveBeenCalled()
  await center.load('',signal)
  const pick = () => center.root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()
  pick()
  await center.load('多级',signal)
  pick()
  expect(center.selection.size).toBe(2)
  expect(center.root.querySelector('img')).toBeNull()
  const stopped = vi.fn()
  center.run(async s => { s.addEventListener('abort',stopped) })
  center.close()
  expect(stopped).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  expect(center.root.isConnected).toBe(false)
})

it('reports cancellation even when the CLI rejects a stopped read as unverified',async () => {
  const { service } = setup()
  const center = new LibraryCenter(service,()=>{})
  center.run(signal => new Promise((_,reject) => signal.addEventListener('abort',()=>reject(Error('ACCESS_UNVERIFIED')))))
  Array.from(center.root.querySelectorAll('button')).find(node => node.textContent === '取消任务')!.click()
  await vi.waitFor(()=>expect(center.notice.textContent).toContain('已取消'))
  center.close()
})

async function inspection() {
  const { service,stat } = setup()
  await service.configure(spec,signal)
  const center = new LibraryCenter(service,()=>{})
  attachDocuments(center,{
    current:vi.fn(),gallery:vi.fn(),publish:vi.fn(),folder:vi.fn(),reveal:vi.fn(),external:vi.fn(),
    check:vi.fn(),open:vi.fn(),active:vi.fn(),
  })
  await center.load('',signal)
  for (const box of center.root.querySelectorAll<HTMLInputElement>('input[type=checkbox]')) box.click()
  const click = (title:string) => Array.from(center.root.querySelectorAll('button')).find(el => el.textContent === title)!.click()
  const settled = () => vi.waitFor(()=>expect(center.root.hasAttribute('aria-busy')).toBe(false))
  return { center,stat,click,settled }
}
it('keeps successful resource details when a different document fails and retries only the unfinished item',async () => {
  const { center,stat,click,settled } = await inspection()
  stat.mockRejectedValueOnce(Error('GITHUB_LIMIT'))
  click('检查资源')
  expect(center.notice.textContent).toContain('共 2')
  await settled()
  expect(center.notice.textContent).toContain('成功 1 · 失败 1 · 跳过 0')
  expect(center.detail.textContent).toContain('请求受限')
  const previous = center.detail.querySelector('strong')!.textContent
  const first = stat.mock.calls[0][0]
  stat.mockClear()
  click('重试未完成项')
  click('确认执行')
  await settled()
  expect(center.notice.textContent).toContain('共 1 · 成功 1')
  expect(new Set(stat.mock.calls.map(call => call[0]))).toEqual(new Set([first]))
  expect(center.detail.querySelectorAll('strong')).toHaveLength(2)
  expect(center.detail.textContent).toContain(previous)
  expect(center.detail.textContent).not.toContain('重试未完成项')
  expect(center.selection.size).toBe(2)
  center.close()
})
it('accounts for skipped checks on cancellation and keeps the retry available',async () => {
  const { center,stat,click,settled } = await inspection()
  stat.mockImplementationOnce(async () => { click('取消任务'); throw Error('CANCELLED') })
  click('检查资源')
  await settled()
  expect(stat).toHaveBeenCalledOnce()
  expect(center.notice.textContent).toContain('成功 0 · 失败 1 · 跳过 1')
  expect(center.detail.textContent).toContain('已取消')
  expect(center.detail.textContent).toContain('重试未完成项')
  center.close()
})
