import { describe, it, expect, afterEach } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import { createHash } from 'node:crypto'
import * as path from 'node:path'
import {
  cleanupProjectImageSources,
  executeProjectImageMigration,
  hasDuplicateAdjacentSegments,
  planProjectImageMigration,
  rollbackProjectImageMigration,
} from './image-project-migration'
import { scanProjectImages } from './image-project-scan'

const roots: string[] = []

describe('project mutation boundaries', () => {
  async function prepared() {
    const files = await makeProject()
    const plan = await planProjectImageMigration({ projectRoot:files.project, assetRoot:files.assets, targetDirectory:'new' })
    const backupDir = path.join(files.root,'backup')
    return {...files,plan,backupDir}
  }
  it('refuses before creating a journal when input state is unknown',async () => {
    const {plan,backupDir} = await prepared()
    const result = await executeProjectImageMigration(plan,{backupDir,guard:{
      prepare:async () => { throw Error('IME_ACTIVE') },check:() => {},
    }})
    expect(result).toMatchObject({ok:false,journal:null,error:'IME_ACTIVE'})
    await expect(fs.stat(backupDir)).rejects.toMatchObject({code:'ENOENT'})
  })
  it('keeps partial work traceable and stops automatic rollback after ownership loss',async () => {
    const {plan,backupDir} = await prepared()
    let writes = 0
    const result = await executeProjectImageMigration(plan,{backupDir,guard:{
      prepare:async step => { if (step === 'rewrite') writes++ },
      check:() => { if (writes > 1) throw Error('REVOKED') },
    }})
    expect(result).toMatchObject({ok:false,error:'REVOKED'})
    const journal = JSON.parse(await fs.readFile(result.journalPath!,'utf8'))
    expect(journal.status).toBe('failed')
    expect(journal.documents.map((d:{state:string})=>d.state)).toEqual(['written','pending'])
    expect(await fs.readFile(plan.documents[0].absolutePath,'utf8')).toContain('../new/')
    expect(await fs.readFile(plan.documents[1].absolutePath,'utf8')).toContain('../assets/')
    expect(await fs.readFile(plan.operations[0].targetAbsolutePath)).toEqual(await fs.readFile(plan.operations[0].sourceAbsolutePath))
  })
  it.each([true,false])('rejects a swapped journal and gates the last effect (cleanup=%s)',async cleanup => {
    const {plan,backupDir} = await prepared()
    const {journalPath} = await executeProjectImageMigration(plan,{backupDir})
    const bytes = await fs.readFile(journalPath!)
    const guard = {journalSha256:createHash('sha256').update(new Uint8Array(bytes)).digest('hex'),prepare:async () => {},
      check:() => { throw Error('REVOKED') }}
    const run = () => cleanup ? cleanupProjectImageSources(journalPath!,undefined,guard) : rollbackProjectImageMigration(journalPath!,undefined,guard)
    await fs.appendFile(journalPath!,' ')
    expect(await run()).toMatchObject({ok:false,error:'JOURNAL_CHANGED'})
    await fs.writeFile(journalPath!,new Uint8Array(bytes))
    expect(await run()).toMatchObject({ok:false,error:'REVOKED'})
    expect(await fs.readFile(plan.documents[0].absolutePath,'utf8')).toContain('../new/')
    expect(await fs.readFile(plan.operations[0].targetAbsolutePath)).toEqual(await fs.readFile(plan.operations[0].sourceAbsolutePath))
  })
})


async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inkchapter-project-migration-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})

async function makeProject(): Promise<{ root: string; project: string; assets: string; docs: string }> {
  const root = await makeRoot()
  const project = path.join(root, 'project')
  const assets = path.join(project, 'assets')
  const docs = path.join(project, 'docs')
  await fs.mkdir(assets, { recursive: true })
  await fs.mkdir(docs, { recursive: true })
  await fs.writeFile(path.join(assets, 'x.png'), 'X-CONTENT')
  await fs.writeFile(path.join(assets, 'y.png'), 'Y-CONTENT')
  await fs.writeFile(path.join(assets, 'z.png'), 'Z-CONTENT')
  await fs.writeFile(path.join(assets, 'notes.txt'), 'not an image')
  await fs.writeFile(path.join(docs, 'a.md'), [
    '# A',
    '',
    '![x](../assets/x.png)',
    '![y](../assets/y.png)',
    '',
    '```md',
    '![code](../assets/y.png)',
    '```',
  ].join('\n'))
  await fs.writeFile(path.join(docs, 'b.md'), '![x](../assets/x.png)\n')
  return { root, project, assets, docs }
}

describe('scanProjectImages', () => {
  it('maps referenced assets, unreferenced files and non-image files', async () => {
    const { project, assets } = await makeProject()
    const report = await scanProjectImages({ projectRoot: project, assetRoot: assets })
    expect(report.ok).toBe(true)
    expect(report.documents).toHaveLength(2)
    const x = report.assets.find(asset => asset.relativePath === 'assets/x.png')
    expect(x?.referencedBy.map(use => use.documentRelativePath).sort()).toEqual(['docs/a.md', 'docs/b.md'])
    expect(report.unreferencedAssets).toEqual(['assets/z.png'])
    expect(report.nonImageFiles).toEqual(['assets/notes.txt'])
    expect(report.references.local).toBe(3)
    expect(report.references.missing).toEqual([])
  })
})

describe('planProjectImageMigration', () => {
  it('plans flat assets into assets/images and rewrites only real references', async () => {
    const { project, assets } = await makeProject()
    const plan = await planProjectImageMigration({
      projectRoot: project,
      assetRoot: assets,
      targetDirectory: 'assets/images',
    })
    expect(plan.ok).toBe(true)
    expect(plan.summary.filesToCopy).toBe(2)
    expect(plan.summary.documents).toBe(2)
    expect(plan.summary.references).toBe(3)
    expect(plan.summary.unreferenced).toBe(1)
    expect(plan.targetRoot).toBe(path.join(project, 'assets', 'images'))

    const aChanges = plan.documents.find(document => document.relativePath === 'docs/a.md')?.changes ?? []
    expect(aChanges.map(change => change.newDestination).sort()).toEqual([
      '../assets/images/x.png',
      '../assets/images/y.png',
    ])
    // 代码块中的引用不产生改写。
    expect(aChanges.some(change => change.referenceId.includes('code'))).toBe(false)
  })

  it('disambiguates same-name different-content files', async () => {
    const { project, assets, docs } = await makeProject()
    await fs.mkdir(path.join(assets, 'nested'), { recursive: true })
    await fs.writeFile(path.join(assets, 'nested', 'x.png'), 'OTHER-X')
    await fs.writeFile(path.join(docs, 'c.md'), '![other](../assets/nested/x.png)\n')

    const plan = await planProjectImageMigration({
      projectRoot: project,
      assetRoot: assets,
      targetDirectory: 'assets/images',
    })
    expect(plan.ok).toBe(true)
    expect(plan.summary.conflicts).toBeGreaterThan(0)
    const targets = plan.operations.map(operation => path.basename(operation.targetAbsolutePath))
    expect(new Set(targets).size).toBe(targets.length)
    const disambiguated = plan.operations.find(operation => /^x-[0-9a-f]{8}\.png$/.test(path.basename(operation.targetAbsolutePath)))
    expect(disambiguated).toBeTruthy()
  })

  it('rejects redundant path segments and target roots outside the project', async () => {
    const { project, assets } = await makeProject()
    const duplicate = await planProjectImageMigration({
      projectRoot: project,
      assetRoot: assets,
      targetDirectory: 'assets/assets',
    })
    expect(duplicate.ok).toBe(false)
    expect(duplicate.problems).toContain('DUPLICATE_PATH_SEGMENT')

    const traversal = await planProjectImageMigration({
      projectRoot: project,
      assetRoot: assets,
      targetDirectory: '../outside',
    })
    expect(traversal.ok).toBe(false)
    expect(traversal.operations).toEqual([])
    expect(traversal.problems).toContain('TARGET_DIRECTORY_TRAVERSAL')
  })
})

describe('executeProjectImageMigration', () => {
  it('copies files, rewrites references and keeps the sources by default', async () => {
    const { root, project, assets, docs } = await makeProject()
    const plan = await planProjectImageMigration({
      projectRoot: project,
      assetRoot: assets,
      targetDirectory: 'assets/images',
    })
    const result = await executeProjectImageMigration(plan, { backupDir: path.join(root, 'backup') })
    expect(result.ok).toBe(true)
    expect(result.journal?.status).toBe('applied')

    expect(await fs.readFile(path.join(assets, 'images', 'x.png'), 'utf8')).toBe('X-CONTENT')
    expect(await fs.readFile(path.join(docs, 'a.md'), 'utf8')).toContain('![x](../assets/images/x.png)')
    expect(await fs.readFile(path.join(docs, 'b.md'), 'utf8')).toContain('../assets/images/x.png')
    expect(await fs.readFile(path.join(assets, 'x.png'), 'utf8')).toBe('X-CONTENT')
    expect(await fs.readFile(path.join(docs, 'a.md'), 'utf8')).toContain('![code](../assets/y.png)')
  })

  it('aborts when a document changed after planning', async () => {
    const { root, project, assets, docs } = await makeProject()
    const plan = await planProjectImageMigration({
      projectRoot: project,
      assetRoot: assets,
      targetDirectory: 'assets/images',
    })
    await fs.writeFile(path.join(docs, 'b.md'), '![x](../assets/x.png)\n\nchanged\n')
    const result = await executeProjectImageMigration(plan, { backupDir: path.join(root, 'backup') })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('DOCUMENT_CHANGED')
    await expect(fs.access(path.join(assets, 'images', 'x.png'))).rejects.toThrow()
  })

  it('rolls back documents and removes copied targets', async () => {
    const { root, project, assets, docs } = await makeProject()
    const plan = await planProjectImageMigration({
      projectRoot: project,
      assetRoot: assets,
      targetDirectory: 'assets/images',
    })
    const result = await executeProjectImageMigration(plan, { backupDir: path.join(root, 'backup') })
    expect(result.ok).toBe(true)

    const rolledBack = await rollbackProjectImageMigration(result.journalPath as string)
    expect(rolledBack.ok).toBe(true)
    expect(await fs.readFile(path.join(docs, 'a.md'), 'utf8')).toContain('![x](../assets/x.png)')
    await expect(fs.access(path.join(assets, 'images', 'x.png'))).rejects.toThrow()
    expect(await fs.readFile(path.join(assets, 'x.png'), 'utf8')).toBe('X-CONTENT')
  })

  it('refuses rollback after the document was edited again', async () => {
    const { root, project, assets, docs } = await makeProject()
    const plan = await planProjectImageMigration({
      projectRoot: project,
      assetRoot: assets,
      targetDirectory: 'assets/images',
    })
    const result = await executeProjectImageMigration(plan, { backupDir: path.join(root, 'backup') })
    expect(result.ok).toBe(true)
    await fs.appendFile(path.join(docs, 'a.md'), '\n\nnew edit\n')

    const rolledBack = await rollbackProjectImageMigration(result.journalPath as string)
    expect(rolledBack.ok).toBe(false)
    expect(rolledBack.error).toContain('DOCUMENT_CHANGED_SINCE_MIGRATION')
    expect(await fs.readFile(path.join(docs, 'a.md'), 'utf8')).toContain('new edit')
    expect(await fs.readFile(path.join(assets, 'images', 'x.png'), 'utf8')).toBe('X-CONTENT')
  })

  it('refuses to run while a changed document is open', async () => {
    const { root, project, assets } = await makeProject()
    const plan = await planProjectImageMigration({
      projectRoot: project,
      assetRoot: assets,
      targetDirectory: 'assets/images',
    })
    const result = await executeProjectImageMigration(plan, {
      backupDir: path.join(root, 'backup'),
      isDocumentOpen: () => true,
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('DOCUMENT_OPEN')
  })
})

describe('cleanupProjectImageSources', () => {
  it('deletes old sources only after explicit cleanup and target verification', async () => {
    const { root, project, assets } = await makeProject()
    const plan = await planProjectImageMigration({
      projectRoot: project,
      assetRoot: assets,
      targetDirectory: 'assets/images',
    })
    const result = await executeProjectImageMigration(plan, { backupDir: path.join(root, 'backup') })
    expect(result.ok).toBe(true)

    const cleanup = await cleanupProjectImageSources(result.journalPath as string)
    expect(cleanup.ok).toBe(true)
    expect(cleanup.removed).toBe(2)
    await expect(fs.access(path.join(assets, 'x.png'))).rejects.toThrow()
    await expect(fs.access(path.join(assets, 'y.png'))).rejects.toThrow()
    expect(await fs.readFile(path.join(assets, 'images', 'x.png'), 'utf8')).toBe('X-CONTENT')
    // 未迁移的未引用文件保持不动。
    expect(await fs.readFile(path.join(assets, 'z.png'), 'utf8')).toBe('Z-CONTENT')
  })

  it('rejects cleanup before the migration is applied', async () => {
    const { root, project, assets } = await makeProject()
    const plan = await planProjectImageMigration({
      projectRoot: project,
      assetRoot: assets,
      targetDirectory: 'assets/images',
    })
    expect(plan.ok).toBe(true)
    const cleanup = await cleanupProjectImageSources(path.join(root, 'missing.json'))
    expect(cleanup.ok).toBe(false)
  })
})

describe('hasDuplicateAdjacentSegments', () => {
  it('detects duplicated path segments case-insensitively', () => {
    expect(hasDuplicateAdjacentSegments(['assets', 'images'])).toBe(false)
    expect(hasDuplicateAdjacentSegments(['assets', 'Assets'])).toBe(true)
    expect(hasDuplicateAdjacentSegments(['project', 'assets', 'assets'])).toBe(true)
  })
})

it('rewrites a shared definition once, restores assets after cleanup and preserves original CRLF',async()=>{
  const {root,project,assets,docs}=await makeProject()
  const original='![a][id] ![b][id]\r\n\r\n[id]: ../assets/x.png "shared"\r\n'
  const file=path.join(docs,'a.md')
  await fs.writeFile(file,original)
  const plan=await planProjectImageMigration({projectRoot:project,assetRoot:assets,targetDirectory:'assets/images'})
  const r=await executeProjectImageMigration(plan,{backupDir:path.join(root,'backup')})
  expect(await fs.readFile(file,'utf8')).toBe(original.replace('assets/','assets/images/'))
  expect((await cleanupProjectImageSources(r.journalPath!)).ok).toBe(true)
  expect((await rollbackProjectImageMigration(r.journalPath!)).ok).toBe(true)
  expect(await fs.readFile(file,'utf8')).toBe(original)
  expect(await fs.readFile(path.join(assets,'x.png'),'utf8')).toBe('X-CONTENT')
})

it.each(['source','target','backup','document','open'] as const)('preserves the complete project on a %s conflict',async side=>{
  const {root,project,assets,docs}=await makeProject()
  const plan=await planProjectImageMigration({projectRoot:project,assetRoot:assets,targetDirectory:'assets/images'})
  const r=await executeProjectImageMigration(plan,{backupDir:path.join(root,'backup')})
  const source=path.join(assets,'y.png'),target=path.join(assets,'images','y.png')
  const files={source,target,backup:r.journal!.documents.at(-1)!.backupPath,document:path.join(docs,'b.md')}
  if (side!=='open') await fs.writeFile(files[side],'new')
  const snapshot=async()=>Promise.all([...Object.values(files),path.join(docs,'a.md'),path.join(assets,'x.png')].map(f=>fs.readFile(f,'utf8')))
  const before=await snapshot()
  expect((await cleanupProjectImageSources(r.journalPath!,()=>side==='open')).ok).toBe(false)
  expect((await rollbackProjectImageMigration(r.journalPath!,()=>side==='open')).ok).toBe(false)
  expect(await snapshot()).toEqual(before)
})

it('classifies both present and absent external paths without probing for existence', async () => {
  const { project, assets, docs } = await makeProject()
  await fs.writeFile(path.join(project, 'other.png'), 'outside')
  await fs.writeFile(path.join(docs, 'c.md'), '![one](../other.png) ![two](../absent.png) ![three](../assets/absent.png)')
  const report = await scanProjectImages({ projectRoot: project, assetRoot: assets })
  expect(report.references.outsideAssetRoot).toEqual(['other.png', 'absent.png'])
  expect(report.references.missing).toHaveLength(1)
  const limited = await scanProjectImages({ projectRoot: project, assetRoot: assets, maxDocuments: 1, maxAssets: 1 })
  expect(limited.truncated).toBe(true)
  expect(limited.documents).toHaveLength(1)
  expect(limited.assets.length + limited.nonImageFiles.length).toBe(1)
})

it('rejects a replaced source even when an identical destination was already present', async () => {
  const { root, project, assets, docs } = await makeProject()
  const file = path.join(docs, 'a.md')
  const original = await fs.readFile(file, 'utf8')
  const target = path.join(assets, 'images', 'x.png')
  await fs.mkdir(path.dirname(target))
  await fs.writeFile(target, 'X-CONTENT')
  const plan = await planProjectImageMigration({ projectRoot: project, assetRoot: assets, targetDirectory: 'assets/images' })
  expect(plan.summary.filesSkipped).toBe(1)
  await fs.writeFile(path.join(assets, 'x.png'), 'new bytes')
  const result = await executeProjectImageMigration(plan, { backupDir: path.join(root, 'backup') })
  expect(result.ok).toBe(false)
  expect(await fs.readFile(file, 'utf8')).toBe(original)
  expect(await fs.readFile(target, 'utf8')).toBe('X-CONTENT')
  expect(await fs.readFile(path.join(assets, 'x.png'), 'utf8')).toBe('new bytes')
})

describe.each(['cleanup', 'rollback'])('rechecks live references before %s', action => {
  it.each(['created', 'edited', 'open', 'unreadable', 'code', 'markdown', 'mdown'])('protects an unrelated document: %s', async scenario => {
    const { root, project, assets, docs } = await makeProject()
    const extra = path.join(docs, 'late.' + (['markdown', 'mdown'].includes(scenario) ? scenario : 'md'))
    if (scenario === 'edited' || scenario === 'open') await fs.writeFile(extra, 'unrelated')
    const plan = await planProjectImageMigration({ projectRoot: project, assetRoot: assets, targetDirectory: 'gallery' })
    const result = await executeProjectImageMigration(plan, { backupDir: path.join(root, 'backup') })
    expect(result.ok).toBe(true)
    const folder = action === 'cleanup' ? 'assets' : 'gallery'
    const link = '![late][id]\r\n\r\n[id]: ../' + folder + '/y.png\r\n'
    if (scenario === 'unreadable') await fs.writeFile(extra, new Uint8Array([255, 0]))
    else if (scenario === 'code') await fs.writeFile(extra, '~~~\r\n' + link + '[下载](../' + folder + '/y.png)\r\n~~~\r\n' + '\x60<a href="../' + folder + '/x.png">下载</a>\x60')
    else if (scenario !== 'open') await fs.writeFile(extra, link)
    const files = [extra, path.join(docs, 'a.md'), path.join(docs, 'b.md'), result.journalPath!,
      ...plan.operations.flatMap(op => [op.sourceAbsolutePath, op.targetAbsolutePath])]
    const snapshot = () => Promise.all(files.map(file => fs.readFile(file)))
    const before = await snapshot()
    const run = action === 'cleanup' ? cleanupProjectImageSources : rollbackProjectImageMigration
    const outcome = await run(result.journalPath!, file => scenario === 'open' && file === extra)
    if (scenario === 'code') {
      expect(outcome.ok).toBe(true)
      await expect(fs.access(path.join(project, folder, 'y.png'))).rejects.toThrow()
      return
    }
    expect(outcome.ok).toBe(false)
    expect(outcome.error).toContain(scenario === 'open' ? 'DOCUMENT_OPEN' : scenario === 'unreadable'
      ? 'REFERENCE_SCAN_INCOMPLETE' : 'IMAGE_STILL_REFERENCED')
    expect(await snapshot()).toEqual(before)
  })
})

it.each(['literal', 'swapped', 'omitted'])('rejects a %s destination in a previously valid plan', async kind => {
  const { root, project, assets, docs } = await makeProject()
  const plan = await planProjectImageMigration({ projectRoot: project, assetRoot: assets, targetDirectory: 'gallery' })
  const file = path.join(docs, 'a.md')
  const before = await fs.readFile(file, 'utf8')
  const changes = plan.documents.find(doc => doc.absolutePath === file)!.changes
  const y = changes.find(change => change.oldDestination.endsWith('y.png'))!
  if (kind === 'literal') {
    y.start = before.lastIndexOf(y.oldDestination)
    y.end = y.start + y.oldDestination.length
  } else if (kind === 'swapped') y.newDestination = 'gallery/x.png'
  else changes.splice(changes.indexOf(y), 1)
  const result = await executeProjectImageMigration(plan, { backupDir: path.join(root, 'backup') })
  expect(result.ok).toBe(false)
  expect(result.error).toContain('REFERENCE_')
  expect(await fs.readFile(file, 'utf8')).toBe(before)
  await expect(fs.access(path.join(project, 'gallery', 'y.png'))).rejects.toThrow()
})

it.each([
  ['inline', '[下载](<../assets/x.png> "原件")'],
  ['fragment', '[下载](../assets/%78.png#preview)'],
  ['reference', '[下载][id]\n\n[id]: ../assets/x.png'],
  ['html', '<a href="../assets/x.png">下载</a>'],
  ['linked image', '[![预览](../assets/z.png)](../assets/x.png)'],
] as const)('retains every asset when a %s link uses the old or copied file', async (_, link) => {
  const { root, project, assets, docs } = await makeProject()
  const plan = await planProjectImageMigration({projectRoot: project, assetRoot: assets, targetDirectory: 'assets/images'})
  const result = await executeProjectImageMigration(plan, {backupDir: path.join(root, 'backup')})
  expect(result.ok).toBe(true)
  const file = path.join(docs, 'download.md')
  const migrated = await fs.readFile(path.join(docs, 'a.md'), 'utf8')
  await fs.writeFile(file, link)
  const cleanup = await cleanupProjectImageSources(result.journalPath!)
  expect.soft(cleanup).toMatchObject({ok: false, removed: 0, error: 'IMAGE_STILL_REFERENCED:docs/download.md'})
  await fs.writeFile(file, link.replace(/assets\/(%78|x)/, 'assets/images/$1'))
  const rollback = await rollbackProjectImageMigration(result.journalPath!)
  expect.soft(rollback).toMatchObject({ok: false, restoredDocuments: 0, removedTargets: 0, error: 'IMAGE_STILL_REFERENCED:docs/download.md'})
  expect.soft(await fs.readFile(path.join(docs, 'a.md'), 'utf8')).toBe(migrated)
  for (const dir of [assets, path.join(assets, 'images')]) {
    expect.soft(await fs.readFile(path.join(dir, 'x.png'), 'utf8').catch(() => null)).toBe('X-CONTENT')
    expect.soft(await fs.readFile(path.join(dir, 'y.png'), 'utf8').catch(() => null)).toBe('Y-CONTENT')
  }
})
