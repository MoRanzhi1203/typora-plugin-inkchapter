import type { ImageAssetService } from '../image-management/image-asset-service'
import { previewLibraryMigration } from '../image-management/image-path-migration'
import { openGallery } from './gallery-browser'
import { libraryReadMessage } from '../image-management/local-library'
import type { GalleryHost } from './gallery-browser'
/**
 * 墨章「图片管理」设置页 = 首次初始化向导 + 日常配置入口。
 *
 * 设计：
 * - 未初始化时，页面顶部明确提示，并提供「校验目录 → 初始化图库」流程。
 * - 初始化完成后才写入 `initialized: true`，在此之前不改动任何磁盘内容。
 * - 远程图床可选；Token 通过密码输入框保存到系统安全存储，不回填、不写设置。
 */
import { checkboxGroup } from '../utils/ui-interaction'
import { SettingTab } from '@typora-community-plugin/core'
import {
  resolveImageSettings,
  removeRemoteProfile,
  upsertRemoteProfile,
  validateRemoteProfile,
  type ImageCompressionMode,
  type ImageNamingStrategy,
  type ImageReferenceMode,
  type ImageRemoteProfile,
  type ImageSettings,
  imagePolicy, locationNames, referenceNames, shareModes, type ImageShareMode,
  type ImageUploadService,
} from '../image-management/image-settings'
import {
  resolveCredentialReferenceId,
  type ImageCredentialStatus,
} from '../image-management/image-credential-store'
import { githubErrorMessage, type GitHubConnectionTestResult } from '../image-management/github-connection-test'
import type { InitializeImageLibraryResult, LibraryInspection } from '../image-management/image-library-inspection'
import { resolveImageDataPaths } from '../image-management/image-data-paths'
import type { ImageLibraryCenterRow, ImageLibraryView } from '../image-management/image-library-center'
import type { ImageScopeContext } from '../image-management/image-document-scope-service'
import type { ImageScopeOverrides } from '../image-management/image-scope-settings'
import { preserveSettingsScroll } from './settings-scroll'

const DEFAULT_REMOTE_PROFILE_ID = 'github-default'

export interface ImageManagementSettingTabHost {
  gallery?(): GalleryHost | undefined
  migration?(): { assets: ImageAssetService; references(root: string): number | null } | undefined
  githubSession?(): import('../image-management/github-image-session').GitHubImageSession | undefined
  read(): ImageSettings
  write(next: ImageSettings): void
  inspect(path: string): Promise<LibraryInspection>
  initialize(path: string, options: { allowNonEmpty: boolean }): Promise<InitializeImageLibraryResult>
  pickDirectory(initialDirectory: string): Promise<string | null>
  confirm(message: string): boolean
  notify(message: string, kind?: 'info' | 'error'): void
  /** 插件私有数据目录，用于展示有效路径。 */
  getDataPath(): string
  /** 只读统计目录占用；失败返回 null。 */
  inspectUsage(path: string): Promise<{ fileCount: number; totalBytes: number } | null>
  /** 四视图图库中心数据；未就绪时返回空数组。 */
  getLibraryCenter(): Promise<ImageLibraryView[]>
  /** 手动上传单张本地图片（不修改 Markdown）。 */
  uploadLocalImage(): Promise<void>
  /** 查询安全存储中的凭据状态；不返回 Token。 */
  getCredentialStatus(referenceId: string): Promise<ImageCredentialStatus>
  /** 保存/替换 Token；成功后才允许启用 GitHub 上传。 */
  saveCredential(referenceId: string, token: string): Promise<{ ok: boolean; code?: string }>
  /** 删除 Token；失败时返回稳定错误码。 */
  deleteCredential(referenceId: string): Promise<{ ok: boolean; code?: string }>
  /** 只读连接测试；不创建远程文件。 */
  testConnection(profile: ImageRemoteProfile): Promise<GitHubConnectionTestResult>
  /** V5.0 — 当前文档 / 文件夹的图片作用域上下文。 */
  getScopeContext(): Promise<ImageScopeContext>
  setDocumentScope(overrides: ImageScopeOverrides, context: ImageScopeContext): Promise<void>
  setFolderScope(overrides: ImageScopeOverrides, context: ImageScopeContext): Promise<void>
  clearDocumentScope(context: ImageScopeContext): Promise<void>
  clearFolderScope(context: ImageScopeContext): Promise<void>
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return '未知'
  const gb = bytes / (1024 * 1024 * 1024)
  if (gb >= 1) return `${gb.toFixed(1)} GB`
  return `${(bytes / (1024 * 1024)).toFixed(0)} MB`
}

function inspectionMessage(inspection: LibraryInspection): string {
  switch (inspection.code) {
    case 'EMPTY_PATH':
      return '请先填写或选择本地图库目录。'
    case 'INVALID_PATH':
      return '路径无效：必须是绝对路径，且不能包含 .. 片段。'
    case 'DRIVE_MISSING':
      return `磁盘不存在：${inspection.normalizedPath ?? ''}`
    case 'NOT_A_DIRECTORY':
      return '目标已存在但不是文件夹。'
    case 'NOT_WRITABLE':
      return '目录不可写，请检查权限后重试。'
    case 'PATH_MISSING':
      return '目录尚不存在；点击「初始化图库」可创建（将先检查磁盘与权限）。'
    case 'EXISTING_LIBRARY':
      return `已存在墨章图库：${inspection.normalizedPath ?? ''}（可直接接管）。`
    case 'DIRECTORY_NOT_EMPTY':
      return `目录非空（${inspection.entryCount ?? '?'} 项），且不是墨章图库；接管前需要确认。`
    case 'READY':
      return `目录可用：${inspection.normalizedPath ?? ''}（可用空间 ${formatBytes(inspection.freeBytes)}）。`
    default:
      return '未知状态。'
  }
}

function inspectionDetails(inspection: LibraryInspection): string {
  const parts: string[] = []
  if (inspection.entryCount !== null) parts.push(`现有条目 ${inspection.entryCount}`)
  if (inspection.writable !== null) parts.push(inspection.writable ? '可写' : '不可写')
  parts.push(`可用空间 ${formatBytes(inspection.freeBytes)}`)
  return parts.join(' · ')
}

export class ImageManagementSettingTab extends SettingTab {
  get name(): string {
    return '墨章 · 图片'
  }

  private moving?: AbortController
  private libraryPathDraft = ''
  private statusEl: HTMLElement | null = null
  private diagnosticsEl: HTMLElement | null = null
  private libraryCenterEl: HTMLElement | null = null
  private remoteInputs: {
    owner: HTMLInputElement | null
    repository: HTMLInputElement | null
    branch: HTMLInputElement | null
    remoteDirectory: HTMLInputElement | null
  } = { owner: null, repository: null, branch: null, remoteDirectory: null }
  private profileName?: HTMLInputElement
  private selectedRemoteProfileId: string | null = null
  private tokenInput: HTMLInputElement | null = null
  private credentialStatusEl: HTMLElement | null = null
  private connectionRequest = 0
  private closeGallery?: () => void
  private galleryRoot?: HTMLElement
  private pendingConnection?: AbortController
  suspend() {
    this.moving?.abort()
    this.connectionRequest++
    this.pendingConnection?.abort()
    this.pendingConnection = undefined
    this.closeGallery?.()
    this.closeGallery = undefined
  }
  onhide() { this.suspend() }

  openLibrary() {
    const root = this.galleryRoot, host = this.host.gallery?.()
    if (!root?.isConnected || !host) { this.host.notify('图库未就绪，请确认图片管理已启用、配置已加载。', 'error'); return }
    this.closeGallery?.()
    this.closeGallery = openGallery(root, host)
    root.scrollIntoView({ block: 'nearest' })
  }
  private connectionResultEl: HTMLElement | null = null

  constructor(private host: ImageManagementSettingTabHost) {
    super()
  }

  onshow(): void {
    this.render()
  }

  private render(): void {
    this.suspend()
    preserveSettingsScroll(this.containerEl, () => {
      this.containerEl.classList.add('inkchapter-settings', 'inkchapter-settings-image')
      while (this.containerEl.firstChild) this.containerEl.removeChild(this.containerEl.firstChild)
      const settings = this.host.read()
    this.libraryPathDraft = settings.globalLibrary.root
    this.statusEl = null
    this.diagnosticsEl = null
    this.libraryCenterEl = null
    this.remoteInputs = { owner: null, repository: null, branch: null, remoteDirectory: null }
    this.tokenInput = null
    this.credentialStatusEl = null
    this.connectionResultEl = null
    this.scopePanelEl = null
    this.scopeContext = null

    this.addSettingTitle(settings.initialized ? '图片管理' : '图片管理 · 初始化向导')
    this.addSetting(s => {
      s.addName('启用图片管理')
      s.addDescription(
        settings.initialized
          ? '已初始化。关闭后不加载图片服务，Typora 原生粘贴、拖拽、插入与管理行为不受影响。'
          : '启用后先完成本地图库初始化，再逐步开启上传、下载与同步。未完成初始化不会写入任何磁盘内容。',
      )
      if (settings.initialized) s.addBadge('已初始化')
      s.addCheckbox(cb => {
        cb.checked = settings.enabled
        cb.onchange = () => this.write({ ...this.host.read(), enabled: cb.checked })
      })
    })

    this.addSettingTitle('本地图库')
    this.addSetting(s => {
      s.addName('项目资源目录')
      s.addDescription('选择项目图片落盘的目录规则，不移动已有文件。')
      s.addSelect(select => {
        for (const [value, label] of [
          ['relative', '文档相对目录'], ['document', '文档独立图库（文档名.assets）'],
          ['project', '项目图库'], ['preserve', '保留原路径'],
        ]) select.add(new Option(label, value))
        select.value = settings.placement === 'global' ? 'relative' : settings.placement
        select.onchange = () => {
          this.write({ ...this.host.read(), placement: select.value as ImageSettings['placement'] })
          this.render()
        }
      })
    })
    if (settings.placement === 'project') this.addSetting(s => {
      s.addName('项目根目录')
      s.addInput('text', input => {
        input.value = settings.projectRoot
        input.onchange = () => {
          this.write({ ...this.host.read(), projectRoot: input.value.trim() })
          this.render()
        }
      })
    })
    if (settings.placement === 'project' || settings.placement === 'relative' || settings.placement === 'global') this.addSetting(s => {
      s.addName('图库相对目录')
      s.addInput('text', input => {
        input.value = settings.documentResourceDirectory
        input.onchange = () => {
          this.write({ ...this.host.read(), documentResourceDirectory: input.value.trim() })
          this.render()
        }
      })
    })
    this.addSetting(s => {
      s.addName('图库模式')
      s.addDescription('「仅索引」不要求创建目录；「长期归档」必须选择真实目录，墨章不会自动清理。')
      s.addSelect(select => {
        const options: Array<['off' | 'index' | 'archive', string]> = [
          ['off', '关闭'],
          ['index', '仅索引（推荐）'],
          ['archive', '长期归档'],
        ]
        for (const [value, label] of options) select.add(new Option(label, value))
        select.value = settings.globalLibrary.mode
        select.onchange = () => {
          const current = this.host.read()
          this.write({
            ...current,
            globalLibrary: { ...current.globalLibrary, mode: select.value as 'off' | 'index' | 'archive' },
          })
          this.render()
        }
      })
    })
    this.addSetting(s => {
      s.addName('图库目录')
      s.addDescription('用于统一存放原图。建议放在独立磁盘或固定目录；初始化前会检查磁盘、权限、空间与目录占用。')
      s.addInput('text', input => {
        input.value = settings.globalLibrary.root
        input.placeholder = '例如 D:\\MyImageLibrary（不要使用 E 盘硬编码）'
        input.onchange = () => {
          this.libraryPathDraft = input.value.trim()
          this.persistDraftPath()
        }
      })
    })

    this.addSetting(s => {
      s.addName('目录操作')
      s.addDescription('「浏览」使用 Windows 原生目录选择框；「校验」只读检查，不创建任何文件。')
      s.addButton(button => {
        button.textContent = '浏览…'
        button.onclick = () => void this.browse()
      })
      s.addButton(button => {
        button.textContent = '校验'
        button.onclick = () => void this.inspect()
      })
      s.addButton(button => {
        button.textContent = '初始化图库'
        button.onclick = () => void this.initialize()
      })
      if (settings.initialized && this.host.migration) s.addButton(button => {
        button.textContent = '迁移图库…'
        button.onclick = () => void this.migrate(button)
      })
    })

    this.addSetting(s => {
      s.addDescription(div => {
        this.statusEl = div
        div.textContent = settings.initialized
          ? `当前图库：${settings.globalLibrary.root || '未选择目录'}`
          : '尚未初始化本地图库。'
      })
    })

    this.addSettingTitle('图片保存、引用与分享')
    this.addSetting(s => {
      s.addName('默认保存位置')
      s.addDescription(div => {
        const choices = checkboxGroup(locationNames, saveLocations => {
          const current = this.host.read()
          this.write({ ...current, saveLocations, autoUpload:current.autoUpload && saveLocations.includes('cloud'),
            referenceMode:current.referenceMode === 'inline-only' ? 'inline' : current.referenceMode })
          this.render()
        })
        choices.set(settings.saveLocations)
        div.append(choices.group,'可多选。取消勾选不删除原图，勾选公开图库不会自动上传。')
      })
    })
    this.addSetting(s => {
      s.addName('默认 Markdown 引用方式')
      s.addDescription('仅影响新插入的图片。历史图片可在工作台主动转换。')
      s.addSelect(select => {
        for (const [value,label] of Object.entries(referenceNames)) select.add(new Option(label,value))
        select.value = imagePolicy(settings).referenceMode
        select.onchange = () => this.write({ ...this.host.read(), referenceMode:select.value === 'project' ? 'local-relative'
          : select.value === 'cloud' ? 'remote-url' : select.value as ImageReferenceMode })
      })
    })
    this.addSetting(s => {
      s.addName('默认分享方式')
      s.addDescription('分享整篇文档时生成独立副本，不改变原稿。')
      s.addSelect(select => {
        for (const [value,label] of Object.entries(shareModes)) select.add(new Option(label,value))
        select.value = settings.shareMode
        select.onchange = () => this.write({ ...this.host.read(),shareMode:select.value as ImageShareMode })
      })
    })

    this.addSetting(s => {
      s.addName('上传服务')
      s.addDescription(
        '「无」不发起任何新上传、不新增远程位置或双链，历史远程 URL 保持原样；'
        + '「GitHub」需要先保存有效的远程配置。Typora 原生六种插入方式不受影响。',
      )
      s.addSelect(select => {
        const options: Array<[ImageUploadService, string]> = [
          ['none', '无'],
          ['github', 'GitHub'],
        ]
        for (const [value, label] of options) select.add(new Option(label, value))
        select.value = settings.uploadService
        select.onchange = () => this.changeUploadService(select)
      })
    })

    this.addSetting(s => {
      s.addName('新图片插入时自动公开上传')
      s.addDescription('默认仅手动上传。选择公开图库并启用后，新插入图片将公开，任何人均可访问。')
      s.addCheckbox(cb => {
        cb.disabled = !settings.saveLocations.includes('cloud') || settings.uploadService !== 'github'
        cb.checked = settings.autoUpload && !cb.disabled
        cb.onchange = () => this.write({ ...this.host.read(), autoUpload: cb.checked })
      })
    })

    this.addSetting(s => {
      s.addName('插入远程图后自动本地化')
      s.addDescription(
        '默认关闭：Typora 原生插入的远程图片保持原样。开启后，仅对“插入后新增的远程引用”'
        + '按当前文档资源目录下载并改写；可在下方「生效范围」中按文件夹 / 文档单独覆盖。',
      )
      s.addCheckbox(cb => {
        cb.checked = settings.autoLocalizeOnInsert
        cb.onchange = () => this.write({ ...this.host.read(), autoLocalizeOnInsert: cb.checked })
      })
    })

    this.addSettingTitle('命名与压缩')
    this.addSetting(s => {
      s.addName('图片命名策略')
      s.addDescription('文件名、alt、题注与墨章图号相互独立；图号变化不会重命名物理文件。')
      s.addSelect(select => {
        const options: Array<[ImageNamingStrategy, string]> = [
          ['timestamp-hash', '时间戳 + 哈希短码（推荐）'],
          ['original-name', '保留原文件名'],
          ['custom', '自定义（导入时询问）'],
        ]
        for (const [value, label] of options) select.add(new Option(label, value))
        select.value = settings.namingStrategy
        select.onchange = () => this.write({ ...this.host.read(), namingStrategy: select.value as ImageNamingStrategy })
      })
    })

    this.addSetting(s => {
      s.addName('压缩策略')
      s.addDescription('论文图表与文字截图默认不采用有损压缩；GIF 不破坏动画；SVG 需安全校验。')
      s.addSelect(select => {
        const options: Array<[ImageCompressionMode, string]> = [
          ['keep', '保留原图（默认）'],
          ['lossless', '无损优化'],
          ['smart', '智能压缩'],
        ]
        for (const [value, label] of options) select.add(new Option(label, value))
        select.value = settings.compressionMode
        select.onchange = () => this.write({ ...this.host.read(), compressionMode: select.value as ImageCompressionMode })
      })
    })

    this.addSetting(s => {
      s.addName('转换为 WebP')
      s.addDescription('仅对支持的格式生效；第一版默认关闭。')
      s.addCheckbox(cb => {
        cb.checked = settings.convertToWebp
        cb.onchange = () => this.write({ ...this.host.read(), convertToWebp: cb.checked })
      })
    })

      this.renderRemoteSection(settings)
      this.renderPathSection(settings)
      this.renderGuidance()
      this.renderScopeSection()
    })
  }

  // ── V5.0 — 三级作用域（全局 → 文件夹 → 当前文档） ──────────────────────

  private scopePanelEl: HTMLElement | null = null
  private scopeContext: ImageScopeContext | null = null
  private scopeRequest = 0
  private savingScope = false

  private renderScopeSection(): void {
    this.addSettingTitle('生效范围（全局 → 文件夹 → 当前文档）')
    this.addSetting(s => {
      s.addName('当前文档的图片配置')
      s.addDescription(
        '本机覆盖按「文档 → 文件夹 → 全局」继承。文档属性中的图片策略优先，不授予自动上传权限。'
        + 'Typora 原生六种插入方式保持原样，只有这里显式开启的“插入后接管”才会由墨章执行。',
      )
    })
    this.addSetting(s => {
      s.addDescription(div => {
        this.scopePanelEl = div
        div.className = 'inkchapter-scope-panel'
        div.textContent = '正在读取作用域…'
      })
    })
    void this.loadScopeContext()
  }

  // Typora can keep this tab mounted across a file change without calling onshow.
  documentChanged(): void {
    this.suspend()
    const panel = this.scopePanelEl
    if (!panel?.isConnected) return
    this.scopeContext = null
    panel.textContent = '正在读取作用域…'
    const request = ++this.scopeRequest
    queueMicrotask(() => {
      if (request === this.scopeRequest && panel === this.scopePanelEl && panel.isConnected) void this.loadScopeContext()
    })
  }

  private async loadScopeContext(): Promise<void> {
    const panel = this.scopePanelEl
    const request = ++this.scopeRequest
    try {
      const context = await this.host.getScopeContext()
      if (panel !== this.scopePanelEl || request !== this.scopeRequest) return
      this.scopeContext = context
      this.renderScopePanel()
    } catch {
      if (panel && panel === this.scopePanelEl && request === this.scopeRequest) {
        this.scopeContext = null
        panel.textContent = '无法确认文档或读取作用域配置，请检查后重新打开图片设置。'
      }
    }
  }

  private scopeOriginLabel(key: keyof ImageScopeOverrides): string {
    const entry = this.scopeContext?.resolved?.origins.find(item => item.key === key)
    if (!entry) return '继承：全局默认'
    if (entry.origin === 'document') return '覆盖：当前文档'
    if (entry.origin === 'folder') return '继承：当前文件夹'
    return '继承：全局默认'
  }

  private documentOverrideValue(key: keyof ImageScopeOverrides): unknown {
    return this.scopeContext?.documentOverride?.[key]
  }

  private async commitScope(ctx: ImageScopeContext, write: () => Promise<void>): Promise<void> {
    if (ctx !== this.scopeContext || this.savingScope) return
    this.savingScope = true
    const panel = this.scopePanelEl
    panel?.querySelectorAll('input,select,button').forEach(control => control.setAttribute('disabled', ''))
    try {
      await write()
    } catch (error) {
      this.host.notify((error as Error)?.message === 'SCOPE_CHANGED'
        ? '文档或图片配置已变化，未保存，请核对后重试。' : '图片配置保存失败，请检查目录和配置文件。', 'error')
    } finally {
      if (panel === this.scopePanelEl) await this.loadScopeContext()
      this.savingScope = false
    }
  }

  private async saveDocumentOverride(ctx: ImageScopeContext, patch: Record<string, unknown>, clearKey?: string): Promise<void> {
    const next: ImageScopeOverrides = { ...(ctx.documentOverride ?? {}) }
    if (clearKey) {
      delete (next as Record<string, unknown>)[clearKey]
    } else {
      for (const [key, value] of Object.entries(patch)) {
        ;(next as Record<string, unknown>)[key] = value
      }
    }
    await this.commitScope(ctx, () => this.host.setDocumentScope(next, ctx))
  }

  private renderScopePanel(): void {
    const panel = this.scopePanelEl
    if (!panel) return
    const ctx = this.scopeContext
    while (panel.firstChild) panel.removeChild(panel.firstChild)

    const meta = document.createElement('div')
    meta.className = 'inkchapter-scope-meta'
    meta.textContent = ctx?.documentPath
      ? `当前文档：${ctx.documentPath}`
      : '当前没有打开的 Markdown：只能使用全局默认设置。'
    if (ctx?.folderPath) {
      const folder = document.createElement('span')
      folder.className = 'inkchapter-scope-folder'
      folder.textContent = `　文件夹：${ctx.folderPath}`
      meta.appendChild(folder)
    }
    panel.appendChild(meta)

    if (ctx?.resolved?.settings) {
      const effective = ctx.resolved.settings
      const preview = document.createElement('div')
      preview.className = 'inkchapter-scope-hint'
      preview.textContent = '当前文档保存路径预览：' + (effective.placement === 'preserve' ? '保留原路径'
        : resolveImagePlacement(ctx.documentPath, effective) ?? '请保存文档并检查图库模式、项目范围和目录设置。')
      panel.appendChild(preview)
    }

    if (!ctx?.documentPath) {
      const hint = document.createElement('div')
      hint.className = 'inkchapter-scope-hint'
      hint.textContent = '保存文档后即可为它单独设置图片策略（项目内、项目外都一样）。'
      panel.appendChild(hint)
      return
    }

    const grid = document.createElement('div')
    grid.className = 'inkchapter-scope-grid'
    panel.appendChild(grid)

    const addRow = (
      label: string,
      key: keyof ImageScopeOverrides,
      control: HTMLElement,
    ): void => {
      const row = document.createElement('div')
      row.className = 'inkchapter-scope-row'
      const name = document.createElement('span')
      name.className = 'inkchapter-scope-label'
      name.textContent = label
      const origin = document.createElement('span')
      origin.className = 'inkchapter-scope-origin'
      origin.textContent = this.scopeOriginLabel(key)
      row.appendChild(name)
      row.appendChild(origin)
      row.appendChild(control)
      grid.appendChild(row)
    }

    const dirInput = document.createElement('input')
    dirInput.type = 'text'
    dirInput.className = 'inkchapter-scope-input'
    dirInput.placeholder = '继承（例如 assets/images）'
    dirInput.value = String(this.documentOverrideValue('documentResourceDirectory') ?? '')
    dirInput.onchange = () => {
      const value = dirInput.value.trim()
      if (value === '') void this.saveDocumentOverride(ctx, {}, 'documentResourceDirectory')
      else void this.saveDocumentOverride(ctx, { documentResourceDirectory: value })
    }
    addRow('文档资源目录', 'documentResourceDirectory', dirInput)

    const selectFor = (
      key: keyof ImageScopeOverrides,
      options: Array<[string, string]>,
      onChange: (value: string) => void,
    ): HTMLSelectElement => {
      const select = document.createElement('select')
      select.className = 'inkchapter-scope-select'
      for (const [value, text] of options) select.add(new Option(text, value))
      const override = this.documentOverrideValue(key)
      select.value = override === undefined ? '' : String(override)
      select.onchange = () => onChange(select.value)
      return select
    }

    addRow('引用模式', 'referenceMode', selectFor('referenceMode', [
      ['', '继承'], ['local-relative', '项目相对路径'], ['gallery','集中图库路径'], ['remote-url', '公开云端链接'], ['inline', '文档内嵌'],
      ...(this.documentOverrideValue('referenceMode') === 'inline-only' ? [['inline-only','仅文档内嵌（旧设置）'] as [string,string]] : []),
    ], value => {
      if (value === '') void this.saveDocumentOverride(ctx, {}, 'referenceMode')
      else void this.saveDocumentOverride(ctx, { referenceMode: value })
    }))

    addRow('上传服务', 'uploadService', selectFor('uploadService', [
      ['', '继承'], ['none', '无（不上传）'], ['github', 'GitHub'],
    ], value => {
      if (value === '') void this.saveDocumentOverride(ctx, {}, 'uploadService')
      else void this.saveDocumentOverride(ctx, { uploadService: value })
    }))

    addRow('插入本地图后自动上传', 'autoUpload', selectFor('autoUpload', [
      ['', '继承'], ['true', '开启'], ['false', '关闭'],
    ], value => {
      if (value === '') void this.saveDocumentOverride(ctx, {}, 'autoUpload')
      else void this.saveDocumentOverride(ctx, { autoUpload: value === 'true' })
    }))

    addRow('插入远程图后自动本地化', 'autoLocalizeOnInsert', selectFor('autoLocalizeOnInsert', [
      ['', '继承'], ['true', '开启'], ['false', '关闭'],
    ], value => {
      if (value === '') void this.saveDocumentOverride(ctx, {}, 'autoLocalizeOnInsert')
      else void this.saveDocumentOverride(ctx, { autoLocalizeOnInsert: value === 'true' })
    }))

    addRow('图片命名策略', 'namingStrategy', selectFor('namingStrategy', [
      ['', '继承'], ['timestamp-hash', '时间戳 + 哈希'], ['original-name', '保留原文件名'], ['custom', '自定义'],
    ], value => {
      if (value === '') void this.saveDocumentOverride(ctx, {}, 'namingStrategy')
      else void this.saveDocumentOverride(ctx, { namingStrategy: value })
    }))

    const actions = document.createElement('div')
    actions.className = 'inkchapter-scope-actions'

    const toFolder = document.createElement('button')
    toFolder.className = 'inkchapter-scope-button'
    toFolder.textContent = '把当前文档覆盖应用为文件夹默认'
    toFolder.disabled = !ctx.folderPath || !ctx.documentOverride || !Object.keys(ctx.documentOverride).length
    toFolder.onclick = () => {
      const overrides = ctx.documentOverride
      if (!overrides || !Object.keys(overrides).length) return
      void this.commitScope(ctx, () => this.host.setFolderScope(overrides, ctx))
    }
    actions.appendChild(toFolder)

    const clearDoc = document.createElement('button')
    clearDoc.className = 'inkchapter-scope-button'
    clearDoc.textContent = '清除当前文档覆盖'
    clearDoc.disabled = !ctx.documentOverride
    clearDoc.onclick = () => void this.commitScope(ctx, () => this.host.clearDocumentScope(ctx))
    actions.appendChild(clearDoc)

    const clearFolder = document.createElement('button')
    clearFolder.className = 'inkchapter-scope-button'
    clearFolder.textContent = '清除当前文件夹覆盖'
    clearFolder.disabled = !ctx.folderOverride
    clearFolder.onclick = () => void this.commitScope(ctx, () => this.host.clearFolderScope(ctx))
    actions.appendChild(clearFolder)
    panel.appendChild(actions)
  }

  private renderPathSection(settings: ImageSettings): void {
    this.addSettingTitle('存储路径与配额')
    this.addSetting(s => {
      s.addName('缓存模式')
      s.addDescription('普通缓存可被 LRU 清理；固定离线资源永不参与缓存清理。')
      s.addSelect(select => {
        const options: Array<['off' | 'smart' | 'manual', string]> = [
          ['off', '关闭'],
          ['smart', '智能按需（推荐）'],
          ['manual', '仅手动'],
        ]
        for (const [value, label] of options) select.add(new Option(label, value))
        select.value = settings.cache.mode
        select.onchange = () => {
          const current = this.host.read()
          this.write(resolveImageSettings({ ...current, cache: { ...current.cache, mode: select.value as 'off' | 'smart' | 'manual' } }))
          this.render()
        }
      })
    })

    this.addSetting(s => {
      s.addName('缓存目录')
      s.addDescription('留空使用系统默认（LOCALAPPDATA）；自定义必须是绝对路径。')
      s.addInput('text', input => {
        input.value = settings.cache.root
        input.placeholder = '留空 = 系统默认缓存目录'
        input.onchange = () => this.writePathRoot('cache', input.value)
      })
    })

    this.addSetting(s => {
      s.addName('缓存上限（MB）')
      s.addDescription('默认 512 MB；仅统计可清理的普通缓存与缩略图。')
      s.addInput('text', input => {
        input.value = String(settings.cache.maxSizeMB)
        input.onchange = () => {
          const current = this.host.read()
          const parsed = Number(input.value)
          const next = resolveImageSettings({ ...current, cache: { ...current.cache, maxSizeMB: parsed } })
          this.write(next)
          if (Number.isFinite(parsed) && parsed !== next.cache.maxSizeMB) {
            this.host.notify(`缓存上限已调整为 ${next.cache.maxSizeMB} MB`, 'info')
          }
          input.value = String(next.cache.maxSizeMB)
        }
      })
    })

    this.addSetting(s => {
      s.addName('离线资源目录')
      s.addDescription('留空使用系统默认；固定离线资源不会被普通缓存清理。')
      s.addInput('text', input => {
        input.value = settings.offline.root
        input.placeholder = '留空 = 系统默认离线目录'
        input.onchange = () => this.writePathRoot('offline', input.value)
      })
    })

    this.addSetting(s => {
      s.addName('上传暂存目录')
      s.addDescription('留空使用系统临时目录；路径修改只影响未来的上传任务。')
      s.addInput('text', input => {
        input.value = settings.uploadStaging.root
        input.placeholder = '留空 = 系统临时目录'
        input.onchange = () => this.writePathRoot('uploadStaging', input.value)
      })
    })

    this.addSetting(s => {
      s.addName('资产数据库目录')
      s.addDescription('留空使用插件私有数据目录；迁移前会自动备份索引。')
      s.addInput('text', input => {
        input.value = settings.database.root
        input.placeholder = '留空 = 插件私有数据目录'
        input.onchange = () => this.writePathRoot('database', input.value)
      })
    })

    this.addSetting(s => {
      s.addName('有效配置与来源')
      s.addDescription('显示运行时解析后的路径与来源，不会创建目录。')
      s.addButton(button => {
        button.textContent = '刷新有效配置'
        button.onclick = () => void this.refreshDiagnostics()
      })
      s.addDescription(div => {
        this.diagnosticsEl = div
        div.style.whiteSpace = 'pre-wrap'
        div.textContent = '点击「刷新有效配置」查看逻辑路径与来源。'
      })
    })
  }

  private renderGuidance(): void {
    this.addSettingTitle('Typora 原生插图')
    this.addSetting(s => {
      s.addName('六种插入方式保持不变')
      s.addDescription(
        '墨章不复制、不替换 Typora 原生行为：无特殊操作、复制到 ./、复制到 ./assets、'
        + '复制到 ./${filename}.assets、上传图片、复制到指定路径。请在 Typora 首选项 → 图像中设置；'
        + '本页不读取、不伪装同步该状态。',
      )
    })

    this.addSettingTitle('项目整理与离线')
    this.addSetting(s => {
      s.addName('显式操作')
      s.addDescription(
        '项目 assets 迁移、离线准备与分享导出需要具体文档/项目上下文，且都会先预览再执行；'
        + '本页只保存配置，不会自动迁移文件或改写 Markdown。',
      )
    })

    this.renderLibraryCenterSection()
  }

  private renderLibraryCenterSection(): void {
    this.addSettingTitle('图库中心')
    this.addSetting(s => {
      s.addName('本地与云端图库')
      s.addDescription('按目录浏览、检查与复制。只有“插入文末”会修改当前文档。')
      s.addButton(button => {
        button.textContent = '打开图库管理'
        button.onclick = () => this.openLibrary()
      })
      s.addButton(button => {
        button.textContent = '查看记录与诊断'
        button.onclick = () => void this.refreshLibraryCenter()
      })
      s.addButton(button => {
        button.textContent = '上传本地图片…'
        button.onclick = () => void this.host.uploadLocalImage()
      })
    })
    this.galleryRoot = document.createElement('div')
    this.libraryCenterEl = document.createElement('div')
    this.containerEl.append(this.galleryRoot, this.libraryCenterEl)
  }

  private async refreshLibraryCenter(): Promise<void> {
    const target = this.libraryCenterEl
    if (!target) return
    let views: ImageLibraryView[]
    try {
      views = await this.host.getLibraryCenter()
    } catch (error) {
      target.textContent = libraryReadMessage(error) ?? '图库中心读取失败，请检查配置后重试。'
      return
    }
    while (target.firstChild) target.removeChild(target.firstChild)
    if (views.length === 0) {
      target.textContent = '图库中心尚未就绪（图片服务未启用或初始化未完成）。'
      return
    }
    for (const view of views) {
      const section = document.createElement('div')
      section.style.marginBottom = '10px'
      const title = document.createElement('div')
      title.textContent = `${view.title} — ${view.summary}`
      title.style.fontWeight = '600'
      section.appendChild(title)
      if (view.rows.length === 0) {
        const empty = document.createElement('div')
        empty.textContent = view.emptyMessage
        empty.style.opacity = '0.7'
        section.appendChild(empty)
      } else {
        for (const row of view.rows) section.appendChild(this.buildLibraryCenterRow(row))
      }
      target.appendChild(section)
    }
  }

  private buildLibraryCenterRow(row: ImageLibraryCenterRow): HTMLElement {
    const line = document.createElement('div')
    line.textContent = `• [${row.status}] ${row.primary}${row.secondary ? ` — ${row.secondary}` : ''}`
    line.style.whiteSpace = 'pre-wrap'
    return line
  }

  private writePathRoot(
    field: 'cache' | 'offline' | 'uploadStaging' | 'database',
    value: string,
  ): void {
    const current = this.host.read()
    const root = value.trim()
    let next: ImageSettings
    if (field === 'cache') {
      next = resolveImageSettings({ ...current, cache: { ...current.cache, root } })
    } else if (field === 'offline') {
      next = resolveImageSettings({ ...current, offline: { root } })
    } else if (field === 'uploadStaging') {
      next = resolveImageSettings({ ...current, uploadStaging: { root } })
    } else {
      next = resolveImageSettings({ ...current, database: { root } })
    }
    this.write(next)
    const applied = field === 'cache'
      ? next.cache.root
      : field === 'offline'
        ? next.offline.root
        : field === 'uploadStaging'
          ? next.uploadStaging.root
          : next.database.root
    if (root && !applied) {
      this.host.notify('路径无效：必须是绝对路径且不能包含 ..；已恢复为运行时默认', 'error')
    }
  }

  private async refreshDiagnostics(): Promise<void> {
    const settings = this.host.read()
    let paths: ReturnType<typeof resolveImageDataPaths>
    try {
      paths = resolveImageDataPaths(this.host.getDataPath(), { settings })
    } catch (error) {
      if (this.diagnosticsEl) this.diagnosticsEl.textContent = '无法解析路径，请检查目录、访问权限和当前文档位置。'
      return
    }
    const lines = [
      `上传服务：${settings.uploadService === 'none' ? '无（默认）' : 'GitHub（本机 Profile）'}`,
      `图库（${settings.globalLibrary.mode}）：${paths.libraryRoot ?? '未启用'} [${paths.sources.library}]`,
      `缓存（${settings.cache.mode}）：${paths.cacheRoot ?? '已关闭'} [${paths.sources.cache}]`,
      `离线资源：${paths.offlineRoot} [${paths.sources.offline}]`,
      `上传暂存：${paths.stagingRoot} [${paths.sources.staging}]`,
      `资产数据库：${paths.databaseRoot} [${paths.sources.database}]`,
    ]
    if (paths.cacheObjectsDir) {
      const usage = await this.host.inspectUsage(paths.cacheObjectsDir)
      lines.push(usage
        ? `缓存占用：${formatBytes(usage.totalBytes)} · ${usage.fileCount} 个文件`
        : '缓存占用：尚未创建')
    }
    if (paths.libraryRoot) {
      const inspection = await this.host.inspect(paths.libraryRoot)
      lines.push(inspection.exists
        ? `图库状态：${inspection.code}${inspection.entryCount !== null ? ` · ${inspection.entryCount} 项` : ''}`
        : '图库状态：目录不存在（仅索引模式不会创建）')
    }
    lines.push(`云端图库：${settings.remoteProfiles.length} 个本机 Profile，未联网验证`)
    if (this.diagnosticsEl) this.diagnosticsEl.textContent = lines.join('\n')
  }

  private async changeUploadService(select: HTMLSelectElement): Promise<void> {
    const current = this.host.read()
    const next = resolveImageSettings({ ...current, uploadService: select.value as ImageUploadService })
    if (select.value === 'github') {
      const profile = current.remoteProfiles.find(item => item.enabled &&
        (!current.defaultRemoteProfileId || item.remoteProfileId === current.defaultRemoteProfileId))
      if (!profile) {
        this.host.notify('尚无有效 GitHub 远程配置，上传服务保持为「无」', 'error')
        this.render()
        return
      }
      const status = await this.host.getCredentialStatus(resolveCredentialReferenceId(profile))
      // A delayed lookup cannot re-enable uploads or restore an earlier profile after a switch.
      if (!select.isConnected || select.value !== 'github' || JSON.stringify(this.host.read()) !== JSON.stringify(current)) return
      const connected = this.host.githubSession?.()?.selected(profile)
      if (profile.visibility === 'private' || connected && !connected.writable) {
        this.host.notify('请先选择有写入权限的公开图库。', 'error')
        this.render()
        return
      }
      if (!status.configured && !connected) {
        this.host.notify('尚未保存 GitHub Token，无法启用上传服务', 'error')
        this.render()
        return
      }
    }
    this.write(next)
    this.render()
  }

  private renderRemoteSection(settings: ImageSettings): void {
    const profile = this.currentRemoteProfile(settings)
    if (profile) this.selectedRemoteProfileId = profile.remoteProfileId

    this.addSettingTitle('GitHub 图床（可选）')
    this.addSetting(s => {
      s.addName('远程图床')
      s.addDescription(
        '可以跳过，先只使用本地图库。GitHub Token 通过下方密码框保存到本机安全存储，'
        + '不会写入设置、日志或 Markdown；默认分支留空表示使用仓库真实默认分支。',
      )
      if (profile) s.addBadge(`已配置 ${profile.owner}/${profile.repository}`)
    })

    this.addSetting(s => {
      s.addName('远程配置')
      s.addSelect(select => {
        select.add(new Option('新建远程配置…', ''))
        for (const item of settings.remoteProfiles) {
          select.add(new Option(
            (item.name ? item.name + ' · ' : '') + item.owner + '/' + item.repository +
              (item.visibility === 'private' ? '（私有，暂不支持）' : !item.enabled ? '（停用）' : item.remoteProfileId === settings.defaultRemoteProfileId ? '（默认）' : ''),
            item.remoteProfileId,
          ))
        }
        select.value = profile?.remoteProfileId ?? ''
        select.onchange = () => {
          if (!select.value) {
            this.selectedRemoteProfileId = `github-${Date.now().toString(36)}`
            this.render()
            return
          }
          this.selectedRemoteProfileId = select.value
          const current = this.host.read()
          const selected = current.remoteProfiles.find(item => item.remoteProfileId === select.value)
          if (selected?.enabled && selected.visibility !== 'private') this.write({ ...current, defaultRemoteProfileId: select.value })
          this.render()
        }
      })
      s.addButton(button => {
        button.textContent = '新增配置'
        button.onclick = () => {
          this.selectedRemoteProfileId = `github-${Date.now().toString(36)}`
          this.render()
        }
      })
    })

    if (profile?.visibility === 'private') {
      this.addSetting(s => {
        s.addName('已保留历史私有图库配置')
        s.addDescription('暂不支持私有或内部仓库。请新增公开图库；已有本地副本可手动转换。')
      })
      return
    }
    this.addSetting(s => {
      s.addName('公开图库名称')
      s.addDescription('仅支持 GitHub 公开仓库。只读连接无需 Token，上传的图片将公开可见。')
      s.addInput('text', input => {
        this.profileName = input
        input.placeholder = '可选名称'
        input.maxLength = 64
        input.value = profile?.name ?? ''
      })
    })
    this.addSetting(s => {
      s.addName('Owner')
      s.addInput('text', input => {
        this.remoteInputs.owner = input
        input.value = profile?.owner ?? ''
        input.placeholder = 'GitHub 用户名或组织'
        input.onchange = () => this.saveRemoteFromInputs(false)
      })
    })

    this.addSetting(s => {
      s.addName('Repository')
      s.addInput('text', input => {
        this.remoteInputs.repository = input
        input.value = profile?.repository ?? ''
        input.placeholder = '仓库名，例如 my-images'
        input.onchange = () => this.saveRemoteFromInputs(false)
      })
    })

    this.addSetting(s => {
      s.addName('Branch')
      s.addInput('text', input => {
        this.remoteInputs.branch = input
        input.value = profile?.branch ?? ''
        input.placeholder = '留空 = 使用仓库默认分支'
        input.onchange = () => this.saveRemoteFromInputs(false)
      })
    })

    this.addSetting(s => {
      s.addName('上传目录')
      s.addInput('text', input => {
        this.remoteInputs.remoteDirectory = input
        input.value = profile?.remoteDirectory ?? ''
        input.placeholder = '例如 blog/2026（留空 = 仓库根目录）'
        input.onchange = () => this.saveRemoteFromInputs(false)
      })
    })

    this.addSetting(s => {
      s.addName('GitHub Token')
      const alternatives = profile && settings.remoteProfiles.filter(other => other.enabled &&
        resolveCredentialReferenceId(other) !== resolveCredentialReferenceId(profile))
      if (profile && alternatives?.length) s.addSelect(select => {
        select.add(new Option('使用已有图库凭据…', ''))
        for (const other of alternatives) select.add(new Option(other.name || other.owner + '/' + other.repository, other.remoteProfileId))
        select.onchange = async () => {
          const source = alternatives.find(other => other.remoteProfileId === select.value)
          select.value = ''
          if (!source) return
          const ref = resolveCredentialReferenceId(source)
          const status = await this.host.getCredentialStatus(ref)
          if (!select.isConnected || JSON.stringify(settings) !== JSON.stringify(this.host.read())) return
          if (!status.configured) return this.host.notify('所选图库没有可用的本机凭据', 'error')
          if (!this.host.confirm('让 ' + profile.owner + '/' + profile.repository + ' 共用 ' + source.owner + '/' + source.repository +
            ' 的本机凭据？日后更新或删除会影响共用该凭据的图库。')) return
          const next = upsertRemoteProfile(settings, { ...profile, credentialReferenceId: ref })
          if (next) { this.write(next); this.render() }
        }
      })
      s.addDescription(
        '保存后仅显示「已保存」状态，不会回填明文。删除 Token 会立即把上传服务切回「无」。',
      )
      s.addInput('password', input => {
        this.tokenInput = input
        input.value = ''
        input.placeholder = '粘贴 GitHub Token（ghp_... 或 github_pat_...）'
        input.autocomplete = 'new-password'
        input.spellcheck = false
      })
      s.addButton(button => {
        button.textContent = '显示'
        button.onclick = () => {
          const input = this.tokenInput
          if (!input) return
          const show = input.type === 'password'
          input.type = show ? 'text' : 'password'
          button.textContent = show ? '隐藏' : '显示'
        }
      })
      s.addButton(button => {
        button.textContent = '保存 Token'
        button.onclick = () => { void this.saveToken() }
      })
      s.addButton(button => {
        button.textContent = '删除 Token'
        button.onclick = () => { void this.deleteToken() }
      })
      s.addButton(button => {
        button.textContent = '测试连接'
        button.onclick = () => { void this.testRemoteConnection() }
      })
    })

    this.addSetting(s => {
      const session = this.host.githubSession?.()
      const active = profile && session?.selected(profile)
      s.addName('凭据与连接状态')
      const methodName = (cli: boolean | 'anonymous') => cli === 'anonymous' ? '匿名只读' : cli ? 'GitHub CLI' : '本机 Token'
      if (active) s.addBadge(methodName(active.cli) + ' · 仅本次')
      if (profile?.enabled && session) for (const cli of active ? [active.cli] : ['anonymous', true, false] as const) s.addButton(button => {
        const connected = session.selected(profile)
        const method = methodName(cli)
        button.textContent = connected ? '断开连接' : cli === 'anonymous' ? '匿名只读连接' : '用' + method + '连接'
        button.onclick = async () => {
          if (connected) { await session.disconnect(profile); this.render(); return }
          this.pendingConnection?.abort()
          const pending = this.pendingConnection = new AbortController()
          button.disabled = true
          try {
            const ok = await session.connect(profile, repo => !pending.signal.aborted && button.isConnected && this.host.confirm(
              '使用' + method + '访问公开图库 ' + profile.owner + '/' + profile.repository + '？\n分支：' + repo.branch +
              '，目录：' + (profile.remoteDirectory || '/') + '。\n仅连接本窗口，不会自动上传。'), cli, pending.signal)
            if (ok) this.render()
          } catch (error) { if (!pending.signal.aborted) this.host.notify(githubErrorMessage(error) ?? '连接失败，请检查' + method + '、仓库可见性、分支和目录权限。', 'error') }
          finally { button.disabled = false }
        }
      })
      s.addDescription(div => {
        this.credentialStatusEl = div
        div.textContent = '正在读取凭据状态…'
      })
      s.addDescription(div => {
        this.connectionResultEl = div
        div.textContent = ''
      })
    })

    this.addSetting(s => {
      s.addName('远程配置操作')
      if (profile) s.addButton(button => {
        button.textContent = profile.enabled ? '停用图库' : '启用图库'
        button.onclick = () => {
          const current = this.host.read()
          if (JSON.stringify(this.currentRemoteProfile(current)) !== JSON.stringify(profile)) return
          const remoteProfiles = current.remoteProfiles.map(p => p.remoteProfileId === profile.remoteProfileId ? { ...p, enabled: !p.enabled } : p)
          this.write({ ...current, remoteProfiles, ...(profile.enabled && current.defaultRemoteProfileId === profile.remoteProfileId && { uploadService: 'none' as const }) })
          this.render()
        }
      })
      s.addButton(button => {
        button.textContent = '保存远程配置'
        button.onclick = () => this.saveRemoteFromInputs()
      })
      s.addButton(button => {
        button.textContent = '清除远程配置'
        button.disabled = !profile
        button.onclick = () => {
          const current = this.host.read()
          if (!profile || profile.remoteProfileId !== this.selectedRemoteProfileId) return
          const next = removeRemoteProfile(current,profile.remoteProfileId)
          if (!next) return
          this.selectedRemoteProfileId = next.defaultRemoteProfileId
          this.write(next)
          this.host.notify('已清除当前远程配置，上传服务已关闭。其他配置和本机安全存储中的 Token 仍保留。'
            + '如需删除请使用「删除 Token」，并核对共享范围。')
          this.render()
        }
      })
    })

    void this.refreshCredentialStatus(profile)
  }

  private inputValues(): { owner: string; repository: string; branch: string; remoteDirectory: string } {
    return {
      owner: this.remoteInputs.owner?.value.trim() ?? '',
      repository: this.remoteInputs.repository?.value.trim() ?? '',
      branch: this.remoteInputs.branch?.value.trim() ?? '',
      remoteDirectory: this.remoteInputs.remoteDirectory?.value.trim() ?? '',
    }
  }

  private currentRemoteProfile(settings: ImageSettings): ImageRemoteProfile | null {
    // A selected but unsaved draft must not borrow another profile's fields or credential.
    if (this.selectedRemoteProfileId !== null) {
      return settings.remoteProfiles.find(item => item.remoteProfileId === this.selectedRemoteProfileId) ?? null
    }
    return settings.remoteProfiles.find(item => item.remoteProfileId === settings.defaultRemoteProfileId)
      ?? settings.remoteProfiles.find(item => item.enabled)
      ?? settings.remoteProfiles[0]
      ?? null
  }

  private async refreshCredentialStatus(profile: ImageRemoteProfile | null): Promise<void> {
    const el = this.credentialStatusEl
    if (!el) return
    if (!profile) {
      el.textContent = '保存 Owner / Repository 后即可保存 Token。'
      return
    }
    const repo = this.host.githubSession?.()?.selected(profile)
    if (repo) {
      el.textContent = '当前窗口：' + (repo.cli === 'anonymous' ? '匿名只读' : repo.cli ? 'GitHub CLI' : '本机 Token') + ' 已连接 · 公开' +
        ' · 目录可读 · ' + (repo.writable ? '仓库允许推送，实际写入待验证' : '未确认写权限')
      return
    }
    const status = await this.host.getCredentialStatus(resolveCredentialReferenceId(profile))
    if (this.credentialStatusEl !== el) return
    if (status.backend === 'unavailable') {
      el.textContent = '系统安全存储不可用：无法保存 Token，上传服务将保持禁用。'
      return
    }
    el.textContent = status.configured
      ? `已保存（本机安全存储${status.updatedAt ? `，更新于 ${new Date(status.updatedAt).toLocaleString()}` : ''}）`
      : '未保存 Token'
  }

  private async saveToken(): Promise<void> {
    const current = this.host.read()
    const profile = this.currentRemoteProfile(current)
    if (!profile) {
      this.host.notify('请先填写并保存 Owner / Repository，再保存 Token', 'error')
      return
    }
    const token = this.tokenInput?.value.trim() ?? ''
    if (!token) {
      this.host.notify('请输入 GitHub Token', 'error')
      return
    }
    if (/\s/.test(token) || token.length < 8 || token.length > 512) {
      this.host.notify('Token 格式无效：不能包含空白字符，长度应在 8–512 之间', 'error')
      return
    }
    const ref = resolveCredentialReferenceId(profile)
    const shared = current.remoteProfiles.filter(other => resolveCredentialReferenceId(other) === ref).length
    if (shared > 1 && !this.host.confirm('此凭据由 ' + shared + ' 个图库共用，确认一起更新？')) return
    const result = await this.host.saveCredential(
      ref,
      token,
    )
    if (!result.ok) {
      this.host.notify(`Token 保存失败（${result.code ?? 'CREDENTIAL_WRITE_FAILED'}）`, 'error')
      return
    }
    if (this.tokenInput) this.tokenInput.value = ''
    this.host.notify('GitHub Token 已保存到本机安全存储')
    await this.refreshCredentialStatus(profile)
  }

  private async deleteToken(): Promise<void> {
    const current = this.host.read()
    const profile = this.currentRemoteProfile(current)
    if (!profile) {
      this.host.notify('当前没有可删除的远程配置凭据', 'error')
      return
    }
    const referenceId = resolveCredentialReferenceId(profile)
    const shared = current.remoteProfiles.filter(
      item => resolveCredentialReferenceId(item) === referenceId,
    ).length
    const confirmed = this.host.confirm(
      `将删除本机安全存储中的 GitHub Token（${shared} 个远程配置使用该凭据）。\n`
      + '删除后上传服务会切回「无」，已上传图片与本地文件不受影响。是否继续？',
    )
    if (!confirmed) return
    const result = await this.host.deleteCredential(referenceId)
    if (!result.ok) {
      this.host.notify(`Token 删除失败（${result.code ?? 'CREDENTIAL_DELETE_FAILED'}）`, 'error')
      return
    }
    this.write({ ...this.host.read(), uploadService: 'none' })
    this.host.notify('GitHub Token 已删除；上传服务已切回「无」')
    this.render()
  }

  private async testRemoteConnection(): Promise<void> {
    const current = this.host.read()
    const profile = this.currentRemoteProfile(current)
    if (!profile) {
      this.host.notify('请先填写并保存 Owner / Repository，再测试连接', 'error')
      return
    }
    const request = ++this.connectionRequest
    const target = this.connectionResultEl
    const identity = JSON.stringify(profile)
    const live = () => request === this.connectionRequest && !!target?.isConnected && target === this.connectionResultEl &&
      identity === JSON.stringify(this.currentRemoteProfile(this.host.read()))
    if (!target) return
    target.setAttribute('role','status')
    target.textContent = '正在检查图床凭据…'
    try {
      const session = this.host.githubSession?.()
      if (session?.selected(profile)) {
        this.pendingConnection?.abort()
        const pending = this.pendingConnection = new AbortController()
        const repo = await session.verify(profile, pending.signal)
        if (live()) target.textContent = '公开仓库、分支和目录读取通过。图片直链使用时逐个验证。' +
          (repo.writable ? '仓库允许推送，未试写文件。' : '未确认写入权限。')
        return
      }
      const status = await this.host.getCredentialStatus(resolveCredentialReferenceId(profile))
      if (!live()) return
      if (!status.configured) { target.textContent = '尚未保存凭据，请先保存后再测试连接。'; return }
      target.textContent = '正在测试图床连接…'
      const result = await this.host.testConnection(profile)
      if (live()) this.renderConnectionResult(result)
    } catch (error) {
      if (live()) target.textContent = githubErrorMessage(error) ?? '未能完成连接检测，请检查凭据存储与网络后重试。'
    }
  }

  private renderConnectionResult(result: GitHubConnectionTestResult): void {
    const el = this.connectionResultEl
    if (!el) return
    const mark = (ok: boolean | null): string => (ok === true ? '通过' : ok === false ? '失败' : '未确认')
    const lines = [result.summary]
    for (const item of result.checks) {
      lines.push(`[${mark(item.ok)}] ${item.label}：${item.detail}`)
    }
    el.textContent = lines.join('\n')
    el.style.whiteSpace = 'pre-wrap'
  }

  private saveRemoteFromInputs(renderAfterSave = true): void {
    const current = this.host.read()
    const values = this.inputValues()
    if (!values.owner && !values.repository) {
      this.host.notify('请填写 Owner 和 Repository；如需清除远程配置，请使用「清除远程配置」', 'error')
      return
    }

    const existing = this.currentRemoteProfile(current)
    if (existing?.visibility === 'private') return
    const remoteProfileId = this.selectedRemoteProfileId
      ?? existing?.remoteProfileId
      ?? DEFAULT_REMOTE_PROFILE_ID
    const referenceId = resolveCredentialReferenceId({
      remoteProfileId,
      credentialReferenceId: existing?.credentialReferenceId ?? '',
    })
    const validation = validateRemoteProfile({
      remoteProfileId,
      provider: 'github',
      name: this.profileName?.value,
      visibility: 'public',
      owner: values.owner,
      repository: values.repository,
      branch: values.branch,
      remoteDirectory: values.remoteDirectory,
      urlStrategy: 'raw',
      customUrlBase: existing?.customUrlBase ?? '',
      credentialReferenceId: referenceId,
      enabled: existing?.enabled ?? true,
    })
    if (!validation.ok || !validation.normalized) {
      this.host.notify(`远程配置无效：${validation.problems.join(', ')}`, 'error')
      return
    }
    const next = upsertRemoteProfile(current, validation.normalized)
    if (!next) {
      this.host.notify('远程配置无效，未保存', 'error')
      return
    }
    this.selectedRemoteProfileId = validation.normalized.remoteProfileId
    this.write(next)
    this.host.notify('远程图床配置已保存（尚未验证仓库与权限）')
    if (renderAfterSave) this.render()
    else void this.refreshCredentialStatus(validation.normalized)
  }

  private persistDraftPath(): void {
    const current = this.host.read()
    this.write({
      ...current,
      globalLibrary: { ...current.globalLibrary, root: this.libraryPathDraft },
    })
  }

  private async browse(): Promise<void> {
    const picked = await this.host.pickDirectory(this.libraryPathDraft)
    if (!picked) return
    this.libraryPathDraft = picked
    this.persistDraftPath()
    await this.inspect()
  }

  private async inspect(): Promise<void> {
    const inspection = await this.host.inspect(this.libraryPathDraft)
    if (this.statusEl) {
      this.statusEl.textContent = `${inspectionMessage(inspection)} ${inspectionDetails(inspection)}`
    }
  }

  private async migrate(button: HTMLButtonElement) {
    const host = this.host.migration?.(), before = this.host.read(), source = before.globalLibrary.root
    if (!host || !before.initialized || !source || this.moving) return
    const task = this.moving = new AbortController()
    const current = () => !task.signal.aborted && this.libraryPathDraft === source && this.host.read().globalLibrary.root === source
    button.disabled = true
    try {
      const target = await this.host.pickDirectory(source)
      if (!target || !current()) return
      const plan = await previewLibraryMigration(source,target,task.signal)
      if (!current()) return
      const count = host.references(plan.fromRoot)
      if (!this.host.confirm([
        '迁移图库并切换默认目录？', '源：' + plan.fromRoot, '目标：' + plan.toRoot,
        '共 ' + plan.fileCount + ' 个文件，复用 ' + plan.reused + ' 个。需 ' + formatBytes(plan.required) + '，可用 ' + formatBytes(plan.freeBytes) + '。',
        '当前文稿引用：' + (count ?? '未统计') + '。未扫描其他文稿。',
        '保留旧图库，不改写任何文稿。仅复制 images 目录内文件，校验后切换。',
      ].join('\n')) || !current()) return
      const result = await this.host.initialize(target,{ allowNonEmpty:false })
      if (!result.ok || !current()) throw Error('INVALID_ROOT')
      const copied = await host.assets.applyPathMigration(plan,{ current })
      if (!copied.ok) throw Error(copied.error)
      if (!current()) return
      const settings = this.host.read()
      this.write({ ...settings, globalLibrary: { ...settings.globalLibrary, root: target } })
      this.host.notify('图库已迁移并校验，原文件和文稿引用已保留。')
      this.render()
    } catch (error) {
      if (!current()) return
      const code = error instanceof Error ? error.message.split(':')[0] : ''
      const details: Record<string,string> = {
        TARGET_CONFLICT:'目标存在同名不同内容的文件，请另选目录。', NESTED_PATH:'源目录和目标不能相同或互相包含。',
        INVALID_ROOT:'请从已初始化的图库迁移到空目录或已有图库。', INSUFFICIENT_SPACE:'目标空间不足或无法确认。',
        SOURCE_CHANGED:'源文件已变化，请重新预览。', INDEX_UPDATE_FAILED:'文件已复制，但索引更新失败。',
      }
      this.host.notify('未切换图库。' + (details[code] ?? '请检查 images 目录是否为空、权限、链接及文件完整性。'), 'error')
    } finally {
      button.disabled = false
      if (this.moving === task) this.moving = undefined
    }
  }

  private async initialize(): Promise<void> {
    const draft = this.libraryPathDraft
    const view = this.statusEl
    const live = () => draft === this.libraryPathDraft && view === this.statusEl
    const initial = await this.host.inspect(draft)
    if (!live()) return
    if (!initial.ok && initial.code !== 'DIRECTORY_NOT_EMPTY' && initial.code !== 'PATH_MISSING') {
      if (this.statusEl) this.statusEl.textContent = inspectionMessage(initial)
      this.host.notify(inspectionMessage(initial), 'error')
      return
    }

    let allowNonEmpty = false
    if (initial.code === 'DIRECTORY_NOT_EMPTY') {
      allowNonEmpty = this.host.confirm(
        `目录中已有 ${initial.entryCount ?? 0} 个条目，且不是墨章图库。\n继续会写入墨章图库标记，但不会移动或删除已有文件。是否继续？`,
      )
      if (!allowNonEmpty) return
    }

    if (!live()) return
    const result = await this.host.initialize(draft, { allowNonEmpty })
    if (!live()) return
    if (!result.ok) {
      const message = result.error ?? result.inspection.code
      if (this.statusEl) this.statusEl.textContent = `初始化失败：${message}`
      this.host.notify(`图库初始化失败：${message}`, 'error')
      return
    }

    const current = this.host.read()
    const normalizedPath = result.inspection.normalizedPath ?? draft
    this.write({
      ...current,
      enabled: true,
      initialized: true,
      globalLibrary: {
        mode: current.globalLibrary.mode === 'off' ? 'archive' : current.globalLibrary.mode,
        root: normalizedPath,
      },
    })
    this.host.notify(`图库已初始化：${normalizedPath}`)
    this.render()
  }

  private write(next: ImageSettings): void {
    this.host.write(resolveImageSettings(next))
  }
}
import { resolveImagePlacement } from '../image-management/image-path-policy'
