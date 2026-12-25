/**
 * 远程图片下载（墨章图片资产操作）。
 *
 * 约束：
 * - 复用 `fetchRemoteImage` 的 URL 安全校验（拒绝内网/凭据 URL）、重定向复检、
 *   内容类型与大小限制；本模块额外做图片结构及解码校验与原子写。
 * - 下载只新增 Local Location，不自动改写 Markdown；替换引用由调用方显式触发。
 * - 同名不同内容绝不覆盖：自动追加内容哈希后缀。
 * - 已有本地/缓存副本优先复用，避免重复下载。
 */

import * as fs from 'fs/promises'
import { githubErrorMessage } from './github-connection-test'
import type { GitHubImageSession } from './github-image-session'
import { migrationPathExists } from './migration-path-exists'
import { verifyTransferImage } from './image-signature'
export { sniffImageFormat } from './image-signature'
import { createReadStream } from 'fs'
import * as path from 'path'
import { createHash, randomBytes } from 'crypto'
import type { ImageAssetService } from './image-asset-service'
import {
  listLocalLocationsByReuseOrder,
  type AssetLocationType,
  type ReuseResultKind,
} from './image-asset-model'
import { sha256File, verifyLocalLocationContent, type ImageAssetRecord } from './image-asset-index'
import type { ImageDataPaths } from './image-data-paths'
import { sanitizeShareFilename } from './image-share-import'
import type { ImageTransferTaskStore } from './image-transfer-task-store'
import { fetchRemoteImage, type FetchLike, type RemoteFetchErrorCode } from './image-remote-fetch'
import { extensionFromUrl, validateRemoteImageUrl } from './image-remote-url'

export type ImageDownloadPlacement = 'project' | 'library' | 'offline' | 'custom'

export type ImageDownloadErrorCode =
  | RemoteFetchErrorCode
  | 'INVALID_IMAGE_BYTES'
  | 'DESTINATION_UNAVAILABLE'
  | 'DESTINATION_INVALID'
  | 'PATH_ESCAPE'
  | 'WRITE_FAILED'
  | 'ASSET_RECORD_FAILED'
  | 'SOURCE_LOCATION_MISSING'
  | 'DOWNLOAD_IN_PROGRESS'

export interface DownloadImageInput {
  /** Bytes checked by an authorized source adapter. Do not consult other local locations or follow a URL. */
  verifiedBlob?: { bytes: Uint8Array; sha256: string; destination?:{
    file:string; existing:boolean; locations:NonNullable<import('./image-asset-index').UpsertLocalFileInput['verifiedRemotes']>
    beforeFile():Promise<void>; verifyFile():Promise<void>; beforeIndex():void
  } }
  url: string
  /** 当前文档目录；`project` 目标必须提供。 */
  documentPath?: string | null
  /** 当前文档图片目录（绝对路径）；`project` 目标必须提供。 */
  projectDirectory?: string | null
  placement: ImageDownloadPlacement
  /** `custom` 目标的绝对目录。 */
  customDirectory?: string | null
  /** 已知资产 ID；缺省时按远程 URL 或内容哈希匹配。 */
  assetId?: string | null
  signal?: AbortSignal
  current?: () => boolean
  revalidatePolicy?: () => Promise<boolean>
  /** 资产映射中的原始文件名（优先恢复）。 */
  originalFilename?: string | null
}

export interface ImageDownloadResult {
  ok: boolean
  code?: ImageDownloadErrorCode
  message: string
  filePath: string | null
  sha256: string | null
  assetId: string | null
  locationId: string | null
  /** 兼容旧调用方；等于 `resultKind !== 'DOWNLOADED_NEW'`。 */
  reused: boolean
  /** 真实动作：复用本地 / 复制本地 / 新下载 / 失败。 */
  resultKind: ReuseResultKind
  /** 实际发生的网络下载次数（0 或 1）。 */
  networkTransfers: number
  /** 实际发生的本地文件复制次数（0 或 1）。 */
  localCopies: number
  /** 实际通过网络接收的字节数；复用为 0。 */
  bytesTransferred: number
  taskId: string | null
}

export interface ImageDownloadServiceOptions {
  session?: GitHubImageSession
  paths: ImageDataPaths
  assets: ImageAssetService
  tasks?: ImageTransferTaskStore
  fetchImpl?: FetchLike
  maxBytes?: number
  readLibraryDirectory?: () => string | null
  readMaxTransientRetries?: () => number
  now?: () => Date
}

const DEFAULT_MAX_BYTES = 50 * 1024 * 1024

interface FileIdentity {
  dev: bigint
  ino: bigint
}

async function removeOwnedFile(file: string, owned: FileIdentity): Promise<void> {
  try {
    const current = await fs.lstat(file, { bigint: true })
    if (current.isFile() && current.dev === owned.dev && current.ino === owned.ino) {
      await fs.unlink(file)
    }
  } catch { /* The path may have been replaced or become inaccessible. */ }
}

async function writeExclusiveTemporaryFile(
  targetPath: string,
  source: { filePath: string } | { bytes: Uint8Array },
): Promise<{
  path: string
  identity: FileIdentity
}> {
  const directory = path.dirname(targetPath)
  let temporary = ''
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined
  for (let attempt = 0; attempt < 4; attempt++) {
    temporary = path.join(
      directory,
      `.${path.basename(targetPath)}.${process.pid}.${randomBytes(12).toString('hex')}.tmp`,
    )
    try {
      handle = await fs.open(temporary, 'wx')
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  if (!handle) throw Error('无法创建独占图片临时文件')

  let identity: FileIdentity | undefined
  try {
    const stat = await handle.stat({ bigint: true })
    if (stat.ino === 0n) throw Error('文件系统未提供可验证的临时文件身份')
    identity = { dev: stat.dev, ino: stat.ino }
    if ('filePath' in source) {
      for await (const chunk of createReadStream(source.filePath)) {
        const bytes = Uint8Array.from(chunk)
        let offset = 0
        while (offset < bytes.byteLength) {
          const { bytesWritten } = await handle.write(bytes, offset, bytes.byteLength - offset)
          if (bytesWritten === 0) throw Error('图片临时文件写入未取得进展')
          offset += bytesWritten
        }
      }
    } else {
      await handle.writeFile(new Uint8Array(source.bytes))
    }
    await handle.sync()
    await handle.close()
    return { path: temporary, identity }
  } catch (error) {
    await handle.close().catch(() => {})
    if (identity) await removeOwnedFile(temporary, identity)
    throw error
  }
}

function fail(
  code: ImageDownloadErrorCode,
  message: string,
  taskId: string | null = null,
  assetId: string | null = null,
  extra: { networkTransfers?: number; bytesTransferred?: number } = {},
): ImageDownloadResult {
  return {
    ok: false,
    code,
    message,
    filePath: null,
    sha256: null,
    assetId,
    locationId: null,
    reused: false,
    resultKind: 'TRANSFER_FAILED',
    networkTransfers: extra.networkTransfers ?? 0,
    localCopies: 0,
    bytesTransferred: extra.bytesTransferred ?? 0,
    taskId,
  }
}

function isAbsoluteDirectory(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || /^\\\\[^\\]/.test(value)
}

type DownloadLocationType = Extract<AssetLocationType, 'project' | 'library' | 'offline'>

function destinationDirectory(
  input: DownloadImageInput,
  paths: ImageDataPaths,
): { dir: string | null; type: DownloadLocationType; invalid?: boolean } {
  if (input.placement === 'project') {
    const dir = input.projectDirectory?.trim() || null
    return { dir, type: 'project', invalid: !!dir && !isAbsoluteDirectory(dir) }
  }
  if (input.placement === 'library') {
    return { dir: paths.libraryImagesDir, type: 'library' }
  }
  if (input.placement === 'offline') {
    return { dir: paths.offlineObjectsDir, type: 'offline' }
  }
  const dir = input.customDirectory?.trim() || null
  return { dir, type: 'project', invalid: !!dir && !isAbsoluteDirectory(dir) }
}

/** 恢复原始文件名时，若扩展名与真实内容不一致，以内容格式为准。 */
function alignExtension(filename: string, extension: string | null): string {
  if (!extension) return filename
  const current = path.extname(filename).replace(/^\./, '').toLowerCase()
  if (current === extension || (current === 'jpeg' && extension === 'jpg')) return filename
  const base = filename.slice(0, filename.length - path.extname(filename).length)
  return `${base}.${extension}`
}

function normalizedExtension(extension: string | null, fallback: string): string {
  const value = (extension ?? '').replace(/^\./, '').toLowerCase()
  return /^[a-z0-9]{1,8}$/.test(value) ? value : fallback
}

function ensureExtension(filename: string, extension: string): string {
  return path.extname(filename) ? filename : `${filename}.${extension}`
}

export class ImageDownloadService {
  private readonly inFlight = new Map<string, Promise<ImageDownloadResult>>()
  private readonly fetchImpl: FetchLike | null
  private readonly maxBytes: number
  private cancelableRequestId = 0

  constructor(private readonly options: ImageDownloadServiceOptions) {
    this.fetchImpl = options.fetchImpl ?? (globalThis as { fetch?: FetchLike }).fetch ?? null
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  }

  /** 同一 URL/资产 + 目标目录的并发请求复用同一个 Promise。 */
  download(input: DownloadImageInput): Promise<ImageDownloadResult> {
    const gallery = input.placement === 'library' && this.options.readLibraryDirectory
      ? this.options.readLibraryDirectory() : this.options.paths.libraryImagesDir
    const baseKey = `${gallery ?? ''}|${input.assetId ?? ''}|${input.url}|${input.placement}|${input.projectDirectory ?? ''}|${input.customDirectory ?? ''}`
    const key = input.signal || input.current || input.revalidatePolicy ? `${baseKey}|cancelable:${++this.cancelableRequestId}` : baseKey
    const running = this.inFlight.get(key)
    if (running) return running
    const task = this.run(input, gallery).finally(() => this.inFlight.delete(key))
    this.inFlight.set(key, task)
    return task
  }

  private async run(input: DownloadImageInput, gallery: string | null): Promise<ImageDownloadResult> {
    const cancelled = () => {
      try {
        return input.signal?.aborted || (input.current && !input.current()) || (input.placement === 'library' &&
          this.options.readLibraryDirectory && gallery !== this.options.readLibraryDirectory())
      }
      catch { return true }
    }
    const policyCancelled = async () => {
      try { return cancelled() || (input.revalidatePolicy && !await input.revalidatePolicy()) || cancelled() }
      catch { return true }
    }
    if (cancelled()) return fail('CANCELLED', '下载已取消')
    const safety = validateRemoteImageUrl(input.url)
    if (!safety.ok || !safety.normalized) {
      return fail('INVALID_URL', '远程图片地址无效或指向内网/本地地址')
    }
    const url = safety.normalized
    const destination = destinationDirectory(input, { ...this.options.paths, libraryImagesDir: gallery })
    if (destination.invalid) return fail('DESTINATION_INVALID', '下载目录必须是绝对路径')
    if (!destination.dir) {
      return fail('DESTINATION_UNAVAILABLE', destination.type === 'library'
        ? '全局图库未启用或未选择目录'
        : '未找到可用的下载目录')
    }
    const dir = path.resolve(destination.dir)
    try { await migrationPathExists(dir, true) }
    catch { return fail('PATH_ESCAPE', '下载目录不可用或包含重定向') }
    const fixed = input.verifiedBlob?.destination

    const session = this.options.session
    const targetImage = !input.verifiedBlob && session?.match(url)
    if (targetImage && session) {
      try {
        if (await policyCancelled()) return fail('CANCELLED', '下载已取消')
        const { bytes, hash } = await session.read(targetImage, input.signal, input.current)
        input = { ...input, verifiedBlob: { bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), sha256: hash } }
      } catch (error) {
        return cancelled() ? fail('CANCELLED', '下载已取消') : fail('NETWORK_ERROR', githubErrorMessage(error) ?? '无法验证 GitHub 图片，请核对仓库权限、分支、文件与登录状态')
      }
    }
    let asset: ImageAssetRecord | null
    try {
      asset = input.verifiedBlob ? null : await this.findAsset(input.assetId, url)
    } catch {
      return fail('ASSET_RECORD_FAILED', '资产索引不可读，已取消下载')
    }
    let taskId: string | null = null
    let networkTransfers = 0
    let downloadedBytes = 0
    let attempts = 0
    const failed = async (code: ImageDownloadErrorCode, message: string): Promise<ImageDownloadResult> => {
      if (taskId && this.options.tasks) {
        try {
          await this.options.tasks.update(taskId, {
            status: code === 'CANCELLED' ? 'cancelled' : 'failed',
            errorCode: code,
            attempt: attempts,
            resultKind: 'TRANSFER_FAILED',
          })
        } catch { /* keep the transfer result if task diagnostics cannot be persisted */ }
      }
      return fail(code, message, taskId, asset?.assetId ?? null, {
        networkTransfers,
        bytesTransferred: downloadedBytes,
      })
    }
    if (this.options.tasks) {
      try {
        const taskAssetId = asset?.assetId
          ?? `pending_${createHash('sha256').update(url).digest('hex').slice(0, 32)}`
        const task = await this.options.tasks.enqueue({ kind: 'download', assetId: taskAssetId })
        taskId = task.taskId
        await this.options.tasks.update(task.taskId, { status: 'running' })
      } catch {
        taskId = null
      }
    }
    if (cancelled()) return failed('CANCELLED', '下载已取消')

    let sourceBytes: Uint8Array | null = input.verifiedBlob?.bytes ?? null
    let sourcePath: string | null = null
    let sha256: string | null = null
    let extension: string | null = null
    if (sourceBytes) {
      sha256 = createHash('sha256').update(sourceBytes).digest('hex')
      if (sha256 !== input.verifiedBlob?.sha256 || sourceBytes.length > this.maxBytes) return failed('INVALID_IMAGE_BYTES', '图片校验失败')
      networkTransfers = 1; downloadedBytes = sourceBytes.length
    }

    // 只复用内容校验通过的本地位置：文件被替换或缺失时标记失效，再尝试下一个。
    if (asset) {
      for (const candidate of listLocalLocationsByReuseOrder(asset.locations)) {
        if (cancelled()) return failed('CANCELLED', '下载已取消')
        const state = await verifyLocalLocationContent(candidate)
        if (state === 'verified') {
          sourcePath = candidate.locator
          sha256 = candidate.sha256
          break
        }
        if (state === 'content-changed') {
          await this.options.assets.markLocationUnavailable(candidate.locationId)
        }
      }
    }

    if (!sourcePath && !sourceBytes) {
      if (!this.fetchImpl) return failed('NETWORK_ERROR', '当前环境不支持远程下载')
      const configuredRetries = this.options.readMaxTransientRetries?.() ?? 3
      const maxRetries = Number.isFinite(configuredRetries)
        ? Math.max(0, Math.min(10, Math.floor(configuredRetries)))
        : 3
      let fetched: Awaited<ReturnType<typeof fetchRemoteImage>> | null = null
      while (attempts <= maxRetries) {
        if (await policyCancelled()) return failed('CANCELLED', '下载已取消')
        attempts += 1
        networkTransfers += 1
        fetched = await fetchRemoteImage(this.fetchImpl, url, this.maxBytes, input.signal)
        if (fetched.ok) break
        if (fetched.code === 'CANCELLED') return failed('CANCELLED', '下载已取消')
        const retryable = fetched.code === 'NETWORK_ERROR'
          || (fetched.code === 'HTTP_ERROR' && /^HTTP 5\d\d$/.test(fetched.message))
        if (!retryable || attempts > maxRetries) return failed(fetched.code, fetched.message)
        if (taskId && this.options.tasks) {
          try { await this.options.tasks.update(taskId, { status: 'running', attempt: attempts }) } catch { /* diagnostics only */ }
        }
        const delayMs = Math.min(100 * (2 ** (attempts - 1)), 1000)
        const delayCompleted = await new Promise<boolean>(resolve => {
          if (cancelled()) return resolve(false)
          const onAbort = () => {
            clearTimeout(timer)
            input.signal?.removeEventListener('abort', onAbort)
            resolve(false)
          }
          const timer = setTimeout(() => {
            input.signal?.removeEventListener('abort', onAbort)
            resolve(true)
          }, delayMs)
          input.signal?.addEventListener('abort', onAbort, { once: true })
        })
        if (!delayCompleted) return failed('CANCELLED', '下载已取消')
      }
      if (!fetched?.ok) return failed('NETWORK_ERROR', '远程图片下载失败')
      if (cancelled()) return failed('CANCELLED', '下载已取消')
      downloadedBytes = fetched.bytes.byteLength
      sourceBytes = fetched.bytes
      sha256 = fetched.sha256
    }
    if (sourceBytes) {
      try { extension = await verifyTransferImage(sourceBytes, input.signal) }
      catch { return cancelled() ? failed('CANCELLED', '下载已取消') : failed('INVALID_IMAGE_BYTES', '图片格式不支持、内容损坏或尺寸异常') }
    }

    const fallbackExt = normalizedExtension(extension ?? extensionFromUrl(url), 'img')
    let urlName = ''
    try {
      urlName = path.basename(decodeURIComponent(new URL(url).pathname))
    } catch {
      urlName = ''
    }
    const mappedName = asset?.filename || input.originalFilename || urlName
    const safeName = ensureExtension(sanitizeShareFilename(mappedName || 'image', 'image'), fallbackExt)
    const baseName = alignExtension(safeName, extension)

    if (await policyCancelled()) return failed('CANCELLED', '下载已取消')
    try {
      if (!await migrationPathExists(dir, true) && !fixed) await fs.mkdir(dir, { recursive: true })
      if (!await migrationPathExists(dir, true)) return failed('PATH_ESCAPE', '下载目录已变化')
    } catch {
      return failed('DESTINATION_UNAVAILABLE', '下载目录不可创建或不可写')
    }

    if (fixed && (path.join(dir,baseName) !== fixed.file || path.dirname(fixed.file) !== dir)) return failed('PATH_ESCAPE','目标与预案不符')
    const target = fixed ? { ok:true as const,path:fixed.file,existingSame:fixed.existing,existingSha:sha256 } :
      await this.resolveTargetPath(dir, baseName, sha256).catch(() => ({ ok: false as const }))
    if (!target.ok) return failed('PATH_ESCAPE', '目标路径越过了下载目录')
    if (cancelled()) return failed('CANCELLED', '下载已取消')

    let resultKind: Extract<ReuseResultKind, 'REUSED_LOCAL' | 'COPIED_EXISTING_LOCAL' | 'DOWNLOADED_NEW'> =
      'DOWNLOADED_NEW'
    let localCopies = 0
    let createdTarget: FileIdentity | undefined
    if (target.existingSame) {
      // 目标位置已有同内容文件：零网络、零复制。
      resultKind = 'REUSED_LOCAL'
      sha256 = target.existingSha ?? sha256
    } else {
      let temporary: { path: string; identity: FileIdentity } | undefined
      try {
        const expectedSha = sha256
        const output = sourcePath
          ? { filePath: sourcePath }
          : sourceBytes ? { bytes: sourceBytes } : null
        if (!output) return failed('SOURCE_LOCATION_MISSING', '没有可复用的本地副本')

        temporary = await writeExclusiveTemporaryFile(target.path, output)
        // Target creation is atomic and exclusive: a path created after the
        // earlier collision check causes link() to fail instead of overwriting it.
        const temporaryHash = (await sha256File(temporary.path)).sha256
        if (expectedSha && temporaryHash !== expectedSha) {
          await removeOwnedFile(temporary.path, temporary.identity)
          temporary = undefined
          return failed('WRITE_FAILED', '图片临时写入完整性校验失败；未保留损坏文件')
        }

        if (await policyCancelled()) {
          await removeOwnedFile(temporary.path, temporary.identity)
          temporary = undefined
          return failed('CANCELLED', '下载已取消')
        }

        if (fixed) await fixed.beforeFile()
        if (!await migrationPathExists(dir, true)) throw Error('PATH_ESCAPE')
        await fs.link(temporary.path, target.path)
        createdTarget = temporary.identity
        await fs.unlink(temporary.path)
        temporary = undefined
        resultKind = sourcePath ? 'COPIED_EXISTING_LOCAL' : 'DOWNLOADED_NEW'
        if (sourcePath) localCopies = 1

        // Verify the published path too; the hard link keeps it on the same
        // inode as the exclusively created temporary file.
        sha256 = (await sha256File(target.path)).sha256
        if (expectedSha && sha256 !== expectedSha) {
          await removeOwnedFile(target.path, createdTarget)
          createdTarget = undefined
          return failed('WRITE_FAILED', '图片写入后完整性校验失败；未保留损坏文件')
        }
        if (cancelled()) {
          await removeOwnedFile(target.path, createdTarget)
          createdTarget = undefined
          return failed('CANCELLED', '下载已取消')
        }
      } catch {
        if (temporary) await removeOwnedFile(temporary.path, temporary.identity)
        if (createdTarget) await removeOwnedFile(target.path, createdTarget)
        return failed('WRITE_FAILED', '图片写入失败；原有文件与 Markdown 均未改动')
      }
    }

    // 资产绑定：优先同一 Asset ID；否则按内容哈希归并。
    let locationId: string | null = null
    try {
      if (asset) {
        if (cancelled()) {
          if (createdTarget) await removeOwnedFile(target.path, createdTarget)
          return failed('CANCELLED', '下载已取消')
        }
        const updated = await this.options.assets.recordLocation({
          assetId: asset.assetId,
          type: destination.type,
          expectedSha256: asset.sha256,
          locator: target.path,
          relativePath: path.basename(target.path),
          availability: 'available',
        })
        const record = updated.locations.find(item => item.locator === target.path)
        locationId = record?.locationId ?? null
        asset = updated
      } else {
        if (cancelled()) {
          if (createdTarget) await removeOwnedFile(target.path, createdTarget)
          return failed('CANCELLED', '下载已取消')
        }
        if (fixed) await fixed.verifyFile()
        const upserted = await this.options.assets.upsertLocalFile({
          ...(fixed && { beforePublish:fixed.beforeIndex,verifiedRemotes:fixed.locations }),
          filePath: target.path,
          expectedSha256: sha256 ?? undefined,
          filename: path.basename(target.path),
          locationType: destination.type,
          relativePath: path.basename(target.path),
        })
        asset = upserted.asset
        if (taskId && this.options.tasks) {
          try { await this.options.tasks.update(taskId, { assetId: asset.assetId }) } catch { /* diagnostics only */ }
        }
        const record = upserted.asset.locations.find(item => item.locator === target.path)
        locationId = record?.locationId ?? null
      }
    } catch {
      return failed('ASSET_RECORD_FAILED', '图片已下载，但资产索引写入失败')
    }

    // 把远程 URL 绑定到同一资产，后续下载可按 URL 找到已有副本。
    if (asset && !fixed) {
      const hasRemote = asset.locations.some(
        location => location.type === 'github' && location.locator === url,
      )
      if (!hasRemote) {
        try {
          asset = await this.options.assets.recordLocation({
            assetId: asset.assetId,
            type: 'github',
            locator: url,
            availability: 'available',
          })
        } catch { /* 远程位置记录失败不影响本地副本 */ }
      }
    }

    if (taskId && this.options.tasks) {
      try {
        await this.options.tasks.update(taskId, {
          status: 'succeeded',
          attempt: attempts,
          locationId,
          resultKind,
        })
      } catch { /* 任务记录失败不影响下载结果 */ }
    }

    return {
      ok: true,
      message: resultKind === 'REUSED_LOCAL'
        ? '本地已有相同图片，已直接复用，无需重复下载'
        : resultKind === 'COPIED_EXISTING_LOCAL'
          ? '已复用本地已有图片并复制到目标目录，无需联网下载'
          : '图片已下载',
      filePath: target.path,
      sha256,
      assetId: asset?.assetId ?? null,
      locationId,
      reused: resultKind !== 'DOWNLOADED_NEW',
      resultKind,
      networkTransfers,
      localCopies,
      bytesTransferred: downloadedBytes,
      taskId,
    }
  }

  private async findAsset(assetId: string | null | undefined, url: string): Promise<ImageAssetRecord | null> {
    const list = await this.options.assets.list()
    if (assetId) {
      const found = list.find(asset => asset.assetId === assetId)
      if (found) return found
    }
    return list.find(asset => asset.locations.some(
      location => location.type === 'github' && location.locator === url,
    )) ?? null
  }

  /**
   * 同名文件：内容一致直接复用；不一致时追加内容哈希，绝不覆盖。
   */
  private async resolveTargetPath(
    dir: string,
    filename: string,
    sha256: string | null,
  ): Promise<{ ok: true; path: string; existingSame: boolean; existingSha: string | null } | { ok: false }> {
    const candidate = path.resolve(dir, filename)
    const inside = candidate === dir || candidate.startsWith(`${dir}${path.sep}`)
    if (!inside) return { ok: false }

    const existing = await migrationPathExists(candidate)
    if (!existing) return { ok: true, path: candidate, existingSame: false, existingSha: null }

    if (sha256) {
      const existingSha = (await sha256File(candidate)).sha256
      if (existingSha === sha256) {
        return { ok: true, path: candidate, existingSame: true, existingSha }
      }
    }
    const extension = path.extname(candidate)
    const base = candidate.slice(0, candidate.length - extension.length)
    const suffix = sha256 ? sha256.slice(0, 8) : String(Date.now())
    const unique = `${base}-${suffix}${extension}`
    const uniqueInside = unique === dir || unique.startsWith(`${dir}${path.sep}`)
    if (!uniqueInside) return { ok: false }
    const uniqueExists = await migrationPathExists(unique)
    if (uniqueExists && sha256) {
      const existingSha = (await sha256File(unique)).sha256
      if (existingSha === sha256) {
        return { ok: true, path: unique, existingSame: true, existingSha }
      }
    }
    return { ok: true, path: unique, existingSame: false, existingSha: null }
  }
}
