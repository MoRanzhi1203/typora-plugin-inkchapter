// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { Libraries, filterDocuments } from '../resources/libraries'
import type { Connect, LibraryInput } from '../resources/libraries'
import { LibraryCenter } from './document-library'

const roots:string[] = []
const signal = new AbortController().signal
const spec:LibraryInput = { name:'论文',owner:'example',repository:'one',branch:'main',root:'docs',auth:'anonymous' }
const version = 'f'.repeat(40)
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'ink-center-'))
  roots.push(root)
  const connect = vi.fn(async (input:LibraryInput) => ({
    head:'a'.repeat(40), scope:input.repository, branch:input.branch, capabilities:{ writable:false },
    list:async (folder:string) => ({
      files:['空 白.md','<img>.txt','正文.MD','image.png'].map(name => ({ path:[folder,name].filter(Boolean).join('/'),version,size:0 })),
      folders:folder ? [] : ['多级'],
    }),
  }))
  return { service:new Libraries(root,connect as unknown as Connect,()=>true,()=>{}),connect }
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
