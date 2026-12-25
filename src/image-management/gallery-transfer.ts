import * as path from 'path'
import { checkedLibrary, LocalLibrary } from './local-library'
import type { GitHubImageSession } from './github-image-session'
import type { Repository } from './github-resources'
import type { ImageSettings } from './image-settings'
import { extract, imageObjectName, readLocal } from './image-inline'
import { buildRemoteImageUrl } from './image-remote-index'
import { migrationPathExists } from './migration-path-exists'
import { decodedDimensions } from './image-validation'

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
  current(): boolean
}
export const galleryLabel = (repo: Repository) => (repo.profile.name || repo.profile.repository) + (repo.private ? ' · 私有' : ' · 公开')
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
  if (!config.root || config.mode === 'off') throw Error('请先选择并初始化本地图库。')
  const library = new LocalLibrary(config.root, ctx.index)
  const page = await library.browse(parts, signal)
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

/** Copies never edit the document. Only byte-verified pairs qualify as synchronized. */
export async function transferGalleryItem(ctx: GalleryContext, item: GalleryItem, source: Repository | undefined,
  destination: Repository | undefined, mode: 'copy' | 'check' | 'alternate', signal: AbortSignal, approvedPublic = false) {
  const checkOnly = mode === 'check'
  const current = () => !signal.aborted && ctx.current() && (!source || ctx.session?.selected(source.profile) === source)
    && (!destination || ctx.session?.selected(destination.profile) === destination)
  const check = () => { if (!current()) throw Error('SOURCE_CHANGED') }
  check()
  if (!ctx.settings.enabled || (destination && !checkOnly && ctx.settings.uploadService !== 'github')) throw Error('图片管理或 GitHub 上传未启用。')
  if (destination && source?.id === destination.id) throw Error('请选择其他目标仓库。')
  if (destination && !checkOnly && !destination.private && !approvedPublic) throw Error('公开上传需要确认。')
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
    return saved.reused ? '已复用' : '已复制'
  }
  const config = ctx.settings.globalLibrary
  if (config.mode !== 'archive') throw Error('请先启用可写的集中图库。')
  const dir = path.join(await checkedLibrary(config.root), 'images')
  check()
  if (checkOnly) {
    const target = path.join(dir, file)
    if (!await migrationPathExists(target)) return '未找到对应文件'
    const local = await readLocal(target)
    return local.bytes.equals(new Uint8Array(image.bytes.buffer, image.bytes.byteOffset, image.bytes.byteLength)) ? '已同步' : '内容不同'
  }
  let reused = false
  await extract(dir, image, current, () => { reused = true }, mode === 'alternate')
  check()
  return reused ? '已复用' : '已复制'
}
