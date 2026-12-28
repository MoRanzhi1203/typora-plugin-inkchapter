import { createHash } from 'crypto'

export const single = 8 * 1024 * 1024

export function imageObjectName(image: ReturnType<typeof inspect>, alternate = false) {
  const extension = image.format === 'jpeg' ? 'jpg' : image.format === 'svg+xml' ? 'svg' : image.format
  return image.hash + (alternate ? '-copy.' : '.') + extension
}

/** Compare exactly the supplied slices, without copying the underlying files. */
export function sameBytes(a: Buffer, b: Buffer) {
  return a.equals(new Uint8Array(b.buffer, b.byteOffset, b.byteLength))
}

export const inlineParagraphLimit = 100_000
export const inlineParagraphError = '内嵌图片所在段落超过 100,000 字符，Typora 无法显示，请缩小图片或使用可移植图片副本'
/** Lower bound only: the final Markdown check includes alt text, titles and adjacent tokens. */
export function exceedsInlineLimit(bytes: number) {
  return 4 * Math.ceil(bytes / 3) + 'data:image/png;base64,'.length > inlineParagraphLimit
}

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

export function inspect(bytes: Buffer) {
  if (!bytes.length || bytes.length > single) throw Error('图片为空或超过 8 MiB')
  return inspectImageBytes(bytes)
}

/** Callers bound the input before reading. Export and inline budgets differ. */
export function inspectImageBytes(bytes: Buffer) {
  const format = imageFormat(bytes)
  return { bytes, format, hash: createHash('sha256').update(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)).digest('hex') }
}

function checkPixels(width: number, height: number) {
  if (!width || !height || width * height > 40000000) throw Error('图片像素尺寸异常')
}

export function imageFormat(bytes: Buffer) {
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
  if (detected === 'png') checkPixels(bytes.readUInt32BE(16), bytes.readUInt32BE(20))
  if (detected === 'gif') checkPixels(bytes.readUInt16LE(6), bytes.readUInt16LE(8))
  return detected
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

export async function validateImageData(uri: string) {
  await decodedDimensions(uri)
}

export async function decodedDimensions(uri: string, signal?: AbortSignal) {
  if (signal?.aborted) throw Error('图片校验已取消')
  const img = new Image()
  img.src = uri
  const cancel = () => img.removeAttribute('src')
  signal?.addEventListener('abort',cancel,{ once:true })
  try { await img.decode() } catch { throw Error('图片解码失败') }
  finally { signal?.removeEventListener('abort',cancel) }
  if (signal?.aborted) throw Error('图片校验已取消')
  checkPixels(img.naturalWidth, img.naturalHeight)
  return { width: img.naturalWidth, height: img.naturalHeight }
}
