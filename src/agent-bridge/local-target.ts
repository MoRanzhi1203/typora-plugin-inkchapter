import * as fs from 'fs'
import * as path from 'path'
import { createHash } from 'crypto'
import { Refusal } from './refusal.ts'

export const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
export function checkedLocal(file: string, directory = false, root?: string) {
  const refuse = (): never => { throw new Refusal('TARGET_UNSAFE') }
  if (!path.isAbsolute(file) || /^[/\\]{2}/.test(file) || file !== path.normalize(file) || /[:\0]/.test(file.slice(path.parse(file).root.length))) refuse()
  if (root) {
    const rel = path.relative(root, file)
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) refuse()
  }
  for (let p = file; p !== path.parse(p).root; p = path.dirname(p)) {
    if (/[. ]$/.test(p) || fs.lstatSync(p).isSymbolicLink()) refuse()
  }
  if (path.relative(file, fs.realpathSync.native(file))) refuse()
  const stat = fs.lstatSync(file, { bigint: true })
  if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n) refuse()
  return stat
}
export function identity(file: string, directory = false, root?: string) {
  const stat = checkedLocal(file, directory, root)
  return [stat.dev, stat.ino, ...(directory ? [] : [stat.ctimeNs, stat.mtimeNs, stat.size])].join(':')
}
export function readVerified(file: string, max: number, root?: string) {
  const before = identity(file, false, root)
  const handle = fs.openSync(file, 'r')
  try {
    const stat = fs.fstatSync(handle, { bigint: true })
    if (stat.size > max || !stat.size || !stat.isFile() || [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join(':') !== before)
      throw new Refusal('TARGET_UNSAFE')
    const bytes = fs.readFileSync(handle)
    if (before !== identity(file, false, root) || BigInt(bytes.length) !== stat.size) throw new Refusal('RESOURCE_CHANGED')
    return bytes
  } finally { fs.closeSync(handle) }
}
