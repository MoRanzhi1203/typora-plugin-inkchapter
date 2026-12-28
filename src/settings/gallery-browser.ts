import { imageBatch, transferMessage } from '../image-management/image-batch'
import { galleryDirectory, galleryLabel, galleryObjectUrl, galleryPath, transferGalleryItem } from '../image-management/gallery-transfer'
import type { GalleryContext, GalleryItem } from '../image-management/gallery-transfer'
import type { Repository } from '../image-management/github-resources'
import { readLocal } from '../image-management/image-inline'
import { pickImageFileNative } from '../image-management/image-file-picker'
import { libraryReadMessage } from '../image-management/local-library'

export type GalleryAction = '复制引用' | '复制图片' | '插入文末' | '打开所在目录'
export interface GalleryHost extends GalleryContext {
  confirm(message: string): boolean
  act(action: GalleryAction, item: GalleryItem, cloud: boolean, current: () => boolean): Promise<string>
}
export function openGallery(root: HTMLElement, ctx: GalleryHost) {
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, parent: HTMLElement, text = '') => {
    const child = document.createElement(tag)
    child.textContent = text
    parent.append(child)
    return child
  }
  const button = (parent: HTMLElement, label: string, click: () => void) => {
    const b = el('button', parent, label)
    b.type = 'button'
    b.onclick = click
    return b
  }
  const repos = ctx.settings.remoteProfiles.flatMap(profile => {
    const repo = ctx.session?.selected(profile)
    return repo ? [repo] : []
  })
  root.replaceChildren()
  root.classList.add('ic-gallery')
  const top = el('div', root), filters = el('div', root), grid = el('div', root), pages = el('div', root)
  const tools = el('div', root), report = el('output', root), errors = el('div', root)
  grid.className = 'ic-gallery-items'
  report.setAttribute('aria-live','polite')
  let cloud = false, parts: string[] = [], page = 0, busy = false, closed = false
  let scope = new AbortController(), batch: AbortController | undefined
  let rows: GalleryItem[] = [], folders: string[] = [], listed = false
  const selected = new Set<GalleryItem>(), states = new Map<GalleryItem,string>(), previews = new Set<string>()
  const current = () => !closed && root.isConnected && ctx.current()
  const release = () => { for (const url of previews) URL.revokeObjectURL(url); previews.clear() }
  const close = () => { closed = true; scope.abort(); batch?.abort(); release(); root.replaceChildren(); root.classList.remove('ic-gallery') }
  const local = button(top, '本地图库', () => switchTab(false)), remote = button(top, '云端图库', () => switchTab(true))
  const picker = el('select', top)
  picker.setAttribute('aria-label','当前云端图库')
  for (const repo of repos) picker.add(new Option(galleryLabel(repo), repo.profile.remoteProfileId))
  const preferred = repos.findIndex(r => r.profile.remoteProfileId === ctx.settings.defaultRemoteProfileId)
  if (preferred >= 0) picker.selectedIndex = preferred
  let targetId = ctx.settings.defaultRemoteProfileId
  let resultTarget: Repository | undefined
  const source = () => cloud ? repos[picker.selectedIndex] : undefined
  picker.onchange = () => switchTab(true)
  const back = button(top,'上一级', () => { parts.pop(); void load() })
  button(top,'刷新', () => void load())
  button(top,'关闭图库',close)
  const location = el('small', root)
  root.insertBefore(location, filters)
  const search = el('input', filters), format = el('select', filters)
  search.type = 'search'; search.placeholder = '搜索当前目录文件名'
  format.setAttribute('aria-label','图片格式')
  for (const ext of ['', 'png', 'jpg', 'gif', 'webp', 'svg', 'bmp']) format.add(new Option(ext || '全部格式', ext))
  search.oninput = format.onchange = () => { page = 0; draw() }
  const previous = button(pages,'上一页', () => { page--; draw() }), count = el('small',pages)
  const next = button(pages,'下一页', () => { page++; draw() })
  const cancel = button(root,'取消任务', () => batch?.abort())
  cancel.hidden = true
  const matches = () => rows.filter(row => row.name.toLowerCase().includes(search.value.trim().toLowerCase()) &&
    (!format.value || row.name.toLowerCase().replace(/\.jpeg$/, '.jpg').endsWith('.' + format.value)))
  function switchTab(value: boolean) {
    cloud = value; parts = []; search.value = format.value = ''; void load()
  }
  async function load() {
    scope.abort(); scope = new AbortController()
    const { signal } = scope
    page = 0; rows = []; folders = []; listed = false; selected.clear(); states.clear(); errors.replaceChildren()
    local.setAttribute('aria-pressed', String(!cloud)); remote.setAttribute('aria-pressed', String(cloud))
    picker.hidden = !cloud || !repos.length; back.disabled = !parts.length
    const repo = source()
    location.textContent = (repo ? galleryPath(repo) : cloud ? '云端图库' : ctx.settings.globalLibrary.root) + (parts.length ? '/' + parts.join('/') : '')
    draw(); report.textContent = '正在读取当前目录…'
    if (cloud && !repo) { report.textContent = '请先在图床设置中连接云端图库。'; return }
    try {
      const data = await galleryDirectory(ctx, repo, parts.slice(), signal)
      if (signal.aborted || !current()) return
      rows = data.files; folders = data.folders; listed = true; draw()
      report.textContent = rows.length || folders.length ? '' : '当前目录为空。'
    } catch (e) { if (!signal.aborted && current()) report.textContent = libraryReadMessage(e) ?? transferMessage(e) }
  }
  function draw() {
    release(); grid.replaceChildren()
    const found = matches(), entries = [...folders.filter(f => f.toLowerCase().includes(search.value.trim().toLowerCase())), ...found]
    const total = Math.max(1, Math.ceil(entries.length / 24))
    page = Math.max(0, Math.min(total-1, page))
    previous.disabled = !page; next.disabled = page+1 >= total
    count.textContent = !listed ? '' : !entries.length && (rows.length || folders.length)
      ? '当前目录无匹配结果' : found.length + ' 张 · ' + (page+1) + '/' + total
    for (const item of entries.slice(page*24, page*24+24)) {
      if (typeof item === 'string') {
        button(grid,'目录 · ' + item, () => { parts.push(item); search.value = ''; void load() })
        continue
      }
      const row = el('div',grid), checkbox = el('input',row)
      checkbox.type = 'checkbox'; checkbox.checked = selected.has(item); checkbox.setAttribute('aria-label', item.name)
      checkbox.onchange = () => { if (checkbox.checked) selected.add(item); else selected.delete(item); actions() }
      const thumb = button(row,'预览', () => {
        thumb.disabled = true
        void item.read(true).then(image => {
          if (!current() || !thumb.isConnected) return
          const url = galleryObjectUrl(image)
          previews.add(url); thumb.replaceChildren()
          const img = el('img',thumb); img.alt = item.name; img.src = url
        }).catch(e => { if (current() && thumb.isConnected) { thumb.disabled = false; report.textContent = transferMessage(e) } })
      })
      const name = el('span',row,item.name); name.title = item.address
      const metadata = el('small',row,states.get(item) ?? '未检查')
      metadata.title = item.size + ' 字节'
    }
    actions()
  }
  function actions() {
    tools.replaceChildren()
    const chosen = matches().filter(row => selected.has(row)), repo = source()
    el('small',tools,'已选 ' + chosen.length + ' 张')
    if (!cloud && listed) button(tools,'导入图片', () => void run(async () => {
      const file = await pickImageFileNative({ description: '导入本地集中图库' })
      if (!file || !current()) return '已取消导入'
      const item = { name: '', size: 0, address: file, read: () => readLocal(file) }
      const result = await transferGalleryItem(ctx, item, undefined, undefined, 'copy', batch!.signal)
      if (current()) { parts = []; await load() }
      return result + '到图库根目录'
    }))
    if (!chosen.length) return
    if (repo) button(tools,'下载到本地图库', () => transfer(chosen, repo))
    const targets = repos.filter(r => !repo || r.id !== repo.id)
    if (targets.length) {
      const target = el('select',tools); target.setAttribute('aria-label','目标云端图库')
      for (const r of targets) target.add(new Option(galleryLabel(r), r.profile.remoteProfileId))
      if (targetId && targets.some(r => r.profile.remoteProfileId === targetId)) target.value = targetId
      const dest = () => targets[target.selectedIndex]
      target.onchange = () => {
        targetId = target.value
        states.clear(); errors.replaceChildren(); report.textContent = ''; draw()
      }
      if (!dest()?.writable) el('small',tools,'目标图库只读')
      else if (ctx.settings.uploadService === 'github') button(tools, repo ? '跨仓复制' : '上传选中图片', () => transfer(chosen, repo, dest()))
      else el('small',tools,'请先启用 GitHub 上传服务')
      if (!repo) button(tools,'检查云端副本', () => transfer(chosen, repo, dest(), 'check'))
    } else if (!repo) el('small',tools,'请先连接云端图库')
    if (repo) button(tools,'检查本地副本', () => transfer(chosen, repo, undefined, 'check'))
    const conflicts = chosen.filter(item => states.get(item) === '内容不同')
    if (conflicts.length) {
      const keep = repo ? '保留本地' : '保留云端'
      el('small', tools, conflicts.length + ' 张内容不同，两端原件均不覆盖')
      for (const label of [keep, '跳过']) button(tools, label, () => {
        for (const item of conflicts) {
          selected.delete(item)
          if (label === keep) states.set(item, '已选择' + keep)
        }
        draw()
      })
      if (repo || ctx.settings.uploadService === 'github')
        button(tools, '另存副本', () => transfer(conflicts, repo, resultTarget, 'alternate'))
    }
    if (chosen.length !== 1) return
    for (const action of ['复制引用','复制图片','插入文末','打开所在目录'] as const) {
      if (repo && action === '打开所在目录') continue
      button(tools,action, () => void run(() => ctx.act(action, chosen[0], !!repo, () => current() && !batch?.signal.aborted)))
    }
  }
  async function run(work: () => Promise<string>) {
    if (busy || !current()) return
    busy = true; batch = new AbortController(); cancel.hidden = false
    const regions = [top,filters,grid,pages,tools,errors]
    for (const area of regions) area.setAttribute('inert','')
    errors.replaceChildren(); report.textContent = '正在处理…'
    try { const text = await work(); if (current()) report.textContent = text }
    catch (e) { if (current()) report.textContent = transferMessage(e) }
    finally {
      for (const area of regions) area.removeAttribute('inert')
      busy = false; batch = undefined; cancel.hidden = true
    }
  }
  function transfer(items: GalleryItem[], repo?: Repository, dest?: Repository, mode: 'copy' | 'check' | 'alternate' = 'copy') {
    const target = dest ? galleryLabel(dest) + ' · ' + galleryPath(dest) : ctx.settings.globalLibrary.root + '/images'
    const visibility = dest ? '图片将公开，' : ''
    const note = mode === 'alternate' ? '以内容哈希加 -copy 另存，保留两端原件。' : '按内容命名，保留来源，不修改文稿。'
    if (mode !== 'check' && !ctx.confirm(visibility + '复制 ' + items.length + ' 张图片到 ' + target + '？' + note)) return
    void run(async () => {
      if (resultTarget !== dest) states.clear()
      resultTarget = dest
      const { signal } = batch!
      const { failed, text } = await imageBatch(items, () => current() && !signal.aborted,
        item => transferGalleryItem(ctx, item, repo, dest, mode, signal, !!dest && mode !== 'check'),
        note => { report.textContent = note }, (item, status, error) => {
          states.set(item, status)
          if (error) el('small', errors, item.name + '：' + error)
        })
      if (current()) {
        draw()
        if (failed.length) button(errors,'重试失败项', () => transfer(failed, repo, dest, mode))
      }
      return text
    })
  }
  void load()
  return close
}
