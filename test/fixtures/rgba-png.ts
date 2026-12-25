import { deflateSync } from 'zlib'

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
function crc32(bytes: Buffer) {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}
function chunk(type: string, data: Buffer) {
  const name = Buffer.from(type), result = Buffer.alloc(12 + data.length)
  result.writeUInt32BE(data.length); name.copy(result as never, 4); data.copy(result as never, 8)
  result.writeUInt32BE(crc32(Buffer.concat([name, data] as never)), 8 + data.length)
  return result
}
export function rgbaPng(width: number, rows: number[][], filter = 0) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width); header.writeUInt32BE(rows.length, 4); header[8] = 8; header[9] = 6
  const pixels = Buffer.concat(rows.map(row => Buffer.from([filter, ...row])) as never)
  return Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(pixels as never)),
    chunk('IEND', Buffer.alloc(0))] as never)
}
