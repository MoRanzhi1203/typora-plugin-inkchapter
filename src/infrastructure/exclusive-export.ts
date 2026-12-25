import * as fs from 'fs'
import * as path from 'path'

/** Never open an existing destination, even if another export wins the race. */
export function writeNumberedCopy(directory: string, filename: string, data: string | Buffer): string {
  const match = /^(.+)(\.numbered\.(?:md|docx))$/i.exec(filename)
  if (!match || /[\\/:\0]/.test(filename)) throw Error('INVALID_EXPORT_BASENAME')
  for (let n = 0; n < 1000; n++) {
    const name = match[1] + (n ? ' (' + n + ')' : '') + match[2]
    const dest = path.join(directory, name)
    let fd: number
    try { fd = fs.openSync(dest, 'wx') } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw e
    }
    const owned = fs.fstatSync(fd, { bigint: true })
    try {
      fs.writeFileSync(fd, typeof data === 'string' ? data : new Uint8Array(data))
      fs.fsyncSync(fd)
      return name
    } catch (error) {
      const current = fs.lstatSync(dest, { bigint: true, throwIfNoEntry: false })
      if (current && current.dev === owned.dev && current.ino === owned.ino) fs.unlinkSync(dest)
      throw error
    } finally { fs.closeSync(fd) }
  }
  throw Error('EXPORT_NAME_CONFLICT')
}

/** Remove a failed export only while the pathname still identifies our new file. */
export const writePngExclusive = writeExclusiveExport
export async function writeExclusiveExport(file: string, bytes: Uint8Array, current: () => boolean): Promise<void> {
  const handle = await fs.promises.open(file, 'wx')
  let owned: fs.BigIntStats | undefined
  try {
    try {
      owned = fs.fstatSync(handle.fd, { bigint: true })
      if (!current()) throw Error('文档已变化，导出已取消')
      await handle.writeFile(bytes)
      await handle.sync()
    } finally { await handle.close() }
    if (!current()) throw Error('文档已变化，导出已取消')
  } catch (error) {
    const target = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })
    if (owned && target && target.ino === owned.ino && target.dev === owned.dev) fs.unlinkSync(file)
    throw error
  }
}
