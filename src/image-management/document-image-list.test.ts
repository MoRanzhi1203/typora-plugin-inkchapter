// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { buildImageReferencePanel } from './document-image-list'
import { parseMarkdownImageReferences } from './image-asset-model'

function fixture(locked = false) {
  const lease = {key: 'D:/文档/样本.md', editor:{},renderer:'test',revision:1,generation:1,
    markdown:'![第一](same.png)\n\n![第二](same.png)\n\n![远程](https://example.invalid/x.png)'}
  const current = vi.fn(() => true)
  const convert = vi.fn(async () => {})
  const root = buildImageReferencePanel({lease, locked, current, convert, share:vi.fn(), package:vi.fn(), cancel:vi.fn()})
  document.body.replaceChildren(root)
  const click = (label: string) => Array.from(root.querySelectorAll('button')).find(b => b.textContent === label)!.click()
  return {root, click, current, convert, lease}
}

it('passes the selected occurrence and its original lease, never a URL-wide replacement', () => {
  const {root, click, convert, lease} = fixture()
  root.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1].click()
  click('内嵌选中')
  const ref = parseMarkdownImageReferences(lease.markdown,lease.key)[1]
  expect(convert).toHaveBeenCalledWith('embed', expect.objectContaining({lease, targets:[ref.referenceId]}))
})

it('refuses stale, locked and mixed selections and never silently skips remote images', () => {
  const {root,click,current,convert} = fixture()
  click('内嵌全部')
  expect(root.querySelector('output')?.textContent).toContain('远程')
  click('全选当前')
  click('内嵌选中')
  current.mockReturnValue(false)
  click('提取选中')
  expect(root.querySelector('output')?.textContent).toContain('文档已变化')
  expect(convert).not.toHaveBeenCalled()
  const locked = fixture(true)
  locked.root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()
  locked.click('内嵌选中')
  expect(locked.convert).not.toHaveBeenCalled()
})
