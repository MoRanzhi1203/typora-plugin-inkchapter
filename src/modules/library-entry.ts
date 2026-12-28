import { projectAccess } from '../image-management/project-access'
import { globalPolicy } from '../image-management/global-image-policy'
import { policyEditor } from '../image-management/image-policy-edit'
import { ImageDocumentScopeService } from '../image-management/image-document-scope-service'
import { ImageScopeStore } from '../image-management/image-scope-store'
import { storageReader } from '../image-management/library-overview'
import { SettingTab } from '@typora-community-plugin/core'
import { pathToFileURL } from 'url'
import type { ModuleScope } from '../core/module-runtime'
import type { PackageFeature, PackageHost } from './package-host'
import { resolveImageSettings } from '../image-management/image-settings'
import { bindImageHostDataDirectory, resolveImageDataPaths } from '../image-management/image-data-paths'
import { libraryReadMessage } from '../image-management/local-library'
import type { LibraryFile, LocalLibrary } from '../image-management/local-library'
import './library.scss'

const pageSize = 24
function button(title: string, action: () => void) {
  const el = document.createElement('button')
  el.type = 'button'
  el.textContent = title
  el.onclick = action
  return el
}

/** Thumbnails and index updates are confined to this page. */
class LibraryPage extends SettingTab {
  get name() { return '本地图库' }
  private session?: AbortController
  private seq = 0
  constructor(private host: PackageHost, private scope: ModuleScope, private dataDirectory: () => string) { super() }
  onhide() {
    this.session?.abort()
    this.session = undefined
    this.seq++
    this.containerEl.replaceChildren()
  }
  onshow() {
    this.onhide()
    const session = this.session = new AbortController()
    const { settings, app } = this.host
    const dataDir = app.config.dataDir
    const current = () => !session.signal.aborted && !this.scope.signal.aborted && dataDir === app.config.dataDir
    const notice = document.createElement('div')
    notice.setAttribute('role', 'status')
    const controls = document.createElement('div'), results = document.createElement('div')
    controls.className = 'ic-library-controls'
    results.className = 'ic-library-grid'
    this.containerEl.classList.add('ic-local-library')
    const search = document.createElement('input')
    search.type = 'search'
    search.placeholder = '搜索图片文件名'
    search.setAttribute('aria-label', search.placeholder)
    let page = 0, rows: LibraryFile[] = [], library: LocalLibrary | undefined
    const run = (work: () => Promise<void>) => {
      if (!current()) return
      void this.scope.run(work).catch(error => {
        if (current()) notice.textContent = libraryReadMessage(error) ??
          (error instanceof Error && /^[一-龥]/.test(error.message) ? error.message : '操作未完成，请检查图库标记、索引和目录权限。')
      })
    }
    const previous = button('上一页', () => { page--; draw() })
    const next = button('下一页', () => { page++; draw() })
    const draw = () => {
      const token = ++this.seq, owner = library
      const valid = () => current() && token === this.seq
      results.replaceChildren()
      if (!owner) return
      const filter = search.value.trim().toLowerCase()
      const matching = rows.filter(row => row.name.toLowerCase().includes(filter))
      const total = Math.max(1, Math.ceil(matching.length / pageSize))
      page = Math.max(0, Math.min(page, total - 1))
      previous.disabled = page === 0
      next.disabled = page + 1 === total
      notice.textContent = matching.length + ' 张图片 · 第 ' + (page + 1) + ' / ' + total + ' 页'
      for (const item of matching.slice(page * pageSize, (page + 1) * pageSize)) {
        const tile = document.createElement('div'), name = document.createElement('span')
        const preview = document.createElement('img')
        preview.alt = item.name
        preview.loading = 'lazy'
        name.textContent = item.name
        name.title = item.name
        const check = button(item.indexed ? '校验' : '收录', () => run(async () => {
          check.disabled = true
          try {
            const message = await owner.check(item, !item.indexed, valid)
            if (!valid()) return
            item.indexed = true
            check.textContent = '校验'
            notice.textContent = item.name + ' · ' + message
          } finally { if (valid()) check.disabled = false }
        }))
        tile.append(preview, name, check)
        results.append(tile)
        void owner.resolve(item).then(file => {
          if (valid()) preview.src = pathToFileURL(file).href
        }, () => { if (valid()) preview.alt = '文件已变化，请刷新' })
      }
    }
    search.oninput = () => { page = 0; draw() }
    const refresh = button('刷新', () => this.onshow())
    const choose = button('选择已有图库', () => run(async () => {
      const { pickFolderNative } = await import('../infrastructure/folder-picker')
      if (!current()) return
      const root = await pickFolderNative({ description: '选择已有墨章图库（不会移动原有文件）' })
      if (!root || !current()) return
      const { checkedLibrary } = await import('../image-management/local-library')
      await checkedLibrary(root)
      if (!current()) return
      notice.textContent = '切换至 ' + root + '？仅更新图库配置，原有资源不会迁移。'
      const confirm = button('使用此图库', () => run(async () => {
        const { resolveImageSettings } = await import('../image-management/image-settings')
        await checkedLibrary(root)
        if (!current() || !confirm.isConnected) return
        const raw = settings.get('image')
        settings.set('image', { ...resolveImageSettings(raw), ...raw, globalLibrary: { mode: 'archive', root } })
        this.onshow()
      }))
      notice.append(confirm, button('取消', () => this.onshow()))
    }))
    controls.append(search, choose, refresh, previous, next)
    previous.disabled = next.disabled = true
    this.containerEl.append(controls, notice, results)
    run(async () => {
      const { resolveImageSettings } = await import('../image-management/image-settings')
      const cfg = resolveImageSettings(settings.get('image'))
      if (!current()) return
      if (!cfg.enabled || cfg.globalLibrary.mode === 'off') throw Error('LIBRARY_DISABLED')
      if (!cfg.globalLibrary.root) throw Error('LIBRARY_NOT_INITIALIZED')
      const { resolveImageDataPaths } = await import('../image-management/image-data-paths')
      const { LocalLibrary } = await import('../image-management/local-library')
      if (!current()) return
      const paths = resolveImageDataPaths(this.dataDirectory(), { settings: cfg })
      library = new LocalLibrary(cfg.globalLibrary.root, paths.assetIndexFile)
      rows = await library.list(session.signal)
      if (current()) draw()
    })
  }
}

export const activate: PackageFeature = (host, scope) => {
  const dir = host.app.config.dataDir
  const dataDirectory = bindImageHostDataDirectory(() => host.app.config.dataDir)
  const service = new ImageDocumentScopeService({
    getActiveDocumentPath:() => !scope.signal.aborted && host.app.config.dataDir === dir ? host.app.workspace.activeFile ?? null : null,
    getGlobalSettings:() => resolveImageSettings(host.settings.get('image')),
    store:new ImageScopeStore({ dataRoot:resolveImageDataPaths(dataDirectory()).dataRoot }),
  })
  scope.provide('library.migration',projectAccess(host.app.workspace))
  scope.provide('library.policy',policyEditor(service,() => {},globalPolicy(host.configuration,dataDirectory)))
  scope.provide('library.overview',storageReader(dataDirectory,() => host.settings.get('image')))
  scope.provide('library.folder', () => {
    const config = host.settings.get('image')?.globalLibrary
    if (scope.signal.aborted || !config || !['archive', 'index'].includes(config.mode)) return
    return config.root
  })
  scope.provide('library.list', () => {
    const cfg = resolveImageSettings(host.settings.get('image'))
    const { root, mode } = cfg.globalLibrary
    if (scope.signal.aborted || !root || mode === 'off') return
    const index = resolveImageDataPaths(dataDirectory(), { settings: cfg }).assetIndexFile
    return { root, index, async open() {
      const { LocalLibrary } = await import('../image-management/local-library')
      if (scope.signal.aborted || host.settings.get('image')?.globalLibrary?.root !== root) throw Error('LIBRARY_CHANGED')
      return new LocalLibrary(root,index)
    }, async list(signal: AbortSignal) {
      const { LocalLibrary } = await import('../image-management/local-library')
      if (scope.signal.aborted || signal.aborted || host.settings.get('image')?.globalLibrary?.root !== root) throw Error('LIBRARY_CHANGED')
      return new LocalLibrary(root, index).list(signal)
    } }
  })
  const view = new LibraryPage(host, scope, dataDirectory)
  scope.own(host.home.addPage({ id: 'library', title: view.name, view }))
}
