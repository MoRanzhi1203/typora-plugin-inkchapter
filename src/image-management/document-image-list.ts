import { imageLocations, shareModes, locationNames, type ImagePolicy } from './image-settings'
import type { ImageSaveLocation, ImageShareMode } from './image-settings'
import type { ImageProof, saveImageCopies } from './gallery-transfer'
import * as fs from 'fs'
import { privateConversion } from './github-connection-test'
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

export interface ImagePanelPreferences {
  saveLocations?: Partial<Record<ImageSaveLocation, boolean>>
  search?: string
  source?: string
  format?: string
  sort?: number
  shareFromDisk?: boolean
}

// Draw only the editor's decoded pixels. Reusing an HTTPS src on a second img can
// repeat a request; cross-origin canvases are display-only (no readback/export).
function remoteThumbnail(img: HTMLImageElement) {
  const { naturalWidth: width, naturalHeight: height } = img
  if (!width || !height) return
  const scale = Math.min(1, 92 / width, 68 / height)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  canvas.setAttribute('aria-hidden', 'true')
  const context = canvas.getContext('2d')
  if (!context) return
  try { context.drawImage(img, 0, 0, canvas.width, canvas.height) }
  catch { return }
  return canvas
}

export function buildImageReferencePanel(input: {
  signal?: AbortSignal
  lease: SourceLease
  refs?: ReturnType<typeof parseMarkdownImageReferences>
  view?: DocumentObjectRegistry | null
  resources?: number
  policy?: ImagePolicy
  preferences?: ImagePanelPreferences
  library?: string | null
  project?: string | null
  cloud?: () => boolean
  cloudTarget?: () => ((url:string)=>boolean) | undefined
  privateCloud?: () => boolean
  recoverLocal?: boolean
  privateSource?: (url: string) => boolean
  remote?: boolean
  copyResources?(locations: ImageSaveLocation[], rows: ReturnType<typeof parseMarkdownImageReferences>,
    report: (text: string) => void, retry?: ReadonlyMap<string,ImageProof>): Promise<Awaited<ReturnType<typeof saveImageCopies>> | undefined>
  reveal?(file: string): Promise<string>
  loadGallery?(items: { url: string; element?: HTMLImageElement }[], report: (text: string) => void): Promise<void>
  locked: boolean
  onMissingFiles?(missing: ReadonlySet<string>): void
  current(): boolean
  copyImage(img: HTMLImageElement): Promise<string>
  copyText?(text: string, label: string): Promise<string>
  convert(action: 'embed' | 'extract' | 'migrate' | 'cloud', selection: ImageSelection): Promise<void>
  cancel(): void
  share(mode: ImageShareMode, disk: boolean, report: (message: string) => void): Promise<void>
  package(): void
  receive(): Promise<void>
  offline(): Promise<void>
  pin(): Promise<void>
  gallery?(): void
  projectMigration(): Promise<void>
}) {
  const { lease, preferences = {} } = input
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
      <details class="ic-image-save"><summary>保存至 ▾</summary><div class="ic-list-menu"></div></details>
      <details class="ic-image-storage"><summary></summary><div class="ic-list-menu"></div></details>
      <details class="ic-image-share"><summary>分享文档 ▾</summary><div class="ic-list-menu"></div></details>
      <details class="ic-image-copy"><summary>复制 ▾</summary><div class="ic-list-menu"></div></details>
    </div>`
  const search = root.querySelector('input')!
  const [filter, sort, format] = Array.from(root.querySelectorAll('select'))
  const rows = root.querySelector<HTMLElement>('.ic-image-rows')!
  const ops = root.querySelector<HTMLElement>('.ic-image-ops')!
  const [, more, saveRoot, storage, sharing, copies] = root.querySelectorAll<HTMLElement>('.ic-list-menu')
  const all = root.querySelector<HTMLInputElement>('.ic-list-count input')!
  const [count, selectedCount] = root.querySelectorAll('.ic-list-count span')
  const proofs = new Map<string,ImageProof>()
  const resources = input.resources ?? new Set(refs.map(ref => ref.rawDestination)).size
  const filtered = listFilter(root.querySelector('details')!, () => {
    filter.value = format.value = ''; sort.selectedIndex = 0; changeFilters()
  })
  for (const menu of Array.from(root.querySelectorAll('details'))) {
    menu.ontoggle = () => {
      if (menu.open) for (const other of Array.from(root.querySelectorAll('details'))) if (other !== menu) other.open = false
    }
  }
  const feedback = root.querySelector('output')!
  const report = (message: string) => {
    if (input.signal?.aborted) return
    if (!message.startsWith('已复制')) { feedback.textContent = message; return }
    const note = document.createElement('span')
    note.textContent = message
    feedback.replaceChildren(note)
    const fade = note.animate?.([{opacity:1}, {opacity:0}], {delay:1500, duration:100})
    if (fade) fade.onfinish = () => note.remove()
  }
  const live = () => input.current() || (report('文档已变化，请重新打开图片页'), false)
  const previews = new Map<Element, (visible: boolean) => void>()
  const cleanupThumbnails: (() => void)[] = []
  let observer: IntersectionObserver | undefined
  input.signal?.addEventListener('abort', () => {
    observer?.disconnect()
    observer = undefined
    for (const show of previews.values()) show(false)
    previews.clear()
    for (const cleanup of cleanupThumbnails.splice(0)) cleanup()
  }, {once: true})
  const watch = (button: HTMLElement, show: (visible: boolean) => void) => {
    if (input.signal?.aborted || typeof IntersectionObserver === 'undefined') return
    observer ??= new IntersectionObserver(entries => {
      if (input.signal?.aborted) return
      const live = root.isConnected && entries.some(e => e.isIntersecting) && input.current()
      for (const e of entries) previews.get(e.target)?.(live && e.isIntersecting)
    })
    previews.set(button, show)
    observer.observe(button)
  }
  const rowTemplate = document.createElement('div')
  rowTemplate.innerHTML = '<input type="checkbox"><button type="button" class="ic-image-locate"><img alt="" loading="lazy" referrerpolicy="no-referrer"><span></span><small></small></button>' +
    '<button type="button" aria-expanded="false" title="图片属性">⋯</button>'
  const statusTemplate = document.createElement('span')
  statusTemplate.className = 'ic-copy-state'
  function describeMark(mark:HTMLElement, key:ImageSaveLocation, state:ImageProof['copies'][ImageSaveLocation]) {
    const labels = { verified:'已验证', unknown:'未验证', missing:'不存在', failed:'失败' }
    mark.dataset.state = state
    mark.title = locationNames[key] + '：' + labels[state]
    mark.setAttribute('aria-label',mark.title)
  }
  if (input.copyResources) for (const key of imageLocations) {
    const mark = document.createElement('i')
    mark.textContent = {project:'项',gallery:'库',cloud:'云'}[key]
    describeMark(mark,key,'unknown')
    statusTemplate.append(mark)
  }
  if (input.copyResources) rowTemplate.querySelector('small')!.append(statusTemplate)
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
    const row = rowTemplate.cloneNode(true) as HTMLElement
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
    const label = document.createTextNode('')
    info.prepend(label)
    const marks = info.firstElementChild
    function describe() {
      const text = [source === '远程' ? '远端' : source, format, item.missing ? '不可用' : ''].filter(Boolean).join(' · ')
      if (label.data !== text) label.data = text
      const proof = proofs.get(ref.referenceId)
      // The cloned template already shows unknown until a copy has been checked.
      if (proof && marks) imageLocations.forEach((key,i) => {
        const state = proof.copies[key], mark = marks.children[i] as HTMLElement
        if (mark.dataset.state !== state) describeMark(mark,key,state)
      })
      const detail = row.querySelector('aside')
      if (!detail) return
      const bytes = proof?.size ?? item.bytes
      const size = bytes < 0 ? '' : bytes < 1024 ? bytes + ' B' : bytes < 1048576
        ? (bytes / 1024).toFixed(1) + ' KiB' : (bytes / 1048576).toFixed(1) + ' MiB'
      const used = refs.filter(r => proof ? proofs.get(r.referenceId)?.hash === proof.hash : r.rawDestination === ref.rawDestination).length
      detail.textContent = [img?.naturalWidth ? img.naturalWidth + ' × ' + img.naturalHeight + ' px' : '', size,
        '引用 ' + used + ' 处', fsPath, proof && 'SHA-256 ' + proof.hash,
        ...(proof ? Object.values(proof.addresses) : [])].filter(Boolean).join(' · ')
    }
    details.onclick = () => {
      const old = row.querySelector('aside')
      if (old) old.remove()
      else { row.append(document.createElement('aside')); describe() }
      details.setAttribute('aria-expanded', String(!old))
    }
    const preview = img?.naturalWidth && (img.currentSrc || img.src)
    if (img && source === '远程') {
      const clear = () => locate.querySelector('canvas')?.replaceWith(thumb)
      const paint = () => {
        clear()
        if (!img.isConnected || resolve(initial) !== img) return
        const canvas = remoteThumbnail(img)
        if (canvas) thumb.replaceWith(canvas)
        const missing = img.complete && !img.naturalWidth
        if (missing !== item.missing) {
          item.missing = missing
          describe()
          render(false)
        }
      }
      const loaded = () => {
        if (input.signal?.aborted) return
        if (row.isConnected && input.current()) paint()
        else clear()
      }
      watch(locate, visible => {
        if (visible) {
          img.addEventListener('load', loaded)
          img.addEventListener('error', loaded)
          paint()
        } else {
          img.removeEventListener('load', loaded)
          img.removeEventListener('error', loaded)
          clear()
        }
      })
    } else if (preview && /^(?:data:image\/|blob:|file:|typora:)/i.test(preview)) {
      thumb.onerror = () => { thumb.removeAttribute('src'); thumb.classList.add('is-unavailable') }
      cleanupThumbnails.push(() => { thumb.onerror = null })
      thumb.src = preview
    }
    describe()
    check.onchange = () => showCount()
    const project = input.project ? !!fsPath && isPathInside(input.project, fsPath) : input.project === undefined && item.source === '本地'
    return { item, describe, resolve, file: fsPath, project }
  })
  for (const type of new Set(items.map(({item}) => item.type))) format.add(new Option(type.toUpperCase(),type))
  search.value = preferences.search ?? ''
  filter.value = preferences.source ?? ''
  format.value = preferences.format ?? ''
  if (format.selectedIndex < 0) format.selectedIndex = 0
  sort.selectedIndex = preferences.sort ?? 0
  let matching: typeof items = []
  const checked = () => matching.filter(({item}) => item.check.checked)
  function showCount(resetFeedback = true) {
    const selected = checked()
    const total = items.reduce((n, {item}) => n + Number(item.check.checked), 0)
    const hidden = total - selected.length
    all.disabled = !matching.length
    all.checked = !!matching.length && selected.length === matching.length
    all.indeterminate = !!selected.length && !all.checked
    const complete = proofs.size === items.length && items.length > 0
    const distinct = complete ? new Set([...proofs.values()].map(p => p.hash)).size : resources
    count.textContent = matching.length !== items.length ? '显示' + matching.length + '/' + items.length + '张图片'
      : items.length + '张图片' + (complete || distinct !== items.length ? ' · ' + distinct + (complete ? '个资源' : '个地址') : '')
    selectedCount.textContent = total ? '已选' + total + '张' + (hidden ? '（隐藏' + hidden + '）' : '') : ''
    if (resetFeedback && cancel.hidden) report(hidden ? '仅处理当前可见的 ' + selected.length + ' 张' : '')
    updateConversions(selected)
  }
  all.onchange = () => {
    for (const {item} of matching) item.check.checked = all.checked
    showCount()
  }
  function render(resetFeedback = true) {
    filtered(!!filter.value || !!format.value || !!sort.selectedIndex)
    const next = search.value || filter.value || format.value || sort.selectedIndex
      ? filterImages(items,search.value,filter.value,format.value,sort.selectedIndex) : items
    if (next.length !== matching.length || next.some((entry,i) => matching[i] !== entry)) {
      matching = next
      rows.replaceChildren(...matching.map(({item}) => item.row))
      if (!matching.length) rows.textContent = '没有匹配的图片'
    }
    showCount(resetFeedback)
  }
  function changeFilters() {
    if (!live()) return
    preferences.search = search.value
    preferences.source = filter.value
    preferences.format = format.value
    preferences.sort = sort.selectedIndex
    render()
  }
  search.oninput = filter.onchange = sort.onchange = format.onchange = changeFilters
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
    let changed = false
    for (let i = 0; i < pending.length; i += 8) {
      await Promise.all(pending.slice(i,i+8).map(async ([file, group]) => {
        const stat = await fs.promises.stat(file).catch(() => undefined)
        if (input.signal?.aborted) return
        for (const {item, describe} of group) {
          const wasMissing = item.missing
          item.missing = !stat?.isFile()
          if (stat && !item.missing) item.bytes = stat.size
          if (wasMissing !== item.missing) changed = true
          if (root.isConnected && (wasMissing !== item.missing || item.row.querySelector('aside'))) describe()
        }
      }))
      if (!input.current()) return
    }
    if (root.isConnected && (changed || pending.length && sort.selectedIndex === 2)) render(false)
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
  const warning = document.createElement('div')
  warning.setAttribute('role', 'note')
  storage.append(warning)
  const menu = storage.closest('details')!
  const summary = menu.querySelector('summary')!
  const scope = (chosen: typeof items) => chosen.length ? chosen : matching.length === items.length ? items : []
  const destinations = [['cloud','云端链接'], ['embed','文档内嵌'], ['migrate','集中图库'], ['extract','项目目录']] as const
  function restrictions(rows: typeof items) {
    const ref = rows.find(({item}) => item.source === '远程' && input.privateSource?.(item.ref.resolved.decoded))?.item.ref
    const cloud = input.privateCloud?.() && rows.some(({item}) => item.source !== '远程')
    return { line: ref?.startLine, cloud }
  }
  function plan(rows: typeof items, action: typeof destinations[number][0], blocked: ReturnType<typeof restrictions>, targets?: string[]) {
    if (input.locked) return '文档已锁定'
    if (action === 'cloud' ? blocked.cloud : blocked.line && !input.recoverLocal) return '暂不支持私有库'
    let count = 0
    const target = action === 'cloud' ? input.cloudTarget?.() : undefined
    for (const {item, project} of rows) {
      const recover = item.missing && input.recoverLocal && !!item.ref.resolved.fsPath
      if (item.source === '异常' || (item.missing && item.source !== '远程' && !recover)) return '第 ' + item.ref.startLine + ' 行图片异常'
      if (!recover && (action === 'cloud' ? item.source === '远程' && (!target || target(item.ref.resolved.decoded)) : action === 'embed' ? item.source === '内嵌'
        : action === 'migrate' ? item.source === '图库' : project)) continue
      if (item.source === '远程' && !input.remote) return '请连接远程图库'
      count++
      targets?.push(item.ref.referenceId)
    }
    if (!count) return '已是目标'
    if (action === 'cloud' && !input.cloud?.()) return '请启用并连接默认图库'
    if (action === 'extract' && input.project === null) return '请配置项目目录'
    if (action === 'migrate' && input.library === null) return '请配置集中图库'
    return count
  }
  const controls = destinations.map(([action, label]) => {
    const control = button(label, async () => {
      const rows = scope(checked())
      if (!rows.length) return report('请先选择图片')
      const targets: string[] = []
      const result = plan(rows, action, restrictions(rows), targets)
      if (typeof result === 'string') return report(result)
      await runTask(() => input.convert(action, {lease, targets, report}))
    }, input.locked, storage)
    control.dataset.action = action
    const preferred = {cloud:'cloud',embed:'inline',migrate:'gallery',extract:'project'}[action]
    if (input.policy?.referenceMode === preferred) control.setAttribute('aria-current','true')
    return {control, action}
  })
  type Ref = typeof refs[number]
  const saveMenu = saveRoot.closest('details')!
  const saveLocations = preferences.saveLocations ??= {}
  const toggles = imageLocations.map(location => {
    const label = document.createElement('label'), box = document.createElement('input')
    box.type = 'checkbox'; box.value = location
    box.checked = saveLocations[location] ?? (input.policy ? input.policy.saveLocations.includes(location) : location === 'project')
    box.onchange = () => {
      if (!live()) return
      saveLocations[location] = box.checked
      updateConversions(checked())
    }
    label.append(box, locationNames[location]); saveRoot.append(label)
    return { location, box }
  })
  const note = document.createElement('small')
  note.textContent = '保留原图，不修改当前引用。'
  saveRoot.append(note)
  let retry: { locations: ImageSaveLocation[]; refs: Ref[]; proofs: ReadonlyMap<string,ImageProof> } | undefined
  const copyBatch = (locations: ImageSaveLocation[], rows = scope(checked()).map(row => row.item.ref), previous?: ReadonlyMap<string,ImageProof>) => runTask(async () => {
    const visible = new Set(scope(checked()).map(row => row.item.ref))
    if (!input.copyResources || input.locked || !rows.length || rows.some(ref => !visible.has(ref))) return report('请重新选择当前列表中的图片。')
    const result = await input.copyResources(locations, rows, report, previous)
    if (!result || !live()) return
    if (result.cancelled) return report(result.text)
    // A later save reports only the destinations it touched. Merge by confirmed content, never by filename.
    const updated = new Map<string,ImageProof>()
    for (const [id, proof] of result.proofs) {
      const last = proofs.get(id)
      if (locations.length && last?.hash === proof.hash) for (const key of imageLocations) {
        if (proof.copies[key] !== 'unknown' || locations.includes(key) && !previous) continue
        proof.copies[key] = last.copies[key]
        if (last.addresses[key]) proof.addresses[key] = last.addresses[key]
      }
      proofs.set(id, proof); updated.set(proof.hash,proof)
    }
    for (const [id, proof] of proofs) {
      const next = updated.get(proof.hash)
      if (next) proofs.set(id,next)
    }
    retry = result.failed.length ? {
      refs:result.failed, proofs:result.proofs,
      locations:locations.filter(key => result.failed.some(ref => result.proofs.get(ref.referenceId)?.copies[key] !== 'verified')),
    } : undefined
    for (const row of items) row.describe()
    showCount(); report(result.text)
  })
  const selectedLocations = () => toggles.filter(t => t.box.checked && !t.box.disabled).map(t => t.location)
  const save = button('保存副本', () => { const chosen = selectedLocations(); if (chosen.length) void copyBatch(chosen) }, false, saveRoot)
  const verify = button('核验资源', () => copyBatch([]), false, saveRoot)
  const again = button('重试失败项', () => retry && copyBatch(retry.locations, retry.refs, retry.proofs), false, saveRoot)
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
  function updateConversions(chosen: typeof items) {
    group.hidden = !chosen.length || !input.copyResources && !input.reveal && !input.loadGallery
    const remoteOnly = !!chosen.length && chosen.every(row => row.item.source === '远程')
    const rows = scope(chosen)
    saveMenu.hidden = !rows.length || !input.copyResources
    for (const {location,box} of toggles) {
      const available = location === 'cloud' ? input.cloud?.() : location === 'project' ? input.project : input.library
      box.disabled = !available || input.locked || !cancel.hidden
      box.parentElement!.title = available ? '' : location === 'cloud' ? '请启用并连接可写公开图库' : '请先配置目录'
    }
    save.disabled = !selectedLocations().length || !rows.length
    verify.disabled = input.locked || !cancel.hidden || !rows.length
    again.hidden = !retry || !retry.refs.every(ref => rows.some(row => row.item.ref === ref))
    if (locate) locate.hidden = chosen.length !== 1 || !chosen[0].file
    if (load) load.hidden = !remoteOnly
    const whole = rows.length === items.length
    const label = '引用方式 ▾'
    summary.title = (whole ? '全部' : '所选') + rows.length + ' 处，核验目标后更新引用'
    saveMenu.querySelector('summary')!.title = (whole ? '全部' : '所选') + rows.length + ' 处，保留当前引用'
    menu.hidden = !rows.length
    if (menu.hidden || summary.textContent !== label) menu.open = false
    summary.textContent = label
    const blocked = restrictions(rows)
    warning.hidden = !blocked.line && !blocked.cloud
    warning.textContent = warning.hidden ? '' : privateConversion +
      (blocked.line ? '第 ' + blocked.line + ' 行是私库图片。' + (input.recoverLocal ? '转换时只查找已验证的本地副本。' : '请只勾选其他图片。') : '') +
      (blocked.cloud ? '转为云端链接前，请将默认图库切换为公开库。' : '')
    for (const {control, action} of controls) {
      const result = plan(rows, action, blocked)
      control.disabled = !rows.length || typeof result === 'string' || !cancel.hidden
      const hint = typeof result === 'string' ? result : '更新 ' + result + ' 处'
      control.dataset.hint = hint
      control.title = typeof result === 'string' ? result : hint + '，保留 ' + (rows.length - result) + ' 处已有引用'
    }
    const one = chosen.length === 1 ? chosen[0] : undefined
    picture.hidden = !one || one.item.missing
    textButtons[0].hidden = !one || !input.copyText
    textButtons[1].hidden = textButtons[0].hidden || !one || !address(one)
    copy.hidden = picture.hidden && textButtons[0].hidden
    if (copy.hidden) copy.open = false
    ops.hidden = false
  }
  // Connections can change in gallery settings while this panel stays mounted.
  for (const details of [menu, saveMenu, more.closest('details')!]) {
    details.addEventListener('toggle', () => { if (details.open) updateConversions(checked()) })
  }
  const group = more.querySelector('strong')!
  const docGroup = document.createElement('strong')
  docGroup.textContent = '整个文档'
  const batch = document.createElement('div')
  batch.className = 'ic-image-batch'
  more.append(docGroup, batch)
  if (input.gallery) button('打开图库管理', input.gallery)
  const disk = document.createElement('select')
  disk.setAttribute('aria-label','分享内容来源')
  disk.add(new Option('当前编辑内容','editor')); disk.add(new Option('已保存版本','disk'))
  disk.value = preferences.shareFromDisk ? 'disk' : 'editor'
  disk.onchange = () => { if (live()) preferences.shareFromDisk = disk.value === 'disk' }
  sharing.append(disk)
  const shareNote = document.createElement('small')
  shareNote.textContent = '分享整篇文档，生成独立副本。'
  sharing.append(shareNote)
  for (const mode of Object.keys(shareModes) as ImageShareMode[]) {
    const choose = button(shareModes[mode], () => runTask(() => input.share(mode,disk.value === 'disk',report)),false,sharing)
    choose.dataset.share = mode
    if (mode === input.policy?.shareMode) choose.setAttribute('aria-current','true')
    if (mode === 'mixed') choose.title = '优先复用公开图片，其余内嵌，不上传新图片'
  }
  button('项目副本（保留远程链接）',input.package)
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
