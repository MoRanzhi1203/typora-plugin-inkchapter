/**
 * 离线资源准备（P4）。
 *
 * 严格边界：
 * - 不改写原 Markdown 的远程 URL；透明离线回退未经验证，不做 DOM 劫持。
 * - 支持两条安全路径：
 *   1. 固定离线：把缺失远端下载为受保护离线对象，并写本地清单；
 *   2. 离线工作副本：另存一份 Markdown，仅把副本中的引用改为副本内 `assets/`。
 * - 本地已有文件直接视为可用，不重复下载或复制。
 */

import * as fs from 'fs/promises'
import { createHash, randomBytes } from 'crypto'
import * as path from 'path'
import {
  isPathInside, parseMarkdownImageReferences,
} from './image-asset-model'
import { checkMigrationFile, migrationPathExists } from './image-path-migration'
import { detachedImageToken } from './image-reference-rewrite'
import { applySourcePatches } from '../infrastructure/document-source-transaction'
import { guessMimeType, sha256File } from './image-asset-index'
import type { ImageCacheService } from './image-cache-service'
import type { ImageDataPaths } from './image-data-paths'
import { fetchRemoteImage, type FetchLike } from './image-remote-fetch'
import {
  buildOfflineAssetName,
  extensionFromUrl,
  validateRemoteImageUrl,
} from './image-remote-url'

export const OFFLINE_MANIFEST_SCHEMA_VERSION = 1

export type OfflineEntryStatus = 'available' | 'downloaded' | 'reused-cache' | 'inline' | 'failed'

export interface OfflineManifestEntry {
  source: string
  status: OfflineEntryStatus
  objectRelativePath: string | null
  sha256: string | null
  sizeBytes: number | null
  reason: string | null
}

export interface OfflineManifest {
  schemaVersion: number
  documentKey: string
  documentName: string
  createdAt: string
  entries: OfflineManifestEntry[]
}

export interface PrepareDocumentOfflineInput {
  markdown: string
  documentPath: string
  /** An authorized caller can pin the exact manifest baseline and observe verified object writes. */
  expectedManifest?:string|null
  onObject?:(file:string,digest:string)=>void
  beforePublish?:()=>void
  cache?: ImageCacheService
  assetRoot?: string | null
  current?: () => boolean
  revalidatePolicy?: () => Promise<boolean>
  signal?: AbortSignal
  inspect?: (bytes: Buffer) => string
}

export interface PrepareDocumentOfflineResult {
  ok: boolean
  manifest: OfflineManifest | null
  manifestPath: string | null
  total: number
  available: number
  downloaded: number
  reusedCache: number
  failed: number
  error?: string
}

export interface ImageOfflineServiceOptions {
  paths: ImageDataPaths
  maxDownloadBytes: number
  fetchImpl?: FetchLike
  now?: () => Date
}

function documentKeyOf(documentPath: string): string {
  return createHash('sha256')
    .update(documentPath.replace(/\\/g, '/').toLowerCase(), 'utf8')
    .digest('hex')
    .slice(0, 16)
}

// Match a pinned URL exactly without persisting query strings or credentials.
function remoteKey(url: string): string {
  return 'sha256:' + createHash('sha256').update(url).digest('hex')
}

function extensionOfLocalFile(filePath: string): string | null {
  const match = /\.([a-zA-Z0-9]{1,8})$/.exec(filePath)
  return match ? match[1].toLowerCase() : null
}

function isSafeOfflineObjectPath(relativePath: unknown): relativePath is string {
  if (typeof relativePath !== 'string' || !relativePath || relativePath.includes('\0')) return false
  const segments = relativePath.replace(/\\/g, '/').split('/')
  return segments.length === 2
    && segments[0] === 'objects'
    && !!segments[1]
    && segments[1] !== '.'
    && segments[1] !== '..'
    && !segments[1].includes(':')
}

export class ImageOfflineService {
  private readonly fetchImpl: FetchLike
  private readonly now: () => Date

  constructor(private readonly options: ImageOfflineServiceOptions) {
    const globalFetch = (globalThis as { fetch?: FetchLike }).fetch
    if (!options.fetchImpl && !globalFetch) throw new Error('fetch is not available')
    this.fetchImpl = options.fetchImpl ?? (globalFetch as FetchLike)
    this.now = options.now ?? (() => new Date())
  }

  manifestPathFor(documentPath: string): string {
    return path.join(this.options.paths.offlineManifestsDir, `${documentKeyOf(documentPath)}.json`)
  }

  async prepareDocumentOffline(input: PrepareDocumentOfflineInput): Promise<PrepareDocumentOfflineResult> {
    const references = parseMarkdownImageReferences(input.markdown, input.documentPath)
    const current = () => !input.signal?.aborted && (!input.current || input.current())
    const revalidate = async () => {
      if (!current() || (input.revalidatePolicy && !await input.revalidatePolicy()) || !current()) throw Error('CANCELLED')
    }
    const manifestPath = this.manifestPathFor(input.documentPath)
    const previous = await migrationPathExists(manifestPath) ? (await sha256File(manifestPath)).sha256 : null
    if (input.expectedManifest !== undefined && previous !== input.expectedManifest) throw Error('MANIFEST_CHANGED')
    if (previous && !await this.readManifest(input.documentPath)) throw Error('INVALID_MANIFEST')
    const pinned = new Map<string, OfflineManifestEntry>()
    const unavailable = new Map<string, OfflineManifestEntry>()
    const localSources = new Map<string, string>()
    const entries: OfflineManifestEntry[] = []
    let downloaded = 0
    let reusedCache = 0
    let failed = 0

    for (const reference of references) {
      if (!current()) throw Error('CANCELLED')
      if (reference.resolved.kind === 'data') {
        entries.push({
          source: 'inline',
          status: 'inline',
          objectRelativePath: null,
          sha256: null,
          sizeBytes: null,
          reason: null,
        })
        continue
      }
      if (reference.resolved.kind === 'unsupported') {
        entries.push({
          source: remoteKey(reference.resolved.remoteUrl ?? reference.rawDestination),
          status: 'failed',
          objectRelativePath: null,
          sha256: null,
          sizeBytes: null,
          reason: 'UNSUPPORTED_DESTINATION',
        })
        failed++
        continue
      }

      if (reference.resolved.kind === 'local-relative' || reference.resolved.kind === 'local-absolute') {
        const filePath = reference.resolved.fsPath
        const exists = filePath && !/^(?:\\\\|\/\/)/.test(filePath) && guessMimeType(filePath) &&
          (isPathInside(path.dirname(input.documentPath), filePath) || (input.assetRoot && isPathInside(input.assetRoot, filePath))) &&
          await migrationPathExists(filePath).catch(() => false)
        if (!exists || !filePath) {
          entries.push({
            source: path.basename(reference.resolved.decoded),
            status: 'failed',
            objectRelativePath: null,
            sha256: null,
            sizeBytes: null,
            reason: 'LOCAL_MISSING',
          })
          failed++
          continue
        }
        const digest = await sha256File(filePath)
        localSources.set(filePath, digest.sha256)
        entries.push({
          source: path.basename(filePath),
          status: 'available',
          objectRelativePath: null,
          sha256: digest.sha256,
          sizeBytes: digest.sizeBytes,
          reason: null,
        })
        continue
      }

      // remote
      const safety = validateRemoteImageUrl(reference.resolved.remoteUrl ?? '')
      if (!safety.ok) {
        entries.push({
          source: remoteKey(reference.resolved.remoteUrl ?? reference.rawDestination),
          status: 'failed',
          objectRelativePath: null,
          sha256: null,
          sizeBytes: null,
          reason: safety.reason ?? 'INVALID_URL',
        })
        failed++
        continue
      }

      const normalizedRemoteUrl = safety.normalized ?? reference.rawDestination
      const prior = pinned.get(normalizedRemoteUrl) ?? unavailable.get(normalizedRemoteUrl)
      if (prior) {
        if (prior.status === 'failed') failed++
        entries.push({ ...prior, source: remoteKey(reference.resolved.remoteUrl ?? reference.rawDestination) })
        continue
      }
      const cached = input.cache ? await input.cache.get(normalizedRemoteUrl) : null
      const cachedPath = cached && input.cache ? input.cache.filePathFor(cached) : null
      if (cached && cachedPath && await migrationPathExists(cachedPath) &&
          (await fs.stat(cachedPath)).size <= this.options.maxDownloadBytes) {
        const bytes = await fs.readFile(cachedPath)
        input.inspect?.(bytes)
        const objectName = buildOfflineAssetName(cached.sha256, cached.extension, entries.length)
        const target = path.join(this.options.paths.offlineObjectsDir, objectName)
        await revalidate()
        await this.storePin(target, new Uint8Array(bytes), cached.sha256, current,input.beforePublish)
        input.onObject?.(target,cached.sha256)
        entries.push({
          source: remoteKey(reference.resolved.remoteUrl ?? reference.rawDestination),
          status: 'reused-cache',
          objectRelativePath: path.relative(this.options.paths.offlineRoot, target).replace(/\\/g, '/'),
          sha256: cached.sha256,
          sizeBytes: bytes.length,
          reason: null,
        })
        pinned.set(normalizedRemoteUrl, entries[entries.length - 1])
        reusedCache++
        continue
      }

      await revalidate()
      const fetched = await fetchRemoteImage(this.fetchImpl, normalizedRemoteUrl, this.options.maxDownloadBytes, input.signal)
      if (!fetched.ok) {
        entries.push({
          source: remoteKey(reference.resolved.remoteUrl ?? reference.rawDestination),
          status: 'failed',
          objectRelativePath: null,
          sha256: null,
          sizeBytes: null,
          reason: fetched.code,
        })
        unavailable.set(normalizedRemoteUrl, entries[entries.length - 1])
        failed++
        continue
      }
      const extension = input.inspect ? input.inspect(Buffer.from(fetched.bytes)) : fetched.extension
      const objectName = buildOfflineAssetName(fetched.sha256, extension, entries.length)
      const target = path.join(this.options.paths.offlineObjectsDir, objectName)
      await revalidate()
      await this.storePin(target, fetched.bytes, fetched.sha256, current,input.beforePublish)
      input.onObject?.(target,fetched.sha256)
      entries.push({
        source: remoteKey(reference.resolved.remoteUrl ?? reference.rawDestination),
        status: 'downloaded',
        objectRelativePath: path.relative(this.options.paths.offlineRoot, target).replace(/\\/g, '/'),
        sha256: fetched.sha256,
        sizeBytes: fetched.bytes.byteLength,
        reason: null,
      })
      pinned.set(normalizedRemoteUrl, entries[entries.length - 1])
      downloaded++
    }

    const manifest: OfflineManifest = {
      schemaVersion: OFFLINE_MANIFEST_SCHEMA_VERSION,
      documentKey: documentKeyOf(input.documentPath),
      documentName: path.basename(input.documentPath),
      createdAt: this.now().toISOString(),
      entries,
    }
    try {
      if (!current()) throw Error('CANCELLED')
      if (failed && (previous || input.current)) throw Error('INCOMPLETE_PIN')
      for (const [file, digest] of localSources) await checkMigrationFile(file, digest, 'SOURCE_CHANGED')
      for (const pin of pinned.values()) {
        await checkMigrationFile(path.join(this.options.paths.offlineRoot, pin.objectRelativePath!), pin.sha256!, 'PIN_CHANGED')
      }
      await revalidate()
      input.beforePublish?.()
      await this.writeManifest(manifestPath, manifest, previous, revalidate, current)
    } catch (error) {
      return {
        ok: false,
        manifest,
        manifestPath: null,
        total: entries.length,
        available: entries.length - failed,
        downloaded,
        reusedCache,
        failed,
        error: error instanceof Error ? error.message : String(error),
      }
    }

    return {
      ok: failed === 0,
      manifest,
      manifestPath,
      total: entries.length,
      available: entries.length - failed,
      downloaded,
      reusedCache,
      failed,
    }
  }

  async readManifest(documentPath: string): Promise<OfflineManifest | null> {
    const manifestPath = this.manifestPathFor(documentPath)
    try {
      if (!await migrationPathExists(manifestPath)) return null
      const parsed = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as OfflineManifest
      if (parsed.schemaVersion !== OFFLINE_MANIFEST_SCHEMA_VERSION
        || parsed.documentKey !== documentKeyOf(documentPath)
        || !Array.isArray(parsed.entries)
        || parsed.entries.some(entry => !entry || typeof entry !== 'object'
          || typeof entry.source !== 'string'
          || !['available', 'inline', 'downloaded', 'reused-cache', 'failed'].includes(entry.status)
          || (entry.status === 'downloaded' || entry.status === 'reused-cache'
            ? !isSafeOfflineObjectPath(entry.objectRelativePath) || typeof entry.sha256 !== 'string'
              || !/^[a-f0-9]{64}$/.test(entry.sha256) || !Number.isSafeInteger(entry.sizeBytes) || !entry.sizeBytes || entry.sizeBytes < 0
            : entry.objectRelativePath !== null))) {
        return null
      }
      return parsed
    } catch {
      return null
    }
  }

  async readPinned(documentPath: string, url: string, read: typeof import('./image-inline').readLocal) {
    const pins = await this.readManifest(documentPath)
    const pin = pins?.entries.find(e => e.objectRelativePath && (e.source === remoteKey(url) || e.source === url))
    if (!pin?.objectRelativePath || !pin.sizeBytes || pin.sizeBytes > this.options.maxDownloadBytes) return
    const file = path.join(this.options.paths.offlineRoot, ...pin.objectRelativePath.replace(/\\/g, '/').split('/'))
    const image = await read(file)
    if (image.hash === pin.sha256 && image.bytes.length === pin.sizeBytes) return { ...image, sourceFile:file }
  }

  /** 核验离线对象是否仍存在且哈希一致；本地项目文件不在此范围内。 */
  async verifyDocumentOffline(documentPath: string): Promise<{
    ok: boolean
    total: number
    verified: number
    missing: string[]
    manifest: OfflineManifest | null
  }> {
    const manifest = await this.readManifest(documentPath)
    if (!manifest) return { ok: false, total: 0, verified: 0, missing: [], manifest: null }

    const protectedEntries = manifest.entries.filter(entry => entry.objectRelativePath)
    const missing: string[] = []
    let verified = 0
    for (const entry of protectedEntries) {
      const relativePath = entry.objectRelativePath as string
      const segments = relativePath.replace(/\\/g, '/').split('/')
      const target = path.resolve(this.options.paths.offlineRoot, ...segments)
      const offlineRoot = path.resolve(this.options.paths.offlineRoot)
      const relativeTarget = path.relative(offlineRoot, target)
      const insideRoot = !!relativeTarget && relativeTarget !== '..'
        && !relativeTarget.startsWith(`..${path.sep}`)
        && !path.isAbsolute(relativeTarget)
      if (!insideRoot) {
        missing.push(relativePath)
        continue
      }
      const stat = await migrationPathExists(target).catch(() => false) ? await fs.lstat(target).catch(() => null) : null
      if (!stat?.isFile() || stat.isSymbolicLink()) {
        missing.push(entry.objectRelativePath as string)
        continue
      }
      // Reject junctions/symlinks in parent directories too. The configured
      // offline root may itself be a user-selected location; the object must
      // still resolve inside its real objects directory.
      const [realObjectsDir, realTarget] = await Promise.all([
        fs.realpath(this.options.paths.offlineObjectsDir).catch(() => null),
        fs.realpath(target).catch(() => null),
      ])
      if (!realObjectsDir || !realTarget
        || !realTarget.startsWith(`${realObjectsDir}${path.sep}`)) {
        missing.push(relativePath)
        continue
      }
      if (entry.sha256) {
        const digest = await sha256File(target).catch(() => null)
        if (!digest || digest.sha256 !== entry.sha256 || digest.sizeBytes !== entry.sizeBytes) {
          missing.push(entry.objectRelativePath as string)
          continue
        }
      }
      verified++
    }
    return {
      ok: missing.length === 0 && !manifest.entries.some(entry => entry.status === 'failed'),
      total: protectedEntries.length,
      verified,
      missing,
      manifest,
    }
  }

  /** Only publish a complete copy in a new directory. Never infer ownership from a filename. */
  async createOfflineWorkingCopy(input: {
    markdown: string
    documentPath: string
    outDir: string
    usePins?:boolean
    beforePublish?:()=>void
    assetRoot?: string | null
    current?: () => boolean
    revalidatePolicy?: () => Promise<boolean>
    signal?: AbortSignal
    inspect?: (bytes: Buffer) => string
  }): Promise<{
    ok: boolean
    outputPath: string | null
    replaced: number
    copied: number
    failed: string[]
  }> {
    const references = parseMarkdownImageReferences(input.markdown, input.documentPath)
    const assetsDir = path.join(input.outDir, 'assets')
    const outputPath = path.join(input.outDir, path.parse(input.documentPath).name + '.offline.md')
    const current = () => !input.signal?.aborted && (!input.current || input.current())
    const assertCurrent = () => { if (!current()) throw Error('CANCELLED') }
    const revalidate = async () => {
      assertCurrent()
      if (input.revalidatePolicy && !await input.revalidatePolicy()) throw Error('CANCELLED')
      assertCurrent()
    }
    const created = new Map<string, { dev: bigint; ino: bigint; hash: string }>()
    const directories = new Map<string, { dev: bigint; ino: bigint }>()
    const sources = new Map<string, string>()
    const copies = new Map<string, string>()
    const patches: Array<{ start: number; before: string; after: string }> = []
    const failed: string[] = []
    const mkdir = async (dir: string) => {
      if (await migrationPathExists(dir, true)) throw Error('DIRECTORY_EXISTS')
      assertCurrent()
      input.beforePublish?.()
      await fs.mkdir(dir)
      directories.set(dir, await fs.lstat(dir, { bigint: true }))
    }
    const writeNew = async (file: string, bytes: Uint8Array) => {
      const hash = createHash('sha256').update(bytes).digest('hex')
      if (await migrationPathExists(file)) throw Error('FILE_EXISTS')
      assertCurrent()
      input.beforePublish?.()
      const handle = await fs.open(file, 'wx')
      try {
        const { dev, ino } = await handle.stat({ bigint: true })
        created.set(file, { dev, ino, hash })
        await handle.writeFile(bytes)
      } finally { await handle.close() }
      await checkMigrationFile(file, hash, 'COPY_CHANGED')
    }
    const localBytes = async (file: string, expected?: OfflineManifestEntry) => {
      if (!await migrationPathExists(file)) throw Error('MISSING_IMAGE')
      const size = (await fs.stat(file)).size
      if (!size || size > this.options.maxDownloadBytes) throw Error('IMAGE_SIZE')
      const bytes = await fs.readFile(file)
      const digest = createHash('sha256').update(new Uint8Array(bytes)).digest('hex')
      if (bytes.length !== size || (expected && (expected.sha256 !== digest || expected.sizeBytes !== size))) throw Error('IMAGE_CHANGED')
      sources.set(file, digest)
      return bytes
    }
    try {
      assertCurrent()
      if (!path.isAbsolute(input.documentPath) || !path.isAbsolute(input.outDir)) throw Error('EXPECTED_ABSOLUTE_PATH')
      await revalidate()
      await mkdir(input.outDir)
      const pins = input.usePins !== false && references.some(r => r.resolved.kind === 'remote') ? await this.readManifest(input.documentPath) : null
      for (const ref of references) {
        assertCurrent()
        if (ref.resolved.kind === 'data') continue
        const file = ref.resolved.fsPath
        const url = ref.resolved.remoteUrl
        const key = file ?? url
        if (!key || input.markdown.slice(ref.destinationStart, ref.destinationEnd) !== ref.rawDestination) throw Error('UNSUPPORTED_REFERENCE')
        let destination = copies.get(key)
        if (!destination) {
          let bytes: Buffer
          let extension: string | null
          if (file) {
            if (/^(?:\\\\|\/\/)/.test(file) || !guessMimeType(file) ||
                (!isPathInside(path.dirname(input.documentPath), file) && !(input.assetRoot && isPathInside(input.assetRoot, file)))) throw Error('IMAGE_OUT_OF_SCOPE')
            bytes = await localBytes(file)
            extension = extensionOfLocalFile(file)
          } else if (url && validateRemoteImageUrl(url).ok) {
            const pin = pins?.entries.find(e => e.objectRelativePath && (e.source === remoteKey(url) || e.source === url))
            if (pin?.objectRelativePath) {
              const local = path.join(this.options.paths.offlineRoot, ...pin.objectRelativePath.replace(/\\/g, '/').split('/'))
              bytes = await localBytes(local, pin)
              extension = extensionOfLocalFile(local)
            } else {
              await revalidate()
              const result = await fetchRemoteImage(this.fetchImpl, url, this.options.maxDownloadBytes, input.signal)
              if (!result.ok) throw Error('REMOTE_UNAVAILABLE')
              bytes = Buffer.from(result.bytes)
              extension = result.extension ?? extensionFromUrl(url)
            }
          } else throw Error('UNSUPPORTED_REFERENCE')
          await revalidate()
          if (input.inspect) extension = input.inspect(bytes)
          const digest = createHash('sha256').update(new Uint8Array(bytes)).digest('hex')
          const name = buildOfflineAssetName(digest, extension, copies.size)
          if (!copies.size) await mkdir(assetsDir)
          await writeNew(path.join(assetsDir, name), new Uint8Array(bytes))
          destination = 'assets/' + name
          copies.set(key, destination)
        }
        if (ref.syntax === 'markdown-reference') {
          const after = detachedImageToken(input.markdown, ref, destination)
          if (!after) throw Error('AMBIGUOUS_REFERENCE')
          patches.push({ start: ref.tokenStart, before: input.markdown.slice(ref.tokenStart, ref.tokenEnd), after })
        } else patches.push({ start: ref.destinationStart, before: ref.rawDestination, after: destination })
      }
      const output = applySourcePatches(input.markdown, patches)
      for (const [file, digest] of sources) await checkMigrationFile(file, digest, 'SOURCE_CHANGED')
      for (const [file, id] of created) await checkMigrationFile(file, id.hash, 'COPY_CHANGED')
      await revalidate()
      await writeNew(outputPath, new Uint8Array(Buffer.from(output)))
      await revalidate()
      return { ok: true, outputPath, replaced: patches.length, copied: copies.size, failed }
    } catch (error) {
      for (const [file, id] of [...created].reverse()) {
        try {
          await checkMigrationFile(file, id.hash, 'CHANGED_FILE')
          const st = await fs.lstat(file, { bigint: true })
          if (st.dev === id.dev && st.ino === id.ino) await fs.unlink(file)
        } catch { /* preserve replacements and user edits */ }
      }
      for (const [dir, id] of [...directories].reverse()) {
        try {
          if (!await migrationPathExists(dir, true)) continue
          const st = await fs.lstat(dir, { bigint: true })
          if (st.dev === id.dev && st.ino === id.ino) await fs.rmdir(dir)
        } catch { /* never remove unexpected contents */ }
      }
      failed.push(error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : 'COPY_FAILED')
      return { ok: false, outputPath: null, replaced: 0, copied: 0, failed }
    }
  }

  private async writeManifest(manifestPath: string, manifest: OfflineManifest, previous: string | null,
    revalidate: () => Promise<void>, current: () => boolean): Promise<void> {
    await migrationPathExists(manifestPath)
    await fs.mkdir(path.dirname(manifestPath), { recursive: true })
    const temporary = manifestPath + '.tmp-' + randomBytes(12).toString('hex')
    const data = JSON.stringify(manifest, null, 2)
    const handle = await fs.open(temporary, 'wx')
    const identity = await handle.stat({ bigint: true })
    try {
      try { await handle.writeFile(data) } finally { await handle.close() }
      await checkMigrationFile(temporary, createHash('sha256').update(data).digest('hex'), 'STAGING_CHANGED')
      await revalidate()
      if (previous) await checkMigrationFile(manifestPath, previous, 'MANIFEST_CHANGED')
      if (!current()) throw Error('CANCELLED')
      if (previous) await fs.rename(temporary, manifestPath)
      else await fs.link(temporary, manifestPath)
    } finally {
      try {
        const now = await fs.lstat(temporary, { bigint: true })
        if (now.dev === identity.dev && now.ino === identity.ino) await fs.unlink(temporary)
      } catch { /* already published or no longer ours */ }
    }
  }

  private async storePin(target: string, bytes: Uint8Array, digest: string, current: () => boolean,beforePublish?:()=>void): Promise<void> {
    if (createHash('sha256').update(bytes).digest('hex') !== digest) throw Error('INVALID_IMAGE')
    if (!await migrationPathExists(target)) {
      if (!current()) throw Error('CANCELLED')
      beforePublish?.()
      await fs.mkdir(path.dirname(target), { recursive: true })
      await migrationPathExists(path.dirname(target), true)
      if (!current()) throw Error('CANCELLED')
      await fs.writeFile(target, bytes, { flag: 'wx' })
    }
    await checkMigrationFile(target, digest, 'PIN_CONFLICT')
  }
}

export interface CreateImageOfflineServiceInput {
  paths: ImageDataPaths
  maxDownloadBytes: number
  fetchImpl?: FetchLike
  now?: () => Date
}

export function createImageOfflineService(input: CreateImageOfflineServiceInput): ImageOfflineService {
  return new ImageOfflineService(input)
}
