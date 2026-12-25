import { describe, it, expect, afterEach } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { resolveImageDataPaths } from './image-data-paths'
import { ImageCacheService } from './image-cache-service'
import { readLocal } from './image-inline'
import { ImageOfflineService } from './image-offline-service'
import type { FetchLike } from './image-remote-fetch'

const roots: string[] = []

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inkchapter-offline-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})

function makePaths(root: string) {
  return resolveImageDataPaths(root, {
    env: { localAppData: path.join(root, 'local'), tempDir: path.join(root, 'temp') },
  })
}

function bytesOf(size: number, seed = 0): Uint8Array {
  const bytes = new Uint8Array(size)
  for (let index = 0; index < size; index++) bytes[index] = (seed + index) % 256
  return bytes
}

function fakeFetch(entries: Record<string, Uint8Array>): FetchLike {
  return async (input: string) => {
    const bytes = entries[input]
    if (!bytes) return new Response('not found', { status: 404 })
    return new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } })
  }
}

describe('ImageOfflineService', () => {
  it('keeps existing local files and downloads only remote images', async () => {
    const root = await makeRoot()
    const documentDir = path.join(root, 'docs')
    await fs.mkdir(documentDir, { recursive: true })
    const documentPath = path.join(documentDir, 'note.md')
    await fs.writeFile(path.join(documentDir, 'local.png'), 'LOCAL')
    const remoteUrl = 'https://example.test/r.png'
    const paths = makePaths(root)
    const service = new ImageOfflineService({
      paths,
      maxDownloadBytes: 1024,
      fetchImpl: fakeFetch({ [remoteUrl]: bytesOf(30, 7) }),
    })

    const markdown = `![l](local.png)\n\n![r](${remoteUrl})\n`
    const result = await service.prepareDocumentOffline({ markdown, documentPath })
    expect(result.ok).toBe(true)
    expect(result.total).toBe(2)
    expect(result.available).toBe(2)
    expect(result.downloaded).toBe(1)
    expect(result.failed).toBe(0)
    expect(result.manifestPath).toBeTruthy()

    const text = await fs.readFile(result.manifestPath as string, 'utf8')
    expect(text).not.toContain(documentDir)
    expect(text).toContain('local.png')

    const verified = await service.verifyDocumentOffline(documentPath)
    expect(verified.ok).toBe(true)
    expect(verified.verified).toBe(1)
  })

  it('previews only the exact pinned URL in the same document with unchanged bytes', async () => {
    const root = await makeRoot(), paths = makePaths(root)
    const documentPath = path.join(root, 'article.md'), url = 'https://example.test/image.png'
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))
    const service = new ImageOfflineService({ paths, maxDownloadBytes: 1024, fetchImpl: fakeFetch({ [url]: png }) })
    const result = await service.prepareDocumentOffline({ documentPath, markdown: '![](' + url + ')' })
    expect(result.ok).toBe(true)
    const image = await service.readPinned(documentPath, url, readLocal)
    expect(image?.bytes.equals(png)).toBe(true)
    expect(await service.readPinned(documentPath, url + '?x', readLocal)).toBeUndefined()
    expect(await service.readPinned(documentPath + '.md', url, readLocal)).toBeUndefined()
    const manifest = await service.readManifest(documentPath)
    png[45] ^= 1
    await fs.writeFile(path.join(paths.offlineRoot, manifest!.entries[0].objectRelativePath!), png)
    expect(await service.readPinned(documentPath, url, readLocal)).toBeUndefined()
  })

  it('reuses a cached object instead of downloading twice', async () => {
    const root = await makeRoot()
    const documentDir = path.join(root, 'docs')
    await fs.mkdir(documentDir, { recursive: true })
    const documentPath = path.join(documentDir, 'note.md')
    const remoteUrl = 'https://example.test/r.png'
    const bytes = bytesOf(25, 3)
    const paths = makePaths(root)
    const cache = new ImageCacheService({
      paths,
      mode: 'smart',
      maxSizeMB: 512,
      maxDownloadBytes: 1024,
      fetchImpl: fakeFetch({ [remoteUrl]: bytes }),
    })
    await cache.cacheRemoteImage({ url: remoteUrl })

    const service = new ImageOfflineService({
      paths,
      maxDownloadBytes: 1024,
      fetchImpl: fakeFetch({ [remoteUrl]: bytes }),
    })
    const result = await service.prepareDocumentOffline({
      markdown: `![r](${remoteUrl})`,
      documentPath,
      cache,
    })
    expect(result.ok).toBe(true)
    expect(result.reusedCache).toBe(1)
    expect(result.downloaded).toBe(0)

    const verified = await service.verifyDocumentOffline(documentPath)
    expect(verified.ok).toBe(true)
    expect(verified.total).toBe(1)

    // 删除离线对象后，核验必须如实报告缺失。
    const objectRelative = result.manifest?.entries[0].objectRelativePath as string
    await fs.unlink(path.join(paths.offlineRoot, objectRelative))
    const missing = await service.verifyDocumentOffline(documentPath)
    expect(missing.ok).toBe(false)
    expect(missing.missing).toEqual([objectRelative])
  })

  it('rejects an offline manifest whose object path escapes the offline object directory', async () => {
    const root = await makeRoot()
    const documentDir = path.join(root, 'docs')
    await fs.mkdir(documentDir, { recursive: true })
    const documentPath = path.join(documentDir, 'note.md')
    const remoteUrl = 'https://example.test/r.png'
    const service = new ImageOfflineService({
      paths: makePaths(root),
      maxDownloadBytes: 1024,
      fetchImpl: fakeFetch({ [remoteUrl]: bytesOf(18, 11) }),
    })
    const prepared = await service.prepareDocumentOffline({
      markdown: `![r](${remoteUrl})`,
      documentPath,
    })
    expect(prepared.ok).toBe(true)

    const manifest = JSON.parse(await fs.readFile(prepared.manifestPath as string, 'utf8')) as {
      entries: Array<{ objectRelativePath: string | null }>
    }
    manifest.entries[0].objectRelativePath = '../../docs/note.md'
    await fs.writeFile(prepared.manifestPath as string, JSON.stringify(manifest), 'utf8')

    await expect(service.readManifest(documentPath)).resolves.toBeNull()
    const verified = await service.verifyDocumentOffline(documentPath)
    expect(verified).toMatchObject({ ok: false, total: 0, verified: 0, manifest: null })
  })

  it('does not accept another document’s offline manifest under a different document key', async () => {
    const root = await makeRoot()
    const documentDir = path.join(root, 'docs')
    await fs.mkdir(documentDir, { recursive: true })
    const firstPath = path.join(documentDir, 'first.md')
    const secondPath = path.join(documentDir, 'second.md')
    const remoteUrl = 'https://example.test/r.png'
    const service = new ImageOfflineService({
      paths: makePaths(root),
      maxDownloadBytes: 1024,
      fetchImpl: fakeFetch({ [remoteUrl]: bytesOf(18, 12) }),
    })
    const prepared = await service.prepareDocumentOffline({
      markdown: `![r](${remoteUrl})`,
      documentPath: firstPath,
    })
    expect(prepared.ok).toBe(true)
    await fs.copyFile(prepared.manifestPath as string, service.manifestPathFor(secondPath))

    await expect(service.readManifest(secondPath)).resolves.toBeNull()
    const verified = await service.verifyDocumentOffline(secondPath)
    expect(verified).toMatchObject({ ok: false, total: 0, verified: 0, manifest: null })
  })

  it('reports missing local files and invalid remote URLs as failures', async () => {
    const root = await makeRoot()
    const documentDir = path.join(root, 'docs')
    await fs.mkdir(documentDir, { recursive: true })
    const documentPath = path.join(documentDir, 'note.md')
    const service = new ImageOfflineService({
      paths: makePaths(root),
      maxDownloadBytes: 1024,
      fetchImpl: fakeFetch({}),
    })

    const result = await service.prepareDocumentOffline({
      markdown: '![missing](missing.png)\n\n![bad](http://127.0.0.1/a.png)',
      documentPath,
    })
    expect(result.ok).toBe(false)
    expect(result.failed).toBe(2)
    expect(result.manifest?.entries.map(entry => entry.reason)).toEqual([
      'LOCAL_MISSING',
      'BLOCKED_HOST',
    ])
  })

  it('creates an offline working copy without touching the original', async () => {
    const root = await makeRoot()
    const documentDir = path.join(root, 'docs')
    await fs.mkdir(documentDir, { recursive: true })
    const documentPath = path.join(documentDir, 'note.md')
    await fs.writeFile(path.join(documentDir, 'local.png'), 'LOCAL')
    const remoteUrl = 'https://example.test/r.png'
    const codeUrl = 'https://example.test/code.png'
    const markdown = [
      '![l](local.png)',
      '',
      `![r](${remoteUrl})`,
      '',
      '```md',
      `![code](${codeUrl})`,
      '```',
    ].join('\n')
    const outDir = path.join(root, 'offline-copy')
    const service = new ImageOfflineService({
      paths: makePaths(root),
      maxDownloadBytes: 1024,
      fetchImpl: fakeFetch({ [remoteUrl]: bytesOf(12, 9) }),
    })

    const result = await service.createOfflineWorkingCopy({ markdown, documentPath, outDir })
    expect(result.ok).toBe(true)
    expect(result.replaced).toBe(2)
    expect(result.outputPath).toBeTruthy()

    const output = await fs.readFile(result.outputPath as string, 'utf8')
    expect(output).toMatch(/!\[l\]\(assets\/img-[0-9a-f]{10}-\d+\.png\)/)
    expect(output).toMatch(/!\[r\]\(assets\/img-[0-9a-f]{10}-\d+\.png\)/)
    expect(output).toContain(`![code](${codeUrl})`)
    const assets = await fs.readdir(path.join(outDir, 'assets'))
    expect(assets.length).toBe(2)
  })

  it('never treats a user download-* filename as disposable or replaces a prior output', async () => {
    const root = await makeRoot()
    const service = new ImageOfflineService({ paths: makePaths(root), maxDownloadBytes: 1024, fetchImpl: fakeFetch({}) })
    const file = path.join(root, 'assets', 'download-original.png')
    await fs.mkdir(path.dirname(file))
    await fs.writeFile(file, 'original')
    const markdown = '![a][id] ![b][id] [normal][id]\r\n\r\n[id]: assets/download-original.png "title"\r\n'
    const input = { markdown, documentPath: path.join(root, 'doc.md'), outDir: path.join(root, 'copy') }
    const first = await service.createOfflineWorkingCopy(input)
    expect(first).toMatchObject({ ok: true, copied: 1, replaced: 2 })
    const output = await fs.readFile(first.outputPath!, 'utf8')
    expect(output).toContain('[normal][id]\r\n\r\n[id]: assets/download-original.png "title"\r\n')
    expect(output.match(/assets\/img-\w+-0.png "title"/g)).toHaveLength(2)
    await fs.writeFile(first.outputPath!, 'editing')
    expect((await service.createOfflineWorkingCopy(input)).ok).toBe(false)
    expect(await fs.readFile(first.outputPath!, 'utf8')).toBe('editing')
    expect(await fs.readFile(file, 'utf8')).toBe('original')
  })

  it('uses an exact verified pin when disconnected, without persisting the query or embedded image', async () => {
    const root = await makeRoot()
    const paths = makePaths(root)
    const url = 'https://example.test/a.png?variant=private-value'
    const markdown = '![a](' + url + ')\n\n![b](data:image/png;base64,QUJD)'
    const documentPath = path.join(root, 'doc.md')
    const prepared = await new ImageOfflineService({ paths, maxDownloadBytes: 1024,
      fetchImpl: fakeFetch({ [url]: bytesOf(32) }) }).prepareDocumentOffline({ markdown, documentPath })
    expect(prepared.ok).toBe(true)
    const text = await fs.readFile(prepared.manifestPath!, 'utf8')
    expect(text).not.toMatch(/private-value|QUJD/)
    let requests = 0
    const offline = new ImageOfflineService({ paths, maxDownloadBytes: 1024,
      fetchImpl: async () => { requests++; throw Error('offline') } })
    const input = { markdown, documentPath, outDir: path.join(root, 'copy') }
    expect(await offline.createOfflineWorkingCopy(input)).toMatchObject({ ok: true, copied: 1 })
    expect(requests).toBe(0)
    const manifest = JSON.parse(text)
    const pin = path.join(paths.offlineRoot, manifest.entries[0].objectRelativePath)
    await fs.writeFile(pin, bytesOf(32, 8))
    expect((await offline.createOfflineWorkingCopy({ ...input, outDir: path.join(root, 'again') })).ok).toBe(false)
    expect(requests).toBe(0)
    await fs.writeFile(pin, bytesOf(32))
    manifest.entries[0].sizeBytes++
    await fs.writeFile(prepared.manifestPath!, JSON.stringify(manifest))
    expect((await offline.verifyDocumentOffline(documentPath)).ok).toBe(false)
    manifest.entries[0].sha256 = null
    await fs.writeFile(prepared.manifestPath!, JSON.stringify(manifest))
    expect(await offline.readManifest(documentPath)).toBeNull()
  })

  it('does not leave stale copies after cancellation or publish an incomplete document', async () => {
    const root = await makeRoot()
    const documentPath = path.join(root, 'doc.md')
    const outDir = path.join(root, 'copy')
    await fs.writeFile(path.join(root, 'a.png'), 'local')
    const task = new AbortController()
    const service = new ImageOfflineService({ paths: makePaths(root), maxDownloadBytes: 1024,
      fetchImpl: async () => { task.abort(); return new Response(bytesOf(21)) } })
    const input = { documentPath, outDir, markdown: '![a](a.png)\n\n![b](https://example.test/b.png)' }
    expect(await service.createOfflineWorkingCopy({ ...input, signal: task.signal })).toMatchObject({ ok: false, outputPath: null })
    expect(await fs.readdir(root)).toEqual(['a.png'])
    const broken = { ...input, markdown: '![a](a.png)\n\n![b](missing.png)' }
    expect((await service.createOfflineWorkingCopy(broken)).ok).toBe(false)
    expect(await fs.readdir(root)).toEqual(['a.png'])
    expect((await service.prepareDocumentOffline(broken)).ok).toBe(false)
    expect((await service.verifyDocumentOffline(documentPath)).ok).toBe(false)
  })

  it('keeps the last usable manifest on refresh failure and never overwrites a changed pin', async () => {
    const root = await makeRoot()
    const paths = makePaths(root)
    const url = 'https://example.test/r.png'
    const input = { markdown: '![one](' + url + ') ![two](' + url + ')', documentPath: path.join(root, 'doc.md') }
    let calls = 0
    const service = new ImageOfflineService({ paths, maxDownloadBytes: 1024, fetchImpl: async () => {
      calls++
      return new Response(bytesOf(12), { headers: { 'content-type': 'image/png' } })
    } })
    const first = await service.prepareDocumentOffline(input)
    expect(first).toMatchObject({ ok: true, downloaded: 1, available: 2 })
    expect(calls).toEqual(1)
    const original = await fs.readFile(first.manifestPath!, 'utf8')
    const offline = new ImageOfflineService({ paths, maxDownloadBytes: 1024,
      fetchImpl: async () => { calls++; throw Error('offline') } })
    expect(await offline.prepareDocumentOffline(input)).toMatchObject({ ok: false, failed: 2 })
    expect(calls).toBe(2)
    expect(await fs.readFile(first.manifestPath!, 'utf8')).toBe(original)
    const file = path.join(paths.offlineRoot, first.manifest!.entries[0].objectRelativePath!)
    await fs.writeFile(file, 'user')
    await expect(service.prepareDocumentOffline(input)).rejects.toThrow('PIN_CONFLICT')
    expect(await fs.readFile(file, 'utf8')).toBe('user')
    expect(await fs.readFile(first.manifestPath!, 'utf8')).toBe(original)
  })
})

it('does not publish a working copy or replace an earlier manifest after a policy change', async () => {
  const root = await makeRoot()
  const documentPath = path.join(root, 'a.md')
  const outDir = path.join(root, 'copy')
  const url = 'https://example.test/policy.png'
  const input = { markdown: '![a](' + url + ')', documentPath }
  let valid = true
  let requests = 0
  const service = new ImageOfflineService({ paths: makePaths(root), maxDownloadBytes: 2048,
    fetchImpl: async () => {
      valid = false
      requests++
      return new Response(bytesOf(32, requests), { headers: { 'content-type': 'image/png' } })
    } })
  const old = await service.prepareDocumentOffline({ markdown: '# Old', documentPath })
  const before = await fs.readFile(old.manifestPath!, 'utf8')
  const revalidatePolicy = async () => valid
  await expect(service.prepareDocumentOffline({ ...input, revalidatePolicy })).rejects.toThrow('CANCELLED')
  expect(await fs.readFile(old.manifestPath!, 'utf8')).toBe(before)
  valid = true
  expect((await service.createOfflineWorkingCopy({ ...input, outDir, revalidatePolicy })).ok).toBe(false)
  await expect(fs.stat(outDir)).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await service.createOfflineWorkingCopy({ ...input, outDir, revalidatePolicy })).ok).toBe(false)
  expect(requests).toBe(2)
})
