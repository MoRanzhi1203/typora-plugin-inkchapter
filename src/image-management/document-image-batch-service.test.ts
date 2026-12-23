import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { parseMarkdownImageReferences } from './image-asset-model'
import { ImageAssetIndex } from './image-asset-index'
import { describe, expect, it, vi } from 'vitest'
import { DocumentImageBatchService, verifiedBatchLocations, type DocumentImageBatchDeps } from './document-image-batch-service'
import { DEFAULT_IMAGE_SETTINGS, resolveImageSettings } from './image-settings'
import type { BatchReferenceKnowledge } from './document-image-batch'

const PROFILE = {
  remoteProfileId: 'p1', provider: 'github' as const, owner: 'o', repository: 'r', branch: 'main',
  remoteDirectory: '', urlStrategy: 'raw' as const, customUrlBase: '', credentialReferenceId: 'c', enabled: true,
}

function settings(overrides: Record<string, unknown> = {}) {
  return resolveImageSettings({ ...DEFAULT_IMAGE_SETTINGS, remoteProfiles: [PROFILE], ...overrides } as never)
}

function deps(overrides: Partial<DocumentImageBatchDeps> = {}) {
  const knowledge: Map<string, BatchReferenceKnowledge> = new Map()
  const state = {
    upload: vi.fn(async () => ({ ok: true, resultKind: 'UPLOADED_NEW' })),
    download: vi.fn(async () => ({ ok: true, resultKind: 'DOWNLOADED_NEW' })),
    confirm: vi.fn(() => true),
    notify: vi.fn(),
  }
  const base: DocumentImageBatchDeps = {
    getMarkdown: () => [
      '![](https://cdn.example.test/a.png)',
      '![](https://cdn.example.test/b.png)',
      '![](assets/local-one.png)',
      '![](assets/local-two.png)',
    ].join('\n'),
    getDocumentPath: () => 'D:/vault/notes/doc.md',
    getSettings: () => settings({ enabled: true, uploadService: 'github' }),
    resolveProjectDirectory: () => 'D:/vault/notes/assets/images',
    getAssetKnowledge: () => knowledge,
    upload: state.upload,
    download: state.download,
    confirm: state.confirm,
    notify: state.notify,
    ...overrides,
  }
  return { deps: base, state, knowledge }
}

describe('DocumentImageBatchService.preview', () => {
  it('keeps missing local occurrences in the document but excludes them from upload totals', () => {
    const { deps: d } = deps()
    const refs = parseMarkdownImageReferences('![](a.png)\n![](a.png)\n![](b.png)', 'D:/vault/notes/doc.md')
    const preview = new DocumentImageBatchService(d).preview('upload', refs, new Set([refs[0].resolved.fsPath!]))
    expect(preview).toMatchObject({totalReferences:3, distinctDestinations:2, missingLocalCount:2, pendingUploadCount:1})
  })

  it('summarizes the current document references without any transfer', () => {
    const { deps: d, state } = deps()
    const service = new DocumentImageBatchService(d)
    const preview = service.preview('upload')
    expect(preview.remoteReferences).toBe(2)
    expect(preview.localReferences).toBe(2)
    expect(preview.pendingUploadCount).toBe(2)
    expect(preview.pendingDownloadCount).toBe(2)
    expect(state.upload).not.toHaveBeenCalled()
    expect(state.download).not.toHaveBeenCalled()
  })

  it('counts every occurrence but only offers transfers for eligible targets in the same snapshot', () => {
    const inline = '![图](data:image/png;base64,AA==)'
    const markdown = Array(9).fill(inline).join('\n\n')
    const { deps: d } = deps({ getMarkdown: vi.fn(() => markdown) })
    const service = new DocumentImageBatchService(d)
    expect(service.preview('dual-link')).toMatchObject({
      totalReferences: 9, localReferences: 0, remoteReferences: 0, pendingUploadCount: 0, pendingDownloadCount: 0,
    })
    const refs = parseMarkdownImageReferences(markdown + '\n\n![A](same.png)\n\n![B](same.png)', d.getDocumentPath()!)
    expect(service.preview('dual-link', refs)).toMatchObject({totalReferences:11,localReferences:2,remoteReferences:0})
    expect(d.getMarkdown).toHaveBeenCalledTimes(1)
  })

  it('uses verified asset knowledge for reuse', () => {
    const { deps: d, knowledge } = deps()
    knowledge.set('https://cdn.example.test/a.png', 'remote-verified')
    knowledge.set('assets/local-one.png', 'local-verified')
    const preview = new DocumentImageBatchService(d).preview('upload')
    expect(preview.reuseRemoteCount).toBe(1)
    expect(preview.reuseLocalCount).toBe(1)
    expect(preview.pendingUploadCount).toBe(2)
  })
})

describe('DocumentImageBatchService.run', () => {
  it('uploads only the unknown local references and deduplicates targets', async () => {
    const { deps: d, state, knowledge } = deps({
      getMarkdown: () => '![](assets/a.png)\n![](assets/a.png)\n![](assets/b.png)',
    })
    knowledge.set('assets/b.png', 'both')
    const service = new DocumentImageBatchService(d)
    const result = await service.run('upload')
    expect(result.attempted).toBe(2)
    expect(result.reused).toBe(1)
    expect(result.transferred).toBe(1)
    expect(state.upload).toHaveBeenCalledTimes(1)
    expect(state.upload).toHaveBeenCalledWith('assets/a.png', {
      documentPath: 'D:/vault/notes/doc.md',
      projectDirectory: 'D:/vault/notes/assets/images',
      current: expect.any(Function), settings: expect.objectContaining({enabled:true}),
    })
  })

  it('counts REUSED_REMOTE as reuse, not transfer', async () => {
    const { deps: d } = deps({
      getMarkdown: () => '![](assets/a.png)',
      upload: async () => ({ ok: true, resultKind: 'REUSED_REMOTE' }),
    })
    const result = await new DocumentImageBatchService(d).run('upload')
    expect(result.reused).toBe(1)
    expect(result.transferred).toBe(0)
  })

  it('does not stop on a failed item', async () => {
    const upload = vi.fn(async (filePath: string) => (filePath === 'assets/a.png'
      ? { ok: false, message: 'X' }
      : { ok: true, resultKind: 'UPLOADED_NEW' }))
    const { deps: d } = deps({
      getMarkdown: () => '![](assets/a.png)\n![](assets/b.png)',
      upload,
    })
    const result = await new DocumentImageBatchService(d).run('upload')
    expect(result.failed).toBe(1)
    expect(result.transferred).toBe(1)
    expect(upload).toHaveBeenCalledTimes(2)
  })

  it('downloads only remote references', async () => {
    const { deps: d, state } = deps()
    const result = await new DocumentImageBatchService(d).run('download')
    expect(result.attempted).toBe(2)
    expect(result.transferred).toBe(2)
    expect(state.download).toHaveBeenCalledTimes(2)
  })

  it('requires explicit confirmation', async () => {
    const { deps: d, state } = deps({ confirm: () => false })
    const result = await new DocumentImageBatchService(d).run('upload')
    expect(result.cancelled).toBe(true)
    expect(state.upload).not.toHaveBeenCalled()
  })

  it('completes both missing directions once after confirmation', async () => {
    const { deps: d, state, knowledge } = deps()
    knowledge.set('assets/local-one.png', 'both')
    knowledge.set('assets/local-two.png', 'local-verified')
    knowledge.set('https://cdn.example.test/a.png', 'remote-verified')
    const batch = new DocumentImageBatchService(d)
    expect(batch.preview('dual-link').pendingUploadCount).toBe(1)
    expect(state.upload).not.toHaveBeenCalled()
    const result = await batch.run('dual-link')
    expect(state.confirm).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({attempted:4,transferred:3,reused:1,failed:0})
    expect(state.upload).toHaveBeenCalledWith('assets/local-two.png', {
      documentPath: 'D:/vault/notes/doc.md',
      projectDirectory: 'D:/vault/notes/assets/images',
      current: expect.any(Function), settings: expect.objectContaining({enabled:true}),
    })
    expect(state.download).toHaveBeenCalledTimes(2)
  })

  it('cancels remaining transfers after a window switch', async () => {
    let generation = 0
    const contexts: Array<{ documentPath: string; projectDirectory: string | null }> = []
    const { deps: d, state } = deps({
      getGeneration: () => generation,
      download: async (_url, context) => {
        contexts.push(context)
        generation++
        return { ok: true }
      },
    })
    expect((await new DocumentImageBatchService(d).run('dual-link')).cancelled).toBe(true)
    expect(state.upload).not.toHaveBeenCalled()
    expect(state.notify).toHaveBeenCalledWith(expect.stringContaining('取消'), 'error')
    expect(contexts).toEqual([{
      documentPath: 'D:/vault/notes/doc.md',
      projectDirectory: 'D:/vault/notes/assets/images',
      current: expect.any(Function), settings: expect.objectContaining({enabled:true}),
    }])
  })

  it('never invokes a markdown rewrite callback (default: no reference changes)', async () => {
    const { deps: d } = deps()
    const service = new DocumentImageBatchService(d)
    const result = await service.run('upload')
    // deps 没有提供任何 rewrite 回调；结果只包含传输统计。
    expect(Object.keys(result)).not.toContain('rewritten')
  })
})


describe('document batch safety at confirmation', () => {
  it('previews and transfers the same unique destinations, excluding data, fragments and examples', async () => {
    const remote = 'https://cdn.example.test/a.png?a=1&b=2'
    const markdown = [
      '![](data:image/png;base64,AAAA)', '![](#local)', '![](blob:example)',
      '<img src="https://cdn.example.test/a.png?a=1&amp;b=2">', '![]('+remote+')',
      '![local][file]', '<img src="assets/b.png">', '[file]: assets/b.png',
      '~~~md','![](assets/example.png)','~~~',
    ].join('\r')
    const {deps:d,state} = deps({getMarkdown:()=>markdown})
    const result = await new DocumentImageBatchService(d).run('dual-link')
    expect(result.preview).toMatchObject({localReferences:2,remoteReferences:2,pendingUploadCount:1,pendingDownloadCount:1})
    expect(result.transferred).toBe(2)
    expect(state.upload.mock.calls.map(row=>row.at(0))).toEqual(['assets/b.png'])
    expect(state.download.mock.calls.map(row=>row.at(0))).toEqual([remote])
  })
  it.each(['lock','revision','settings','directory'])('revalidates %s after confirmation', async reason => {
    let revision=0, writable=true, directory='D:/vault/assets'
    const config=settings({enabled:true, uploadService:'github'})
    const {deps:d,state}=deps({
      getRevision:()=>revision, canTransfer:()=>writable, getSettings:()=>config,
      resolveProjectDirectory:()=>directory,
      confirm:()=>{
        if (reason==='lock') writable=false
        if (reason==='revision') revision+=2
        if (reason==='settings') config.enabled=false
        if (reason==='directory') directory='D:/other/assets'
        return true
      },
    })
    const result=await new DocumentImageBatchService(d).run('dual-link')
    expect(result.cancelled).toBe(true)
    expect(state.upload).not.toHaveBeenCalled()
    expect(state.download).not.toHaveBeenCalled()
  })
})


it('rechecks the indexed file, excluding cache, changed bytes and missing permanent copies', async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ic-dual-'))
  try {
    const index=new ImageAssetIndex(path.join(dir,'index.json'))
    const image=path.join(dir,'image.png'), url='https://cdn.example.test/image.png'
    await fs.writeFile(image,'original')
    const {asset}=await index.upsertLocalFile({filePath:image,locationType:'cache'})
    await index.recordRemoteLocation({assetId:asset.assetId, remoteProfileId:'p1', remoteUrl:url, branch:'main',remotePath:'image.png'})
    const {deps:d,state,knowledge}=deps({getMarkdown:()=>'![]('+url+')',
      verifyLocations:(urls,current)=>verifiedBatchLocations(index.list(),urls,current)})
    knowledge.set(url,'both')
    const batch=new DocumentImageBatchService(d)
    expect((await batch.run('dual-link')).transferred).toBe(1)
    await index.upsertLocalFile({filePath:image,locationType:'project'})
    expect((await batch.run('dual-link')).preview.dualLinkCompleteCount).toBe(1)
    await fs.writeFile(image,'modified')
    expect((await batch.run('dual-link')).transferred).toBe(1)
    await fs.unlink(image)
    expect((await batch.run('dual-link')).transferred).toBe(1)
    expect(state.download).toHaveBeenCalledTimes(3)
  } finally { await fs.rm(dir,{recursive:true,force:true}) }
})

it.each(['upload','dual-link'] as const)('stops the remaining %s queue and leaves unrelated downloads available', async kind => {
  const controller = new AbortController()
  const {deps:d,state} = deps({getUploadSignal:()=>controller.signal})
  state.upload.mockImplementationOnce(async()=>{controller.abort();return {ok:false,resultKind:''}})
  const service = new DocumentImageBatchService(d)
  expect(await service.run(kind)).toMatchObject({cancelled:true,blockedReason:'UPLOAD_CANCELLED',failed:0})
  expect(state.upload).toHaveBeenCalledTimes(1)
  state.download.mockClear()
  expect(await service.run('download')).toMatchObject({cancelled:false, transferred:2})
  expect(state.download).toHaveBeenCalledTimes(2)
})
