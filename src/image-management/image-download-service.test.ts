import { describe, expect, it, afterEach, vi } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { resolveImageDataPaths } from './image-data-paths'
import { resolveImageSettings } from './image-settings'
import { ImageAssetService } from './image-asset-service'
import { ImageTransferTaskStore } from './image-transfer-task-store'
import { ImageDownloadService, sniffImageFormat, type ImageDownloadServiceOptions } from './image-download-service'
import type { FetchLike } from './image-remote-fetch'

// Inject the competing writer at publication, without replacing the actual
// exclusive link or depending on scheduler timing under the full test suite.
const race = vi.hoisted(() => ({ target: '' }))
vi.mock('fs/promises', async importOriginal => {
  const real = await importOriginal<typeof import('fs/promises')>()
  return { ...real, async link(from: string, to: string) {
    if (race.target && to === race.target) {
      await real.writeFile(to, 'pre-existing user file', { flag: 'wx' })
    }
    return real.link(from, to)
  } }
})

const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))

const roots: string[] = []

afterEach(async () => {
  race.target = ''
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})

function imageResponse(bytes: Uint8Array = PNG, status = 200): Response {
  return new Response(bytes.slice(), {
    status,
    headers: { 'content-type': 'image/png' },
  })
}

async function setup(
  fetchImpl?: FetchLike,
  extraOptions: Partial<ImageDownloadServiceOptions> = {},
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inkchapter-download-'))
  roots.push(root)
  const settings = resolveImageSettings({ enabled: true, initialized: true })
  const paths = resolveImageDataPaths(root, {
    settings,
    env: { localAppData: path.join(root, 'local'), tempDir: path.join(root, 'temp') },
  })
  const assets = new ImageAssetService(paths)
  const tasks = new ImageTransferTaskStore(path.join(paths.dataRoot, 'tasks.json'))
  const projectDirectory = path.join(root, 'project', 'assets', 'images')
  let fetchCount = 0
  const fetcher: FetchLike = async (input, init) => {
    fetchCount++
    return (fetchImpl ?? (async () => imageResponse()))(input, init)
  }
  const options: ImageDownloadServiceOptions = {
    paths,
    assets,
    tasks,
    fetchImpl: fetcher,
    now: () => new Date('2026-11-04T00:00:00.000Z'),
    ...extraOptions,
  }
  const service = new ImageDownloadService(options)
  return {
    root,
    paths,
    assets,
    tasks,
    service,
    projectDirectory,
    documentPath: path.join(root, 'doc.md'),
    fetchCount: () => fetchCount,
  }
}

describe('sniffImageFormat', () => {
  it('detects real image headers instead of trusting MIME', () => {
    expect(sniffImageFormat(PNG)).toBe('png')
    expect(sniffImageFormat(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpg')
    expect(sniffImageFormat(new TextEncoder().encode('<svg xmlns="..."></svg>'))).toBe('svg')
    expect(sniffImageFormat(new TextEncoder().encode('<html>not image</html>'))).toBeNull()
  })
})

describe('ImageDownloadService', () => {
  it('uses the gallery initialized after startup and stops if the user switches roots during the request', async () => {
    let gallery: string | null = null
    const h = await setup(async url => {
      if (url.endsWith('b.png')) gallery = null
      return imageResponse()
    }, { readLibraryDirectory: () => gallery })
    const input = { url: 'https://example.test/a.png', placement: 'library' as const }
    expect((await h.service.download(input)).code).toBe('DESTINATION_UNAVAILABLE')
    const selected = path.join(h.root, '图库', 'images')
    gallery = selected
    const result = await h.service.download(input)
    expect(result.filePath).toBe(path.join(selected, 'a.png'))
    expect(await fs.readFile(result.filePath!)).toEqual(Buffer.from(PNG))
    expect((await h.service.download({ ...input, url: 'https://example.test/b.png' })).code).toBe('CANCELLED')
    expect(await fs.readdir(selected)).toEqual(['a.png'])
  })
  it('refuses redirected download ancestors before creating subdirectories', async () => {
    const h = await setup()
    const other = path.join(h.root, 'other'), link = path.join(h.root, 'redirect')
    await fs.mkdir(other)
    await fs.symlink(other, link, 'junction')
    const result = await h.service.download({ placement: 'project', projectDirectory: path.join(link, 'images'), url: 'https://example.test/a.png' })
    expect(result.ok).toBe(false)
    expect(await fs.readdir(other)).toEqual([])
  })
  it('does not publish or index a file when another window changes policy during download', async () => {
    let allowed = true
    const h = await setup(async () => { allowed = false; return imageResponse() })
    const result = await h.service.download({
      url: 'https://example.test/picture.png', placement: 'project',
      documentPath: h.documentPath, projectDirectory: h.projectDirectory, revalidatePolicy: async () => allowed,
    })
    expect(result.code).toBe('CANCELLED')
    expect(h.fetchCount()).toBe(1)
    expect(await h.assets.list()).toEqual([])
    await expect(fs.stat(h.projectDirectory)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('cancels after the editor changes while fetching, before creating a directory or asset', async () => {
    let live = true
    const h = await setup(async () => { live = false; return imageResponse() })
    const result = await h.service.download({
      url: 'https://example.test/picture.png', placement: 'project',
      documentPath: h.documentPath, projectDirectory: h.projectDirectory, current: () => live,
    })
    expect(result.code).toBe('CANCELLED')
    expect((await h.tasks.list())[0].status).toBe('cancelled')
    expect(await h.assets.list()).toEqual([])
    await expect(fs.stat(h.projectDirectory)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses unavailable document authority before network activity', async () => {
    const h = await setup()
    const result = await h.service.download({
      url: 'https://example.test/picture.png', placement: 'project',
      documentPath: h.documentPath, projectDirectory: h.projectDirectory, current: () => { throw Error('closed') },
    })
    expect(result.code).toBe('CANCELLED')
    expect(h.fetchCount()).toBe(0)
  })

  it('downloads a remote image into the project image directory and records a local location', async () => {
    const h = await setup()
    const result = await h.service.download({
      url: 'https://example.test/images/a.png',
      documentPath: h.documentPath,
      projectDirectory: h.projectDirectory,
      placement: 'project',
    })

    expect(result.ok).toBe(true)
    expect(result.filePath).toBe(path.join(h.projectDirectory, 'a.png'))
    await expect(fs.readFile(result.filePath!)).resolves.toEqual(Buffer.from(PNG))
    expect(result.assetId).toBeTruthy()
    expect(result.locationId).toBeTruthy()
    expect(result.reused).toBe(false)
    expect(result.taskId).toBeTruthy()

    const assets = await h.assets.list()
    const asset = assets.find(item => item.assetId === result.assetId)!
    expect(asset.locations).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'project', locator: result.filePath, availability: 'available' }),
    ]))
    const tasks = await h.tasks.list()
    expect(tasks[0]).toEqual(expect.objectContaining({
      kind: 'download',
      status: 'succeeded',
      locationId: result.locationId,
    }))
  })

  it('reuses an existing local copy instead of downloading again', async () => {
    const h = await setup()
    const input = {
      url: 'https://example.test/images/a.png',
      documentPath: h.documentPath,
      projectDirectory: h.projectDirectory,
      placement: 'project' as const,
    }
    const first = await h.service.download(input)
    const second = await h.service.download(input)

    expect(first.ok && second.ok).toBe(true)
    expect(h.fetchCount()).toBe(1)
    expect(second.reused).toBe(true)
    expect(second.filePath).toBe(first.filePath)
  })

  it('never overwrites a same-name file with different content', async () => {
    const h = await setup()
    await fs.mkdir(h.projectDirectory, { recursive: true })
    const existing = path.join(h.projectDirectory, 'a.png')
    const existingBytes = Uint8Array.from([...PNG, 9, 9, 9])
    await fs.writeFile(existing, existingBytes)

    const result = await h.service.download({
      url: 'https://example.test/images/a.png',
      documentPath: h.documentPath,
      projectDirectory: h.projectDirectory,
      placement: 'project',
    })
    expect(result.ok && result.filePath).toBeTruthy()
    expect(result.filePath).not.toBe(existing)
    expect(path.basename(result.filePath!)).toMatch(/^a-[0-9a-f]{8}\.png$/)
    await expect(fs.readFile(existing)).resolves.toEqual(Buffer.from(existingBytes))
  })

  it('does not overwrite a target created after collision checking and removes its temp file', async () => {
    const h = await setup()
    await fs.mkdir(h.projectDirectory, { recursive: true })
    const racedTarget = path.join(h.projectDirectory, 'a.png')
    race.target = racedTarget
    const result = await h.service.download({
      url: 'https://example.test/images/a.png',
      documentPath: h.documentPath,
      projectDirectory: h.projectDirectory,
      placement: 'project',
    })

    expect(result).toMatchObject({ ok: false, code: 'WRITE_FAILED' })
    await expect(fs.readFile(racedTarget, 'utf8')).resolves.toBe('pre-existing user file')
    expect(await fs.readdir(h.projectDirectory)).toEqual(['a.png'])
  })

  it('rejects private-network URLs before touching the network', async () => {
    const h = await setup()
    const blocked = await h.service.download({
      url: 'http://127.0.0.1/a.png',
      projectDirectory: h.projectDirectory,
      placement: 'project',
    })
    expect(blocked).toEqual(expect.objectContaining({ ok: false, code: 'INVALID_URL' }))
    expect(h.fetchCount()).toBe(0)
  })

  it.each([
    ['only a PNG header', PNG.slice(0, 16)],
    ['missing end of PNG', PNG.slice(0, -3)],
    ['excessive pixel dimensions', Uint8Array.from([...PNG.slice(0, 16), 0, 1, 0, 0, 0, 1, 0, 0, ...PNG.slice(24)])],
    ['active SVG', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')],
  ] as const)('rejects %s before creating any destination', async (_, bytes) => {
    const h = await setup(async () => imageResponse(bytes))
    const result = await h.service.download({ url: 'https://example.test/a.png', projectDirectory: h.projectDirectory, placement: 'project' })
    expect(result).toMatchObject({ ok: false, code: 'INVALID_IMAGE_BYTES' })
    await expect(fs.stat(h.projectDirectory)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects fake image bytes', async () => {
    const h = await setup(async () => imageResponse(new TextEncoder().encode('<html>nope</html>')))
    const result = await h.service.download({
      url: 'https://example.test/a.png',
      projectDirectory: h.projectDirectory,
      placement: 'project',
    })
    expect(result).toEqual(expect.objectContaining({ ok: false, code: 'INVALID_IMAGE_BYTES' }))
  })

  it('rejects unavailable library targets and relative custom directories', async () => {
    const h = await setup()
    const library = await h.service.download({
      url: 'https://example.test/a.png',
      placement: 'library',
    })
    expect(library).toEqual(expect.objectContaining({ ok: false, code: 'DESTINATION_UNAVAILABLE' }))

    const relative = await h.service.download({
      url: 'https://example.test/a.png',
      placement: 'custom',
      customDirectory: 'relative/dir',
    })
    expect(relative).toEqual(expect.objectContaining({ ok: false, code: 'DESTINATION_INVALID' }))
  })

  it('deduplicates concurrent downloads of the same target', async () => {
    const gate: { release: (() => void) | null } = { release: null }
    const h = await setup(async () => {
      await new Promise<void>(resolve => { gate.release = resolve })
      return imageResponse()
    })
    const input = {
      url: 'https://example.test/images/a.png',
      documentPath: h.documentPath,
      projectDirectory: h.projectDirectory,
      placement: 'project' as const,
    }
    const p1 = h.service.download(input)
    const p2 = h.service.download(input)
    expect(p1).toBe(p2)
    // 等待真正的网络阶段开始（预检/哈希是异步的，固定 0ms 在满载时会漏等）。
    const deadline = Date.now() + 5000
    while (!gate.release && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    gate.release?.()
    await p1
    expect(h.fetchCount()).toBe(1)
  })

  it('retries a transient network failure and records the successful attempt count', async () => {
    let calls = 0
    const h = await setup(async () => {
      calls += 1
      if (calls === 1) throw new Error('temporary network failure')
      return imageResponse()
    }, { readMaxTransientRetries: () => 1 })

    const result = await h.service.download({
      url: 'https://example.test/images/retry.png',
      projectDirectory: h.projectDirectory,
      placement: 'project',
    })

    expect(result.ok).toBe(true)
    expect(result.networkTransfers).toBe(2)
    expect(h.fetchCount()).toBe(2)
    expect(await h.tasks.list()).toEqual([
      expect.objectContaining({ status: 'succeeded', attempt: 2, assetId: result.assetId }),
    ])
  })

  it('records network failure before returning and can be retried by a later request', async () => {
    let calls = 0
    const h = await setup(async () => {
      calls += 1
      if (calls === 1) throw new Error('offline')
      return imageResponse()
    }, { readMaxTransientRetries: () => 0 })
    const input = {
      url: 'https://example.test/images/recover.png',
      projectDirectory: h.projectDirectory,
      placement: 'project' as const,
    }

    const failed = await h.service.download(input)
    expect(failed).toMatchObject({ ok: false, code: 'NETWORK_ERROR', networkTransfers: 1 })
    expect(await h.tasks.list()).toEqual([
      expect.objectContaining({ status: 'failed', errorCode: 'NETWORK_ERROR', attempt: 1 }),
    ])

    const recovered = await h.service.download(input)
    expect(recovered.ok).toBe(true)
    expect(await h.tasks.list()).toHaveLength(2)
    expect((await h.tasks.list())[1]).toEqual(expect.objectContaining({ status: 'succeeded' }))
  })

  it('cancels only its own in-flight request and persists cancelled status', async () => {
    let started: (() => void) | undefined
    const h = await setup((_url, init) => new Promise<Response>((_resolve, reject) => {
      started = () => undefined
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('aborted', 'AbortError'))
      }, { once: true })
      started?.()
    }))
    const controller = new AbortController()
    const pending = h.service.download({
      url: 'https://example.test/images/cancel.png',
      projectDirectory: h.projectDirectory,
      placement: 'project',
      signal: controller.signal,
    })
    const deadline = Date.now() + 5000
    while (!started && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5))
    expect(started).toBeDefined()
    controller.abort()

    const result = await pending
    expect(result).toMatchObject({ ok: false, code: 'CANCELLED', networkTransfers: 1 })
    expect(await h.tasks.list()).toEqual([
      expect.objectContaining({ status: 'cancelled', errorCode: 'CANCELLED', attempt: 1 }),
    ])
    await expect(fs.access(h.projectDirectory)).rejects.toThrow()
  })

  it('sanitizes traversal filenames so the file stays inside the target directory', async () => {
    const h = await setup()
    const result = await h.service.download({
      url: 'https://example.test/images/..%2F..%2Fevil.png',
      projectDirectory: h.projectDirectory,
      placement: 'project',
    })
    expect(result.ok).toBe(true)
    expect(result.filePath!.startsWith(h.projectDirectory)).toBe(true)
    expect(path.basename(result.filePath!)).toBe('evil.png')
  })

  it('reuses an already indexed project copy with zero network and zero copies', async () => {
    const h = await setup()
    const url = 'https://example.test/images/a.png'
    const projectFile = path.join(h.projectDirectory, 'a.png')
    await fs.mkdir(h.projectDirectory, { recursive: true })
    await fs.writeFile(projectFile, PNG)
    const upserted = await h.assets.upsertLocalFile({ filePath: projectFile, locationType: 'project' })
    await h.assets.recordLocation({
      assetId: upserted.asset.assetId,
      type: 'github',
      locator: url,
    })

    const result = await h.service.download({
      url,
      documentPath: h.documentPath,
      projectDirectory: h.projectDirectory,
      placement: 'project',
    })

    expect(result.ok).toBe(true)
    expect(result.resultKind).toBe('REUSED_LOCAL')
    expect(result.networkTransfers).toBe(0)
    expect(result.localCopies).toBe(0)
    expect(h.fetchCount()).toBe(0)
    expect(result.filePath).toBe(projectFile)
    const tasks = await h.tasks.list()
    expect(tasks[0]).toEqual(expect.objectContaining({ status: 'succeeded', resultKind: 'REUSED_LOCAL' }))
  })

  it.each([true,false])('copies a verified library copy without network access (legacy restricted=%s)', async restricted => {
    const session = { privateSource: () => restricted } as unknown as ImageDownloadServiceOptions['session']
    const h = await setup(undefined, { session })
    const url = 'https://example.test/images/a.png'
    const libraryFile = path.join(h.root, 'library', 'a.png')
    await fs.mkdir(path.dirname(libraryFile), { recursive: true })
    await fs.writeFile(libraryFile, PNG)
    const upserted = await h.assets.upsertLocalFile({ filePath: libraryFile, locationType: 'library' })
    await h.assets.recordLocation({ assetId: upserted.asset.assetId, type: 'github', locator: url })

    const result = await h.service.download({
      url,
      documentPath: h.documentPath,
      projectDirectory: h.projectDirectory,
      placement: 'project',
    })

    expect(result.ok).toBe(true)
    expect(result.resultKind).toBe('COPIED_EXISTING_LOCAL')
    expect(result.networkTransfers).toBe(0)
    expect(result.localCopies).toBe(1)
    expect(h.fetchCount()).toBe(0)
    await expect(fs.readFile(result.filePath!)).resolves.toEqual(Buffer.from(PNG))
    expect(result.filePath).toBe(path.join(h.projectDirectory, 'a.png'))
  })

  it('re-downloads when an indexed local file was modified and marks that location missing', async () => {
    const h = await setup()
    const url = 'https://example.test/images/a.png'
    const projectFile = path.join(h.projectDirectory, 'a.png')
    await fs.mkdir(h.projectDirectory, { recursive: true })
    await fs.writeFile(projectFile, PNG)
    const upserted = await h.assets.upsertLocalFile({ filePath: projectFile, locationType: 'project' })
    await h.assets.recordLocation({ assetId: upserted.asset.assetId, type: 'github', locator: url })

    const tampered = Uint8Array.from([...PNG, 9, 9, 9])
    await fs.writeFile(projectFile, tampered)

    const result = await h.service.download({
      url,
      documentPath: h.documentPath,
      projectDirectory: h.projectDirectory,
      placement: 'project',
    })

    expect(result.ok).toBe(true)
    expect(result.resultKind).toBe('DOWNLOADED_NEW')
    expect(result.networkTransfers).toBe(1)
    expect(h.fetchCount()).toBe(1)
    expect(result.filePath).not.toBe(projectFile)
    expect(path.basename(result.filePath!)).toMatch(/^a-[0-9a-f]{8}\.png$/)
    // 被修改的旧文件绝不覆盖。
    await expect(fs.readFile(projectFile)).resolves.toEqual(Buffer.from(tampered))

    const asset = (await h.assets.list()).find(item => item.assetId === result.assetId)!
    const stale = asset.locations.find(location => location.locator === projectFile)
    expect(stale?.availability).toBe('missing')
  })

  it('does not trust a cache entry whose bytes no longer match the asset', async () => {
    const h = await setup()
    const url = 'https://example.test/images/a.png'
    const cacheFile = path.join(h.root, 'cache', 'a.png')
    await fs.mkdir(path.dirname(cacheFile), { recursive: true })
    await fs.writeFile(cacheFile, PNG)
    const upserted = await h.assets.upsertLocalFile({ filePath: cacheFile, locationType: 'cache' })
    await h.assets.recordLocation({ assetId: upserted.asset.assetId, type: 'github', locator: url })
    await fs.writeFile(cacheFile, Uint8Array.from([...PNG, 7]))

    const result = await h.service.download({
      url,
      documentPath: h.documentPath,
      projectDirectory: h.projectDirectory,
      placement: 'project',
    })

    expect(result.ok).toBe(true)
    expect(result.resultKind).toBe('DOWNLOADED_NEW')
    expect(h.fetchCount()).toBe(1)
  })
})

it('downloads a connected public image anonymously even if its token is unavailable', async () => {
  const read = vi.fn().mockRejectedValue(Error('GITHUB_AUTH'))
  const session = { match: () => ({repo:{private:false}}), privateSource: () => false, read } as unknown as ImageDownloadServiceOptions['session']
  const fetcher = vi.fn(async (_url:string, _init?: RequestInit) => imageResponse())
  const h = await setup(fetcher, { session })
  const url = 'https://raw.githubusercontent.com/example/pictures/main/images/a.png'
  const result = await h.service.download({url, placement:'project', projectDirectory:h.projectDirectory})
  expect(result.ok).toBe(true)
  expect(read).not.toHaveBeenCalled()
  expect(fetcher).toHaveBeenCalledWith(url, expect.objectContaining({credentials:'omit',redirect:'error'}))
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).has('Authorization')).toBe(false)
})

it('requires an exact URL and original bytes for local recovery, including at commit time', async () => {
  const { readLocal, convertImageReferences } = await import('./image-inline')
  const { parseMarkdownImageReferences } = await import('./image-asset-model')
  const h = await setup(), url = 'https://example.test/old/a.png', file = path.join(h.root, 'a.png')
  await fs.writeFile(file, PNG)
  const { asset } = await h.assets.upsertLocalFile({ filePath:file, locationType:'library' })
  await h.assets.recordLocation({ assetId:asset.assetId,type:'github',locator:url })
  const recover = h.assets.localRecovery(h.documentPath,readLocal)
  expect(await recover(url.replace('old','other'))).toBeUndefined()
  const markdown = '![本地图](' + url + ')', targets = parseMarkdownImageReferences(markdown,h.documentPath).map(r=>r.referenceId)
  const result = await convertImageReferences({ markdown, targets, file:h.documentPath, action:'embed', current:()=>true,
    privateSource:()=>true, readFallback:recover })
  expect(result.markdown).toBe('![本地图](data:image/png;base64,' + Buffer.from(PNG).toString('base64') + ')')
  await fs.writeFile(file, PNG.map((b,i)=>i===35 ? b^1 : b))
  expect(await recover(url)).toBeUndefined()
  await expect(result.verifyAssets()).rejects.toThrow('图片内容已变化')
  expect(h.fetchCount()).toBe(0)
})

it('recovers only a missing exact local binding, rechecking both the missing path and the verified copy', async () => {
  const { readLocal, readImageBatch } = await import('./image-inline')
  const { parseMarkdownImageReferences } = await import('./image-asset-model')
  const h = await setup(), source = path.join(h.root,'a.png'), copy = path.join(h.root,'gallery.png')
  await fs.writeFile(source,PNG)
  await fs.writeFile(copy,PNG)
  await h.assets.upsertLocalFile({filePath:source,locationType:'project'})
  await h.assets.upsertLocalFile({filePath:copy,locationType:'library'})
  await fs.unlink(source)
  const rows = parseMarkdownImageReferences('![图](a.png) ![重复](a.png)',h.documentPath)
  const readFallback = vi.fn(h.assets.localRecovery(h.documentPath,readLocal))
  const input = { current:()=>true, readFallback }
  await expect(readImageBatch(parseMarkdownImageReferences('![图](other/a.png)',h.documentPath),input)).rejects.toThrow('缺失')
  readFallback.mockClear()
  const batch = await readImageBatch(rows,input,true)
  expect(batch.entries).toHaveLength(2)
  expect(readFallback).toHaveBeenCalledTimes(1)
  expect(batch.expectedFiles.has(source)).toBe(false)
  expect(batch.expectedFiles.has(copy)).toBe(true)
  await batch.verifyAssets()
  await fs.writeFile(source,'wrong')
  await expect(batch.verifyAssets()).rejects.toThrow('变化')
  readFallback.mockClear()
  await expect(readImageBatch(rows,input)).rejects.toThrow()
  expect(readFallback).not.toHaveBeenCalled()
  await fs.unlink(source)
  await fs.writeFile(copy,'broken')
  await expect(readImageBatch(rows,input)).rejects.toThrow('缺失')
  expect(h.fetchCount()).toBe(0)
})

it('matches the full Windows path key but refuses different or ambiguous bindings', async () => {
  const { readLocal } = await import('./image-inline')
  const h = await setup(), copy = path.join(h.root,'known.png')
  await fs.writeFile(copy,PNG)
  const {asset} = await h.assets.upsertLocalFile({filePath:copy,locationType:'library'})
  const source = 'D:\\Project\\Images\\A.png'
  await h.assets.recordLocation({assetId:asset.assetId,type:'project',locator:source})
  const recover = h.assets.localRecovery(h.documentPath,readLocal)
  expect((await recover('d:/project/images/a.png'))?.hash).toBe(asset.sha256)
  expect(await recover('d:/other/images/a.png')).toBeUndefined()
  const next = path.join(h.root,'second.png')
  await fs.writeFile(next,PNG.map((b,i)=>i===35 ? b^1 : b))
  const other = await h.assets.upsertLocalFile({filePath:next,locationType:'library'})
  await h.assets.recordLocation({assetId:other.asset.assetId,type:'project',locator:source})
  expect(await h.assets.localRecovery(h.documentPath,readLocal)('d:/project/images/a.png')).toBeUndefined()
})
