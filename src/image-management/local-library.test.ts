import { expect, it } from 'vitest'
import * as path from 'path'
import * as os from 'os'
import * as fs from 'fs/promises'
import { IMAGE_LIBRARY_MARKER } from './image-library-inspection'
import { LocalLibrary, libraryReadMessage } from './local-library'
import { bindImageHostDataDirectory, resolveImageDataPaths } from './image-data-paths'
import { ImageScopeStore } from './image-scope-store'
import { galleryDirectory } from './gallery-transfer'
import { resolveImageSettings } from './image-settings'

it('binds a host directory junction but rejects redirected policy, gallery and index paths', async () => {
  const temp = await fs.realpath(os.tmpdir())
  const root = await fs.mkdtemp(path.join(temp, 'ic-library-'))
  const host = path.join(root, 'host'), alias = path.join(root, 'alias')
  const outside = path.join(root, 'outside'), gallery = path.join(root, 'gallery')
  const images = path.join(gallery, 'images')
  const redirect = path.join(images, 'redirect'), loop = path.join(root, 'loop')
  const signal = new AbortController().signal
  try {
    for (const dir of [host, outside, images]) await fs.mkdir(dir, { recursive: true })
    await fs.symlink(host, alias, 'junction')
    const bind = bindImageHostDataDirectory(() => path.join(alias, 'data'))
    const paths = resolveImageDataPaths(bind())
    expect(paths.dataRoot).toBe(path.join(host, 'data', 'image'))
    const store = new ImageScopeStore({ dataRoot: paths.dataRoot })
    expect(await store.refreshForTransfer()).toBe(true)
    await fs.mkdir(paths.dataRoot, { recursive: true })
    await fs.writeFile(store.getFilePath(), '{broken')
    expect(await store.refreshForTransfer()).toBe(false)
    await fs.writeFile(path.join(outside, 'image-scopes.json'), JSON.stringify({ schemaVersion: 1, entries: [] }))
    await fs.unlink(store.getFilePath())
    await fs.symlink(path.join(outside, 'image-scopes.json'), store.getFilePath(), 'file').catch(async () => {
      // Directory junctions are available on Windows without Developer Mode.
      await fs.rmdir(paths.dataRoot)
      await fs.symlink(outside, paths.dataRoot, 'junction')
    })
    expect(await store.refreshForTransfer()).toBe(false)
    const settings = resolveImageSettings({ enabled: true, initialized: true, globalLibrary: { mode:'archive', root:gallery } })
    const index = path.join(root, 'assets.json')
    const ctx = { settings, index, current: () => true }
    await expect(galleryDirectory({ ...ctx, settings: { ...settings, enabled: false } }, undefined, [], signal))
      .rejects.toThrow('LIBRARY_DISABLED')
    await expect(galleryDirectory({ ...ctx, settings: { ...settings, globalLibrary: { mode:'archive', root:path.join(root, 'missing') } } }, undefined, [], signal))
      .rejects.toThrow('LIBRARY_PATH_MISSING')
    await expect(galleryDirectory(ctx, undefined, [], signal)).rejects.toThrow('LIBRARY_NOT_INITIALIZED')
    await fs.writeFile(path.join(gallery, IMAGE_LIBRARY_MARKER), '{"schemaVersion":1,"createdBy":"inkchapter"}')
    expect(await galleryDirectory(ctx, undefined, [], signal)).toEqual({ files: [], folders: [] })
    await fs.symlink(outside, redirect, 'junction')
    await expect(galleryDirectory(ctx, undefined, ['redirect'], signal)).rejects.toThrow()
    await expect(galleryDirectory(ctx, undefined, ['..'], signal)).rejects.toThrow('无效')
    await fs.writeFile(index, '{broken')
    await expect(galleryDirectory(ctx, undefined, [], signal)).rejects.toMatchObject({ code:'INDEX_CORRUPT' })
    expect(libraryReadMessage({ code:'EACCES' })).toContain('权限不足')
    expect(libraryReadMessage({ code:'INDEX_CORRUPT' })).toContain('索引异常')
    await fs.symlink(loop, loop, 'junction').catch(() => {})
    expect(() => bindImageHostDataDirectory(() => loop)()).toThrow()
    await fs.unlink(alias)
    await fs.symlink(outside, alias, 'junction')
    expect(bind).toThrow('IMAGE_DATA_DIRECTORY_CHANGED')
  } finally {
    for (const link of [alias, redirect, loop, storePath(root, 'data', 'image'), storePath(root, 'data', 'image', 'image-scopes.json')]) {
      if ((await fs.lstat(link).catch(() => null))?.isSymbolicLink()) await fs.unlink(link)
    }
    if (path.dirname(root) !== temp || await fs.realpath(root) !== root || !path.basename(root).startsWith('ic-library-')) throw Error('unexpected test path')
    await fs.rm(root, { recursive: true })
  }
})

function storePath(root: string, ...parts: string[]) { return path.join(root, 'host', ...parts) }

const samplePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')

it('persists the gallery index through a host junction and refuses an index redirected outside it', async () => {
  const temp = await fs.realpath(os.tmpdir())
  const root = await fs.mkdtemp(path.join(temp, 'ic-library-'))
  const host = path.join(root, 'host'), alias = path.join(root, 'alias')
  const gallery = path.join(root, 'gallery'), outside = path.join(root, 'outside')
  const images = path.join(gallery, 'images'), file = path.join(images, 'sample.png')
  const hostDirectory = () => path.join(alias, 'data')
  const open = () => {
    const paths = resolveImageDataPaths(bindImageHostDataDirectory(hostDirectory)())
    return { paths, library: new LocalLibrary(gallery, paths.assetIndexFile) }
  }
  const signal = new AbortController().signal
  const dataRoot = storePath(root, 'data', 'image')
  const index = path.join(dataRoot, 'image-assets.json')
  const externalIndex = path.join(outside, path.basename(index))
  const savedData = path.join(root, 'saved-data')
  try {
    for (const dir of [host, outside, images]) await fs.mkdir(dir, { recursive: true })
    await fs.symlink(host, alias, 'junction')
    await fs.writeFile(path.join(gallery, IMAGE_LIBRARY_MARKER), JSON.stringify({ schemaVersion: 1, createdBy: 'inkchapter' }))
    await fs.writeFile(file, Uint8Array.from(samplePng))
    const first = open()
    expect(first.paths.assetIndexFile).toBe(index)
    const [row] = await first.library.list(signal)
    expect(row).toMatchObject({ name: 'sample.png', indexed: false })
    expect(await first.library.check(row, true, () => true)).toBe('已收录')
    const saved = await fs.readFile(index)
    expect(await open().library.list(signal)).toEqual([{ ...row, indexed: true }])

    await fs.writeFile(externalIndex, Uint8Array.from(saved))
    await fs.rename(dataRoot, savedData)
    await fs.symlink(outside, dataRoot, 'junction')
    const redirected = open()
    await expect(redirected.library.list(signal)).rejects.toMatchObject({ code: 'INDEX_READ_FAILED' })
    await expect(redirected.library.check(row, true, () => true)).rejects.toMatchObject({ code: 'INDEX_READ_FAILED' })
    expect(await fs.readFile(externalIndex)).toEqual(saved)
    expect(await fs.readFile(file)).toEqual(samplePng)
    await fs.unlink(dataRoot)
    await fs.rename(savedData, dataRoot)
    expect(await open().library.list(signal)).toEqual([{ ...row, indexed: true }])
  } finally {
    for (const link of [alias, dataRoot]) {
      if ((await fs.lstat(link).catch(() => null))?.isSymbolicLink()) await fs.unlink(link)
    }
    if (path.dirname(root) !== temp || await fs.realpath(root) !== root || !path.basename(root).startsWith('ic-library-')) throw Error('unexpected test path')
    await fs.rm(root, { recursive: true })
  }
})

it('only indexes a selected unchanged image, preserving files and rejecting stale records', async () => {
  const temp = await fs.realpath(os.tmpdir())
  const root = await fs.mkdtemp(path.join(temp, 'ic-library-'))
  const images = path.join(root, 'images'), index = path.join(root, 'data', 'image-assets.json')
  const file = path.join(images, '样图.png')
  const lib = new LocalLibrary(root, index), abort = new AbortController()
  try {
    await fs.mkdir(images)
    const png = Uint8Array.from(samplePng)
    await fs.writeFile(file, png)
    await fs.writeFile(path.join(images, 'reference.md'), '![sample](样图.png)')
    await expect(lib.list(abort.signal)).rejects.toThrow()
    await fs.writeFile(path.join(root, IMAGE_LIBRARY_MARKER), JSON.stringify({ schemaVersion: 1, createdBy: 'inkchapter' }))
    const nested = path.join(images, '图 集')
    await fs.mkdir(nested)
    await fs.writeFile(path.join(nested, '小图.png'), png)
    const main = await lib.browse([], abort.signal)
    expect(main.folders).toEqual(['图 集'])
    expect(main.files.map(f => f.name)).toEqual(['样图.png'])
    const page = await lib.browse(['图 集'], abort.signal)
    expect(page.files.map(f => f.name)).toEqual(['小图.png'])
    expect(await lib.resolve(page.files[0], ['图 集'])).toBe(path.join(nested, '小图.png'))
    for (const name of ['..', 'a/b', 'C:', '.hidden']) await expect(lib.browse([name], abort.signal)).rejects.toThrow()
    await expect(fs.stat(index)).rejects.toMatchObject({ code: 'ENOENT' })
    const rows = await lib.list(abort.signal)
    expect(rows.map(r => r.name)).toEqual(['样图.png'])
    await expect(lib.resolve({ ...rows[0], name: '../file.png' })).rejects.toThrow('无效')
    await expect(lib.check(rows[0], true, () => false)).rejects.toThrow('切换')
    await expect(fs.stat(index)).rejects.toMatchObject({ code: 'ENOENT' })
    await lib.check(rows[0], true, () => true)
    expect(await lib.check(rows[0], false, () => true)).toBe('校验通过')
    const saved = await fs.readFile(index)
    await fs.writeFile(file, Uint8Array.from([...png, 0]))
    await expect(lib.check(rows[0], true, () => true)).rejects.toThrow('已变化')
    await expect(lib.check((await lib.list(abort.signal))[0], true, () => true)).rejects.toThrow('不一致')
    expect(await fs.readFile(index)).toEqual(saved)
    expect(Uint8Array.from(await fs.readFile(file))).toEqual(Uint8Array.from([...png, 0]))
    await fs.writeFile(file, '<html>不是图片</html>')
    await expect(lib.check((await lib.list(abort.signal))[0], true, () => true)).rejects.toThrow('格式')
    expect(await fs.readFile(index)).toEqual(saved)
    abort.abort()
    expect(await lib.list(abort.signal)).toEqual([])
  } finally {
    if (path.dirname(root) !== temp || await fs.realpath(root) !== root || !path.basename(root).startsWith('ic-library-')) throw Error('unexpected test path')
    await fs.rm(root, { recursive: true })
  }
})
