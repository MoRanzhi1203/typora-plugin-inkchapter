import * as fs from 'fs'
import { objectListLabel, type DocumentObjectRegistry } from '../heading-numbering/document-object-registry'
import { listFilter } from '../utils/ui-interaction'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import { isPathInside, parseMarkdownImageReferences } from './image-asset-model'
import { filterImages, imageLabel, renderedImages, renderedTarget } from './image-list-model'

export interface ImageSelection {
  lease: SourceLease
  targets: string[]
  report: (message: string) => void
}

export function buildImageReferencePanel(input: {
  lease: SourceLease
  refs?: ReturnType<typeof parseMarkdownImageReferences>
  view?: DocumentObjectRegistry | null
  resources?: number
  library?: string | null
  project?: string | null
  cloud?: () => boolean
  remote?: boolean
  copyResources?(action: 'upload' | 'download', rows: ReturnType<typeof parseMarkdownImageReferences>,
    report: (text: string) => void): Promise<ReturnType<typeof parseMarkdownImageReferences>>
  reveal?(file: string): Promise<string>
  loadGallery?(items: { url: string; element?: HTMLImageElement }[], report: (text: string) => void): Promise<void>
  locked: boolean
  onMissingFiles?(missing: ReadonlySet<string>): void
  current(): boolean
  copyImage(img: HTMLImageElement): Promise<string>
  copyText?(text: string, label: string): Promise<string>
  convert(action: 'embed' | 'extract' | 'migrate' | 'cloud', selection: ImageSelection): Promise<void>
  cancel(): void
  share(): Promise<void>
  package(): void
  receive(): Promise<void>
  offline(): Promise<void>
  pin(): Promise<void>
  gallery?(): void
  projectMigration(): Promise<void>
}) {
  const { lease } = input
  const refs = input.refs ?? parseMarkdownImageReferences(lease.markdown, lease.key)
  const root = document.createElement('section')
  root.className = 'inkchapter-document-images'
  root.innerHTML = `<div class="ic-list-search"><input type="search" placeholder="搜索图片" aria-label="搜索图片">
    <details><summary></summary><div class="ic-list-menu"><select aria-label="来源"><option value="">全部来源</option><option>本地</option><option>图库</option><option>内嵌</option><option value="远程">远端</option><option>异常</option></select>
    <select aria-label="排序"><option>文档顺序</option><option>名称</option><option>体积</option></select>
    <select aria-label="图片格式"><option value="">全部格式</option></select></div></details>
    <details class="ic-image-doc"><summary title="文档与项目操作" aria-label="文档与项目操作">⋯</summary><div class="ic-list-menu"><strong hidden>所选图片</strong></div></details></div>
    <div class="ic-list-count"><label><input type="checkbox" aria-label="全选当前结果"><span></span></label><span></span></div>
    <div class="ic-image-rows"></div><output role="status"></output><div class="ic-image-ops">
      <details><summary>转换存储 ▾</summary><div class="ic-list-menu"></div></details>
      <details><summary>复制 ▾</summary><div class="ic-list-menu"></div></details>
    </div>`
  const search = root.querySelector('input')!
  const [filter, sort, format] = Array.from(root.querySelectorAll('select'))
  const rows = root.querySelector<HTMLElement>('.ic-image-rows')!
  const ops = root.querySelector<HTMLElement>('.ic-image-ops')!
  const [, more, storage, copies] = root.querySelectorAll<HTMLElement>('.ic-list-menu')
  const all = root.querySelector<HTMLInputElement>('.ic-list-count input')!
  const [count, selectedCount] = root.querySelectorAll('.ic-list-count span')
  const resources = input.resources ?? new Set(refs.map(ref => ref.rawDestination)).size
  const filtered = listFilter(root.querySelector('details')!, () => {
    filter.value = format.value = ''; sort.selectedIndex = 0; render()
  })
  for (const menu of Array.from(root.querySelectorAll('details'))) {
    menu.ontoggle = () => {
      if (menu.open) for (const other of Array.from(root.querySelectorAll('details'))) if (other !== menu) other.open = false
    }
  }
  const feedback = root.querySelector('output')!
  const report = (message: string) => {
    if (!message.startsWith('已复制')) { feedback.textContent = message; return }
    const note = document.createElement('span')
    note.textContent = message
    feedback.replaceChildren(note)
    const fade = note.animate?.([{opacity:1}, {opacity:0}], {delay:1500, duration:100})
    if (fade) fade.onfinish = () => note.remove()
  }
  const live = () => input.current() || (report('文档已变化，请重新打开图片页'), false)
  const initial = renderedImages()
  const items = refs.map((ref, i) => {
    const { fsPath } = ref.resolved
    const meta = imageLabel(lease.markdown, ref, i)
    const object = input.view?.at(ref.tokenStart)
    const title = object?.kind === 'figure' && object.sourceRange.start === ref.tokenStart && object.sourceRange.end === ref.tokenEnd
      ? objectListLabel(object, fsPath ? meta.title : '') || meta.title : meta.title
    const source = fsPath && input.library && isPathInside(input.library, fsPath) ? '图库' : meta.source
    const resolve = (all: HTMLImageElement[]) => renderedTarget(refs,i,all)
    const img = resolve(initial)
    const row = document.createElement('div')
    row.innerHTML = '<input type="checkbox"><button type="button" class="ic-image-locate"><img alt="" loading="lazy" referrerpolicy="no-referrer"><span></span><small></small></button>' +
      '<button type="button" aria-expanded="false" title="图片属性">⋯</button>'
    const check = row.querySelector('input')!
    check.setAttribute('aria-label', title)
    const thumb = row.querySelector('img')!
    const [locate, details] = row.querySelectorAll('button')
    locate.querySelector('span')!.textContent = title
    locate.title = '定位：' + title
    details.setAttribute('aria-label', '图片属性：' + title)
    locate.onclick = () => {
      if (!live()) return
      const target = resolve(renderedImages())
      if (!target) return report('无法核对图片位置，请检查源码或刷新')
      target.scrollIntoView({block:'center'})
      target.animate?.([{outline:'2px solid currentColor'}, {outline:'2px solid transparent'}], 1200)
    }
    const info = row.querySelector('small')!
    const item = { row, ref, source, title, check, type:meta.type, bytes:meta.bytes, missing: !!img?.complete && !img.naturalWidth }
    const format = meta.type === 'webp' ? 'WebP' : meta.type.toUpperCase()
    function describe() {
      info.textContent = [source === '远程' ? '远端' : source, format, item.missing ? '不可用' : ''].filter(Boolean).join(' · ')
      const detail = row.querySelector('aside')
      if (!detail) return
      const size = item.bytes < 0 ? '' : item.bytes < 1024 ? item.bytes + ' B' : item.bytes < 1048576
        ? (item.bytes / 1024).toFixed(1) + ' KiB' : (item.bytes / 1048576).toFixed(1) + ' MiB'
      const used = refs.filter(r => r.rawDestination === ref.rawDestination).length
      detail.textContent = [img?.naturalWidth ? img.naturalWidth + ' × ' + img.naturalHeight + ' px' : '', size,
        '引用 ' + used + ' 处', fsPath].filter(Boolean).join(' · ')
    }
    details.onclick = () => {
      const old = row.querySelector('aside')
      if (old) old.remove()
      else { row.append(document.createElement('aside')); describe() }
      details.setAttribute('aria-expanded', String(!old))
    }
    // Reuse the editor's decoded resource. Do not fetch remote URLs or rasterise per occurrence.
    const preview = img?.naturalWidth && (img.currentSrc || img.src)
    if (preview && /^(?:data:image\/|blob:|file:|typora:)/i.test(preview)) {
      thumb.onerror = () => { thumb.removeAttribute('src'); thumb.classList.add('is-unavailable') }
      thumb.src = preview
    }
    describe()
    check.onchange = () => showCount()
    return { item, describe, resolve, file: fsPath }
  })
  for (const type of new Set(items.map(({item}) => item.type))) format.add(new Option(type.toUpperCase(),type))
  let matching: typeof items = []
  const checked = () => matching.filter(({item}) => item.check.checked)
  function showCount() {
    const selected = checked()
    const total = items.reduce((n, {item}) => n + Number(item.check.checked), 0)
    const hidden = total - selected.length
    all.disabled = !matching.length
    all.checked = !!matching.length && selected.length === matching.length
    all.indeterminate = !!selected.length && !all.checked
    count.textContent = matching.length !== items.length ? '显示' + matching.length + '/' + items.length + '张图片'
      : items.length + '张图片' + (resources !== items.length ? ' · ' + resources + '个资源' : '')
    selectedCount.textContent = total ? '已选' + total + '张' + (hidden ? '（隐藏' + hidden + '）' : '') : ''
    if (cancel.hidden) report(hidden ? '仅处理当前可见的 ' + selected.length + ' 张' : '')
    updateConversions(selected)
  }
  all.onchange = () => {
    for (const {item} of matching) item.check.checked = all.checked
    showCount()
  }
  function render() {
    filtered(!!filter.value || !!format.value || !!sort.selectedIndex)
    const next = filterImages(items,search.value,filter.value,format.value,sort.selectedIndex)
    if (next.length !== matching.length || next.some((entry,i) => matching[i] !== entry)) {
      matching = next
      rows.replaceChildren(...matching.map(({item}) => item.row))
      if (!matching.length) rows.textContent = '没有匹配的图片'
    }
    showCount()
  }
  search.oninput = filter.onchange = sort.onchange = format.onchange = render
  // Group only this panel's pending local reads. Never retain filesystem facts across documents.
  void (async () => {
    const files = new Map<string, typeof items>()
    for (const entry of items) {
      const file = entry.file
      if (!file || /^(?:\\\\|\/\/)/.test(file)) continue
      const group = files.get(file) ?? []
      group.push(entry); files.set(file, group)
    }
    const pending = Array.from(files)
    for (let i = 0; i < pending.length; i += 8) {
      await Promise.all(pending.slice(i,i+8).map(async ([file, group]) => {
        const stat = await fs.promises.stat(file).catch(() => undefined)
        for (const {item, describe} of group) {
          item.missing = !stat?.isFile()
          if (stat && !item.missing) item.bytes = stat.size
          if (root.isConnected) describe()
        }
      }))
      if (!input.current()) return
    }
    if (pending.length && root.isConnected) render()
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
    const available = Array.from(root.querySelectorAll<HTMLButtonElement>('.ic-image-ops button, .ic-image-doc button')).filter(b => !b.disabled && b !== cancel)
    for (const b of available) b.disabled = true
    cancel.hidden = false; ops.hidden = false
    try { await run() }
    finally {
      for (const b of available) b.disabled = false
      cancel.hidden = true
      updateConversions(checked())
    }
  }
  const taskButton = (label: string, run: () => Promise<void>) => button(label, () => runTask(run))
  const copy = copies.closest('details')!
  const picture = button('复制图片', async () => {
    const selected = checked()
    if (selected.length !== 1) return report('请在当前列表中只选一张图片')
    const img = selected[0].resolve(renderedImages())
    if (!img) return report('无法核对图片位置，请检查源码或刷新')
    if (!img.complete || !img.naturalWidth || !img.naturalHeight) return report('图片尚未加载或不可用，无法复制')
    try {
      const message = await input.copyImage(img)
      if (live()) report(message)
    } catch {
      if (live()) report('复制图片失败，请重试')
    }
  }, false, copies)
  const address = (entry: typeof items[number]) => entry.file || (entry.item.source === '远程' ? entry.item.ref.resolved.decoded : '')
  const textButtons = ['Markdown 引用', '图片地址'].map((label, i) => button((i ? '复制' : '复制 ') + label, async () => {
    const selected = checked()
    if (!input.copyText || selected.length !== 1) return report('请在当前列表中只选一张图片')
    const {ref} = selected[0].item
    const text = i ? address(selected[0]) : lease.markdown.slice(ref.tokenStart, ref.tokenEnd)
    if (!text) return report('此图片没有可复制的地址')
    try {
      const message = await input.copyText(text, label)
      if (live()) report(message)
    } catch {
      if (live()) report('复制失败，请重试')
    }
  }, false, copies))
  for (const [action, label] of [['embed','文档内嵌'], ['extract','本地项目'], ['migrate','集中图库'], ['cloud','云端图库']] as const) {
    const control = button(label, async () => {
      const chosen = checked()
      if (!chosen.length || !chosen.every(e => supports(e, action))) return report('请核对当前选择，不能混合处理远程或其他来源')
      const targets = chosen.map(({item}) => item.ref.referenceId)
      await runTask(() => input.convert(action, {lease, targets, report}))
    }, input.locked, storage)
    control.dataset.action = action
  }
  type Ref = typeof refs[number]
  let retry: { action: 'upload' | 'download'; refs: Ref[] } | undefined
  const copyBatch = (action: 'upload' | 'download', rows = checked().map(row => row.item.ref)) => runTask(async () => {
    const visible = new Set(checked().map(row => row.item.ref))
    if (!input.copyResources || input.locked || !rows.length || rows.some(ref => !visible.has(ref))) return report('请重新选择当前列表中的图片。')
    const failed = await input.copyResources(action, rows, report)
    retry = failed.length ? { action, refs: failed } : undefined
  })
  const upload = input.copyResources && button('上传云端副本', () => copyBatch('upload'))
  const download = input.copyResources && button('下载本地副本', () => copyBatch('download'))
  const again = input.copyResources && button('重试失败项', () => retry && copyBatch(retry.action, retry.refs))
  const locate = input.reveal && button('打开所在目录', async () => {
    const selected = checked()
    if (selected.length === 1 && selected[0].file) report(await input.reveal!(selected[0].file))
  })
  const load = input.loadGallery && button('加载图库图片供显示和导出', () => runTask(async () => {
    const all = renderedImages()
    const rows = checked()
    if (!rows.length || rows.some(row => row.item.source !== '远程')) return report('请选择已连接图库中的图片。')
    await input.loadGallery!(rows.map(row => ({ url: row.item.ref.resolved.decoded, element: row.resolve(all) })),report)
    for (const row of rows) {
      const img = row.resolve(all)
      if (!img?.naturalWidth) continue
      row.item.missing = false
      row.describe()
    }
  }))
  function supports({item}: typeof items[number], action: string) {
    const remote = item.source === '远程' && !!input.remote
    if (item.missing && !remote) return false
    if (action === 'extract') return (remote || item.source === '内嵌' || item.source === '图库') && input.project !== null
    if (action === 'migrate') return (remote || item.source === '本地' || item.source === '内嵌') && input.library !== null
    if (action === 'cloud') return ['本地', '图库', '内嵌'].includes(item.source) && !!input.cloud?.()
    return remote || item.source === '本地' || item.source === '图库'
  }
  function updateConversions(chosen: typeof items) {
    group.hidden = !chosen.length || !input.copyResources && !input.reveal && !input.loadGallery
    const remoteOnly = !!chosen.length && chosen.every(row => row.item.source === '远程')
    if (upload) {
      upload.hidden = !chosen.length || !chosen.every(row => ['内嵌','本地','图库'].includes(row.item.source))
      upload.disabled = upload.hidden || input.locked || !cancel.hidden || !input.cloud?.()
      upload.title = input.locked ? '文档已锁定' : upload.disabled ? '请连接默认图库并启用 GitHub 上传，或等待当前任务结束' : '保留原稿路径'
    }
    if (download) {
      download.hidden = !remoteOnly
      download.disabled = input.locked || !cancel.hidden || !input.project
      download.title = input.locked ? '文档已锁定' : !input.project ? '请先配置项目目录' : '保留原稿路径，下载至项目目录'
    }
    if (again) again.hidden = !retry || !retry.refs.every(ref => chosen.some(row => row.item.ref === ref))
    if (locate) locate.hidden = chosen.length !== 1 || !chosen[0].file
    if (load) load.hidden = !remoteOnly
    let available = false
    for (const control of storage.querySelectorAll('button')) {
      const supported = !input.locked && !!chosen.length && chosen.every(e => supports(e,control.dataset.action!))
      control.hidden = !supported
      control.disabled = !supported || !cancel.hidden
      if (supported) available = true
    }
    const menu = storage.closest('details')!
    menu.hidden = !available
    if (!available) menu.open = false
    const one = chosen.length === 1 ? chosen[0] : undefined
    picture.hidden = !one || one.item.missing
    textButtons[0].hidden = !one || !input.copyText
    textButtons[1].hidden = textButtons[0].hidden || !one || !address(one)
    copy.hidden = picture.hidden && textButtons[0].hidden
    if (copy.hidden) copy.open = false
    ops.hidden = cancel.hidden && !available && copy.hidden
    if (cancel.hidden && chosen.length > 1 && !available) report(input.locked ? '文档已锁定' : '请筛选可转换的同类图片，远程操作见文档菜单')
  }
  const group = more.querySelector('strong')!
  const docGroup = document.createElement('strong')
  docGroup.textContent = '整个文档'
  const batch = document.createElement('div')
  batch.className = 'ic-image-batch'
  more.append(docGroup, batch)
  if (input.gallery) button('打开图库管理', input.gallery)
  taskButton('单文件分享', input.share)
  button('导出资源包', input.package)
  taskButton('接收资源包', input.receive)
  taskButton('固定离线图片', input.pin)
  taskButton('离线工作副本', input.offline)
  more.append(document.createElement('hr'))
  taskButton('整项目图库迁移', input.projectMigration)
  const cancel = button('取消转换', input.cancel, false, ops)
  cancel.hidden = true
  render()
  return root
}
