// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { buildImageReferencePanel, type ImagePanelPreferences } from './document-image-list'
import { parseMarkdownImageReferences } from './image-asset-model'

function fixture(locked = false, write?: HTMLElement, signal?: AbortSignal) {
  const lease = {key: 'D:/文档/样本.md', editor:{},renderer:'test',revision:1,generation:1,
    markdown:'![第一](same.png)\n\n![第二](same.png)\n\n![远程](https://example.invalid/x.png)'}
  const current = vi.fn(() => true)
  const convert = vi.fn(async () => {})
  const copyImage = vi.fn(async (_img: HTMLImageElement) => '已复制图片')
  const copyText = vi.fn(async (_text:string, _label:string) => '已请求复制，无法核验剪贴板')
  const cancel = vi.fn()
  const offline = vi.fn(async () => {})
  const receive = vi.fn(async () => {})
  const root = buildImageReferencePanel({lease, locked, current, signal, copyImage, copyText, convert, receive, offline, pin:vi.fn(), share:vi.fn(),
    package:vi.fn(), projectMigration:vi.fn(async () => undefined), cancel})
  document.body.replaceChildren(...(write ? [write, root] : [root]))
  const click = (label: string) => Array.from(root.querySelectorAll('button')).find(b => b.textContent === label)!.click()
  return {root, click, current, copyImage, copyText, convert, lease, receive, offline, cancel}
}

it('retains save choices and view controls after conversion rebuilds the image panel', async () => {
  const preferences: ImagePanelPreferences = {}
  const project = 'D:/doc/assets', library = 'D:/doc/library'
  const first = {key:'D:/doc/demo.md', editor:{}, renderer:'test', revision:1, generation:1,
    markdown:'![标本](data:image/png;base64,AQID)'}
  const next = {...first, revision:2, markdown:'![标本](file:///D:/doc/library/b.png)'}
  const noop = vi.fn(async () => undefined)
  const copyResources = vi.fn(async () => undefined)
  const input = {locked:false, project, library, copyResources, current:()=>true, copyImage:vi.fn(), share:noop,
    receive:noop, offline:noop, pin:noop, package:vi.fn(), projectMigration:noop, cancel:vi.fn()}
  let replacement: HTMLElement | undefined
  const original = buildImageReferencePanel({...input, lease:first, preferences, convert:async () => {
    replacement = buildImageReferencePanel({...input, lease:next, preferences, convert:noop})
    original.replaceWith(replacement)
  }})
  document.body.replaceChildren(original)
  const location = (root: HTMLElement, key: string) => root.querySelector<HTMLInputElement>('.ic-image-save input[value='+key+']')!
  const change = (el: HTMLInputElement | HTMLSelectElement, value: string, event = 'change') => {
    el.value = value
    el.dispatchEvent(new Event(event))
  }
  location(original,'gallery').click()
  change(original.querySelector('input[type=search]')!, '标本', 'input')
  change(original.querySelector('select[aria-label=图片格式]')!, 'png')
  change(original.querySelector('select[aria-label=排序]')!, '名称')
  change(original.querySelector('select[aria-label=分享内容来源]')!, 'disk')
  original.querySelector<HTMLInputElement>('.ic-image-rows input')!.click()
  original.querySelector<HTMLButtonElement>('[data-action=migrate]')!.click()
  expect(replacement).toBeDefined()
  const rebuilt = replacement!
  expect(location(rebuilt,'gallery').checked).toBe(true)
  expect(location(rebuilt,'project').checked).toBe(true)
  expect(location(rebuilt,'cloud').checked).toBe(false)
  expect(rebuilt.querySelector<HTMLInputElement>('input[type=search]')?.value).toBe('标本')
  expect(rebuilt.querySelector<HTMLSelectElement>('select[aria-label=图片格式]')?.value).toBe('png')
  expect(rebuilt.querySelector<HTMLSelectElement>('select[aria-label=排序]')?.value).toBe('名称')
  expect(rebuilt.querySelector<HTMLSelectElement>('select[aria-label=分享内容来源]')?.value).toBe('disk')
  expect(rebuilt.querySelector<HTMLInputElement>('.ic-image-rows input')?.checked).toBe(false)
  expect(rebuilt.querySelector<HTMLButtonElement>('[data-action=migrate]')?.dataset.hint).toBe('已是目标')
  Array.from(rebuilt.querySelectorAll('button')).find(b => b.textContent === '保存副本')!.click()
  expect(copyResources).toHaveBeenCalledWith(['project','gallery'],
    [expect.objectContaining({rawDestination:'file:///D:/doc/library/b.png'})], expect.any(Function), undefined)
  await Promise.resolve()
})

it('draws visible remote thumbnails from the matching editor image without making a second request', () => {
  const url = 'https://example.invalid/x.png'
  document.body.innerHTML = '<div id="write">' + ['same.png', 'same.png', url]
    .map(src => '<span class="md-image" data-src="' + src + '"><img src="' + src + '"></span>').join('') + '</div>'
  const img = document.querySelectorAll('img')[2]
  const drawImage = vi.fn()
  const ctx = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({drawImage} as unknown as CanvasRenderingContext2D)
  let notify: IntersectionObserverCallback | undefined
  const observe = vi.fn()
  const disconnect = vi.fn()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) { notify = callback }
    observe = observe
    disconnect = disconnect
  })
  try {
    const lifetime = new AbortController()
    const remove = vi.spyOn(img, 'removeEventListener')
    const { root, current } = fixture(false, document.getElementById('write')!, lifetime.signal)
    const row = root.querySelectorAll('.ic-image-locate')[2]
    const visible = (isIntersecting: boolean) => notify!([{target:row, isIntersecting} as IntersectionObserverEntry], {} as IntersectionObserver)
    expect(observe).toHaveBeenCalledWith(row)
    expect(drawImage).not.toHaveBeenCalled()
    visible(true)
    expect(drawImage).not.toHaveBeenCalled()
    Object.defineProperties(img, {naturalWidth:{value:1080}, naturalHeight:{value:480}})
    img.dispatchEvent(new Event('load'))
    const canvas = row.querySelector('canvas')!
    expect(canvas.width).toBeLessThanOrEqual(92)
    expect(canvas.height).toBeLessThanOrEqual(68)
    expect(drawImage).toHaveBeenCalledWith(img, 0, 0, canvas.width, canvas.height)
    expect(row.querySelector('img[src]')).toBeNull()
    visible(false)
    img.dispatchEvent(new Event('load'))
    expect(row.querySelector('canvas')).toBeNull()
    expect(drawImage).toHaveBeenCalledOnce()
    visible(true)
    expect(drawImage).toHaveBeenCalledTimes(2)
    img.parentElement!.dataset.src = 'https://example.invalid/changed.png'
    img.dispatchEvent(new Event('load'))
    expect(row.querySelector('canvas')).toBeNull()
    img.parentElement!.dataset.src = url
    current.mockReturnValue(false)
    img.dispatchEvent(new Event('load'))
    expect(drawImage).toHaveBeenCalledTimes(2)
    current.mockReturnValue(true)
    remove.mockClear()
    lifetime.abort()
    expect(disconnect).toHaveBeenCalledOnce()
    expect(remove).toHaveBeenCalledWith('load', expect.any(Function))
    expect(remove).toHaveBeenCalledWith('error', expect.any(Function))
    visible(true)
    img.dispatchEvent(new Event('load'))
    expect(drawImage).toHaveBeenCalledTimes(2)
    expect(row.querySelector('canvas')).toBeNull()
  } finally {
    ctx.mockRestore()
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  }
})

it('copies the selected occurrence even when locked and reports clipboard failure', async () => {
  const {root, click, copyImage} = fixture(true)
  const write = document.createElement('div')
  write.id = 'write'
  write.innerHTML = ['same.png','same.png','https://example.invalid/x.png']
    .map(src => '<span class="md-image" data-src="' + src + '"><img></span>').join('')
  document.body.prepend(write)
  const second = write.querySelectorAll('img')[1]
  Object.defineProperties(second, {naturalWidth:{value:100}, naturalHeight:{value:54}})
  root.querySelectorAll<HTMLInputElement>('.ic-image-rows input[type=checkbox]')[1].click()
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
  root.querySelector<HTMLInputElement>('.ic-list-count input')!.click()
  click('复制图片')
  expect(message()).toContain('一张')
  root.querySelector<HTMLInputElement>('.ic-list-count input')!.click()
  root.querySelector<HTMLInputElement>('.ic-image-rows input[type=checkbox]')!.click()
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
  root.querySelectorAll<HTMLInputElement>('.ic-image-rows input[type=checkbox]')[1].click()
  click('文档内嵌')
  const ref = parseMarkdownImageReferences(lease.markdown,lease.key)[1]
  expect(convert).toHaveBeenCalledWith('embed', expect.objectContaining({lease, targets:[ref.referenceId]}))
})

it('refuses stale, locked and mixed selections and never silently skips remote images', () => {
  const {root,click,current,convert} = fixture()
  root.querySelector<HTMLInputElement>('.ic-list-count input')!.click()
  click('文档内嵌')
  expect(root.querySelector<HTMLButtonElement>('[data-action="embed"]')!.title).toContain('远程')
  expect(root.querySelector<HTMLButtonElement>('[data-action="cloud"]')!.title).toContain('连接默认图库')
  expect(convert).not.toHaveBeenCalled()
  expect(Array.from(root.querySelectorAll<HTMLButtonElement>('.ic-image-storage button')).every(b=>b.disabled && !b.hidden && b.title)).toBe(true)
  current.mockReturnValue(false)
  click('接收资源包')
  expect(root.querySelector('output')?.textContent).toContain('文档已变化')
  expect(convert).not.toHaveBeenCalled()
  const locked = fixture(true)
  locked.root.querySelector<HTMLInputElement>('.ic-image-rows input[type=checkbox]')!.click()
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
  root.querySelector<HTMLInputElement>('.ic-image-rows input[type=checkbox]')!.click()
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
  root.querySelector<HTMLInputElement>('.ic-list-count input')!.click()
  const search = root.querySelector('input')!
  search.value = '第二'
  search.dispatchEvent(new Event('input'))
  expect(root.querySelector('.ic-list-count')?.textContent).toBe('显示1/3张图片已选3张（隐藏2）')
  expect(root.querySelector('output')?.textContent).toContain('仅处理当前可见的 1 张')
  click('文档内嵌')
  const second = parseMarkdownImageReferences(lease.markdown, lease.key)[1]
  expect(convert).toHaveBeenCalledWith('embed', expect.objectContaining({lease, targets:[second.referenceId]}))
  // Adjacent share choices “全部内嵌” and “全部公开云端” are separate controls.
  for (const control of root.querySelectorAll('button,summary')) expect(control.textContent).not.toMatch(/内嵌全部|提取全部/)
})

it('exposes only applicable conversions for a current single-source selection', () => {
  const { root, click } = fixture()
  const buttons = () => Array.from(root.querySelectorAll<HTMLButtonElement>('.ic-image-storage button')).filter(b => !b.disabled).map(b => b.textContent)
  expect(buttons()).toEqual([])
  const checks = root.querySelectorAll<HTMLInputElement>('.ic-image-rows input[type=checkbox]')
  checks[0].click()
  expect(buttons()).toEqual(['文档内嵌', '集中图库'])
  checks[0].click(); checks[2].click()
  expect(buttons()).toEqual([])
  root.querySelector<HTMLInputElement>('.ic-list-count input')!.click()
  expect(root.querySelector('.ic-list-count')?.textContent).toContain('已选3张')
})

it('keeps hidden occurrences selected and changes only the visible tri-state scope', () => {
  const {root, convert} = fixture()
  const all = root.querySelector<HTMLInputElement>('.ic-list-count input')!
  const search = root.querySelector('input')!
  const rows = () => root.querySelectorAll<HTMLInputElement>('.ic-image-rows input')
  expect(root.querySelector('.ic-list-count')!.textContent).toBe('3张图片 · 2个地址')
  expect(root.querySelector<HTMLElement>('.ic-image-ops')!.hidden).toBe(false)
  expect(root.querySelector<HTMLElement>('.ic-image-storage summary')!.title).toContain('全部')
  rows()[0].click()
  expect(root.querySelector<HTMLElement>('.ic-image-storage summary')!.title).toContain('所选')
  expect(all.indeterminate).toBe(true)
  all.click(); expect(all.checked).toBe(true)
  search.value = '第二'; search.dispatchEvent(new Event('input'))
  all.click(); expect(all.checked).toBe(false)
  expect(root.querySelector('.ic-list-count')!.textContent).toContain('已选2张（隐藏2）')
  search.value = ''; search.dispatchEvent(new Event('input'))
  expect([...rows()].map(e => e.checked)).toEqual([true,false,true])
  expect(all.indeterminate).toBe(true)
  expect(convert).not.toHaveBeenCalled()
})

it('filters by source, format and name without rebuilding rows or exposing embedded contents', () => {
  const {root} = fixture()
  const [source,sort,format] = root.querySelectorAll('select')
  const change = (el: HTMLSelectElement, value: string) => { el.value = value; el.dispatchEvent(new Event('change')) }
  const first = root.querySelector('.ic-image-rows > div')!
  expect(first.querySelector('small')!.textContent).toBe('本地 · PNG')
  first.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click()
  expect(first.querySelector('aside')!.textContent).toContain('引用 2 处')
  change(source,'远程'); expect(root.querySelector('.ic-image-rows')!.textContent).toContain('远端 · PNG')
  expect(root.querySelector('.ic-list-search summary')!.classList.contains('is-active')).toBe(true)
  change(format,'png'); change(sort,'名称')
  root.querySelector<HTMLButtonElement>('.ic-list-search details button')!.click()
  expect(root.querySelector('.ic-image-rows > div')).toBe(first)
  expect([source.value,format.value,sort.selectedIndex]).toEqual(['','',0])
})

it('copies only the visible occurrence, reports unverified writes and refuses stale text', async () => {
  const {root, click, current, copyText} = fixture(true)
  const checks = root.querySelectorAll<HTMLInputElement>('.ic-image-rows input')
  checks[0].click(); checks[2].click()
  expect(root.querySelector<HTMLDetailsElement>('.ic-image-copy')!.hidden).toBe(true)
  const search = root.querySelector('input')!
  search.value = '远程'; search.dispatchEvent(new Event('input'))
  click('复制 Markdown 引用')
  expect(copyText).toHaveBeenCalledWith('![远程](https://example.invalid/x.png)', 'Markdown 引用')
  await Promise.resolve()
  expect(root.querySelector('output')!.textContent).toBe('已请求复制，无法核验剪贴板')
  click('复制图片地址')
  expect(copyText).toHaveBeenCalledWith('https://example.invalid/x.png', '图片地址')
  current.mockReturnValue(false); click('复制 Markdown 引用')
  expect(copyText).toHaveBeenCalledTimes(2)
})

it('copies only the visible selection, retries only its failure and never invokes conversion', async () => {
  const lease = { key:'D:/paper.md', editor:{}, renderer:'test', revision:1, generation:1,
    markdown:'![one](https://example.test/1.png)\n\n![two](https://example.test/2.png)\n\n![local](x.png)' }
  const refs = parseMarkdownImageReferences(lease.markdown,lease.key)
  const copyResources = vi.fn().mockResolvedValueOnce({ proofs:new Map(),failed:[refs[1]],text:'失败 1' }).mockResolvedValueOnce({ proofs:new Map(),failed:[],text:'成功 1' })
  const convert = vi.fn(), nop = vi.fn()
  const root = buildImageReferencePanel({ lease, refs, locked:false, current:()=>true, copyResources, convert,
    project:'D:/images', cloud:()=>true, copyImage:nop, cancel:nop, share:nop, package:nop, receive:nop,
    offline:nop, pin:nop, projectMigration:nop })
  document.body.replaceChildren(root)
  const button = (text: string) => Array.from(root.querySelectorAll('button')).find(b => b.textContent === text)!
  root.querySelector<HTMLInputElement>('.ic-list-count input')!.click()
  expect(button('保存副本').disabled).toBe(false)
  const filter = root.querySelector('select')!
  filter.value = '远程'; filter.dispatchEvent(new Event('change'))
  expect(root.querySelector<HTMLInputElement>('.ic-image-save input[value=project]')!.checked).toBe(true)
  expect(root.querySelector<HTMLInputElement>('.ic-image-save input[value=cloud]')!.checked).toBe(false)
  button('保存副本').click()
  await vi.waitFor(() => expect(button('重试失败项').hidden).toBe(false))
  button('重试失败项').click()
  await vi.waitFor(() => expect(button('重试失败项').hidden).toBe(true))
  expect(copyResources.mock.calls.map(c => c.slice(0,2))).toEqual([[['project'],refs.slice(0,2)],[['project'],[refs[1]]]])
  expect(convert).not.toHaveBeenCalled()
})

it('preserves receipts on cancellation and retries the failed destination only',async()=>{
  const lease = {key:'D:/paper.md',editor:{},renderer:'test',revision:1,generation:1,markdown:'![one](one.png)'}
  const refs = parseMarkdownImageReferences(lease.markdown,lease.key)
  const proof = {hash:'a'.repeat(64),size:1,copies:{project:'verified',gallery:'failed',cloud:'unknown'},addresses:{project:'D:/assets/one.png'}}
  const proofs = new Map([[refs[0].referenceId,proof]])
  const copyResources = vi.fn().mockResolvedValueOnce({proofs,failed:refs,text:'部分失败'})
    .mockResolvedValueOnce({proofs:new Map(),failed:[],cancelled:true,text:'取消'})
    .mockResolvedValueOnce({proofs:new Map(),failed:[],text:'完成'})
  const noop = vi.fn()
  const root = buildImageReferencePanel({lease,refs,locked:false,current:()=>true,copyResources,convert:noop,
    project:'D:/assets',library:'D:/library',copyImage:noop,cancel:noop,share:noop,package:noop,receive:noop,
    offline:noop,pin:noop,projectMigration:noop})
  document.body.replaceChildren(root)
  const button = (text:string) => Array.from(root.querySelectorAll('button')).find(b=>b.textContent===text)!
  root.querySelector<HTMLInputElement>('.ic-image-save input[value=gallery]')!.click()
  for (const text of ['部分失败','取消']) {
    button('保存副本').click()
    await vi.waitFor(()=>expect(root.querySelector('output')?.textContent).toBe(text))
    expect(button('重试失败项').hidden).toBe(false)
    expect(Array.from(root.querySelectorAll<HTMLElement>('.ic-copy-state i'),el=>el.dataset.state)).toEqual(['verified','failed','unknown'])
  }
  button('重试失败项').click()
  expect(copyResources.mock.calls[2][0]).toEqual(['gallery'])
})

function mixedPanel(markdown = [
  '![项目](assets/a.png)', '![图库](library/b.png)', '![内嵌](data:image/png;base64,AQID)',
  '![公库](https://example.test/a.png)', '![私库](https://example.test/b.png)', '![再次引用](assets/a.png)',
].join('\n\n'), cloud = () => true, privateSource?: (url: string) => boolean, privateCloud?: () => boolean) {
  const lease = { key:'D:/doc/demo.md', editor:{}, renderer:'test', revision:1, generation:1, markdown }
  const refs = parseMarkdownImageReferences(markdown,lease.key)
  const convert = vi.fn(), nop = vi.fn()
  const root = buildImageReferencePanel({ lease, refs, locked:false, current:()=>true, convert, remote:true,
    project:'D:/doc/assets', library:'D:/doc/library', cloud, privateSource, privateCloud, copyImage:nop, cancel:nop, share:nop,
    package:nop, receive:nop, offline:nop, pin:nop, projectMigration:nop })
  const control = (action:string) => root.querySelector<HTMLButtonElement>('[data-action="' + action + '"]')!
  return {root, convert, refs, control}
}

it.each([
  ['cloud', [0,1,2,5]], ['embed', [0,1,3,4,5]], ['migrate', [0,2,3,4,5]], ['extract', [1,2,3,4]],
] as const)('converts the whole mixed document to %s in one transaction, keeping matching references', (action, indices) => {
  for (const selectAll of [false,true]) {
    const {root, convert, refs, control} = mixedPanel()
    if (selectAll) root.querySelector<HTMLInputElement>('.ic-list-count input')!.click()
    expect(root.querySelector<HTMLElement>('.ic-image-ops')!.hidden).toBe(false)
    expect(root.querySelector<HTMLElement>('.ic-image-storage summary')!.title).toContain('全部')
    expect(control(action).hidden).toBe(false)
    control(action).click()
    root.querySelector<HTMLInputElement>('.ic-image-rows input')!.click()
    control('migrate').click()
    expect(convert).toHaveBeenCalledOnce()
    expect(convert).toHaveBeenCalledWith(action, expect.objectContaining({targets:indices.map(i => refs[i].referenceId)}))
  }
})

it('keeps the full-document action out of filtered selections and includes loose files for the project directory', () => {
  const {root, convert, refs, control} = mixedPanel('![甲](assets/a.png)\n\n![乙](a.png)\n\n![丙](D:/other/a.png)')
  const search = root.querySelector('input')!
  search.value = '乙'; search.dispatchEvent(new Event('input'))
  control('extract').click()
  expect(convert).not.toHaveBeenCalled()
  search.value = ''; search.dispatchEvent(new Event('input'))
  control('extract').click()
  expect(convert).toHaveBeenCalledWith('extract', expect.objectContaining({targets:refs.slice(1).map(r => r.referenceId)}))
})

it('explains a no-op and refuses to convert just part of a broken document', () => {
  const same = mixedPanel('![](https://example.test/a.png)')
  expect(same.control('cloud').disabled).toBe(true)
  expect(same.control('cloud').title).toContain('已是目标')
  const broken = mixedPanel('![](assets/a.png)\n\n![](unknown:bad)')
  broken.control('embed').click()
  expect(broken.convert).not.toHaveBeenCalled()
  expect(broken.control('embed').title).toContain('第 3 行')
  expect(broken.control('embed').title).toContain('异常')
})

it('refreshes cloud availability when reopening storage without changing the selection', async () => {
  let connected = false
  const {root, control, convert} = mixedPanel('![内嵌](data:image/png;base64,AQID)', () => connected)
  const menu = root.querySelector<HTMLDetailsElement>('.ic-image-storage')!
  expect(control('cloud').disabled).toBe(true)
  for (connected of [true, false]) {
    menu.open = true
    await vi.waitFor(() => expect(control('cloud').disabled).toBe(!connected))
    menu.open = false
  }
  control('cloud').click()
  expect(convert).not.toHaveBeenCalled()
})

it('warns only for affected conversions and clears the warning when only public images are chosen', () => {
  const { root, control, convert } = mixedPanel(undefined, undefined, url => url.endsWith('/b.png'))
  document.body.replaceChildren(root)
  const note = root.querySelector<HTMLElement>('.ic-image-storage [role=note]')!
  expect(note.textContent).toContain('第 9 行')
  expect(note.textContent).toContain('暂不支持 GitHub 私有库')
  for (const action of ['embed','extract','migrate']) expect(control(action).disabled).toBe(true)
  expect(control('cloud').disabled).toBe(false)
  const checks = root.querySelectorAll<HTMLInputElement>('.ic-image-rows input')
  checks[3].click()
  expect(note.hidden).toBe(true)
  expect(control('embed').disabled).toBe(false)
  checks[4].click()
  expect(note.hidden).toBe(false)
  control('embed').click()
  expect(convert).not.toHaveBeenCalled()
})

it('explains a private cloud destination without disabling local conversions', () => {
  const { root, control } = mixedPanel(undefined, undefined, undefined, () => true)
  expect(control('cloud').disabled).toBe(true)
  expect(root.querySelector('.ic-image-storage [role=note]')!.textContent).toContain('公开')
  expect(control('embed').disabled).toBe(false)
})

it('shares the entire document without a selection and lets the user specify the snapshot', async () => {
  const lease = { key:'D:/paper.md', editor:{}, renderer:'test', revision:1, generation:1, markdown:'![one](a.png)' }
  const share = vi.fn(async()=>{}), nop = vi.fn()
  const root = buildImageReferencePanel({ lease, locked:false, current:()=>true, share, convert:nop, copyImage:nop, cancel:nop,
    package:nop, receive:nop, offline:nop, pin:nop, projectMigration:nop })
  document.body.replaceChildren(root)
  const buttons = root.querySelectorAll<HTMLButtonElement>('[data-share]')
  expect(Array.from(buttons,b=>b.dataset.share)).toEqual(['mixed','inline','cloud','zip'])
  buttons[0].click()
  await vi.waitFor(()=>expect(buttons[3].disabled).toBe(false))
  root.querySelector<HTMLSelectElement>('.ic-image-share select')!.value = 'disk'
  buttons[3].click()
  expect(share.mock.calls.map(args=>args.slice(0,2))).toEqual([['mixed',false],['zip',true]])
  expect(nop).not.toHaveBeenCalled()
})

it('retains independent receipts only for the same bytes until the next explicit verification',async () => {
  const lease = { key:'D:/paper.md',editor:{},renderer:'test',revision:1,generation:1,markdown:'![图](a.png)' }
  const refs = parseMarkdownImageReferences(lease.markdown,lease.key), id = refs[0].referenceId
  const copyResources = vi.fn(), nop = vi.fn()
  const root = buildImageReferencePanel({lease,refs,locked:false,current:()=>true,copyResources,project:'D:/assets',library:'D:/lib',
    copyImage:nop,cancel:nop,convert:nop,share:nop,package:nop,receive:nop,offline:nop,pin:nop,projectMigration:nop})
  document.body.replaceChildren(root)
  const boxes = root.querySelectorAll<HTMLInputElement>('.ic-image-save input')
  const run = async (hash:string,project:string,gallery:string,expected:string[],verify=false) => {
    const proof = {hash,size:200,copies:{project,gallery,cloud:'unknown'},addresses:{}}
    copyResources.mockResolvedValueOnce({proofs:new Map([[id,proof]]),failed:[],text:'已核对'})
    const btn = Array.from(root.querySelectorAll('button')).find(b=>b.textContent===(verify?'核验资源':'保存副本'))!
    btn.click()
    await vi.waitFor(()=>expect(Array.from(root.querySelectorAll<HTMLElement>('.ic-copy-state i'),n=>n.dataset.state)).toEqual(expected))
  }
  await run('a','verified','unknown',['verified','unknown','unknown'])
  boxes[0].click(); boxes[1].click()
  await run('a','unknown','verified',['verified','verified','unknown'])
  await run('b','unknown','verified',['unknown','verified','unknown'])
  await run('b','failed','missing',['failed','missing','unknown'],true)
})

it('migrates a different remote gallery and GitHub page links without touching a matching raw URL',()=>{
  const urls=['https://raw.githubusercontent.com/a/one/main/x.png','https://raw.githubusercontent.com/a/two/main/x.png','https://github.com/a/two/blob/main/x.png']
  const lease={key:'D:/doc/paper.md',revision:1,generation:1,editor:{},renderer:'test',markdown:urls.map(u=>'![图]('+u+')').join('\n\n')}
  const refs=parseMarkdownImageReferences(lease.markdown,lease.key),convert=vi.fn(),nop=vi.fn()
  const root=buildImageReferencePanel({lease,refs,locked:false,current:()=>true,remote:true,cloud:()=>true,cloudTarget:()=>u=>u===urls[1],
    convert,copyImage:nop,cancel:nop,share:nop,package:nop,receive:nop,offline:nop,pin:nop,projectMigration:nop})
  root.querySelector<HTMLButtonElement>('[data-action=cloud]')!.click()
  expect(convert).toHaveBeenCalledWith('cloud',expect.objectContaining({targets:[refs[0].referenceId,refs[2].referenceId]}))
})

it('allows an explicit recovery attempt for missing local references without claiming a copy exists', async () => {
  const lease = { key:'D:/doc/demo.md', editor:{}, renderer:'test', revision:1, generation:1, markdown:'![旧图](assets/lost.png)' }
  const convert = vi.fn(), nop = vi.fn()
  const root = buildImageReferencePanel({lease,locked:false,current:()=>true,convert,recoverLocal:true,
    project:'D:/doc/assets',library:'D:/doc/library',copyImage:nop,cancel:nop,share:nop,package:nop,receive:nop,
    offline:nop,pin:nop,projectMigration:nop})
  document.body.replaceChildren(root)
  await vi.waitFor(()=>expect(root.querySelector('.ic-image-rows small')?.textContent).toContain('不可用'))
  expect(convert).not.toHaveBeenCalled()
  const button = root.querySelector<HTMLButtonElement>('[data-action=embed]')!
  expect(button.disabled).toBe(false)
  expect(root.querySelector('[data-state=verified]')).toBeNull()
  button.click()
  expect(convert).toHaveBeenCalledWith('embed',expect.objectContaining({targets:expect.any(Array)}))
})
