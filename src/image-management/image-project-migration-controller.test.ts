import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  collectOpenDocumentSnapshot,
  ImageProjectMigrationController,
  type OpenDocumentSnapshot,
} from './image-project-migration-controller'

const roots: string[] = []

function fixture(open: OpenDocumentSnapshot = { complete: true, paths: [] }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inkchapter-project-entry-'))
  roots.push(root)
  const assets = path.join(root, 'assets')
  const target = path.join(root, 'gallery')
  const backup = path.join(root, '.backups')
  fs.mkdirSync(assets)
  fs.mkdirSync(target)
  fs.writeFileSync(path.join(assets, 'figure.png'), 'image-bytes')
  const document = path.join(root, 'paper.md')
  fs.writeFileSync(document, '![figure](assets/figure.png)\n')
  const picks = [root, assets, target]
  const notices: string[] = []
  const host = {
    backupRoot: backup,
    initialProjectRoot: () => root,
    pickDirectory: vi.fn(async () => picks.shift() ?? null),
    confirm: vi.fn(() => true),
    notify: vi.fn((message: string) => notices.push(message)),
    openDocuments: vi.fn(() => open),
  }
  return { root, assets, target, backup, document, notices, host, controller: new ImageProjectMigrationController(host) }
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('project migration production controller', () => {
  it('previews, applies and rolls back through the same journal', async () => {
    const f = fixture()
    const result = await f.controller.migrate()
    expect(result.status).toBe('applied')
    expect(f.host.confirm).toHaveBeenCalledTimes(1)
    expect(fs.readFileSync(f.document, 'utf8')).toContain('gallery/figure.png')
    expect(f.controller.lastJournalPath).toBeTruthy()
    expect(await f.controller.rollbackLast()).toBe(true)
    expect(fs.readFileSync(f.document, 'utf8')).toBe('![figure](assets/figure.png)\n')
  })

  it('recovers the latest applied journal after a controller restart', async () => {
    const f = fixture()
    expect((await f.controller.migrate()).status).toBe('applied')
    const restarted = new ImageProjectMigrationController(f.host)
    expect(restarted.lastJournalPath).toBeNull()
    expect(await restarted.rollbackLast()).toBe(true)
    expect(fs.readFileSync(f.document, 'utf8')).toBe('![figure](assets/figure.png)\n')
  })

  it('refuses an incomplete workspace snapshot', async () => {
    const f = fixture({ complete: false, paths: [] })
    const before = fs.readFileSync(f.document, 'utf8')
    const result = await f.controller.migrate()
    expect(result).toMatchObject({ status: 'blocked', reason: 'DOCUMENT_OPEN_OR_UNKNOWN' })
    expect(f.host.confirm).not.toHaveBeenCalled()
    expect(fs.readFileSync(f.document, 'utf8')).toBe(before)
    expect(fs.existsSync(f.backup)).toBe(false)
  })

  it('refuses a project document that is still open', async () => {
    const f = fixture()
    f.host.openDocuments.mockReturnValue({ complete: true, paths: [f.document] })
    const before = fs.readFileSync(f.document, 'utf8')
    const result = await f.controller.migrate()
    expect(result).toMatchObject({ status: 'blocked', reason: 'DOCUMENT_OPEN_OR_UNKNOWN' })
    expect(f.host.confirm).not.toHaveBeenCalled()
    expect(fs.readFileSync(f.document, 'utf8')).toBe(before)
    expect(fs.existsSync(f.backup)).toBe(false)
  })

  it('only claims a complete workspace snapshot when the whole tree is enumerable', () => {
    const a = 'C:\\Docs\\a.md'
    const b = 'C:\\Docs\\b.markdown'
    const left = { state: { path: a } }
    const right = { state: { path: b } }
    const root = { type: 'split', children: [left, { type: 'tabs', children: [right] }] }
    expect(collectOpenDocumentSnapshot({ activeFile: a, activeLeaf: left, rootSplit: root })).toEqual({
      complete: true,
      paths: process.platform === 'win32' ? [a, b] : [],
    })
    expect(collectOpenDocumentSnapshot({ activeFile: a, activeLeaf: { state: { path: a }, parent: { type: 'tabs' } } }).complete).toBe(false)
  })
})
