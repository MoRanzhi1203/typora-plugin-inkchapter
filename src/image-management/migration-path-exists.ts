import * as fs from 'fs/promises'
import * as path from 'path'

/** Check each existing component before descending. A missing file is distinct
 * from an unreadable or redirected one, including a junction above the root. */
export async function migrationPathExists(file: string, directory = false): Promise<boolean> {
  const root = path.parse(file).root
  if (!root || !path.isAbsolute(file) || path.resolve(file) === root) throw Error('INVALID_MIGRATION_PATH')
  let current = root
  const parts = path.relative(root,file).split(path.sep)
  for (const [i,part] of parts.entries()) {
    current = path.join(current,part)
    const stat = await fs.lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!stat) return false
    if (stat.isSymbolicLink() || (directory || i < parts.length-1 ? !stat.isDirectory() : !stat.isFile())) {
      throw Error('MIGRATION_PATH_REDIRECTED_OR_INVALID')
    }
  }
  return true
}
