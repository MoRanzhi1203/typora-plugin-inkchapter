import * as fs from 'fs'
import { figureBindings } from './managed-figure'
import type { ObjectNumberingConfigs } from '../heading-numbering/object-number-persistence'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import { parseMarkdownImageReferences } from './image-asset-model'
import { filterImages, imageLabel, renderedImages, renderedTarget } from './image-list-model'

export interface ImageSelection {
  lease: SourceLease
  targets: string[]
  report: (message: string) => void
}

export function buildImageReferencePanel(input: {
  lease: SourceLease
  refs?: ReturnType<typeof parseMarkdownImageReferences>
  configs?: ObjectNumberingConfigs
  locked: boolean
  onMissingFiles?(missing: ReadonlySet<string>): void
  current(): boolean
  copyImage(img: HTMLImageElement): Promise<string>
  convert(action: 'embed' | 'extract' | 'migrate', selection: ImageSelection): Promise<void>
  cancel(): void
  share(): Promise<void>
  package(): void
  receive(): Promise<void>
  offline(): Promise<void>
  pin(): Promise<void>
  projectMigration(): Promise<void>
}) {
  const { lease } = input
  const refs = input.refs ?? parseMarkdownImageReferences(lease.markdown, lease.key)
  const root = document.createElement('section')
  root.className = 'inkchapter-document-images'
  root.innerHTML = `<div><input type="search" placeholder="搜索图名、文件名" aria-label="搜索图片">
    <details><summary>筛选</summary><div class="ic-image-menu"><select aria-label="来源"><option value="">全部来源</option><option>本地</option><option>内嵌</option><option>远程</option><option>异常</option></select>
    <select aria-label="排序"><option>文档顺序</option><option>名称</option><option>体积</option></select>
    <select aria-label="图片格式"><option value="">全部格式</option></select></div></details></div>
    <div class="ic-image-selection"><output aria-live="polite"></output></div>
    <div class="ic-image-rows"></div><div class="ic-image-ops">
      <details><summary>转换存储</summary><div class="ic-image-menu"></div></details>
      <details><summary>更多</summary><div class="ic-image-menu"><div class="ic-image-batch"></div></div></details>
    </div>`
  const search = root.querySelector('input')!
  const [filter, sort, format] = Array.from(root.querySelectorAll('select'))
  const rows = root.querySelector<HTMLElement>('.ic-image-rows')!
  const ops = root.querySelector<HTMLElement>('.ic-image-ops')!
  const [storage, more] = Array.from(ops.querySelectorAll<HTMLElement>('.ic-image-menu'))
  const selection = root.querySelector<HTMLElement>('.ic-image-selection')!
  for (const menu of Array.from(root.querySelectorAll('details'))) {
    menu.ontoggle = () => {
      if (menu.open) for (const other of Array.from(root.querySelectorAll('details'))) if (other !== menu) other.open = false
    }
  }
  const report = (message: string) => { root.querySelector('output')!.textContent = message }
  const live = () => input.current() || (report('文档已变化，请重新打开图片页'), false)
  const initial = renderedImages()
  const lookup = figureBindings(lease.markdown,input.configs)
  const items = refs.map((ref, i) => {
    const { fsPath } = ref.resolved
    const { title, type, mime, source, bytes } = imageLabel(lease.markdown,ref,i,lookup)
    const resolve = (all: HTMLImageElement[]) => renderedTarget(refs,i,all)
    const img = resolve(initial)
    const row = document.createElement('div')
    const check = document.createElement('input')
    check.type = 'checkbox'
    check.setAttribute('aria-label', title)
    const thumb = document.createElement('img')
    thumb.alt = ''
    thumb.loading = 'lazy'
    thumb.referrerPolicy = 'no-referrer'
    if (img?.naturalWidth && !/^https?:/i.test(img.src)) thumb.src = img.currentSrc || img.src
    const locate = document.createElement('button')
    locate.type = 'button'
    locate.textContent = title
    locate.title = `定位第 ${ref.startLine} 行`
    locate.onclick = () => {
      if (!live()) return
      const target = resolve(renderedImages())
      if (!target) return report('无法核对图片位置，请检查源码或刷新')
      target.scrollIntoView({block:'center'})
      target.animate?.([{outline:'2px solid currentColor'}, {outline:'2px solid transparent'}], 1200)
    }
    const info = document.createElement('small')
    const item = { row, ref, source, title, check, type, bytes, missing: !!img?.complete && !img.naturalWidth }
    function describe() {
      info.textContent = [source, mime?.slice(0, 10), img?.naturalWidth ? `${img.naturalWidth}×${img.naturalHeight}` : '',
        item.bytes >= 0 ? `${item.bytes} B` : '', item.missing ? '不可用' : ''].filter(Boolean).join(' · ')
    }
    describe()
    row.append(check, thumb, locate, info)
    check.onchange = () => showCount()
    return { item, describe, resolve, file: fsPath }
  })
  for (const type of new Set(items.map(({item}) => item.type))) format.add(new Option(type.toUpperCase(),type))
  let matching: typeof items = []
  function showCount() {
    const selected = matching.filter(({item}) => item.check.checked)
    report(`当前 ${matching.length} · 已选 ${selected.length}`)
    updateConversions(selected)
  }
  function render() {
    matching = filterImages(items,search.value,filter.value,format.value,sort.selectedIndex)
    const visible = new Set(matching)
    for (const entry of items) if (!visible.has(entry)) entry.item.check.checked = false
    rows.replaceChildren(...matching.map(({item}) => item.row))
    showCount()
  }
  search.oninput = filter.onchange = sort.onchange = format.onchange = render
  // Bound file metadata reads to this document; never enumerate the gallery or probe remote URLs.
  void (async () => {
    for (let i = 0; i < items.length; i += 8) {
      await Promise.all(items.slice(i,i+8).map(async ({item, describe, file}) => {
        if (!file || /^(?:\\\\|\/\/)/.test(file)) return
        try {
          const stat = await fs.promises.stat(file)
          item.missing = !stat.isFile()
          if (!item.missing) item.bytes = stat.size
        } catch { item.missing = true }
        if (root.isConnected) describe()
      }))
      if (!root.isConnected || !input.current()) return
    }
    if (sort.selectedIndex === 2 || filter.value === '异常') render()
    const missing = new Set(items.flatMap(({file, item}) => file && item.missing ? [file] : []))
    if (missing.size) input.onMissingFiles?.(missing)
  })()
  function button(text: string, run: () => void, disabled = false, parent = more) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = text
    b.disabled = disabled
    b.onclick = () => {
      const menu = b.closest('details')
      if (menu) menu.open = false
      if (live()) run()
    }
    parent.append(b)
    return b
  }
  // Only the task that started here may release the controls. A second
  // click must not hide cancellation while the first conversion is pending.
  async function runTask(run: () => Promise<void>) {
    if (!cancel.hidden) return
    const available = Array.from(ops.querySelectorAll('button')).filter(b => !b.disabled && b !== cancel)
    for (const b of available) b.disabled = true
    cancel.hidden = false
    try { await run() }
    finally {
      for (const b of available) b.disabled = false
      cancel.hidden = true
      updateConversions(matching.filter(({item}) => item.check.checked))
    }
  }
  const taskButton = (label: string, run: () => Promise<void>) => button(label, () => runTask(run))
  selection.prepend(button('全选当前', () => {
    const select = matching.some(({item}) => !item.check.checked)
    for (const {item} of matching) item.check.checked = select
    showCount()
  }, false, selection))
  const copy = button('复制图片', async () => {
    const selected = items.filter(({item}) => item.check.checked)
    if (selected.length !== 1 || !matching.includes(selected[0])) return report('请在当前列表中只选一张图片')
    const img = selected[0].resolve(renderedImages())
    if (!img) return report('无法核对图片位置，请检查源码或刷新')
    if (!img.complete || !img.naturalWidth || !img.naturalHeight) return report('图片尚未加载或不可用，无法复制')
    try {
      const message = await input.copyImage(img)
      if (live()) report(message)
    } catch {
      if (live()) report('复制图片失败，请重试')
    }
  }, false, ops)
  ops.insertBefore(copy, more.parentElement)
  for (const [action, label] of [['embed','文档内嵌'], ['extract','本地项目'], ['migrate','集中图库']] as const) {
    const source = action === 'extract' ? '内嵌' : '本地'
    const control = button(label, async () => {
      const chosen = matching.filter(({item}) => item.check.checked)
      if (!chosen.length) return report(`请先选择${source}图片`)
      if (chosen.some(({item}) => item.source !== source)) return report(`本次只能处理${source}图片，请取消远程或其他来源的选择`)
      await runTask(() => input.convert(action, {lease, targets: chosen.map(({item}) => item.ref.referenceId), report}))
    }, input.locked, storage)
    control.dataset.source = source
  }
  function updateConversions(chosen: typeof items) {
    const sources = new Set(chosen.map(({item}) => item.source))
    for (const control of Array.from(storage.querySelectorAll('button'))) {
      // Mixed selections keep the explicit refusal: never silently convert a subset.
      control.disabled = input.locked || !cancel.hidden || !sources.size || (sources.size === 1 && !sources.has(control.dataset.source!))
      control.title = input.locked ? '请先解锁文档' : '请选择' + control.dataset.source + '图片'
    }
  }
  taskButton('单文件分享', input.share)
  button('导出资源包', input.package)
  taskButton('接收资源包', input.receive)
  taskButton('固定离线图片', input.pin)
  taskButton('离线工作副本', input.offline)
  taskButton('整项目图库迁移', input.projectMigration)
  const cancel = button('取消转换', input.cancel, false, ops)
  cancel.hidden = true
  render()
  return root
}
