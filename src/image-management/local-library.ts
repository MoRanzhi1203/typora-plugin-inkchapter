import { migrationPathExists } from './migration-path-exists'
import { sniffImageFormat } from './image-signature'
import * as path from 'path'
import * as fs from 'fs/promises'
import { guessMimeType, ImageAssetIndex, sha256File } from './image-asset-index'
import { IMAGE_LIBRARY_MARKER, IMAGE_LIBRARY_MARKER_SCHEMA_VERSION } from './image-library-inspection'

export interface LibraryFile { name: string; indexed: boolean; bytes: number; stamp: number }

export function libraryReadMessage(error: unknown): string | undefined {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
    ?? (error instanceof Error ? error.message : '')
  switch (code) {
    case 'LIBRARY_DISABLED': return '本地图库未启用。请在图片与资源设置中启用。'
    case 'LIBRARY_NOT_INITIALIZED': return '本地图库未初始化。请在图片与资源设置中初始化。'
    case 'LIBRARY_CONFIG_READ_FAILED': return '图库配置读取失败。请检查图片配置后刷新。'
    case 'LIBRARY_PATH_MISSING': return '图库路径不存在。请检查磁盘或重新选择目录。'
    case 'EACCES':
    case 'EPERM': return '图库目录访问权限不足。请检查权限后刷新。'
    case 'INDEX_CORRUPT':
    case 'INDEX_READ_FAILED': return '图库索引异常。请检查或恢复索引后刷新。'
    case 'LIBRARY_INVALID_MARKER': return '图库标记无效。请核对图库目录与版本。'
    case 'INVALID_IMAGE_DATA_DIRECTORY':
    case 'IMAGE_DATA_DIRECTORY_CHANGED': return '图库配置路径无效或已变化。请检查配置目录后重新打开。'
    default: return undefined
  }
}

async function checked(target: string, kind: 'file' | 'directory') {
  const stat = await fs.lstat(target)
  if ((kind === 'file' ? !stat.isFile() : !stat.isDirectory()) || path.relative(target, await fs.realpath(target)) !== '') {
    throw Error('图库路径已变化，已停止操作。')
  }
  return stat
}

/** Refuse arbitrary directories, junctions and unmarked roots. Nothing is created on read. */
export async function checkedLibrary(root: string) {
  if (!path.isAbsolute(root) || root === path.parse(root).root || /^[/\\]{2}/.test(root)) throw Error('请选择本地图库目录。')
  if (root.split(/[/\\]/).includes('..')) throw Error('请选择本地图库目录。')
  if (!await migrationPathExists(root, true)) throw Error('LIBRARY_PATH_MISSING')
  await checked(root, 'directory')
  const marker = path.join(root, IMAGE_LIBRARY_MARKER)
  if (!await migrationPathExists(marker)) throw Error('LIBRARY_NOT_INITIALIZED')
  if ((await checked(marker, 'file')).size > 4096) throw Error('LIBRARY_INVALID_MARKER')
  const text = await fs.readFile(marker, 'utf8')
  let data
  try { data = JSON.parse(text) } catch { throw Error('LIBRARY_INVALID_MARKER') }
  if (data?.createdBy !== 'inkchapter' || data.schemaVersion !== IMAGE_LIBRARY_MARKER_SCHEMA_VERSION) throw Error('LIBRARY_INVALID_MARKER')
  return root
}

export async function libraryImageDirectory(root:string) {
  return path.join(await checkedLibrary(root),'images')
}

export class LocalLibrary {
  private readonly index: ImageAssetIndex
  constructor(private readonly root: string, indexFile: string) { this.index = new ImageAssetIndex(indexFile) }

  private async directory(parts: readonly string[]) {
    if (parts.some(name => !name || name.startsWith('.') || /[:/\\]/.test(name) || name.trim() !== name)) throw Error('图库子目录无效。')
    const dir = path.join(await libraryImageDirectory(this.root), ...parts)
    if (!await migrationPathExists(dir, true)) {
      if (!parts.length) return
      throw Error('图库目录已变化，请刷新。')
    }
    await checked(dir, 'directory')
    return dir
  }

  async list(signal: AbortSignal): Promise<LibraryFile[]> {
    return (await this.browse([], signal, true)).files
  }

  async browse(parts: readonly string[], signal: AbortSignal, withIndex = false) {
    const dir = await this.directory(parts)
    const files: LibraryFile[] = [], folders: string[] = []
    if (signal.aborted) return { files, folders }
    const indexed = new Set<string>()
    if (withIndex) {
      await this.index.load()
      for (const asset of this.index.list()) for (const loc of asset.locations) {
        if (loc.type === 'library') indexed.add(path.normalize(loc.locator))
      }
    }
    if (!dir || signal.aborted) return { files, folders }
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (signal.aborted) return { files: [], folders: [] }
      if (entry.isDirectory() && !entry.name.startsWith('.')) { folders.push(entry.name); continue }
      if (!entry.isFile() || !guessMimeType(entry.name)) continue
      const file = path.join(dir, entry.name)
      const stat = await checked(file, 'file')
      files.push({ name: entry.name, indexed: indexed.has(file), bytes: stat.size, stamp: stat.mtimeMs })
    }
    const order = new Intl.Collator('zh-CN', { numeric: true })
    return { files: files.sort((a,b) => order.compare(a.name,b.name)), folders: folders.sort(order.compare) }
  }

  async resolve(item: LibraryFile, parts: readonly string[] = []) {
    if (path.basename(item.name) !== item.name || /[:/\\]/.test(item.name) || !guessMimeType(item.name)) throw Error('图片名称无效。')
    const dir = await this.directory(parts)
    if (!dir) throw Error('图库目录已变化，请刷新。')
    const file = path.join(dir, item.name)
    const stat = await checked(file, 'file')
    if (item.stamp !== stat.mtimeMs || item.bytes !== stat.size) throw Error('图片已变化，请刷新。')
    const handle = await fs.open(file, 'r')
    try {
      const head = new Uint8Array(512)
      const { bytesRead } = await handle.read(head, 0, head.length, 0)
      const format = sniffImageFormat(head.subarray(0, bytesRead))
      if (!format || guessMimeType('image.' + format) !== guessMimeType(item.name)) throw Error('图片格式与文件名不一致。')
    } finally { await handle.close() }
    return file
  }

  /** Explicit indexing only. Never rename, remove, or rewrite an image or a Markdown reference. */
  async check(item: LibraryFile, add: boolean, current: () => boolean, beforePublish?:()=>void) {
    const result = await this.verifyItem(item,add,current,beforePublish)
    return result === 'indexed' ? '已收录' : result === 'known' ? '校验通过' : '尚未收录'
  }

  async verifyItem(item:LibraryFile,add:boolean,current:()=>boolean,beforePublish?:()=>void) {
    const file = await this.resolve(item)
    const digest = await sha256File(file)
    await this.index.load()
    const known = this.index.findByLocalPath(file)
    if (known && known.sha256 !== digest.sha256) throw Error('文件内容与历史索引不一致，保留原记录。')
    if (await this.resolve(item) !== file || !current()) throw Error('图库已切换。')
    if (!add) return known ? 'known' : 'unknown'
    await this.index.upsertLocalFile({ filePath: file, expectedSha256: digest.sha256, locationType: 'library', relativePath: item.name,
      beforePublish:() => {
        if (!current()) throw Error('图库已切换。')
        const latest = this.index.findByLocalPath(file)
        if (latest && latest.sha256 !== digest.sha256) throw Error('索引已变化。')
        beforePublish?.()
      } })
    await this.index.load()
    const saved = this.index.findBySha256(digest.sha256)
    if (!saved?.locations.some(loc => loc.type === 'library' && loc.locator === file) || await this.resolve(item) !== file)
      throw Error('索引回读失败。')
    return 'indexed'
  }
}
