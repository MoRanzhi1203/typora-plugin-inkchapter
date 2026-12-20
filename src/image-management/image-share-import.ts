/**
 * 分享包接收与本地化（P6）。
 *
 * - 有清单：恢复原始文件名与相对目录，校验 SHA-256 后写入接收者资源根。
 * - 无清单：保留远程 URL，建立仅含远端位置的资产记录，不猜测原始文件名。
 * - 上传接收者图床只能使用真实返回的 URL；绝不仅替换用户名。
 * - 文件名与路径经过 Windows 保留名、大小写冲突、`..` 穿越防护。
 */

import * as fs from 'fs/promises'
import { createHash, randomBytes } from 'crypto'
import { copyMigrationFile, migrationPathExists, checkMigrationFile } from './image-path-migration'
import { applySourcePatches } from '../infrastructure/document-source-transaction'
import * as path from 'path'
import {
  parseMarkdownImageReferences,
  parseProjectImageManifest,
  type ProjectImageManifest,
  type ProjectManifestAssetEntry,
} from './image-asset-model'
import { decodeProjectMarkdown } from './image-project-scan'
import { relocatedImageDestination } from './image-path-codec'
import { guessMimeType, sha256File } from './image-asset-index'
import { fetchRemoteImage, type FetchLike } from './image-remote-fetch'
import { validateRemoteImageUrl } from './image-remote-url'

export const SHARE_IMPORT_MANIFEST = 'inkchapter-images.json'

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

export function sanitizeShareFilename(raw: string, fallback = 'image'): string {
  const base = String(raw ?? '').split(/[\\/]/).pop() ?? ''
  let value = base
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim()
  if (!value || value === '.' || value === '..') value = fallback
  if (WINDOWS_RESERVED.test(value)) value = `_${value}`
  if (value.length > 120) {
    const extension = path.extname(value)
    value = value.slice(0, Math.max(1, 120 - extension.length)) + extension
  }
  return value
}

export type ImportedAssetOwnership = 'sender' | 'receiver'

export interface ImportedAssetLocation {
  type: 'github' | 'local'
  url: string | null
  relativePath: string | null
  ownership: ImportedAssetOwnership
  deletable: boolean
}

export interface ImportedAsset {
  assetId: string
  sha256: string | null
  originalFilename: string | null
  locations: ImportedAssetLocation[]
  uploadStatus: 'none' | 'pending' | 'uploaded' | 'failed'
}

export interface ImportSharePackageOptions {
  packageDir: string
  targetProjectRoot: string
  targetAssetRoot: string
  documentName?: string
  outputDocumentName?: string
  overwrite?: boolean
  current?: () => boolean
  signal?: AbortSignal
  /** Interactive receipt only: confirm the actual document and reserve an unused project folder. */
  beforePublish?:()=>Promise<void>
  confirmNewProject?: (document: string, references: number, verifiedManifest: boolean) => boolean
  /** 是否下载远程图片到接收者资源根；默认 false（保留远程 URL）。 */
  downloadRemote?: boolean
  fetchImpl?: FetchLike
  maxDownloadBytes?: number
  /** 接收者自己的上传器；必须返回真实可用的 HTTPS URL。 */
  uploadImpl?: (input: { filePath: string; sha256: string; originalFilename: string }) => Promise<string>
  now?: Date
}

export interface ImportSharePackageResult {
  ok: boolean
  documentPath: string | null
  manifestUsed: boolean
  assets: ImportedAsset[]
  copied: number
  downloaded: number
  remoteKept: number
  uploaded: number
  pendingUpload: number
  failures: string[]
  warnings: string[]
  problems: string[]
}

function normalizeRelative(value: string): string {
  return value.replace(/\\/g, '/')
}

function isInside(baseDir: string, candidate: string): boolean {
  const base = path.resolve(baseDir).replace(/\\/g, '/').toLowerCase()
  const target = path.resolve(candidate).replace(/\\/g, '/').toLowerCase()
  return target === base || target.startsWith(base.endsWith('/') ? base : `${base}/`)
}

function sanitizeRelativePath(raw: string, senderAssetRoot: string | undefined): string {
  let value = normalizeRelative(raw).replace(/^\/+/, '')
  if (senderAssetRoot) {
    const root = normalizeRelative(senderAssetRoot).replace(/\/+$/, '')
    if (value.toLowerCase().startsWith(`${root.toLowerCase()}/`)) value = value.slice(root.length + 1)
  }
  const segments = value.split('/').filter(segment => segment !== '' && segment !== '.')
  if (segments.length === 0 || segments.some(segment => segment === '..')) {
    return sanitizeShareFilename(path.basename(value))
  }
  return segments.map(segment => sanitizeShareFilename(segment)).join('/')
}

export async function findShareDocument(packageDir: string, documentName?: string): Promise<string | null> {
  if (!await migrationPathExists(packageDir, true)) return null
  if (documentName) {
    const candidate = path.resolve(packageDir, documentName)
    if (!isInside(packageDir, candidate)) return null
    const exists = await migrationPathExists(candidate)
    return exists ? candidate : null
  }
  const entries = await fs.readdir(packageDir, { withFileTypes: true })
  const documents = entries
    .filter(entry => entry.isFile() && /\.md$/i.test(entry.name))
    .map(entry => entry.name)
    .sort()
  return documents.length === 1 ? path.join(packageDir, documents[0]) : null
}

async function uniqueTargetPath(
  assetRoot: string,
  relativePath: string,
  sha256: string | null,
  claimed: Set<string>,
): Promise<string> {
  const candidate = path.resolve(assetRoot, relativePath)
  if (!isInside(assetRoot, candidate)) throw new Error('TARGET_PATH_ESCAPE')
  const key = candidate.toLowerCase()
  if (!claimed.has(key)) {
    const exists = await migrationPathExists(candidate)
    if (!exists) {
      claimed.add(key)
      return candidate
    }
    if (sha256) {
      const digest = await sha256File(candidate).catch(() => null)
      if (digest?.sha256 === sha256) {
        claimed.add(key)
        return candidate
      }
    }
  }
  const extension = path.extname(relativePath)
  const stem = relativePath.slice(0, relativePath.length - extension.length)
  const suffix = (sha256 ?? createHash('sha256').update(relativePath).digest('hex')).slice(0, 8)
  let counter = 0
  while (counter < 1000) {
    const extra = counter === 0 ? suffix : `${suffix}-${counter}`
    const next = path.resolve(assetRoot, `${stem}-${extra}${extension}`)
    if (!isInside(assetRoot, next)) throw new Error('TARGET_PATH_ESCAPE')
    const nextKey = next.toLowerCase()
    if (!claimed.has(nextKey) && !await migrationPathExists(next)) {
      claimed.add(nextKey)
      return next
    }
    counter++
  }
  throw new Error('TARGET_NAME_EXHAUSTED')
}

function referenceKey(start: number, end: number): string {
  return `${start}:${end}`
}

export async function importSharePackage(options: ImportSharePackageOptions): Promise<ImportSharePackageResult> {
  const packageDir = path.resolve(options.packageDir)
  const targetProjectRoot = path.resolve(options.targetProjectRoot)
  const targetAssetRoot = path.resolve(options.targetAssetRoot)
  const failures: string[] = []
  const warnings: string[] = []
  const problems: string[] = []
  const assets: ImportedAsset[] = []

  const reject = (issue: string): ImportSharePackageResult => ({
    ok: false, documentPath: null, manifestUsed: false, assets, copied: 0, downloaded: 0,
    remoteKept: 0, uploaded: 0, pendingUpload: 0, failures, warnings, problems: [issue],
  })
  if (isInside(packageDir, targetProjectRoot) || isInside(packageDir, targetAssetRoot)) {
    return reject('PACKAGE_OUTPUT_OVERLAP')
  }
  let sourceDocument: string | null
  try {
    sourceDocument = await findShareDocument(packageDir, options.documentName)
  } catch { return reject('DOCUMENT_NOT_FOUND') }
  if (!sourceDocument) return reject('DOCUMENT_NOT_FOUND_OR_AMBIGUOUS')
  const outputName = options.outputDocumentName ?? path.basename(sourceDocument)
  const outputDocumentPath = path.resolve(targetProjectRoot, outputName)
  if (!isInside(targetProjectRoot, outputDocumentPath) || isInside(packageDir, outputDocumentPath)
    || !/\.md$/i.test(outputName) || !/\.md$/i.test(sourceDocument)
    || /[:\0]/.test(outputName) || WINDOWS_RESERVED.test(path.basename(outputName))) {
    return reject('OUTPUT_DOCUMENT_ESCAPE')
  }
  const existingDocument = await migrationPathExists(outputDocumentPath).catch(() => null)
  if (existingDocument === null || (!options.overwrite && existingDocument)) return reject('TARGET_DOCUMENT_EXISTS')
  const original = existingDocument ? (await sha256File(outputDocumentPath)).sha256 : null
  const manifestPath = path.join(packageDir, SHARE_IMPORT_MANIFEST)
  let manifestText: string | null = null
  let manifest: ProjectImageManifest | null = null
  const manifestByPath = new Map<string, ProjectManifestAssetEntry>()
  try {
    if (await migrationPathExists(manifestPath)) {
      manifestText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await fs.readFile(manifestPath))
      const parsed = parseProjectImageManifest(JSON.parse(manifestText.replace(/^\uFEFF/, '')))
      if (!parsed.ok || !parsed.manifest) return reject('MANIFEST_INVALID')
      manifest = parsed.manifest
      for (const entry of manifest.assets) {
        const key = normalizeRelative(path.normalize(entry.projectRelativePath)).toLowerCase()
        if (manifestByPath.has(key)) return reject('MANIFEST_DUPLICATE_PATH')
        manifestByPath.set(key, entry)
      }
    } else warnings.push('MANIFEST_MISSING')
  } catch { return reject('MANIFEST_INVALID') }
  const manifestUsed = manifest !== null
  const current = () => !options.signal?.aborted && (!options.current || options.current())
  if (!current()) return reject('IMPORT_CANCELLED')
  const sources = new Map<string, string>()
  const targets = new Map<string, string>()
  const owned = new Map<string, { dev: bigint; ino: bigint }>()
  const recordTarget = async (file: string, digest: string, reused: boolean) => {
    targets.set(file, digest)
    if (!reused) owned.set(file, await fs.lstat(file, { bigint: true }))
  }
  const packageRealRoot = await fs.realpath(packageDir).catch(() => packageDir)
  const documentBytes = await fs.readFile(sourceDocument)
  let content: string
  try { content = decodeProjectMarkdown(new Uint8Array(documentBytes)) }
  catch { return reject('DOCUMENT_ENCODING_UNSUPPORTED') }
  const references = parseMarkdownImageReferences(content, sourceDocument)
  const newProject = options.confirmNewProject
  if (newProject) {
    if (existingDocument || !isInside(targetProjectRoot, targetAssetRoot) ||
        await migrationPathExists(targetProjectRoot, true)) return reject('TARGET_PROJECT_EXISTS')
    if (!current() || !newProject(sourceDocument, references.length, manifestUsed) || !current()) return reject('IMPORT_CANCELLED')
    await options.beforePublish?.()
    if (!current()) return reject('IMPORT_CANCELLED')
    try { await fs.mkdir(targetProjectRoot) } catch { return reject('TARGET_PROJECT_UNAVAILABLE') }
  }
  const replacements = new Map<string, string>()
  const claimed = new Set<string>([outputDocumentPath.toLowerCase()])
  const destinations = new Map<string,string>()
  const fetchImpl = options.fetchImpl ?? (globalThis as { fetch?: FetchLike }).fetch
  const maxDownloadBytes = options.maxDownloadBytes ?? 50 * 1024 * 1024
  let copied = 0
  let downloaded = 0
  let remoteKept = 0
  let uploaded = 0
  let pendingUpload = 0

  const importLocalFile = async (
    sourcePath: string,
    entry: ProjectManifestAssetEntry | undefined,
    rawDestination: string,
  ): Promise<string | null> => {
    if (!guessMimeType(sourcePath)) throw Error('UNSUPPORTED_IMAGE_TYPE')
    if (manifest && !entry) throw Error('MANIFEST_ASSET_MISSING')
    const digest = await sha256File(sourcePath)
    sources.set(sourcePath, digest.sha256)
    if (entry && entry.sha256 !== digest.sha256) {
      failures.push(`SHA_MISMATCH:${rawDestination}`)
      return null
    }
    const originalFilename = entry?.originalFilename ?? path.basename(sourcePath)
    const relative = entry
      ? sanitizeRelativePath(entry.projectRelativePath, manifest?.assetRoot)
      : sanitizeShareFilename(originalFilename)
    const target = await uniqueTargetPath(targetAssetRoot, relative, digest.sha256, claimed)
    if (isInside(packageDir, target) || !current()) throw Error('INVALID_IMPORT_TARGET')
    const reused = await migrationPathExists(target)
    if (reused) await checkMigrationFile(target,digest.sha256,'TARGET_CONFLICT')
    else {
      await options.beforePublish?.()
      if (!current()) throw Error('IMPORT_CANCELLED')
      await copyMigrationFile(sourcePath,target,digest.sha256)
      copied++
    }

    await recordTarget(target, digest.sha256, reused)
    if (!current()) throw Error('IMPORT_CANCELLED')
    const locations: ImportedAssetLocation[] = []
    if (entry?.remoteUrl && validateRemoteImageUrl(entry.remoteUrl).ok) {
      locations.push({
        type: 'github',
        url: entry.remoteUrl,
        relativePath: null,
        ownership: 'sender',
        deletable: false,
      })
    }
    locations.push({
      type: 'local',
      url: null,
      relativePath: normalizeRelative(path.relative(targetProjectRoot, target)),
      ownership: 'receiver',
      deletable: !reused,
    })
    let uploadStatus: ImportedAsset['uploadStatus'] = 'none'
    let finalDestination = normalizeRelative(path.relative(path.dirname(outputDocumentPath), target))

    if (options.uploadImpl) {
      try {
        const url = await options.uploadImpl({ filePath: target, sha256: digest.sha256, originalFilename })
        if (validateRemoteImageUrl(url).ok) {
          locations.push({ type: 'github', url, relativePath: null, ownership: 'receiver', deletable: true })
          uploadStatus = 'uploaded'
          uploaded++
          finalDestination = url
        } else {
          uploadStatus = 'failed'
          failures.push(`UPLOAD_URL_INVALID:${rawDestination}`)
        }
      } catch {
        uploadStatus = 'failed'
        failures.push(`UPLOAD_FAILED:${rawDestination}`)
      }
    }

    assets.push({
      assetId: `img_${digest.sha256.slice(0, 16)}`,
      sha256: digest.sha256,
      originalFilename,
      locations,
      uploadStatus,
    })
    return finalDestination
  }

  const transfer = async () => {
    for (const reference of references) {
      if (!current()) { failures.push('IMPORT_CANCELLED'); break }
      if (reference.resolved.kind === 'data') continue
      if (reference.resolved.kind === 'unsupported') { failures.push('UNSUPPORTED_REFERENCE'); continue }

      const key = referenceKey(reference.destinationStart,reference.destinationEnd)
      const remember = (identity: string, destination: string) => {
        destinations.set(identity,destination)
        replacements.set(key,/^https?:\/\//i.test(destination) ? destination : relocatedImageDestination(content,reference,destination))
      }
      if (reference.resolved.kind === 'local-relative' || reference.resolved.kind === 'local-absolute') {
        const sourcePath = reference.resolved.fsPath
        if (!sourcePath || !isInside(packageDir, sourcePath)) {
          failures.push(`PACKAGE_PATH_ESCAPE:${reference.rawDestination}`)
          continue
        }
        const prior = destinations.get(sourcePath)
        if (prior) { remember(sourcePath,prior); continue }
        const exists = await migrationPathExists(sourcePath).catch(()=>false)
        if (!exists) {
          failures.push(`PACKAGE_FILE_MISSING:${reference.rawDestination}`)
          continue
        }
        const realSource = await fs.realpath(sourcePath).catch(() => sourcePath)
        if (!isInside(packageRealRoot, realSource)) {
          failures.push(`PACKAGE_SYMLINK_ESCAPE:${reference.rawDestination}`)
          continue
        }
        const packageRelative = normalizeRelative(path.relative(packageDir, sourcePath))
        const entry = manifestByPath.get(packageRelative.toLowerCase())
        try {
          const destination = await importLocalFile(sourcePath, entry, reference.rawDestination)
          if (destination) remember(sourcePath,destination)
        } catch (error) {
          failures.push(`IMPORT_FAILED:${reference.rawDestination}:${error instanceof Error ? error.message : String(error)}`)
        }
        continue
      }

      // remote
      if (!options.downloadRemote) {
        remoteKept++
        const url = reference.resolved.remoteUrl ?? reference.rawDestination
        assets.push({
          assetId: `remote_${createHash('sha256').update(url).digest('hex').slice(0, 16)}`,
          sha256: null,
          originalFilename: null,
          locations: [{ type: 'github', url, relativePath: null, ownership: 'sender', deletable: false }],
          uploadStatus: 'none',
        })
        continue
      }

      const prior = destinations.get(reference.rawDestination)
      if (prior) { remember(reference.rawDestination,prior); continue }
      if (!fetchImpl) {
        failures.push(`FETCH_UNAVAILABLE:${reference.rawDestination}`)
        continue
      }
      const fetched = await fetchRemoteImage(fetchImpl, reference.rawDestination, maxDownloadBytes, options.signal)
      if (!fetched.ok) {
        failures.push(`DOWNLOAD_FAILED:${reference.rawDestination}:${fetched.code}`)
        continue
      }
      const originalFilename = sanitizeShareFilename(path.basename(new URL(reference.rawDestination).pathname), 'image')
      let target: string, reused: boolean
      try {
        target = await uniqueTargetPath(targetAssetRoot,originalFilename,fetched.sha256,claimed)
        if (isInside(packageDir, target) || !current()) throw Error('INVALID_IMPORT_TARGET')
        reused = await migrationPathExists(target)
        if (!reused) {
          await fs.mkdir(path.dirname(target),{recursive:true})
          await migrationPathExists(path.dirname(target),true)
          await fs.writeFile(target,fetched.bytes,{flag:'wx'})
        }
        await checkMigrationFile(target,fetched.sha256,'DOWNLOAD_VERIFY_FAILED')
        await recordTarget(target, fetched.sha256, reused)
        if (!current()) throw Error('IMPORT_CANCELLED')
        downloaded++
      } catch {
        failures.push('DOWNLOAD_VERIFY_FAILED:'+reference.rawDestination)
        continue
      }

      const senderUrl = reference.resolved.remoteUrl ?? reference.rawDestination
      const locations: ImportedAssetLocation[] = [{
        type: 'github',
        url: senderUrl,
        relativePath: null,
        ownership: 'sender',
        deletable: false,
      }, {
        type: 'local',
        url: null,
        relativePath: normalizeRelative(path.relative(targetProjectRoot, target)),
        ownership: 'receiver',
        deletable: !reused,
      }]
      let uploadStatus: ImportedAsset['uploadStatus'] = 'none'
      let destination = normalizeRelative(path.relative(path.dirname(outputDocumentPath), target))
      if (options.uploadImpl) {
        try {
          const url = await options.uploadImpl({ filePath: target, sha256: fetched.sha256, originalFilename })
          if (validateRemoteImageUrl(url).ok) {
            locations.push({ type: 'github', url, relativePath: null, ownership: 'receiver', deletable: true })
            uploadStatus = 'uploaded'
            uploaded++
            destination = url
          } else {
            uploadStatus = 'failed'
            failures.push(`UPLOAD_URL_INVALID:${reference.rawDestination}`)
          }
        } catch {
          uploadStatus = 'failed'
          failures.push(`UPLOAD_FAILED:${reference.rawDestination}`)
        }
      } else {
        uploadStatus = 'pending'
        pendingUpload++
      }
      assets.push({
        assetId: `img_${fetched.sha256.slice(0, 16)}`,
        sha256: fetched.sha256,
        originalFilename,
        locations,
        uploadStatus,
      })
      remember(reference.rawDestination,destination)
    }
  }

  try {
    await transfer()
    if (failures.length) throw Error('INCOMPLETE_IMPORT')
    const output = applySourcePatches(content, Array.from(replacements,([key,after])=>{
      const [start,end] = key.split(':').map(Number)
      return {start,before:content.slice(start,end),after}
    }))
    await options.beforePublish?.()
    if (!current()) throw Error('IMPORT_CANCELLED')
    await fs.mkdir(path.dirname(outputDocumentPath),{recursive:true})
    await migrationPathExists(path.dirname(outputDocumentPath),true)
    for (const [file,digest] of sources) await checkMigrationFile(file, digest, 'PACKAGE_IMAGE_CHANGED')
    for (const [file,digest] of targets) await checkMigrationFile(file, digest, 'TARGET_IMAGE_CHANGED')
    if (await migrationPathExists(manifestPath) !== manifestUsed ||
        (manifestText !== null && !(await fs.readFile(manifestPath)).equals(new Uint8Array(Buffer.from(manifestText))))) throw Error('MANIFEST_CHANGED')
    if (!await migrationPathExists(sourceDocument) || !(await fs.readFile(sourceDocument)).equals(new Uint8Array(documentBytes))) throw Error('PACKAGE_CHANGED')
    if (!current()) throw Error('IMPORT_CANCELLED')
    const temporary = outputDocumentPath+'.tmp-'+randomBytes(12).toString('hex')
    const handle = await fs.open(temporary, 'wx')
    const id = await handle.stat({ bigint: true })
    try {
      try { await handle.writeFile(output) } finally { await handle.close() }
      await checkMigrationFile(temporary, createHash('sha256').update(output).digest('hex'), 'STAGING_CHANGED')
      if (original) await checkMigrationFile(outputDocumentPath,original,'TARGET_DOCUMENT_CHANGED')
      if (!current()) throw Error('IMPORT_CANCELLED')
      await options.beforePublish?.()
      if (!current()) throw Error('IMPORT_CANCELLED')
      if (original) await fs.rename(temporary, outputDocumentPath)
      else await fs.link(temporary, outputDocumentPath) // publish complete bytes without replacing a concurrent document
    } finally {
      try {
        const now = await fs.lstat(temporary, { bigint: true })
        if (now.dev === id.dev && now.ino === id.ino) await fs.unlink(temporary)
      } catch { /* already published by rename or no longer ours */ }
    }
  } catch (error) {
    // A failed receipt owns neither reused files nor a later replacement.
    for (const [file, id] of owned) {
      try {
        await checkMigrationFile(file, targets.get(file)!, 'TARGET_IMAGE_CHANGED')
        const stat = await fs.lstat(file, { bigint: true })
        if (!stat.isFile() || stat.dev !== id.dev || stat.ino !== id.ino) throw Error('TARGET_IMAGE_REPLACED')
        await fs.unlink(file)
      } catch { warnings.push('CHANGED_ASSET_RETAINED') }
    }
    if (newProject) {
      const dirs = new Set([targetProjectRoot, targetAssetRoot])
      for (const file of owned.keys()) {
        for (let dir = path.dirname(file); dir !== targetProjectRoot && isInside(targetProjectRoot, dir); dir = path.dirname(dir)) dirs.add(dir)
      }
      for (const dir of [...dirs].sort((a,b) => b.length - a.length)) {
        try { if (await migrationPathExists(dir, true)) await fs.rmdir(dir) } catch { /* never remove unexpected content */ }
      }
    }
    return {
      ok: false,
      documentPath: null,
      manifestUsed,
      assets,
      copied,
      downloaded,
      remoteKept,
      uploaded,
      pendingUpload,
      failures,
      warnings,
      problems: [...problems, error instanceof Error ? error.message : String(error)],
    }
  }

  return {
    ok: failures.length === 0 && problems.length === 0,
    documentPath: outputDocumentPath,
    manifestUsed,
    assets,
    copied,
    downloaded,
    remoteKept,
    uploaded,
    pendingUpload,
    failures,
    warnings,
    problems,
  }
}
