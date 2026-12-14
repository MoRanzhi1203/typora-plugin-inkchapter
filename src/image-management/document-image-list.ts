import * as fs from 'fs'
import * as path from 'path'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import { parseMarkdownImageReferences } from './image-asset-model'
import { adjacentImageCaption } from './image-properties'

export interface ImageSelection {
  lease: SourceLease
  targets: string[]
  report: (message: string) => void
}

export function buildImageReferencePanel(input: {
  lease: SourceLease
  locked: boolean
  current(): boolean
  convert(action: 'embed' | 'extract' | 'migrate', selection: ImageSelection): Promise<void>
  cancel(): void
  share(): void
  package(): void
}) {
  const { lease } = input
  const refs = parseMarkdownImageReferences(lease.markdown, lease.key)
  const root = document.createElement('section')
  root.className = 'inkchapter-document-images'
  root.innerHTML = `<div><input type="search" placeholder="搜索图名、文件名" aria-label="搜索图片">
    <select aria-label="来源"><option value="">全部来源</option><option>本地</option><option>内嵌</option><option>远程</option><option>异常</option></select>
    <select aria-label="排序"><option>文档顺序</option><option>名称</option><option>体积</option></select>
    <select aria-label="图片格式"><option value="">全部格式</option></select></div>
    <div class="ic-image-rows"></div><div class="ic-image-ops"></div><output aria-live="polite"></output>`
  const search = root.querySelector('input')!
  const [filter, sort, format] = Array.from(root.querySelectorAll('select'))
  const rows = root.querySelector<HTMLElement>('.ic-image-rows')!
  const ops = root.querySelector<HTMLElement>('.ic-image-ops')!
  const report = (message: string) => { root.querySelector('output')!.textContent = message }
  const live = () => input.current() || (report('文档已变化，请重新打开图片页'), false)
  const images = () => Array.from(document.querySelectorAll<HTMLImageElement>('#write .md-image img'))
  const initial = images()
  const items = refs.map((ref, i) => {
    const { kind, fsPath, decoded } = ref.resolved
    const embedded = kind === 'data'
    const source = embedded ? '内嵌' : fsPath ? '本地' : /^https?:/i.test(decoded) ? '远程' : '异常'
    const caption = adjacentImageCaption(lease.markdown, ref)
    const title = caption ? caption.label + caption.before : ref.altText || (fsPath && path.basename(fsPath)) || `图片 ${i + 1}`
    const mime = embedded ? /^data:image\/([\w+.-]+)/i.exec(decoded)?.[1] : path.extname(decoded.split(/[?#]/)[0]).slice(1)
    const resolve = (all: HTMLImageElement[]) => {
      const img = all[i]
      const raw = img?.closest('.md-image')?.getAttribute('data-src') || img?.getAttribute('src')
      return all.length === refs.length && raw && (raw === decoded || raw === ref.rawDestination) ? img : undefined
    }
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
      const target = resolve(images())
      if (!target) return report('无法核对图片位置，请检查源码或刷新')
      target.scrollIntoView({block:'center'})
      target.animate?.([{outline:'2px solid currentColor'}, {outline:'2px solid transparent'}], 1200)
    }
    const info = document.createElement('small')
    const type = (mime || '未知').toLowerCase().replace(/^jpg$/,'jpeg').replace(/^svg\+xml$/,'svg')
    const item = { row, ref, source, title, check, type, bytes: -1, missing: !!img?.complete && !img.naturalWidth }
    function describe() {
      info.textContent = [source, mime?.slice(0, 10), img?.naturalWidth ? `${img.naturalWidth}×${img.naturalHeight}` : '',
        item.bytes >= 0 ? `${item.bytes} B` : '', item.missing ? '不可用' : ''].filter(Boolean).join(' · ')
    }
    if (embedded) {
      const payload = decoded.slice(decoded.indexOf(',') + 1)
      item.bytes = Math.floor(payload.replace(/=+$/, '').length * .75)
    }
    describe()
    row.append(check, thumb, locate, info)
    check.onchange = () => showCount()
    return { item, describe, file: fsPath }
  })
  for (const type of new Set(items.map(({item}) => item.type))) format.add(new Option(type.toUpperCase(),type))
  let matching: typeof items = []
  function showCount() {
    report(`选中 ${items.filter(({item}) => item.check.checked).length} / ${refs.length} 处引用`)
  }
  function render() {
    const query = search.value.toLocaleLowerCase()
    matching = items.filter(({item, file}) => (!format.value || format.value === item.type) && (!filter.value || filter.value === item.source ||
      (filter.value === '异常' && item.missing)) && `${item.title} ${file ? path.basename(file) : ''}`.toLocaleLowerCase().includes(query))
    if (sort.selectedIndex === 1) matching.sort((a,b) => a.item.title.localeCompare(b.item.title))
    if (sort.selectedIndex === 2) matching.sort((a,b) => b.item.bytes - a.item.bytes)
    rows.replaceChildren(...matching.map(({item}) => item.row))
  }
  search.oninput = filter.onchange = sort.onchange = format.onchange = render
  render()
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
        describe()
      }))
      if (!root.isConnected) return
    }
    if (sort.selectedIndex === 2 || filter.value === '异常') render()
  })()
  function button(text: string, run: () => void, disabled = false) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = text
    b.disabled = disabled
    b.onclick = () => { if (live()) run() }
    ops.append(b)
    return b
  }
  button('全选当前', () => {
    const select = matching.some(({item}) => !item.check.checked)
    for (const {item} of matching) item.check.checked = select
    showCount()
  })
  for (const action of ['embed','extract'] as const) {
    for (const all of [false,true]) {
      button((action === 'embed' ? '内嵌' : '提取') + (all ? '全部' : '选中'), async () => {
        const source = action === 'embed' ? '本地' : '内嵌'
        const chosen = items.filter(({item}) => all ? item.source === source : item.check.checked)
        if (!chosen.length) return report(`请先选择${source}图片`)
        if (chosen.some(({item}) => item.source !== source)) return report(`本次只能处理${source}图片，请调整选区`)
        if (all && action === 'embed' && items.some(({item}) => !['本地','内嵌'].includes(item.source)))
          return report('仍有远程或异常引用，请先下载、修复或选择本地图片')
        cancel.hidden = false
        try { await input.convert(action, {lease, targets: chosen.map(({item}) => item.ref.referenceId), report}) }
        finally { cancel.hidden = true }
      }, input.locked)
    }
  }
  button('迁移选中至当前图库', async () => {
    const chosen = items.filter(({item}) => item.check.checked)
    if (!chosen.length || chosen.some(({item}) => item.source !== '本地')) return report('请选择要迁移的本地图片')
    cancel.hidden = false
    try { await input.convert('migrate', {lease, targets: chosen.map(({item}) => item.ref.referenceId), report}) }
    finally { cancel.hidden = true }
  }, input.locked)
  button('单文件分享', input.share)
  button('资源包', input.package)
  const cancel = button('取消转换', input.cancel)
  cancel.hidden = true
  report(`共 ${refs.length} 处引用`)
  return root
}
