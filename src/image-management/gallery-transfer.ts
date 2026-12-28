import * as path from 'path'
import { libraryImageDirectory, LocalLibrary } from './local-library'
import type { GitHubImageSession } from './github-image-session'
import type { Repository } from './github-resources'
import { imagePolicy, imageLocations, locationNames } from './image-settings'
import type { ImageSettings, ImageSaveLocation } from './image-settings'
import type { ImageReadOptions } from './image-inline'
import type { ImageAssetService } from './image-asset-service'
import { isPathInside, parseMarkdownImageReferences } from './image-asset-model'
import type { MarkdownImageReference } from './image-asset-model'
import { verifyPublicImage } from './image-remote-fetch'
import { applySourcePatches } from '../infrastructure/document-source-transaction'
import { inlineDocumentIssue } from './image-source-insertion'
import { relativeMarkdownImagePath } from './image-reference-rewrite'
import { imageBatch } from './image-batch'
import { extract, imageObjectName, readLocal, readImageBatch } from './image-inline'
import { buildRemoteImageUrl } from './image-remote-index'
import { migrationPathExists } from './migration-path-exists'
import { decodedDimensions, sameBytes } from './image-validation'

type Image = Awaited<ReturnType<typeof readLocal>>
export interface GalleryItem {
  name: string
  size: number
  address: string
  read(preview?: boolean): Promise<Image>
}
export interface GalleryContext {
  settings: ImageSettings
  session?: GitHubImageSession
  index: string
  assets?: ImageAssetService
  readLocalConfiguration?(): Promise<void>
  current(): boolean
}
export const galleryLabel = (repo: Repository) => (repo.profile.name || repo.profile.repository) + ' · 公开'
export const galleryPath = (repo: Repository) => repo.profile.owner + '/' + repo.profile.repository + ' · ' + repo.branch + ' · /' + repo.profile.remoteDirectory

export async function galleryDirectory(ctx: GalleryContext, repo: Repository | undefined, parts: string[], signal: AbortSignal) {
  const current = () => !signal.aborted && ctx.current()
  if (!current()) throw Error('SOURCE_CHANGED')
  if (repo) {
    const session = ctx.session!
    const page = await session.browse(repo, parts, signal, current)
    const files: GalleryItem[] = page.files.map(entry => ({
      name: path.posix.basename(entry.path), size: entry.size,
      address: buildRemoteImageUrl({ profile: { ...repo.profile, urlStrategy: 'raw' }, branch: repo.branch, path: entry.path })!,
      read: preview => preview ? page.preview(entry) : session.read({ repo, file: entry.path, blob: entry.blob }, signal, current),
    }))
    return { folders: page.folders, files }
  }
  const config = ctx.settings.globalLibrary
  if (!ctx.settings.enabled) throw Error('LIBRARY_DISABLED')
  await ctx.readLocalConfiguration?.()
  if (!current()) throw Error('SOURCE_CHANGED')
  if (config.mode === 'off') throw Error('LIBRARY_DISABLED')
  if (!config.root) throw Error('LIBRARY_NOT_INITIALIZED')
  const library = new LocalLibrary(config.root, ctx.index)
  const page = await library.browse(parts, signal, true)
  const files: GalleryItem[] = page.files.map(entry => ({
    name: entry.name, size: entry.bytes, address: path.join(config.root, 'images', ...parts, entry.name),
    read: async () => {
      const file = await library.resolve(entry, parts)
      if (!current()) throw Error('SOURCE_CHANGED')
      const image = await readLocal(file)
      if (!current() || await library.resolve(entry, parts) !== file) throw Error('SOURCE_CHANGED')
      return image
    },
  }))
  return { folders: page.folders, files }
}

export function galleryObjectUrl(image: Image) {
  return URL.createObjectURL(new Blob([new Uint8Array(image.bytes)], { type: 'image/' + image.format }))
}

/** Bind a verified public readback to its content even when there is no local file. */
export async function recordPublicCopy(assets:ImageAssetService|undefined, repo:Repository, remotePath:string,
  image:Image, saved:{link:string;blob:string}, current:()=>boolean, local?:{filePath:string;locationType:'library'|'project'}) {
  if (!assets) return
  const beforePublish = () => { if (!current()) throw Error('SOURCE_CHANGED') }
  beforePublish()
  const link = buildRemoteImageUrl({ profile:{...repo.profile,urlStrategy:'raw'},branch:repo.branch,path:remotePath })
  if (repo.private || !link || saved.link !== link || !saved.blob) throw Error('REMOTE_PATH_INVALID')
  const remote = { remoteProfileId:repo.profile.remoteProfileId, branch:repo.branch, remotePath, remoteUrl:link, remoteVersion:saved.blob }
  if (local) await assets.upsertLocalFile({ ...local,expectedSha256:image.hash,beforePublish,verifiedRemotes:[remote] })
  else await assets.upsertPublicCopy({sha256:image.hash,sizeBytes:image.bytes.length},remote,beforePublish)
  beforePublish()
}

/** Copies never edit the document. Only byte-verified pairs qualify as synchronized. */
export async function transferGalleryItem(ctx: GalleryContext, item: GalleryItem, source: Repository | undefined,
  destination: Repository | undefined, mode: 'copy' | 'check' | 'alternate', signal: AbortSignal, approvedPublic = false) {
  if (source?.private || destination?.private) throw Error('GALLERY_NOT_PUBLIC')
  const checkOnly = mode === 'check'
  const current = () => !signal.aborted && ctx.current() && (!source || ctx.session?.selected(source.profile) === source)
    && (!destination || ctx.session?.selected(destination.profile) === destination)
  const check = () => { if (!current()) throw Error('SOURCE_CHANGED') }
  check()
  if (!ctx.settings.enabled || (destination && !checkOnly && ctx.settings.uploadService !== 'github')) throw Error('图片管理或 GitHub 上传未启用。')
  if (destination && source?.id === destination.id) throw Error('请选择其他目标仓库。')
  if (destination && !checkOnly && !approvedPublic) throw Error('公开上传需要确认。')
  const image = await item.read()
  check()
  const file = imageObjectName(image, mode === 'alternate')
  if (!checkOnly) {
    const url = galleryObjectUrl(image)
    try { await decodedDimensions(url, signal) } finally { URL.revokeObjectURL(url) }
    check()
  }
  if (destination) {
    const key = [destination.profile.remoteDirectory, file].filter(Boolean).join('/')
    if (checkOnly) return ctx.session!.compare(destination, key, image.bytes, signal, current)
    const saved = await ctx.session!.upload(destination, key, image.bytes, async () => {
      check()
      if ((await item.read()).hash !== image.hash) throw Error('SOURCE_CHANGED')
      check()
    }, signal, current)
    check()
    await recordPublicCopy(ctx.assets,destination,key,image,saved,current,
      source ? undefined : { filePath:item.address,locationType:'library' })
    return saved.reused ? '已复用' : '已复制'
  }
  const config = ctx.settings.globalLibrary
  if (config.mode !== 'archive') throw Error('请先启用可写的集中图库。')
  const dir = await libraryImageDirectory(config.root)
  check()
  if (checkOnly) {
    const target = path.join(dir, file)
    if (!await migrationPathExists(target)) return '未找到对应文件'
    const local = await readLocal(target)
    return sameBytes(local.bytes, image.bytes) ? '已同步' : '内容不同'
  }
  let reused = false
  const filePath = await extract(dir, image, current, () => { reused = true }, mode === 'alternate')
  check()
  await ctx.assets?.upsertLocalFile({filePath,locationType:'library',expectedSha256:image.hash,beforePublish:check})
  check()
  return reused ? '已复用' : '已复制'
}

export type CopyState = 'verified' | 'unknown' | 'missing' | 'failed'
export interface ImageProof {
  hash: string; size: number; copies: Record<ImageSaveLocation, CopyState>
  addresses: Partial<Record<ImageSaveLocation,string>>
}

/** One directory snapshot per action. A missing entry still requires a fresh check before any write. */
export function publicCopies(session: GitHubImageSession, repo: Repository, signal: AbortSignal, current: () => boolean) {
  const list = async () => {
    const page = await session.browse(repo, [], signal, current)
    return { page, files:new Map(page.files.map(item => [item.path,item])) }
  }
  let listing: ReturnType<typeof list> | undefined
  return async (file: string, bytes: Buffer) => {
    if (!current() || session.selected(repo.profile) !== repo || repo.private) throw Error('ACCESS_UNVERIFIED')
    const { page,files } = await (listing ??= list())
    const entry = files.get(file)
    if (!entry) return
    if (entry.size !== bytes.length || !sameBytes((await page.preview(entry)).bytes,bytes)) throw Error('REMOTE_CONFLICT')
    const link = buildRemoteImageUrl({ profile:{...repo.profile,urlStrategy:'raw'},branch:repo.branch,path:file })
    if (!link) throw Error('REMOTE_PATH_INVALID')
    await verifyPublicImage(link,bytes,false,signal)
    if (!current() || session.selected(repo.profile) !== repo) throw Error('SOURCE_CHANGED')
    return { link, blob:entry.blob, reused:true }
  }
}

type CopyOptions = ImageReadOptions & {
  retry?: ReadonlyMap<string,ImageProof>
  locations: readonly ImageSaveLocation[]; project?: string | null; gallery?: string | null
  cloud?: Repository; session?: GitHubImageSession; assets?: ImageAssetService; signal: AbortSignal
  confirm: (text: string) => boolean; refresh: () => Promise<boolean>; report: (text: string) => void
}

/** One foreground batch. Retain only receipts in the panel, never image buffers. */
export async function saveImageCopies(rows: readonly MarkdownImageReference[], input: CopyOptions) {
  const { cloud, session, locations, project, gallery } = input
  const destinations = imageLocations.filter(k => locations.includes(k))
  if (destinations.length !== locations.length || !rows.length) throw Error('请选择有效的图片和保存位置。')
  if (destinations.includes('cloud') && (!cloud || !session || !cloud.writable || cloud.private || session.selected(cloud.profile) !== cloud))
    throw Error('请连接允许写入的公开图库。')
  if (destinations.includes('project') && !project || destinations.includes('gallery') && !gallery) throw Error('请先配置所选目录。')
  return saveBatch(rows,input,await readImageBatch(rows,input))
}

async function saveBatch(rows:readonly MarkdownImageReference[],input:CopyOptions,batch:Awaited<ReturnType<typeof readImageBatch>>) {
  const { cloud,session,current,project,gallery,locations:destinations } = input
  const proofs = new Map<string,ImageProof>()
  const jobs = []
  const verifyOnly = !destinations.length
  const known = new Map((verifyOnly && input.assets ? await input.assets.list() : []).map(a => [a.sha256,a.locations]))
  const existing = cloud && session && (verifyOnly || batch.outputs.size > 1) ? publicCopies(session,cloud,input.signal,current) : undefined
  for (const { image, refs } of batch.outputs.values()) {
    const proof: ImageProof = { hash:image.hash, size:image.bytes.length, copies:{project:'unknown',gallery:'unknown',cloud:'unknown'}, addresses:{} }
    for (const ref of refs) {
      proofs.set(ref.referenceId, proof)
      const { fsPath: originalPath, remoteUrl } = ref.resolved
      const fsPath = originalPath && (batch.recoveredFiles.get(originalPath) ?? originalPath)
      const source = fsPath && gallery && isPathInside(gallery,fsPath) ? 'gallery' : fsPath && project && isPathInside(project,fsPath) ? 'project'
        : remoteUrl && !batch.recoveredUrls.has(remoteUrl) && /^https:\/\/raw[.]githubusercontent[.]com\/[^?#]+$/.test(remoteUrl) ? 'cloud' : undefined
      if (source) {
        proof.copies[source] = 'verified'
        proof.addresses[source] = fsPath ?? remoteUrl!
      }
    }
    if (verifyOnly) {
      for (const location of ['project','gallery'] as const) {
        const root = location === 'gallery' ? gallery : project
        if (!root || proof.copies[location] === 'verified') continue
        const files = new Set([path.join(root,location === 'gallery' ? 'images' : '',imageObjectName(image))])
        for (const item of known.get(image.hash) ?? []) {
          if (item.type === (location === 'gallery' ? 'library' : 'project') && item.sha256 === image.hash &&
              path.isAbsolute(item.locator) && isPathInside(root,item.locator)) files.add(item.locator)
        }
        proof.copies[location] = 'missing'
        for (const file of files) {
          batch.check()
          try {
            if (!await migrationPathExists(file)) continue
            if (sameBytes((await readLocal(file)).bytes,image.bytes)) {
              proof.copies[location] = 'verified'; proof.addresses[location] = file; break
            }
          } catch { /* Inaccessible or redirected paths are not absent. */ }
          proof.copies[location] = 'failed'
        }
      }
      if (existing && cloud && proof.copies.cloud !== 'verified') {
        const file = [cloud.profile.remoteDirectory,imageObjectName(image)].filter(Boolean).join('/')
        try {
          const copy = await existing(file,image.bytes)
          proof.copies.cloud = copy ? 'verified' : 'missing'
          if (copy) proof.addresses.cloud = copy.link
        } catch { proof.copies.cloud = 'failed' }
      }
      batch.check()
    }
    const retry = input.retry?.get(refs[0].referenceId)
    if (input.retry && refs.some(ref => input.retry!.get(ref.referenceId)?.hash !== image.hash))
      throw Error('图片内容已变化，请重新选择保存。')
    for (const location of destinations) {
      if (!retry || retry.copies[location] === 'failed') jobs.push({ image, refs, location, proof })
    }
  }
  const summary = rows.length + ' 处引用 · ' + batch.outputs.size + ' 个资源'
  if (!jobs.length) return { proofs, failed:[], text:summary + '，已核验当前引用。' }
  const targets = destinations.map(key => locationNames[key] + '：' + (key === 'cloud' ? galleryPath(cloud!) + '（图片将公开）' : key === 'project' ? project : gallery))
  if (!input.confirm(summary + '\n' + targets.join('\n') + '\n保留原图，不修改当前文档引用。继续保存？'))
    return { proofs, failed:[], cancelled:true, text:'已取消，未创建副本。' }
  await batch.verifyAssets(input.refresh)
  let detail = ''
  const result = await imageBatch(jobs, current, async ({image,location,proof}) => {
    if (!await input.refresh()) throw Error('图片设置或文档已变化。')
    batch.check()
    let reused = false
    if (location === 'cloud') {
      const remotePath = [cloud!.profile.remoteDirectory,imageObjectName(image)].filter(Boolean).join('/')
      const saved = await existing?.(remotePath,image.bytes) ?? await session!.upload(cloud!,remotePath,image.bytes,() => batch.verifyAssets(input.refresh),input.signal,current)
      batch.check()
      proof.addresses.cloud = saved.link
      reused = saved.reused
      const local = proof.addresses.gallery ?? proof.addresses.project
      await recordPublicCopy(input.assets,cloud!,remotePath,image,saved,
        () => { batch.check(); return !input.signal.aborted && session!.selected(cloud!.profile) === cloud },
        local ? {filePath:local,locationType:proof.addresses.gallery ? 'library' : 'project'} : undefined)
    } else {
      const dir = location === 'project' ? project! : await libraryImageDirectory(gallery!)
      const original = proof.addresses[location]
      const previous = original && isPathInside(dir,original) ? original : undefined
      const file = previous ?? await extract(dir,image,current,() => { reused = true })
      batch.check()
      if (previous) reused = true
      await input.assets?.upsertLocalFile({ filePath:file,expectedSha256:image.hash,locationType:location === 'gallery' ? 'library' : 'project',beforePublish:batch.check })
      proof.addresses[location] = file
    }
    batch.check()
    proof.copies[location] = 'verified'
    return reused ? '已复用' : '已复制'
  }, input.report, ({proof,location,refs}, _, error) => {
    if (error) {
      proof.copies[location] = 'failed'
      if (detail.length < 220) detail += '；第 ' + refs[0].startLine + ' 行 · ' + locationNames[location] + '：' + error
    }
  })
  return { proofs, failed:[...new Set(result.failed.flatMap(job => job.refs))], text:summary + ' · ' + result.text + detail }
}

/** Only the newly inserted objects enter this batch. Local policy, never document text, authorizes a public copy. */
export async function prepareInsertedImages(markdown:string, file:string, rows:readonly MarkdownImageReference[],
  settings:ImageSettings, input:Omit<CopyOptions,'confirm'|'locations'>, fromFiles=false) {
  const policy = imagePolicy(settings)
  if (!settings.enabled || !rows.length || rows.some(r => fromFiles ? r.resolved.kind !== 'data' : !r.resolved.fsPath))
    throw Error('无法核对新插入的图片。')
  const mode = policy.referenceMode, warnings:string[] = []
  const locations = new Set(policy.saveLocations)
  if (mode === 'project' || mode === 'gallery') locations.add(mode)
  const cloud = input.cloud
  if (!fromFiles || !settings.autoUpload || settings.uploadService !== 'github') locations.delete('cloud')
  if (locations.has('cloud') && (!cloud?.writable || cloud.private || input.session?.selected(cloud.profile) !== cloud)) {
    locations.delete('cloud'); warnings.push('公开图库未连接或不可写，未上传。')
  }
  if (!input.project && locations.delete('project')) warnings.push('项目目录不可用。')
  if (!input.gallery && locations.delete('gallery')) warnings.push('集中图库不可用。')
  const batch = await readImageBatch(rows,input,mode === 'inline' && !fromFiles)
  const copies = locations.size ? await saveBatch(rows,{...input,locations:[...locations],confirm:()=>true},batch) : undefined
  if (copies?.failed.length) warnings.push(copies.text)
  if (mode === 'cloud' && !locations.has('cloud') && !warnings.length) warnings.push('未启用插入时公开上传，已保留本地或内嵌引用。')
  const patches = []
  for (const {ref,image} of batch.entries) {
    const proof = copies?.proofs.get(ref.referenceId)
    const address = (key:ImageSaveLocation) => proof?.copies[key] === 'verified' ? proof.addresses[key] : undefined
    const local = mode === 'inline' ? undefined : (mode !== 'cloud' && address(mode)) || address('gallery') || address('project')
    let after = mode === 'inline' ? fromFiles ? ref.rawDestination : batch.outputs.get(image.hash)!.uri : mode === 'cloud' ? address('cloud') : undefined
    if (!after && local) {
      after = relativeMarkdownImagePath(file,local)
      batch.expectedFiles.set(local,image.hash)
    }
    if (!after || after === ref.rawDestination) continue
    if (ref.syntax === 'markdown-reference' || ref.destinationStart < 0 || markdown.slice(ref.destinationStart,ref.destinationEnd) !== ref.rawDestination)
      throw Error('插入位置发生变化，未更新引用。')
    patches.push({start:ref.destinationStart,before:ref.rawDestination,after})
  }
  const result = applySourcePatches(markdown,patches)
  const embedded = mode === 'inline' || fromFiles ? parseMarkdownImageReferences(result,file).filter(r=>r.resolved.kind==='data') : []
  if (embedded.length) {
    const issue = inlineDocumentIssue(result,embedded.map(r=>r.tokenStart))
    if (issue) throw Error(warnings.join(' ') + issue)
  }
  return { markdown:result, changed:patches.length, warning:warnings.join(' '), verify:()=>batch.verifyAssets(input.refresh) }
}
