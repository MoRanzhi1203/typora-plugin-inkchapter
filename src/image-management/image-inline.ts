import * as nodeFs from 'fs'
import * as path from 'path'
import { createHash } from 'crypto'
import { applySourcePatches } from '../infrastructure/document-source-transaction'
import { parseMarkdownImageReferences, type MarkdownImageReference } from './image-asset-model'
import { relativeMarkdownImagePath } from './image-reference-rewrite'

const fs = nodeFs.promises
const single = 8 * 1024 * 1024
const total = 32 * 1024 * 1024

function staticSvg(bytes: Buffer): boolean {
  if (bytes.length > 2 * 1024 * 1024 || typeof DOMParser === 'undefined') return false
  const text = bytes.toString('utf8')
  if (!/^\s*(?:<\?xml[^>]*\?>\s*)?<svg[\s>]/.test(text) || /<!|<\?(?!xml\s)|\uFFFD/i.test(text)) return false
  const doc = new DOMParser().parseFromString(text,'image/svg+xml')
  if (doc.documentElement.localName !== 'svg') return false
  const nodes = doc.getElementsByTagName('*')
  if (nodes.length > 10000) return false
  for (const node of Array.from(nodes)) {
    if (node.namespaceURI !== 'http://www.w3.org/2000/svg' ||
      !/^(svg|g|path|rect|circle|ellipse|polygon|polyline|line|text|tspan|title|desc)$/.test(node.tagName)) return false
    for (const attr of Array.from(node.attributes)) {
      if (attr.name === 'xmlns' && attr.value === node.namespaceURI) continue
      if (!/^(viewBox|width|height|preserveAspectRatio|x|y|x1|x2|y1|y2|cx|cy|r|rx|ry|d|points|transform|opacity|fill|fill-rule|stroke|stroke-width|stroke-linecap|stroke-linejoin|font-size|text-anchor)$/.test(attr.name)) return false
      if (/url|[\\:;@]|\/\*/i.test(attr.value)) return false
    }
  }
  return true
}

function inspect(bytes: Buffer) {
  if (!bytes.length || bytes.length > single) throw Error('图片为空或超过 8 MiB')
  return inspectImageBytes(bytes)
}

/** Callers bound the input before reading. Export and inline budgets differ. */
export function inspectImageBytes(bytes: Buffer) {
  const ascii = (start: number, end: number) => bytes.toString('ascii', start, end)
  const size = bytes.length
  const format =
    size >= 45 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      && ascii(12, 16) === 'IHDR' && ascii(size - 8, size - 4) === 'IEND' ? 'png'
    : size > 12 && bytes.readUIntBE(0, 3) === 0xffd8ff && bytes.readUInt16BE(size - 2) === 0xffd9 ? 'jpeg'
    : size > 13 && /^GIF8[79]a$/.test(ascii(0, 6)) && bytes[size - 1] === 59 ? 'gif'
    : size > 20 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP'
      && bytes.readUInt32LE(4) + 8 === size && /^VP8[ LX]$/.test(ascii(12, 16)) ? 'webp' : null
  const detected = format || (staticSvg(bytes) ? 'svg+xml' : null)
  if (!detected) throw Error('格式不支持或图片不完整')
  return { bytes, format: detected, hash: createHash('sha256').update(new Uint8Array(bytes)).digest('hex') }
}

export function decodeInlineImage(uri: string) {
  const header = /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,/i.exec(uri)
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
  const dest = path.join(root, `${image.hash}.${image.format === 'jpeg' ? 'jpg' : image.format === 'svg+xml' ? 'svg' : image.format}`)
  try { await fs.writeFile(dest, new Uint8Array(image.bytes), { flag: 'wx' }) }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
  if (!(await fs.lstat(dest)).isFile() || (await readLocal(dest)).hash !== image.hash) throw Error('提取目标冲突或校验失败')
  return dest
}

export type InlineOperation = 'embed' | 'extract' | 'share' | 'relative' | 'absolute' | 'migrate'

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

export async function inlineFileTokens(files: readonly File[], current: () => boolean,
  validate = validateImageData): Promise<string[]> {
  let used = 0
  const tokens = []
  for (const file of files) {
    if (!current()) throw Error('文档已变化，已取消插入')
    if (!file.size || file.size > single || (used += file.size) > total * .75)
      throw Error('图片超过内嵌限制')
    const {bytes,format} = inspect(Buffer.from(await file.arrayBuffer()))
    const mime = `image/${format}`
    if (file.type && file.type.toLowerCase() !== mime) throw Error('图片内容与类型不一致')
    const uri = `data:${mime};base64,${bytes.toString('base64')}`
    await validate(uri)
    if (!current()) throw Error('文档已变化，已取消插入')
    const name = file.name.replace(/\.[^.]*$/, '').replace(/[\r\n[\]\\<>]/g,' ').trim()
    tokens.push(`![${name || '图片'}](${uri})`)
  }
  return tokens
}

/** Bind to a unique top-level plain paragraph. Never guess offsets for a
 * selection, a formatted block, a repeated paragraph or a source-mode edit. */
export function imageInsertionPoint(markdown: string, paragraph: HTMLElement) {
  const root = paragraph.parentElement
  if (!root || root.id !== 'write' || paragraph.tagName !== 'P') throw Error('请在普通正文段落中插入')
  const text = (paragraph.textContent ?? '').replace(/\u200b/g,'')
  const lines = markdown.split(/\r?\n/)
  if (!text && paragraph === root.lastElementChild) return markdown.length
  if (text && lines.filter(line => line === text).length === 1 &&
      !/^\s*(?:[#>|~`$<]|[-+*]\s|\d+[.)]\s)/.test(text)) {
    let offset = 0
    for (const line of markdown.split(/(?<=\n)/)) {
      if (line.replace(/\r?\n$/, '') === text) {
        const end = offset + text.length
        if (/^(?:\r?\n(?:\r?\n|$)|$)/.test(markdown.slice(end))) return end
      }
      offset += line.length
    }
  }
  throw Error('请在文末空段或独立普通段落末尾插入图片')
}

export function bindInlineFiles(enabled: () => boolean,
  insert: (files: File[], paragraph: HTMLElement) => Promise<void>, warn: (message: string) => void) {
  const handle = (event: ClipboardEvent | DragEvent) => {
    if (!event.isTrusted || event.defaultPrevented || !(event.target instanceof Element) ||
        !event.target.closest('#write') || event.target.closest('input,textarea,.CodeMirror') || !enabled()) return
    const drop = 'dataTransfer' in event
    const data = drop ? event.dataTransfer : event.clipboardData
    const files = Array.from(data?.files ?? [])
    if (!files.length || !files.every(f => /^image\//i.test(f.type) || /\.(?:png|webp|gif|jpe?g|svg)$/i.test(f.name))) return
    event.preventDefault()
    event.stopImmediatePropagation()
    const selection = document.getSelection()
    const node = drop ? event.target : selection?.anchorNode
    const p = (node instanceof Element ? node : node?.parentElement)?.closest('p')
    if (!p || (!drop && (!selection?.isCollapsed || !selection.rangeCount))) return warn('请先定位到正文段落末尾')
    if (!drop && selection) {
      const tail = selection.getRangeAt(0).cloneRange()
      tail.setEnd(p,p.childNodes.length)
      if (tail.toString().replace(/\u200b/g,'')) return warn('请移至段落末尾再粘贴图片')
    }
    void insert(files,p).catch(e => warn((e as Error).message))
  }
  window.addEventListener('paste',handle,true)
  window.addEventListener('drop',handle,true)
  return () => {
    window.removeEventListener('paste',handle,true)
    window.removeEventListener('drop',handle,true)
  }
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
    ? r.resolved.kind === 'data' : action === 'embed' || action === 'migrate' ? !!r.resolved.fsPath : true)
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
      if (action === 'extract' || action === 'migrate') pending.push({ ref, image })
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
    const relative = relativeMarkdownImagePath(file, dest)
    replace(ref, relative.startsWith('file:') ? relative : relative.split('/').map(segment =>
      encodeURIComponent(segment).replace(/\(/g,'%28').replace(/\)/g,'%29')).join('/'))
  }
  check()
  const result = applySourcePatches(markdown, patches)
  if (pending.length) {
    const after = parseMarkdownImageReferences(result, file)
    if (after.length !== refs.length) throw Error('迁移后引用数量不一致')
    const indices = new Map(refs.map((r,i) => [r.referenceId,i]))
    const verified = new Set<string>()
    for (const {ref,image} of pending) {
      const target = after[indices.get(ref.referenceId)!]?.resolved.fsPath
      const expected = files.get(image.hash)!
      if (!target) throw Error('无法解析迁移后的图片位置')
      const key = `${image.hash}\0${target}`
      if (verified.has(key)) continue
      check()
      const destination = await fs.realpath(expected)
      const actual = await fs.realpath(target)
      if (destination !== actual) {
        const sourceStat = await fs.stat(actual, {bigint:true})
        const targetStat = await fs.stat(destination, {bigint:true})
        if (!sourceStat.ino || sourceStat.dev !== targetStat.dev || sourceStat.ino !== targetStat.ino)
          throw Error('迁移后图片路径回读不一致')
      }
      verified.add(key)
    }
    for (const [hash, dest] of files) {
      check()
      if ((await readLocal(dest)).hash !== hash) throw Error('目标文件发生变化')
    }
    check()
  }
  if (action === 'share') {
    const after = parseMarkdownImageReferences(result, file)
    if (after.length !== refs.length || after.some(r => r.resolved.kind !== 'data')) throw Error('分享副本仍有外部图片')
  }
  return { markdown: result, count: selected.length, changed: patches.length, files: [...files.values()],
    delta: used - Buffer.byteLength(markdown), unique: outputs.size }
}
