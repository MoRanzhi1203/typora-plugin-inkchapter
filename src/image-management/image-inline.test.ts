import { expect, it } from 'vitest'
import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs'
import { convertImageReferences, decodeInlineImage } from './image-inline'
import { parseMarkdownImageReferences } from './image-asset-model'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const uri = 'data:image/png;base64,' + png

it('keeps the original file and literal examples intact across embedding and extraction', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-inline-'))
  const file = path.join(dir, 'test.md')
  const src = path.join(dir, '配 图.png')
  const data = Buffer.from(png, 'base64')
  fs.writeFileSync(src, new Uint8Array(data))
  const common = { file, current: () => true }
  const literal = '````md\r\n```\r\n![example](missing.png)\r\n````'
  const markdown = `![first](配%20图.png)\r\n\r\n图 1-1 配图\r\n\r\n<img alt="配 图.png" src="配 图.png" width="80">\r\n\r\n${literal}`
  try {
    const share = await convertImageReferences({ ...common, markdown, action: 'share' })
    expect(share.unique).toBe(1)
    const reserved = path.join(dir, 'unconfirmed')
    await expect(convertImageReferences({ ...common, markdown: share.markdown, action: 'extract', directory: reserved,
      approveExtraction: (count, unique, bytes) => {
        expect([count, unique, bytes]).toEqual([2, 1, data.length])
        return false
      } })).rejects.toThrow(/取消/)
    expect(fs.existsSync(reserved)).toBe(false)
    expect(share.markdown).toBe(`![first](${uri})\r\n\r\n图 1-1 配图\r\n\r\n<img alt="配 图.png" src="${uri}" width="80">\r\n\r\n${literal}`)
    const local = await convertImageReferences({ ...common, markdown: share.markdown, action: 'extract', directory: dir })
    expect(local.files).toHaveLength(1)
    expect(fs.readFileSync(local.files[0])).toEqual(data)
    expect(fs.readFileSync(src)).toEqual(data)
    expect(parseMarkdownImageReferences(local.markdown, file).map(r => r.resolved.fsPath)).toEqual([local.files[0],local.files[0]])
    fs.writeFileSync(local.files[0], 'occupied')
    await expect(convertImageReferences({ ...common, markdown: share.markdown, action: 'extract', directory: dir })).rejects.toThrow()
    expect(fs.readFileSync(local.files[0], 'utf8')).toBe('occupied')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

it('detaches a single image from a shared definition without changing a normal link', async () => {
  const file = path.resolve('sample.md')
  const markdown = `![first][x]\n![second][x]\n[original][x]\n\n[x]: ${uri}`
  const target = parseMarkdownImageReferences(markdown, file)[1].referenceId
  const result = await convertImageReferences({ file, markdown, target, action: 'embed', current: () => true })
  expect(result.markdown).toBe(markdown.replace('![second][x]', `![second](${uri})`))
})

it('refuses corrupt data, active formats, incomplete shares and invalidated documents', async () => {
  for (const invalid of [uri.slice(0,-1), uri.replace('png','gif'), uri.replace('png','svg+xml'), uri+'=']) {
    expect(() => decodeInlineImage(invalid)).toThrow()
  }
  const input = { file: path.resolve('doc.md'), markdown: `![ok](${uri})`, action: 'share' as const }
  await expect(convertImageReferences({ ...input, markdown: input.markdown+'\n![x](https://example.invalid/a.png)', current: () => true })).rejects.toThrow(/远程/)
  let valid = true
  await expect(convertImageReferences({ ...input, current: () => valid, validate: async () => { valid = false } })).rejects.toThrow(/变化/)
})
