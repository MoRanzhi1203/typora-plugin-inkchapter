/**
 * 分享包导出（P6）。
 *
 * 输出：`<basename>.md` + `inkchapter-images.json` + 可选 `assets/...`。
 * - 清单只含相对路径、原始文件名、SHA-256 与远程 locator，不含用户绝对路径或凭据。
 * - 默认生成「本地化副本」：只改写副本中的引用，原文档不变。
 * - 可选 ZIP；ZIP 写入器无额外运行时依赖。
 */

import * as fs from 'fs/promises'
import { createHash } from 'crypto'
import { checkMigrationFile, copyMigrationFile, migrationPathExists } from './image-path-migration'
import { applySourcePatches } from '../infrastructure/document-source-transaction'
import * as path from 'path'
import { deflateRawSync } from 'zlib'
import type { MarkdownImageReference, ProjectImageManifest, ProjectManifestAssetEntry } from './image-asset-model'
import { relocatedImageDestination } from './image-path-codec'
import { scanProjectImages } from './image-project-scan'

export const SHARE_MANIFEST_FILENAME = 'inkchapter-images.json'

export interface SharePackageOptions {
  documentPath: string
  projectRoot: string
  assetRoot: string
  outDir: string
  /** 是否把本地图片复制进分享包并改写副本引用；默认 true。 */
  localizeReferences?: boolean
  /** 是否生成 ZIP；默认 false。 */
  zip?: boolean
  /** 目标文件名覆盖；默认保留原文件名。 */
  documentName?: string
  /** Interactive exports must match the saved editor snapshot and remain in the same document. */
  beforePublish?:(files:ReadonlyMap<string,string>)=>void
  snapshot?: { markdown: string; current: () => boolean; revalidatePolicy?: () => Promise<boolean> }
  now?: Date
}

export interface ShareExportResult {
  ok: boolean
  packageDir: string
  documentPath: string | null
  manifestPath: string | null
  zipPath: string | null
  assetsCopied: number
  referencesRewritten: number
  warnings: string[]
  problems: string[]
}

function normalizeRelative(value: string): string {
  return value.replace(/\\/g, '/')
}

function crc32(buffer: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

interface ZipEntry {
  name: string
  data: Uint8Array
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const output = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    output.set(part, offset)
    offset += part.length
  }
  return output
}

function u16(value: number): Uint8Array {
  const bytes = new Uint8Array(2)
  new DataView(bytes.buffer).setUint16(0, value, true)
  return bytes
}

function u32(value: number): Uint8Array {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value, true)
  return bytes
}

/** 最小 ZIP 写入器：UTF-8 文件名 + deflate，无外部依赖。 */
export function createZipArchive(entries: readonly ZipEntry[]): Uint8Array {
  const localParts: Uint8Array[] = []
  const centralParts: Uint8Array[] = []
  let offset = 0

  for (const entry of entries) {
    const name = new TextEncoder().encode(entry.name.replace(/\\/g, '/'))
    const compressed = new Uint8Array(deflateRawSync(entry.data))
    const checksum = crc32(entry.data)

    const local = concatBytes([
      u32(0x04034b50),
      u16(20),
      u16(0x0800),
      u16(8),
      u16(0),
      u16(0),
      u32(checksum),
      u32(compressed.length),
      u32(entry.data.length),
      u16(name.length),
      u16(0),
      name,
      compressed,
    ])
    localParts.push(local)

    const central = concatBytes([
      u32(0x02014b50),
      u16(20),
      u16(20),
      u16(0x0800),
      u16(8),
      u16(0),
      u16(0),
      u32(checksum),
      u32(compressed.length),
      u32(entry.data.length),
      u16(name.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(offset),
      name,
    ])
    centralParts.push(central)

    offset += local.length
  }

  const centralBuffer = concatBytes(centralParts)
  const end = concatBytes([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(centralBuffer.length),
    u32(offset),
    u16(0),
  ])

  return concatBytes([...localParts, centralBuffer, end])
}

interface DocumentReferencePlan {
  reference: MarkdownImageReference
  projectRelativePath: string
  packageRelativePath: string
  newDestination: string
}

function applyRewrites(content: string, plans: readonly DocumentReferencePlan[]): string {
  const unique = new Map(plans.map(plan => [plan.reference.destinationStart, plan]))
  return applySourcePatches(content, [...unique.values()].map(({ reference, newDestination }) => ({
    start: reference.destinationStart,
    before: content.slice(reference.destinationStart, reference.destinationEnd),
    after: newDestination,
  })))
}

export async function exportSharePackage(options: SharePackageOptions): Promise<ShareExportResult> {
  const problems: string[] = []
  const warnings: string[] = []
  const projectRoot = path.resolve(options.projectRoot)
  const documentPath = path.resolve(options.documentPath)
  const outDir = path.resolve(options.outDir)
  const localize = options.localizeReferences !== false

  const scan = await scanProjectImages({ projectRoot: options.projectRoot, assetRoot: options.assetRoot })
  const document = scan.documents.find(item => path.resolve(item.absolutePath) === documentPath)
  if (!document || (options.snapshot && (document.content !== options.snapshot.markdown || !options.snapshot.current()))) {
    return {
      ok: false,
      packageDir: outDir,
      documentPath: null,
      manifestPath: null,
      zipPath: null,
      assetsCopied: 0,
      referencesRewritten: 0,
      warnings,
      problems: [document ? 'STALE_OR_UNSAVED_DOCUMENT' : scan.problems.includes(
        'DOCUMENT_ENCODING_UNSUPPORTED:' + path.relative(projectRoot, documentPath).split(path.sep).join('/'),
      ) ? 'DOCUMENT_ENCODING_UNSUPPORTED' : 'DOCUMENT_NOT_IN_PROJECT'],
    }
  }

  const references = document.references
  const assetByAbsolute = new Map(scan.assets.map(asset => [path.resolve(asset.absolutePath).toLowerCase(), asset]))
  const referencePlans: DocumentReferencePlan[] = []
  const manifestEntries: ProjectManifestAssetEntry[] = []
  const copied = new Set<string>()
  let assetsCopied = 0

  if (!localize && references.some(reference => reference.resolved.kind === 'local-relative' || reference.resolved.kind === 'local-absolute')) {
    warnings.push('LOCAL_REFERENCES_NOT_PORTABLE')
  }

  for (const reference of references) {
    if (reference.resolved.kind !== 'local-relative' && reference.resolved.kind !== 'local-absolute') continue
    const filePath = reference.resolved.fsPath
    if (!filePath) continue
    const asset = assetByAbsolute.get(path.resolve(filePath).toLowerCase())
    if (!asset) {
      warnings.push(`REFERENCE_OUTSIDE_ASSET_ROOT:${reference.rawDestination}`)
      continue
    }
    const packageRelativePath = normalizeRelative(asset.relativePath)
    if (localize) {
      referencePlans.push({
        reference,
        projectRelativePath: asset.relativePath,
        packageRelativePath,
        newDestination: relocatedImageDestination(document.content,reference,packageRelativePath),
      })
    }
    if (!copied.has(packageRelativePath)) {
      copied.add(packageRelativePath)
      if (!manifestEntries.some(entry => entry.projectRelativePath === packageRelativePath)) {
        manifestEntries.push({
          assetId: `img_${asset.sha256.slice(0, 16)}`,
          sha256: asset.sha256,
          originalFilename: path.basename(asset.absolutePath),
          projectRelativePath: packageRelativePath,
          remoteUrl: null,
        })
      }
    }
  }

  const documentName = options.documentName ?? path.basename(documentPath)
  const manifest: ProjectImageManifest = {
    schemaVersion: 1,
    assetRoot: scan.assetRootRelative,
    assets: manifestEntries,
  }

  let stage: string | undefined
  const owned = new Map<string,string>()
  const write = async (file:string, data:string | Uint8Array) => {
    await fs.writeFile(file,data,{flag:'wx'})
    owned.set(file,createHash('sha256').update(data).digest('hex'))
  }
  const checkSnapshot = async () => {
    const snapshot = options.snapshot
    if (snapshot && (!snapshot.current() || (snapshot.revalidatePolicy && !await snapshot.revalidatePolicy()))) {
      throw Error('STALE_OR_UNSAVED_DOCUMENT')
    }
    await checkMigrationFile(documentPath, document.sha256, 'STALE_OR_UNSAVED_DOCUMENT')
    if (snapshot && !snapshot.current()) throw Error('STALE_OR_UNSAVED_DOCUMENT')
  }
  try {
    if (!documentName || path.basename(documentName) !== documentName || /[\\/:]/.test(documentName)
      || !/\.md$/i.test(documentName)) throw Error('INVALID_DOCUMENT_NAME')
    if (scan.truncated || !scan.ok || ((localize || options.snapshot) && warnings.length) ||
        (localize && references.some(ref => ref.resolved.kind === 'unsupported'))) throw Error('INCOMPLETE_ASSET_SCAN')
    const outputContent = localize ? applyRewrites(document.content, referencePlans) : document.content
    const outputDocumentPath = path.join(outDir, documentName)
    await checkSnapshot()
    if (await migrationPathExists(outDir,true)) throw Error('TARGET_EXISTS')
    await fs.mkdir(path.dirname(outDir), { recursive: true })
    stage = await fs.mkdtemp(path.join(path.dirname(outDir),'.inkchapter-share-'))

    for (const relativePath of copied) {
      const source = path.join(projectRoot, relativePath)
      const target = path.join(stage, relativePath)
      const relative = path.relative(stage, target)
      if (!relative || path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') throw Error('INVALID_PACKAGE_PATH')
      if (options.snapshot && !options.snapshot.current()) throw Error('STALE_OR_UNSAVED_DOCUMENT')
      const asset = assetByAbsolute.get(path.resolve(source).toLowerCase())
      if (!asset) throw Error('UNKNOWN_ASSET')
      await copyMigrationFile(source,target,asset.sha256)
      owned.set(target,asset.sha256)
      assetsCopied++
    }

    const manifestPath = path.join(outDir, SHARE_MANIFEST_FILENAME)
    await checkSnapshot()
    await write(path.join(stage,SHARE_MANIFEST_FILENAME),JSON.stringify(manifest,null,2))
    await write(path.join(stage,documentName),outputContent)

    let zipPath: string | null = null
    if (options.zip) {
      const encoder = new TextEncoder()
      const entries: ZipEntry[] = [
        { name: documentName, data: encoder.encode(outputContent) },
        { name: SHARE_MANIFEST_FILENAME, data: encoder.encode(JSON.stringify(manifest, null, 2)) },
      ]
      for (const relativePath of copied) {
        entries.push({
          name: relativePath,
          data: new Uint8Array(await fs.readFile(path.join(stage, relativePath))),
        })
      }
      zipPath = path.join(outDir, `${path.basename(documentName).replace(/\.md$/i, '')}.zip`)
      await write(path.join(stage,path.basename(zipPath)),createZipArchive(entries))
    }
    for (const [file,digest] of owned) await checkMigrationFile(file,digest,'PACKAGE_CHANGED')
    for (const entry of manifestEntries) {
      await checkMigrationFile(path.join(projectRoot, entry.projectRelativePath), entry.sha256, 'SOURCE_IMAGE_CHANGED')
    }
    if (await migrationPathExists(outDir,true)) throw Error('TARGET_EXISTS')
    await checkSnapshot()
    if (options.beforePublish) {
      const folder = stage
      options.beforePublish(new Map([...owned].map(([file,hash])=>[path.relative(folder,file),hash])))
    }
    await fs.rename(stage,outDir)
    stage = undefined

    return {
      ok: problems.length === 0,
      packageDir: outDir,
      documentPath: outputDocumentPath,
      manifestPath,
      zipPath,
      assetsCopied,
      referencesRewritten: localize ? referencePlans.length : 0,
      warnings,
      problems,
    }
  } catch (error) {
    if (stage) {
      // Remove only unchanged files created here; rmdir never removes unexpected entries.
      const dirs = new Set([stage])
      for (const [file,digest] of owned) {
        for (let dir=path.dirname(file);dir!==stage && dir.startsWith(stage+path.sep);dir=path.dirname(dir)) dirs.add(dir)
        try { await checkMigrationFile(file,digest,'PACKAGE_CHANGED'); await fs.unlink(file) } catch { /* preserve conflicts */ }
      }
      for (const dir of [...dirs].sort((a,b)=>b.length-a.length)) {
        try { if (await migrationPathExists(dir,true)) await fs.rmdir(dir) } catch { /* preserve conflicts */ }
      }
    }
    return {
      ok: false,
      packageDir: outDir,
      documentPath: null,
      manifestPath: null,
      zipPath: null,
      assetsCopied,
      referencesRewritten: localize ? referencePlans.length : 0,
      warnings,
      problems: [...problems, error instanceof Error ? error.message : String(error)],
    }
  }
}
