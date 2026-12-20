import { Buffer } from 'buffer'
import { createHash } from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import type { ContentVersion, FileVersion } from '../core/document-version'
import { fileKey } from './document-file-watch.ts'

export const asBytes = (data: Buffer) => new Uint8Array(data.buffer,data.byteOffset,data.byteLength)
export const digest = (data: string | Buffer) => createHash('sha256').update(typeof data === 'string' ? data : asBytes(data)).digest('hex')
export const documentId = (file: string) => digest(fileKey(file))
export interface DiskSample { version: FileVersion; bytes: Buffer }

function eol(text: string): ContentVersion['eol'] {
  const windows = text.includes('\r\n'), unix = /(^|[^\r])\n/.test(text), mac = /\r(?!\n)/.test(text)
  return +windows + +unix + +mac > 1 ? 'mixed' : windows ? 'CRLF' : unix ? 'LF' : mac ? 'CR' : 'none'
}

export function describe(data: Buffer | string): ContentVersion {
  const text = typeof data === 'string' ? data : data.toString('utf8')
  const sha = digest(data), bom = text.startsWith('\uFEFF')
  const valid = typeof data === 'string' ? !/[\uD800-\uDFFF]/u.test(text) : !text.includes('\uFFFD') || digest(text) === sha
  const format = eol(text)
  // Only a leading disk BOM and uniform CRLF are transport equivalents. Never trim EOF.
  const decoded = typeof data !== 'string' && bom ? text.slice(1) : text
  return { sha, size: typeof data === 'string' ? Buffer.byteLength(data) : data.length,
    encoding: !valid ? 'unknown' : bom && typeof data !== 'string' ? 'utf8-bom' : 'utf8', eol: format,
    text: !valid ? null : format === 'CRLF' ? digest(decoded.replace(/\r\n/g, '\n')) : decoded === text ? sha : digest(decoded) }
}

export function decodeSnapshot(data: Buffer): string {
  const info = describe(data)
  if (!info.text || info.eol === 'CR' || info.eol === 'mixed') throw Error('UNSUPPORTED_TEXT')
  return data.toString('utf8', info.encoding === 'utf8-bom' ? 3 : 0)
}

const stamp = (s: fs.BigIntStats) => [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')
export function sampleDisk(file: string): DiskSample {
  if (!path.isAbsolute(file) || fileKey(fs.realpathSync.native(file)) !== fileKey(file)) throw Error('UNBOUND_FILE')
  const fd = fs.openSync(file, 'r')
  try {
    const before = fs.fstatSync(fd, { bigint: true })
    if (!before.isFile() || !before.ino) throw Error('UNBOUND_FILE')
    const bytes = fs.readFileSync(fd)
    const version = { ...describe(bytes), document: documentId(file), physical: [before.dev, before.ino, before.birthtimeNs].join(':'),
      modified: before.mtimeNs.toString() }
    const end = fs.lstatSync(file, { bigint: true })
    if (before.size !== BigInt(bytes.length) || stamp(before) !== stamp(fs.fstatSync(fd, { bigint: true })) ||
        stamp(before) !== stamp(end) || end.isSymbolicLink()) throw Error('UNSTABLE_READ')
    return { bytes, version }
  } finally { fs.closeSync(fd) }
}
