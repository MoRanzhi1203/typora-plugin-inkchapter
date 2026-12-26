import { expect, it } from 'vitest'
import * as path from 'path'
import * as os from 'os'
import * as fs from 'fs/promises'
import { IMAGE_LIBRARY_MARKER } from './image-library-inspection'
import { LocalLibrary } from './local-library'

it('only indexes a selected unchanged image, preserving files and rejecting stale records', async () => {
  const temp = await fs.realpath(os.tmpdir())
  const root = await fs.mkdtemp(path.join(temp, 'ic-library-'))
  const images = path.join(root, 'images'), index = path.join(root, 'data', 'image-assets.json')
  const file = path.join(images, '样图.png')
  const lib = new LocalLibrary(root, index), abort = new AbortController()
  try {
    await fs.mkdir(images)
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))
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
