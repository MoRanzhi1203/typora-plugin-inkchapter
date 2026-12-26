import * as fs from 'fs'
import * as path from 'path'
import { normalizeLocalPathForKey, parseMarkdownImageReferences, resolveImageDestination } from '../image-management/image-asset-model'
import { readImageBatch, type ImageReadOptions } from '../image-management/image-inline'
import { decodeInlineImage, inspectImageBytes } from '../image-management/image-validation'

export class ExportImageError extends Error {}
interface Options {
  selected?: (src: string) => { source: string; image: ReturnType<typeof inspectImageBytes> } | undefined
  roots?: string[]
  approve?: (file: string) => boolean
  maxImageBytes?: number
  maxTotalBytes?: number
}

/** Resolve only source-bound remote images before entering the synchronous Pandoc writer. */
export async function wordImageSelection(refs:ReturnType<typeof parseMarkdownImageReferences>, readers:ImageReadOptions,
  selected?:Options['selected']): Promise<NonNullable<Options['selected']>> {
  const batch = await readImageBatch(refs.filter(r=>r.resolved.kind==='remote' && !selected?.(r.resolved.decoded)),readers)
  const copies = new Map<string,ReturnType<typeof inspectImageBytes>>()
  for (const {ref,image} of batch.entries) copies.set(new URL(ref.resolved.decoded).href,image)
  await batch.verifyAssets()
  return src => {
    if (!readers.current()) throw new ExportImageError('文档已变化，已取消导出')
    const loaded = selected?.(src)
    if (loaded) return loaded
    let source: string
    try { source = new URL(src).href } catch { return }
    const image = copies.get(source)
    if (image) return { source,image }
  }
}

function inside(root: string, file: string) {
  const relative = path.relative(root, file)
  return !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..'
}

/** Only consume the size checked on the open handle, even if the file grows. */
function readImage(file: string, remaining: number, limit: number) {
  const real = fs.realpathSync.native(file)
  if (path.relative(file, real) || !fs.lstatSync(file).isFile()) throw Error('请改用原图路径，不能通过链接或重定向读取')
  const fd = fs.openSync(file, 'r')
  try {
    const before = fs.fstatSync(fd)
    if (!before.isFile() || !before.size) throw Error('图片为空或不是普通文件')
    if (before.size > limit || before.size > remaining) throw Error('超过图片导出预算，请压缩图片或分段导出')
    const buffer = new Uint8Array(before.size)
    let offset = 0
    while (offset < buffer.length) {
      const n = fs.readSync(fd, buffer, offset, buffer.length - offset, offset)
      if (!n) throw Error('读取时图片已变化')
      offset += n
    }
    const after = fs.fstatSync(fd)
    const current = fs.statSync(file)
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs ||
        current.dev !== before.dev || current.ino !== before.ino || path.relative(file, fs.realpathSync.native(file)))
      throw Error('读取时图片已变化')
    return inspectImageBytes(Buffer.from(buffer.buffer))
  } finally { fs.closeSync(fd) }
}

/** One resolver per detached export. DOM-only paths cannot grant file access. */
export function localImageResolver(file: string, markdown: string, options: Options = {}) {
  const dir = path.dirname(file)
  const roots = [dir, ...options.roots ?? []].map(root => path.normalize(root))
    .filter(root => path.isAbsolute(root) && path.parse(root).root !== root)
  const refs = parseMarkdownImageReferences(markdown, file)
  const key = (s: string) => {
    if (/^data:/i.test(s)) return s
    if (/^file:\/\/(?!\/|[a-z]:[\\/])/i.test(s) || /^[\\/]{2}/.test(s)) return null
    const dest = resolveImageDestination(s, dir)
    if (!dest.fsPath || !path.isAbsolute(dest.fsPath) || /^[\\/]{2}/.test(dest.fsPath) ||
        /[:\0]/.test(dest.fsPath.slice(path.parse(dest.fsPath).root.length))) return null
    return path.sep === '\\' ? normalizeLocalPathForKey(dest.fsPath) : dest.fsPath
  }
  const remote = new Set<string>()
  const known = new Map<string, typeof refs[number]>()
  for (const ref of refs) {
    if (options.selected && ref.resolved.kind === 'remote') {
      try { remote.add(new URL(ref.resolved.decoded).href) } catch { /* invalid address: never authorize it */ }
    }
    const id = key(ref.resolved.raw)
    if (id && !known.has(id)) known.set(id, ref)
  }
  const cache = new Map<string, string>()
  let remaining = options.maxTotalBytes ?? 128 * 1024 * 1024
  return (src: string) => {
    if (/^(?:https?:\/\/|blob:)/i.test(src)) {
      const selected = options.selected?.(src)
      if (!selected) {
        if (/^blob:/i.test(src)) throw new ExportImageError('临时图片已失效，请重新加载图库图片。')
        return undefined
      }
      const { source, image } = selected
      if (!remote.has(source)) throw new ExportImageError('授权图片与当前文档引用不符')
      const existing = cache.get(source)
      if (existing) return existing
      if (image.bytes.length > remaining || image.bytes.length > (options.maxImageBytes ?? 32 * 1024 * 1024))
        throw new ExportImageError('超过图片导出预算，请分段导出')
      remaining -= image.bytes.length
      const data = 'data:image/' + image.format + ';base64,' + image.bytes.toString('base64')
      cache.set(source, data)
      return data
    }
    // Typora's print renderer appends a cache stamp to Markdown file URLs.
    // Strip only that host suffix on the DOM side, then require the same source key.
    const id = key(/^file:\/\//i.test(src) ? src.replace(/\?lastModify=\d+$/, '') : src)
    const ref = id && known.get(id)
    if (!id || !ref) throw new ExportImageError('导出图片与当前文档引用不符，请检查图片路径及文档状态')
    const cached = cache.get(id)
    if (cached) return cached
    try {
      if (ref.resolved.kind === 'data') {
        const inline = decodeInlineImage(id)
        if (inline.bytes.length > remaining) throw Error('超过图片导出预算，请分段导出')
        remaining -= inline.bytes.length
        cache.set(id, id)
        return id
      }
      // Never use the DOM path as the file to open, even for an equivalent Windows key.
      const imagePath = ref.resolved.fsPath
      if (!imagePath || !path.isAbsolute(file) || !/\.(png|jpe?g|gif|webp|svg)$/i.test(imagePath))
        throw Error('请保存文档并检查图片格式')
      if (!roots.some(root => inside(root, imagePath)) && !options.approve?.(imagePath))
        throw Error('未授权外部图片，请确认图库位置')
      const image = readImage(imagePath, remaining, options.maxImageBytes ?? 32 * 1024 * 1024)
      const expected = path.extname(imagePath).slice(1).toLowerCase().replace(/^jpg$/, 'jpeg').replace(/^svg$/, 'svg+xml')
      if (image.format !== expected) throw Error('图片格式与扩展名不符')
      remaining -= image.bytes.length
      const uri = `data:image/${image.format};base64,${image.bytes.toString('base64')}`
      cache.set(id, uri)
      return uri
    } catch (error) {
      const reason = error instanceof Error && !('code' in error) ? error.message : '文件不存在或不可读，请检查路径'
      const label = ref.resolved.kind === 'data' ? '内嵌图片' : path.basename(ref.resolved.fsPath || id)
      throw new ExportImageError(`第 ${ref.startLine} 行「${label}」${reason}`)
    }
  }
}
