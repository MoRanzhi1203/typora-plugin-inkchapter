/**
 * 当前文档的图片配置作用域服务（V5.0）。
 *
 * 把「全局设置 + scope store + 当前文档路径」组合成一个可复用的读取入口：
 * 下载 / 上传 / 批量任务 / 图库中心 / 设置页都通过它拿**当前文档生效配置**，
 * 而不是各自直接读全局设置。
 */

import * as path from 'path'
import type { ImageSettings } from './image-settings'
import type { ImageScopeStore, ScopePublication } from './image-scope-store'
import {
  findDocumentScope,
  normalizeScopePath,
  scopePathKey,
  resolveImageSettingsForDocument,
  type ImageScopeEntry,
  type ImageScopeOverrides,
  type ResolvedImageScope,
} from './image-scope-settings'

export interface ImageDocumentScopeServiceOptions {
  getGlobalSettings: () => ImageSettings
  getActiveDocumentPath: () => string | null
  store: ImageScopeStore
}

export interface ImageScopeContext {
  documentPath: string | null
  folderPath: string | null
  resolved: ResolvedImageScope
  documentOverride: ImageScopeOverrides | null
  folderOverride: ImageScopeOverrides | null
  preview(kind: 'document' | 'folder', overrides: ImageScopeOverrides, withoutDocument?: boolean): ResolvedImageScope
  canSave(entries: readonly ImageScopeEntry[]): boolean
}

export class ImageDocumentScopeService {
  constructor(private readonly options: ImageDocumentScopeServiceOptions) {}

  getStore(): ImageScopeStore {
    return this.options.store
  }

  getActiveDocumentPath(): string | null {
    return this.options.getActiveDocumentPath()
  }

  /** 当前文档所在文件夹（用于“为当前文件夹设置”），无文档时返回 null。 */
  getActiveFolderPath(): string | null {
    const documentPath = this.options.getActiveDocumentPath()
    if (!documentPath) return null
    const dir = path.dirname(documentPath)
    return dir === '.' ? null : normalizeScopePath(dir)
  }

  /** One read supplies the displayed inheritance and both editable targets. */
  async editContext(active: () => boolean = () => true): Promise<ImageScopeContext> {
    const documentPath = this.getActiveDocumentPath()
    const folderPath = this.getActiveFolderPath()
    const current = () => active() && documentPath === this.getActiveDocumentPath()
    const entries = await this.options.store.list(true)
    if (!current() || !this.options.store.isReadyForTransfer()) throw Error('SCOPE_CHANGED')
    const globalSettings = this.options.getGlobalSettings()
    const resolved = resolveImageSettingsForDocument({ globalSettings, documentPath, entries })
    const documentOverride = findDocumentScope(entries, documentPath)?.overrides ?? null
    const folderOverride = entries.find(entry => entry.kind === 'folder' && folderPath && scopePathKey(entry.path) === scopePathKey(folderPath))?.overrides ?? null
    const version = JSON.stringify(entries)
    const globalVersion = JSON.stringify(globalSettings)
    return {
      documentPath, folderPath, resolved, documentOverride, folderOverride,
      preview: (kind, overrides, withoutDocument = false) => {
        const target = kind === 'document' ? documentPath : folderPath
        if (!target) throw Error('SCOPE_CHANGED')
        const next = entries.filter(e => !(e.kind === kind && scopePathKey(e.path) === scopePathKey(target)) &&
          !(withoutDocument && e.kind === 'document'))
        if (Object.keys(overrides).length) next.push({ kind, path: target, overrides, updatedAt: '' })
        return resolveImageSettingsForDocument({ globalSettings, documentPath, entries: next })
      },
      canSave: latest => current() && JSON.stringify(latest) === version &&
        JSON.stringify(this.options.getGlobalSettings()) === globalVersion,
    }
  }

  async resolve(): Promise<ResolvedImageScope> {
    return this.resolveFor(this.options.getActiveDocumentPath())
  }

  async resolveFor(documentPath: string | null): Promise<ResolvedImageScope> {
    const globalSettings = this.options.getGlobalSettings()
    const entries = await this.options.store.list(true)
    return resolveImageSettingsForDocument({ globalSettings, documentPath, entries })
  }

  async list(): Promise<ImageScopeEntry[]> {
    return this.options.store.list()
  }

  async setDocumentScope(overrides: ImageScopeOverrides, context?: ImageScopeContext, publication?: ScopePublication): Promise<void> {
    const documentPath = this.options.getActiveDocumentPath()
    if (!documentPath) throw new Error('NO_ACTIVE_DOCUMENT')
    if (context && context.documentPath !== documentPath) throw Error('SCOPE_CHANGED')
    await this.options.store.setDocument(documentPath, overrides, context?.canSave, publication)
  }

  async setFolderScope(overrides: ImageScopeOverrides, context?: ImageScopeContext, publication?: ScopePublication): Promise<void> {
    const folderPath = this.getActiveFolderPath()
    if (!folderPath) throw new Error('NO_ACTIVE_FOLDER')
    if (context && context.folderPath !== folderPath) throw Error('SCOPE_CHANGED')
    await this.options.store.setFolder(folderPath, overrides, context?.canSave, publication)
  }

  async clearDocumentScope(context?: ImageScopeContext): Promise<void> {
    const documentPath = this.options.getActiveDocumentPath()
    if (!documentPath) return
    await this.setDocumentScope({}, context)
  }

  async clearFolderScope(context?: ImageScopeContext): Promise<void> {
    const folderPath = this.getActiveFolderPath()
    if (!folderPath) return
    await this.setFolderScope({}, context)
  }

  /** 当前文档的实际覆盖（未设置返回 null），用于设置页回填。 */
  async getDocumentOverride(): Promise<ImageScopeOverrides | null> {
    const documentPath = this.options.getActiveDocumentPath()
    if (!documentPath) return null
    const entry = await this.options.store.getDocument(documentPath)
    return entry ? entry.overrides : null
  }

  /** 当前文件夹的实际覆盖（未设置返回 null），用于设置页回填。 */
  async getFolderOverride(): Promise<ImageScopeOverrides | null> {
    const folderPath = this.getActiveFolderPath()
    if (!folderPath) return null
    const entry = await this.options.store.getFolder(folderPath)
    return entry ? entry.overrides : null
  }
}
