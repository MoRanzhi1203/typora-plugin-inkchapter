/**
 * 图片配置作用域存储（V5.0）。
 *
 * 存放位置：插件私有数据目录下的 `image-scopes.json`（用户级，Git 工作区之外）。
 * 这样「项目内文档」和「项目外单独打开的 Markdown」共用同一套文档 / 文件夹覆盖，
 * 且不会把本机绝对路径写进项目仓库。
 *
 * 写入采用临时文件 + rename，避免半截 JSON；读取失败一律回退为空存储，
 * 绝不让损坏的 scope 文件阻断插件启动。
 */

import * as fs from 'fs'
import * as path from 'path'
import { migrationPathExists } from './image-path-migration'
import type { ImageSettings } from './image-settings'
import {
  emptyImageScopeStore,
  normalizeScopePath,
  scopePathKey,
  resolveImageSettingsForDocument,
  sanitizeImageScopeOverrides,
  type ImageScopeEntry,
  type ImageScopeKind,
  type ImageScopeOverrides,
  type ImageScopeStoreFile,
  type ResolvedImageScope,
} from './image-scope-settings'

export interface ScopePublication {
  prepare(): Promise<void>
  dispatch(): void
}
type ScopeGuard = (entries: readonly ImageScopeEntry[]) => boolean

const FILE_NAME = 'image-scopes.json'

export interface ImageScopeStoreOptions {
  dataRoot: string
  /** 测试注入点；默认使用 node:fs/promises。 */
  now?: () => Date
}

export class ImageScopeStore {
  private readonly filePath: string
  private readonly now: () => Date
  private cache: ImageScopeStoreFile | null = null
  private transferReady = false
  private reading?: Promise<ImageScopeStoreFile>

  /** A missing file means no overrides. A failed read cannot authorize automation. */
  isReadyForTransfer(): boolean { return this.transferReady }

  constructor(options: ImageScopeStoreOptions) {
    this.filePath = path.join(options.dataRoot, FILE_NAME)
    this.now = options.now ?? (() => new Date())
  }

  getFilePath(): string {
    return this.filePath
  }

  private normalizeStore(raw: unknown): ImageScopeStoreFile {
    if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return emptyImageScopeStore()
    const input = raw as { schemaVersion?: unknown; entries?: unknown }
    if (!Array.isArray(input.entries)) return emptyImageScopeStore()
    const entries: ImageScopeEntry[] = []
    const seen = new Set<string>()
    for (const candidate of input.entries) {
      if (candidate == null || typeof candidate !== 'object') continue
      const item = candidate as Partial<ImageScopeEntry>
      if (item.kind !== 'folder' && item.kind !== 'document') continue
      const normalizedPath = normalizeScopePath(String(item.path ?? ''))
      if (normalizedPath === '') continue
      const key = `${item.kind}|${scopePathKey(normalizedPath)}`
      if (seen.has(key)) continue
      seen.add(key)
      const sanitized = sanitizeImageScopeOverrides(item.overrides)
      entries.push({
        kind: item.kind,
        path: normalizedPath,
        overrides: sanitized.overrides,
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
      })
    }
    return { schemaVersion: 1, entries }
  }

  private async readPolicy(): Promise<string | null> {
    if (!await migrationPathExists(this.filePath)) return null
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await fs.promises.readFile(this.filePath))
  }

  private parsePolicy(text: string | null, updating = false): ImageScopeStoreFile {
    const raw = text === null ? emptyImageScopeStore() : JSON.parse(text.replace(/^\uFEFF/, ''))
    const store = this.normalizeStore(raw)
    const valid = raw?.schemaVersion === 1 && Array.isArray(raw.entries) &&
      store.entries.length === raw.entries.length && raw.entries.every((entry: ImageScopeEntry) =>
        typeof entry.path === 'string' && sanitizeImageScopeOverrides(entry.overrides).problems.length === 0)
    if (updating && !valid) throw Error('INVALID_POLICY')
    if (!updating) this.transferReady = valid
    return store
  }

  async load(force = false): Promise<ImageScopeStoreFile> {
    if (this.reading) return this.reading
    if (this.cache && !force) return this.cache
    // Concurrent transfer and panel reads share one disk snapshot. A completed
    // write detaches the old read so it cannot republish the previous policy.
    const pending: Promise<ImageScopeStoreFile> = this.readPolicy().then(text => {
      if (this.reading !== pending) return this.cache ?? emptyImageScopeStore()
      return this.cache = this.parsePolicy(text)
    }).catch(() => {
      if (this.reading !== pending) return this.cache ?? emptyImageScopeStore()
      this.transferReady = false
      return this.cache = emptyImageScopeStore()
    }).finally(() => {
      if (this.reading === pending) this.reading = undefined
    })
    this.reading = pending
    return pending
  }

  /** A picker or decode can outlive another window's change. A read already
   * in flight when the caller resumes may still carry the earlier policy. */
  async refreshForTransfer(): Promise<boolean> {
    if (this.reading) await this.reading
    await this.load(true)
    return this.transferReady
  }

  async list(force = false): Promise<ImageScopeEntry[]> {
    const store = await this.load(force)
    return store.entries.map(entry => ({ ...entry, overrides: { ...entry.overrides } }))
  }

  async getFolder(folderPath: string): Promise<ImageScopeEntry | null> {
    const target = normalizeScopePath(folderPath)
    const store = await this.load()
    return store.entries.find(entry => entry.kind === 'folder' && scopePathKey(entry.path) === scopePathKey(target)) ?? null
  }

  async getDocument(documentPath: string): Promise<ImageScopeEntry | null> {
    const target = normalizeScopePath(documentPath)
    const store = await this.load()
    return store.entries.find(entry => entry.kind === 'document' && scopePathKey(entry.path) === scopePathKey(target)) ?? null
  }

  /** 所有窗口先独占同一个暂存名，再读取磁盘；不能用空回退或旧缓存覆盖用户配置。 */
  private async update(kind: ImageScopeKind, targetPath: string, overrides: ImageScopeOverrides, guard?: ScopeGuard, publication?: ScopePublication): Promise<void> {
    const normalizedPath = normalizeScopePath(targetPath)
    if (!normalizedPath) throw new Error('EMPTY_SCOPE_PATH')
    const sanitized = sanitizeImageScopeOverrides(overrides)
    if (sanitized.problems.length) throw new Error('图片覆盖设置无效，原配置未修改')
    await migrationPathExists(path.dirname(this.filePath), true)
    await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true })
    const tmp = this.filePath + '.tmp'
    const handle = await fs.promises.open(tmp, 'wx').catch(error => {
      if (error.code === 'EEXIST') throw new Error('图片配置暂存文件已存在，请检查其他窗口或未完成的保存')
      throw error
    })
    const owned = await handle.stat({ bigint: true })
    const unchangedTemp = async () => {
      const now = await fs.promises.lstat(tmp, { bigint: true })
      return now.isFile() && now.ino === owned.ino && now.dev === owned.dev
    }
    let expected = ''
    try {
      const original = await this.readPolicy()
      let store: ImageScopeStoreFile
      try { store = this.parsePolicy(original, true) } catch {
        throw Error('图片配置无法完整读取，请先检查 image-scopes.json')
      }
      if (guard && !guard(store.entries)) throw Error('SCOPE_CHANGED')
      const entries = store.entries.filter(entry => !(entry.kind === kind && scopePathKey(entry.path) === scopePathKey(normalizedPath)))
      if (Object.keys(sanitized.overrides).length) {
        entries.push({ kind, path: normalizedPath, overrides: sanitized.overrides, updatedAt: this.now().toISOString() })
      }
      const body: ImageScopeStoreFile = { schemaVersion: 1, entries }
      expected = JSON.stringify(body, null, 2) + '\n'
      await handle.writeFile(expected, 'utf8')
      await handle.sync()
      await handle.close()
      if (publication) await publication.prepare()
      if (!await unchangedTemp() || await fs.promises.readFile(tmp, 'utf8') !== expected ||
          await this.readPolicy() !== original || (guard && !guard(store.entries))) throw Error('SCOPE_CHANGED')
      publication?.dispatch()
      await fs.promises.rename(tmp, this.filePath)
      this.reading = undefined
      this.cache = body
      this.transferReady = true
    } catch (error) {
      await handle.close().catch(() => {})
      try {
        if (await unchangedTemp() && await fs.promises.readFile(tmp, 'utf8') === expected) await fs.promises.unlink(tmp)
      } catch { /* do not remove another writer's staging file */ }
      this.reading = undefined
      this.cache = null
      this.transferReady = false
      throw error
    }
  }

  async setFolder(folderPath: string, overrides: ImageScopeOverrides, guard?: ScopeGuard, publication?: ScopePublication): Promise<void> {
    await this.update('folder', folderPath, overrides, guard, publication)
  }

  async setDocument(documentPath: string, overrides: ImageScopeOverrides, guard?: ScopeGuard, publication?: ScopePublication): Promise<void> {
    await this.update('document', documentPath, overrides, guard, publication)
  }

  async remove(kind: ImageScopeKind, targetPath: string): Promise<void> {
    await this.update(kind, targetPath, {})
  }

  /** 文档路径 → 生效配置（文件夹 / 文档覆盖 + 字段来源）。 */
  resolveCached(documentPath: string | null, globalSettings: ImageSettings): ResolvedImageScope {
    // Typora's synchronous export hook must not borrow another tab's active settings.
    return resolveImageSettingsForDocument({ globalSettings, documentPath, entries: this.cache?.entries ?? [] })
  }

  async resolve(documentPath: string | null, globalSettings: ImageSettings): Promise<ResolvedImageScope> {
    const entries = await this.list()
    return resolveImageSettingsForDocument({ globalSettings, documentPath, entries })
  }
}
