import * as nodeFs from 'fs'
import * as path from 'path'
import { createHash } from 'crypto'
import { applySourcePatches } from '../infrastructure/document-source-transaction'
import { parseMarkdownImageReferences, type MarkdownImageReference } from './image-asset-model'
import { relativeMarkdownImagePath } from './image-reference-rewrite'

const fs = nodeFs.promises
const single = 8 * 1024 * 1024
const total = 32 * 1024 * 1024

function inspect(bytes: Buffer) {
  if (!bytes.length || bytes.length > single) throw Error('图片为空或超过 8 MiB')
  const ascii = (start: number, end: number) => bytes.toString('ascii', start, end)
  const size = bytes.length
  const format =
    size >= 45 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      && ascii(12, 16) === 'IHDR' && ascii(size - 8, size - 4) === 'IEND' ? 'png'
    : size > 12 && bytes.readUIntBE(0, 3) === 0xffd8ff && bytes.readUInt16BE(size - 2) === 0xffd9 ? 'jpeg'
    : size > 13 && /^GIF8[79]a$/.test(ascii(0, 6)) && bytes[size - 1] === 59 ? 'gif'
    : size > 20 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP'
      && bytes.readUInt32LE(4) + 8 === size && /^VP8[ LX]$/.test(ascii(12, 16)) ? 'webp' : null
  if (!format) throw Error('格式不支持或图片不完整')
  return { bytes, format, hash: createHash('sha256').update(new Uint8Array(bytes)).digest('hex') }
}

export function decodeInlineImage(uri: string) {
  const header = /^data:image\/(png|jpeg|gif|webp);base64,/i.exec(uri)
  if (!header || uri.length > 4 * Math.ceil(single / 3) + header[0].length) throw Error('无效或过大的内嵌图片')
  const payload = uri.slice(header[0].length)
  if (payload.length % 4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(payload)) throw Error('Base64 数据无效')
  const result = inspect(Buffer.from(payload, 'base64'))
  if (result.format !== header[1].toLowerCase() || result.bytes.toString('base64') !== payload) throw Error('图片格式与数据不符')
  return result
}

async function readLocal(file: string) {
  if (/^(?:\\\\|\/\/)/.test(file)) throw Error('请先将网络文件复制到本地')
  const handle = await fs.open(file, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > single) throw Error('图片不可读取或超过 8 MiB')
    const data = new Uint8Array(stat.size + 1)
    let offset = 0
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset !== stat.size) throw Error('图片在读取时发生变化')
    return inspect(Buffer.from(data.buffer, 0, offset))
  } finally { await handle.close() }
}

async function extract(dir: string, image: ReturnType<typeof inspect>) {
  await fs.mkdir(dir, { recursive: true })
  const root = await fs.realpath(dir)
  const dest = path.join(root, `${image.hash}.${image.format === 'jpeg' ? 'jpg' : image.format}`)
  try { await fs.writeFile(dest, new Uint8Array(image.bytes), { flag: 'wx' }) }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
  if (!(await fs.lstat(dest)).isFile() || (await readLocal(dest)).hash !== image.hash) throw Error('提取目标冲突或校验失败')
  return dest
}

export type InlineOperation = 'embed' | 'extract' | 'share' | 'relative' | 'absolute'

/** Resolve the insertion by the actual changed range, not the first equal URL. */
export function insertedLocalImages(previous: string, next: string, file: string): string[] {
  let start = 0
  while (start < previous.length && start < next.length && previous[start] === next[start]) start++
  let end = next.length, oldEnd = previous.length
  while (end > start && oldEnd > start && next[end - 1] === previous[oldEnd - 1]) { end--; oldEnd-- }
  if (!next.slice(start, end).match(/!\[|<img\b/i)) return []
  // A replacement can also be an undo, a move, or a path edit. Only act on
  // complete added tokens; a repeated destination alone says nothing about identity.
  if (oldEnd !== start && previous.slice(start, oldEnd).trim()) return []
  const refs = parseMarkdownImageReferences(next, file)
  return refs.filter(r => r.resolved.fsPath && r.tokenStart >= start && r.tokenEnd <= end)
    .map(r => r.referenceId)
}

export async function validateImageData(uri: string) {
  const img = new Image()
  img.src = uri
  try { await img.decode() } catch { throw Error('图片解码失败') }
  if (!img.naturalWidth || !img.naturalHeight || img.naturalWidth * img.naturalHeight > 40000000)
    throw Error('图片像素尺寸异常')
}

export async function convertImageReferences(input: {
  markdown: string; file: string; action: InlineOperation; directory?: string
  targets?: readonly string[]
  current: () => boolean; target?: string; progress?: (done: number, count: number) => void
  validate?: (uri: string) => Promise<void>
  approveExtraction?: (references: number, unique: number, bytes: number) => boolean
}) {
  const { markdown, file, action, directory } = input
  if (Buffer.byteLength(markdown) > total) throw Error('文档超过 32 MiB，请使用资源包')
  const refs = parseMarkdownImageReferences(markdown, file)
  const targets = input.targets && new Set(input.targets)
  const selected = refs.filter(r => targets ? targets.has(r.referenceId) : input.target ? r.referenceId === input.target : action === 'extract'
    ? r.resolved.kind === 'data' : action === 'embed' ? !!r.resolved.fsPath : true)
  if (input.target && selected.length !== 1) throw Error('图片引用已变化')
  if (input.targets && selected.length !== input.targets.length) throw Error('所选图片引用已变化')
  const check = () => { if (!input.current()) throw Error('文档已变化或任务已取消') }
  const assets = new Map<string, ReturnType<typeof inspect>>()
  const patches: Array<{ start: number; before: string; after: string }> = []
  const outputs = new Map<string, string>()
  const pending: Array<{ ref: MarkdownImageReference; image: ReturnType<typeof inspect> }> = []
  let used = Buffer.byteLength(markdown)
  let decoded = 0
  const errors: string[] = []
  const replace = (r: MarkdownImageReference, dest: string) => {
    // Shared definitions may also be used by ordinary links. Detach just the image.
    const detach = r.syntax === 'markdown-reference'
    const start = detach ? r.tokenStart : r.destinationStart
    const before = markdown.slice(start, detach ? r.tokenEnd : r.destinationEnd)
    if (!detach && before !== r.rawDestination) throw Error('图片位置不匹配')
    const after = detach ? `![${r.altText}](${dest})` : dest
    if (after === before) return
    used += Buffer.byteLength(after) - Buffer.byteLength(before)
    if (used > total) throw Error('转换后超过 32 MiB，请使用资源包')
    patches.push({ start, before, after })
  }
  for (const [i, ref] of selected.entries()) {
    check()
    try {
      const { fsPath, kind, decoded: raw } = ref.resolved
      if (!fsPath && kind !== 'data') throw Error('请先下载远程图片或修复引用')
      if (action === 'extract' && kind !== 'data') throw Error('不是内嵌图片')
      const key = fsPath ?? raw
      let image = assets.get(key)
      if (!image) {
        image = fsPath ? await readLocal(fsPath) : decodeInlineImage(raw)
        decoded += image.bytes.length
        if (decoded > total) throw Error('图片总量超过限制，请使用资源包')
        const uri = `data:image/${image.format};base64,${image.bytes.toString('base64')}`
        if (!outputs.has(image.hash)) await input.validate?.(uri)
        outputs.set(image.hash, uri)
        assets.set(key, image)
      }
      if (action === 'extract') pending.push({ ref, image })
      else if (action === 'relative' || action === 'absolute') {
        if (!fsPath) throw Error('请先提取内嵌图片')
        const value = action === 'relative' ? path.relative(path.dirname(file), fsPath) : fsPath
        if (action === 'relative' && path.isAbsolute(value)) throw Error('跨卷无法使用相对路径')
        replace(ref, value.replace(/\\/g, '/').split('/').map(s => /^[a-z]:$/i.test(s) ? s :
          encodeURIComponent(s).replace(/\(/g, '%28').replace(/\)/g, '%29')).join('/'))
      } else if (kind !== 'data' || ref.syntax === 'markdown-reference') replace(ref, outputs.get(image.hash)!)
    } catch (e) {
      const reason = (e as NodeJS.ErrnoException).code ? '文件无法读取' : (e as Error).message
      errors.push(`第 ${ref.startLine} 行：${reason}`)
      if (decoded > total || used > total || errors.length >= 8) break
    }
    input.progress?.(i + 1, selected.length)
  }
  if (errors.length) throw Error(errors.join('；'))
  check()
  if (pending.length && input.approveExtraction) {
    const distinct = new Map(pending.map(({ image }) => [image.hash, image.bytes.length]))
    if (!input.approveExtraction(pending.length, distinct.size, [...distinct.values()].reduce((a,b) => a+b, 0)))
      throw Error('已取消提取')
  }
  const files = new Map<string, string>()
  for (const { ref, image } of pending) {
    check()
    if (!directory) throw Error('未配置可用的图片目录')
    const dest = files.get(image.hash) ?? await extract(directory, image)
    files.set(image.hash, dest)
    replace(ref, relativeMarkdownImagePath(file, dest).replace(/ /g, '%20'))
  }
  check()
  const result = applySourcePatches(markdown, patches)
  if (action === 'share') {
    const after = parseMarkdownImageReferences(result, file)
    if (after.length !== refs.length || after.some(r => r.resolved.kind !== 'data')) throw Error('分享副本仍有外部图片')
  }
  return { markdown: result, count: selected.length, changed: patches.length, files: [...files.values()],
    delta: used - Buffer.byteLength(markdown), unique: outputs.size }
}
