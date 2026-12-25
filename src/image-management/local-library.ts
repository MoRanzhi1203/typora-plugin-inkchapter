import { migrationPathExists } from './migration-path-exists'
import { sniffImageFormat } from './image-signature'
import * as path from 'path'
import * as fs from 'fs/promises'
import { guessMimeType, ImageAssetIndex, sha256File } from './image-asset-index'
import { IMAGE_LIBRARY_MARKER, IMAGE_LIBRARY_MARKER_SCHEMA_VERSION } from './image-library-inspection'

export interface LibraryFile { name: string; indexed: boolean; bytes: number; stamp: number }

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
  await checked(root, 'directory')
  const marker = path.join(root, IMAGE_LIBRARY_MARKER)
  if ((await checked(marker, 'file')).size > 4096) throw Error('图库标识无效。')
  const data = JSON.parse(await fs.readFile(marker, 'utf8'))
  if (data?.createdBy !== 'inkchapter' || data.schemaVersion !== IMAGE_LIBRARY_MARKER_SCHEMA_VERSION) throw Error('图库版本不匹配。')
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
    if (!dir || signal.aborted) return { files, folders }
    const indexed = new Set<string>()
    if (withIndex) {
      await this.index.load()
      for (const asset of this.index.list()) for (const loc of asset.locations) {
        if (loc.type === 'library') indexed.add(path.normalize(loc.locator))
      }
    }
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
