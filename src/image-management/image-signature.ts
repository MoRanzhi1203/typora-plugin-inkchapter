import { decodedDimensions, imageFormat } from './image-validation'

/** 文件头格式校验：MIME 可能撒谎，字节必须真的像图片。 */
export function sniffImageFormat(bytes: Uint8Array): string | null {
  if (bytes.length < 4) return null
  const b = bytes
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'gif'
  if (b[0] === 0x42 && b[1] === 0x4d) return 'bmp'
  if (b.length >= 12
    && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
    && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp'
  if (b.length >= 12
    && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11]).toLowerCase()
    if (brand === 'avif' || brand === 'avis') return 'avif'
  }
  // SVG 是文本；只按开头声明判断，避免把普通 HTML 当图片。
  const head = new TextDecoder('utf-8', { fatal: false }).decode(b.slice(0, 512)).trimStart()
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'svg'
  return null
}

/** Verify structure before decoding. BMP/AVIF copies require the host decoder. */
export async function verifyTransferImage(bytes: Uint8Array, signal?: AbortSignal) {
  const ext = sniffImageFormat(bytes)
  if (!ext) throw Error('INVALID_IMAGE')
  const hostOnly = ext === 'bmp' || ext === 'avif'
  const format = hostOnly ? ext : imageFormat(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
  if (typeof Image === 'undefined') {
    if (hostOnly) throw Error('INVALID_IMAGE')
  } else {
    const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/' + format }))
    try { await decodedDimensions(url, signal) } finally { URL.revokeObjectURL(url) }
  }
  return ext
}
