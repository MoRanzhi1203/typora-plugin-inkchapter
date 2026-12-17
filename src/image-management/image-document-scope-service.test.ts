import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { DEFAULT_IMAGE_SETTINGS, resolveImageSettings } from './image-settings'
import { ImageScopeStore } from './image-scope-store'
import { ImageDocumentScopeService } from './image-document-scope-service'

const tempDirs: string[] = []
const DOC = 'D:/vault/notes/chapter/doc.md'

async function makeService(initialDocumentPath: string | null = DOC) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkchapter-doc-scope-'))
  tempDirs.push(dir)
  let documentPath = initialDocumentPath
  const service = new ImageDocumentScopeService({
    getGlobalSettings: () => resolveImageSettings({ ...DEFAULT_IMAGE_SETTINGS, autoUpload: false } as never),
    getActiveDocumentPath: () => documentPath,
    store: new ImageScopeStore({ dataRoot: dir }),
  })
  return {
    service,
    setDocument: (next: string | null) => { documentPath = next },
  }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('ImageDocumentScopeService', () => {
  it('resolves the active document with folder + document overrides', async () => {
    const { service } = await makeService()
    await service.setFolderScope({ autoLocalizeOnInsert: true })
    await service.setDocumentScope({ documentResourceDirectory: 'assets/doc', autoUpload: true })

    const resolved = await service.resolve()
    expect(resolved.settings.documentResourceDirectory).toBe('assets/doc')
    expect(resolved.settings.autoLocalizeOnInsert).toBe(true)
    expect(resolved.settings.autoUpload).toBe(true)
    expect(resolved.appliedFolderPath).toBe('d:/vault/notes/chapter')
    expect(resolved.appliedDocumentPath).toBe('d:/vault/notes/chapter/doc.md')
  })

  it('reports the active folder path', async () => {
    const { service } = await makeService()
    expect(service.getActiveFolderPath()).toBe('d:/vault/notes/chapter')
    const { service: noDoc } = await makeService(null)
    expect(noDoc.getActiveFolderPath()).toBeNull()
  })

  it('round-trips document and folder overrides', async () => {
    const { service } = await makeService()
    await service.setDocumentScope({ namingStrategy: 'original-name' })
    await service.setFolderScope({ compressionMode: 'lossless' })
    expect(await service.getDocumentOverride()).toEqual({ namingStrategy: 'original-name' })
    expect(await service.getFolderOverride()).toEqual({ compressionMode: 'lossless' })

    await service.clearDocumentScope()
    await service.clearFolderScope()
    expect(await service.getDocumentOverride()).toBeNull()
    expect(await service.getFolderOverride()).toBeNull()
  })

  it('supports a document opened outside the project', async () => {
    const outside = 'E:/standalone/solo.md'
    const { service, setDocument } = await makeService()
    setDocument(outside)
    await service.setDocumentScope({ autoLocalizeOnInsert: true, documentResourceDirectory: 'img' })
    const resolved = await service.resolve()
    expect(resolved.settings.autoLocalizeOnInsert).toBe(true)
    expect(resolved.settings.documentResourceDirectory).toBe('img')
    expect(resolved.appliedDocumentPath).toBe('e:/standalone/solo.md')
  })

  it('ignores scopes when no document is open', async () => {
    const { service, setDocument } = await makeService()
    await service.setDocumentScope({ autoUpload: true })
    setDocument(null)
    const resolved = await service.resolve()
    expect(resolved.settings.autoUpload).toBe(false)
    expect(resolved.appliedDocumentPath).toBeNull()
  })

  it('throws a stable error when setting a document scope without a document', async () => {
    const { service, setDocument } = await makeService()
    setDocument(null)
    await expect(service.setDocumentScope({ autoUpload: true })).rejects.toThrow('NO_ACTIVE_DOCUMENT')
  })

  it('rejects a stale panel on switch, same-path reopen and another writer’s policy update', async () => {
    const { service, setDocument } = await makeService()
    await service.setDocumentScope({ autoUpload: false })
    const folder = await service.editContext()
    const second = 'D:/other/doc.md'
    setDocument(second)
    await expect(service.setDocumentScope({ autoUpload: true }, folder)).rejects.toThrow('SCOPE_CHANGED')
    await expect(service.clearFolderScope(folder)).rejects.toThrow('SCOPE_CHANGED')
    expect(await service.getDocumentOverride()).toBeNull()
    setDocument(DOC)
    let live = true
    const reopened = await service.editContext(() => live)
    live = false
    await expect(service.clearDocumentScope(reopened)).rejects.toThrow('SCOPE_CHANGED')
    const stale = await service.editContext()
    const other = new ImageScopeStore({ dataRoot: path.dirname(service.getStore().getFilePath()) })
    await other.setDocument(DOC, { documentResourceDirectory: 'newer' })
    const resolutions = await Promise.all(Array.from({ length: 8 }, () => service.resolve()))
    expect(resolutions.map(r => r.settings.documentResourceDirectory)).toEqual(Array(8).fill('newer'))
    await expect(service.setDocumentScope({ autoUpload: true }, stale)).rejects.toThrow('SCOPE_CHANGED')
    expect((await service.editContext()).documentOverride).toEqual({ documentResourceDirectory: 'newer' })
  })

  it('revalidates after staging and leaves no settings file when the panel expires before commit', async () => {
    const { service } = await makeService()
    let checks = 0
    const context = await service.editContext(() => ++checks < 3)
    await expect(service.setDocumentScope({ autoUpload: true }, context)).rejects.toThrow('SCOPE_CHANGED')
    expect(await fs.readdir(path.dirname(service.getStore().getFilePath()))).toEqual([])
  })
})
