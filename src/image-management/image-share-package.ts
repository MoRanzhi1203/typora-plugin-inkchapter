/**
 * 分享包导出（P6）。
 *
 * 输出：`<basename>.md` + `inkchapter-images.json` + 可选 `assets/...`。
 * - 清单只含相对路径、原始文件名、SHA-256 与远程 locator，不含用户绝对路径或凭据。
 * - 默认生成「本地化副本」：只改写副本中的引用，原文档不变。
 * - 可选 ZIP；ZIP 写入器无额外运行时依赖。
 */

import { writeExclusiveExport } from '../infrastructure/exclusive-export'
import { imageObjectName, readImageBatch } from './image-inline'
import type { ImageReadOptions } from './image-inline'
import type { ImageAssetService } from './image-asset-service'
import type { Repository } from './github-resources'
import type { GitHubImageSession } from './github-image-session'
import { galleryPath, publicCopies, recordPublicCopy } from './gallery-transfer'
import { parseMarkdownImageReferences } from './image-asset-model'
import { buildRemoteImageUrl } from './image-remote-index'
import { imageRequestTarget, validateRemoteImageUrl } from './image-remote-url'
import { verifyPublicImage } from './image-remote-fetch'
import { inlineDocumentIssue } from './image-source-insertion'
import { shareModes } from './image-settings'
import type { ImageShareMode } from './image-settings'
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

/** A delivery is built from exactly one snapshot. Never scan or package adjacent files. */
export async function deliverImageDocument(input: ImageReadOptions & {
  file: string; markdown: string; source: '当前编辑内容' | '已保存版本'; mode: ImageShareMode; directory: string
  assets?: ImageAssetService; cloud?: Repository; session?: GitHubImageSession; signal: AbortSignal
  confirm: (preview: string) => boolean; refresh: () => Promise<boolean>
}) {
  const { file, markdown, source, mode, directory, signal, session, cloud } = input
  const name = path.parse(file).name
  if (!path.isAbsolute(file) || !path.isAbsolute(directory) || !name || /[\\/:*?"<>|\x00-\x1f]/.test(name) || /^\.+$/.test(name)) throw Error('分享文件名或目录无效。')
  const documentName = name + '.md', target = path.join(directory, name + '.' + (mode === 'zip' ? 'zip' : mode + '.md'))
  if (!await migrationPathExists(directory,true) || await migrationPathExists(target)) throw Error('目标目录不可用或副本已存在，请选择其他目录。')
  if (Buffer.byteLength(markdown) > 32 * 1024 * 1024) throw Error('文档超过分享上限。')
  // Never echo the matching text, even in a failed preview.
  if (/(?:authorization\s*:\s*(?:bearer|basic)\s+|\b(?:github_pat_|gh[pousr]_)[\w-]{16,}|[?&](?:access_token|token|signature|api_key|x-amz-signature)=|https?:\/\/[^\s/]+@|<img\b[^>]*\bsrcset\s*=)/i.test(markdown))
    throw Error('文档含可能的认证信息或未核验的备用图片地址，请清理后分享。')
  const refs = parseMarkdownImageReferences(markdown,file)
  const batch = await readImageBatch(refs,input)
  const links = new Map<string,string>(), embedded = new Set<string>()
  const candidate = (url:string) => {
    const safety = validateRemoteImageUrl(url)
    if (!safety.ok || !safety.normalized || input.privateSource?.(url)) return
    const { url:raw, contents } = imageRequestTarget(safety.normalized)
    if (contents || !raw.startsWith('https://') || /[?#<>"()\s]/.test(raw) || new URL(raw).hostname === 'github.com') return
    return raw
  }
  const direct = new Map<string,string>()
  if (mode === 'mixed' || mode === 'cloud') {
    for (const { ref, image } of batch.entries) {
      const raw = ref.resolved.remoteUrl
      if (!raw || batch.recoveredUrls.has(raw)) continue
      const url = candidate(raw)
      if (url) { links.set(image.hash,url); direct.set(ref.referenceId,url) }
    }
    const records = await input.assets?.list() ?? []
    for (const asset of records) {
      const group = batch.outputs.get(asset.sha256)
      if (!group || links.has(asset.sha256) || mode === 'mixed' && group.refs.every(r=>r.resolved.kind==='data')) continue
      for (const location of asset.locations) {
        if (location.type !== 'github' || location.sha256 !== asset.sha256) continue
        const url = candidate(location.locator)
        if (!url || !url.startsWith('https://raw.githubusercontent.com/')) continue
        batch.check()
        try { await verifyPublicImage(url,group.image.bytes,false,signal) } catch { batch.check(); continue }
        links.set(asset.sha256,url); break
      }
    }
  }
  const planned = new Map<string,string>()
  const pending = []
  if (mode === 'cloud') {
    const existing = cloud && session && !cloud.private && session.selected(cloud.profile) === cloud
      ? publicCopies(session,cloud,signal,input.current) : undefined
    for (const group of batch.outputs.values()) {
      const { image } = group
      if (links.has(image.hash)) continue
      if (!cloud || !existing) throw Error('请先连接公开图库，核对已有副本或上传缺失图片。')
      const key = [cloud.profile.remoteDirectory,imageObjectName(image)].filter(Boolean).join('/')
      const url = buildRemoteImageUrl({ profile:{...cloud.profile,urlStrategy:'raw'},branch:cloud.branch,path:key })
      if (!url || candidate(url) !== url) throw Error('无法生成安全公开直链。')
      const copy = await existing(key,image.bytes)
      if (copy) links.set(image.hash,copy.link)
      else { pending.push(group); planned.set(image.hash,url) }
    }
    if (pending.length && !cloud?.writable) throw Error('需要上传 ' + pending.length + ' 个资源，请先连接可写公开图库。')
  }
  const patches = new Map<number,{start:number;before:string;after:string}>()
  let length = Buffer.byteLength(markdown)
  for (const {ref,image} of batch.entries) {
    const original = ref.rawDestination, start = ref.destinationStart
    if (patches.has(start)) continue
    if (start < 0 || markdown.slice(start,ref.destinationEnd) !== original) throw Error('图片地址位置无法安全核对。')
    let after = mode === 'zip' ? 'assets/' + imageObjectName(image) : direct.get(ref.referenceId) ?? links.get(image.hash) ?? planned.get(image.hash)
    if (!after || mode === 'mixed' && (ref.resolved.kind === 'data' || batch.recoveredUrls.has(ref.resolved.decoded))) {
      embedded.add(image.hash)
      after = ref.resolved.kind === 'data' ? original : 'data:image/' + image.format + ';base64,' + image.bytes.toString('base64')
    }
    length += Buffer.byteLength(after) - Buffer.byteLength(original)
    if (length > 32 * 1024 * 1024) throw Error('分享文件过大，请改用项目资源包。')
    if (after !== original) patches.set(start,{ start,before:original,after })
  }
  const output = applySourcePatches(markdown,[...patches.values()])
  const after = parseMarkdownImageReferences(output,file)
  if (after.length !== refs.length || after.some((ref,i) => {
    const image = batch.entries[i].image
    const {kind,decoded} = ref.resolved
    if (mode === 'zip') return decoded !== 'assets/' + imageObjectName(image)
    if (kind === 'data') return mode === 'cloud'
    return kind !== 'remote' || mode === 'inline' || decoded !== (direct.get(refs[i].referenceId) ?? links.get(image.hash) ?? planned.get(image.hash))
  })) throw Error('分享检查未通过，图片引用不完整。')
  const issue = inlineDocumentIssue(output,after.filter(r=>r.resolved.kind==='data').map(r=>r.tokenStart))
  if (issue) throw Error(issue)
  const bytes = new TextEncoder().encode(output)
  const data = mode === 'zip' ? createZipArchive([{ name:documentName,data:bytes }, ...[...batch.outputs.values()].map(({image}) => ({
    name:'assets/' + imageObjectName(image), data:new Uint8Array(image.bytes.buffer,image.bytes.byteOffset,image.bytes.length),
  }))]) : bytes
  const preview = [shareModes[mode] + ' · ' + source, refs.length + ' 处引用 · ' + batch.outputs.size + ' 个资源 · 不可读 0',
    '内嵌 ' + embedded.size + ' · 复用公开链接 ' + links.size + ' · 待上传 ' + pending.length,
    ...(pending.length ? ['上传到 ' + galleryPath(cloud!) + '，任何人均可访问。', ...pending.map(({refs,image}) =>
      '第 ' + refs[0].startLine + ' 行 · ' + imageObjectName(image) + ' · ' + image.bytes.length + ' 字节')] : []),
    '输出 ' + data.length + ' 字节：' + target,'只生成独立副本，保留当前文档。继续？'].join('\n')
  batch.check()
  if (!input.confirm(preview)) return
  const verify = () => batch.verifyAssets(input.refresh)
  await verify()
  for (const {image} of pending) {
    const key = [cloud!.profile.remoteDirectory,imageObjectName(image)].filter(Boolean).join('/')
    const saved = await session!.upload(cloud!,key,image.bytes,verify,signal,input.current)
    if (saved.link !== planned.get(image.hash)) throw Error('公开地址与预览不符，未生成副本。')
    await recordPublicCopy(input.assets,cloud!,key,image,saved,() => !signal.aborted && input.current() && session!.selected(cloud!.profile) === cloud)
  }
  if (pending.length) await verify()
  if (!await migrationPathExists(directory,true)) throw Error('目标目录已变化。')
  batch.check()
  await writeExclusiveExport(target,data,input.current)
  await checkMigrationFile(target,createHash('sha256').update(data).digest('hex'),'SHARE_CHANGED')
  return { target, references:refs.length, resources:batch.outputs.size, bytes:data.length }
}
