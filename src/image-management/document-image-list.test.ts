// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { buildImageReferencePanel } from './document-image-list'
import { parseMarkdownImageReferences } from './image-asset-model'

function fixture(locked = false) {
  const lease = {key: 'D:/文档/样本.md', editor:{},renderer:'test',revision:1,generation:1,
    markdown:'![第一](same.png)\n\n![第二](same.png)\n\n![远程](https://example.invalid/x.png)'}
  const current = vi.fn(() => true)
  const convert = vi.fn(async () => {})
  const copyImage = vi.fn(async (_img: HTMLImageElement) => '已复制图片')
  const cancel = vi.fn()
  const offline = vi.fn(async () => {})
  const receive = vi.fn(async () => {})
  const root = buildImageReferencePanel({lease, locked, current, copyImage, convert, receive, offline, pin:vi.fn(), share:vi.fn(),
    package:vi.fn(), projectMigration:vi.fn(async () => undefined), cancel})
  document.body.replaceChildren(root)
  const click = (label: string) => Array.from(root.querySelectorAll('button')).find(b => b.textContent === label)!.click()
  return {root, click, current, copyImage, convert, lease, receive, offline, cancel}
}

it('copies the selected occurrence even when locked and reports clipboard failure', async () => {
  const {root, click, copyImage} = fixture(true)
  const write = document.createElement('div')
  write.id = 'write'
  write.innerHTML = ['same.png','same.png','https://example.invalid/x.png']
    .map(src => '<span class="md-image" data-src="' + src + '"><img></span>').join('')
  document.body.prepend(write)
  const second = write.querySelectorAll('img')[1]
  Object.defineProperties(second, {naturalWidth:{value:100}, naturalHeight:{value:54}})
  root.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1].click()
  copyImage.mockRejectedValueOnce(new Error('private clipboard error'))
  click('复制图片')
  expect(copyImage).toHaveBeenCalledWith(second)
  await Promise.resolve()
  expect(root.querySelector('output')?.textContent).toBe('复制图片失败，请重试')
  second.parentElement!.setAttribute('data-src','other.png')
  click('复制图片')
  expect(root.querySelector('output')?.textContent).toContain('无法核对')
  expect(copyImage).toHaveBeenCalledOnce()
})

it('rejects ambiguous, filtered out and stale image copy requests', () => {
  const {root, click, copyImage, current} = fixture()
  const message = () => root.querySelector('output')!.textContent
  click('全选当前')
  click('复制图片')
  expect(message()).toContain('一张')
  click('全选当前')
  root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()
  const search = root.querySelector('input')!
  search.value = '第二'
  search.dispatchEvent(new Event('input'))
  click('复制图片')
  expect(message()).toContain('一张')
  current.mockReturnValue(false)
  click('复制图片')
  expect(message()).toContain('文档已变化')
  expect(copyImage).not.toHaveBeenCalled()
})

it('passes the selected occurrence and its original lease, never a URL-wide replacement', () => {
  const {root, click, convert, lease} = fixture()
  root.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1].click()
  click('文档内嵌')
  const ref = parseMarkdownImageReferences(lease.markdown,lease.key)[1]
  expect(convert).toHaveBeenCalledWith('embed', expect.objectContaining({lease, targets:[ref.referenceId]}))
})

it('refuses stale, locked and mixed selections and never silently skips remote images', () => {
  const {root,click,current,convert} = fixture()
  click('全选当前')
  click('文档内嵌')
  expect(root.querySelector('output')?.textContent).toContain('远程')
  expect(convert).not.toHaveBeenCalled()
  current.mockReturnValue(false)
  click('本地项目')
  expect(root.querySelector('output')?.textContent).toContain('文档已变化')
  expect(convert).not.toHaveBeenCalled()
  const locked = fixture(true)
  locked.root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()
  locked.click('文档内嵌')
  expect(locked.convert).not.toHaveBeenCalled()
})

it('receives only from a live panel and does not start a second receipt while choosing', async () => {
  const { click, current, receive, convert } = fixture()
  click('接收资源包')
  click('接收资源包')
  expect(receive).toHaveBeenCalledTimes(1)
  await Promise.resolve()
  current.mockReturnValue(false)
  click('接收资源包')
  expect(receive).toHaveBeenCalledTimes(1)
  expect(convert).not.toHaveBeenCalled()
})

it('prevents conflicting image jobs during an offline copy and restores the original lock state', async () => {
  const { root, click, current, receive, offline, convert } = fixture(true)
  click('离线工作副本')
  click('接收资源包')
  click('离线工作副本')
  expect(offline).toHaveBeenCalledTimes(1)
  expect(receive).not.toHaveBeenCalled()
  expect(Array.from(root.querySelectorAll('button')).find(b => b.textContent === '取消转换')?.hidden).toBe(false)
  await Promise.resolve()
  click('文档内嵌')
  expect(convert).not.toHaveBeenCalled()
  click('接收资源包')
  expect(receive).toHaveBeenCalledTimes(1)
  await Promise.resolve()
  current.mockReturnValue(false)
  click('离线工作副本')
  expect(offline).toHaveBeenCalledTimes(1)
})

it.each(['集中图库', '文档内嵌'])('keeps cancellation attached to a running %s job on repeated clicks', async label => {
  const {root, click, convert, receive, cancel} = fixture()
  let release!: () => void
  const done = new Promise<void>(resolve => { release = resolve })
  convert.mockReturnValueOnce(done)
  root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()
  click(label)
  click(label)
  click('接收资源包')
  await Promise.resolve()
  const stop = Array.from(root.querySelectorAll('button')).find(b => b.textContent === '取消转换')!
  expect(stop.hidden).toBe(false)
  expect(convert).toHaveBeenCalledTimes(1)
  expect(receive).not.toHaveBeenCalled()
  stop.click()
  expect(cancel).toHaveBeenCalledOnce()
  release()
  await done
  await Promise.resolve()
  expect(stop.hidden).toBe(true)
  click('接收资源包')
  expect(receive).toHaveBeenCalledOnce()
})

it('converts only the current filtered selection, even after a wider selection of the same file', () => {
  const {root, click, lease, convert} = fixture()
  click('全选当前')
  const search = root.querySelector('input')!
  search.value = '第二'
  search.dispatchEvent(new Event('input'))
  expect(root.querySelector('output')?.textContent).toBe('当前 1 · 已选 1')
  click('文档内嵌')
  const second = parseMarkdownImageReferences(lease.markdown, lease.key)[1]
  expect(convert).toHaveBeenCalledWith('embed', expect.objectContaining({lease, targets:[second.referenceId]}))
  expect(root.textContent).not.toMatch(/内嵌全部|提取全部/)
})

it('exposes only applicable conversions for a current single-source selection', () => {
  const { root, click } = fixture()
  const buttons = () => Array.from(root.querySelectorAll<HTMLButtonElement>('.ic-image-ops details:first-child button')).filter(b => !b.disabled).map(b => b.textContent)
  expect(buttons()).toEqual([])
  const checks = root.querySelectorAll<HTMLInputElement>('input[type=checkbox]')
  checks[0].click()
  expect(buttons()).toEqual(['文档内嵌', '集中图库'])
  checks[0].click(); checks[2].click()
  expect(buttons()).toEqual([])
  click('全选当前')
  expect(root.querySelector('output')?.textContent).toContain('已选 3')
})
