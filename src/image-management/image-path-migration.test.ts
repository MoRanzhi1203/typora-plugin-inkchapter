import { describe, it, expect, afterEach } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { initializeImageLibrary } from './image-library-inspection'
import { previewLibraryMigration, executePathMigration, planPathMigration, rollbackPathMigration } from './image-path-migration'

const roots: string[] = []

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inkchapter-path-migration-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})

async function makeSource(root: string): Promise<string> {
  const source = path.join(root, 'source')
  await fs.mkdir(path.join(source, 'nested'), { recursive: true })
  await fs.writeFile(path.join(source, 'a.png'), 'alpha')
  await fs.writeFile(path.join(source, 'nested', 'b.png'), 'beta')
  return source
}

describe('planPathMigration', () => {
  it('previews file count, size and rejects identical or nested roots', async () => {
    const root = await makeRoot()
    const source = await makeSource(root)
    const plan = await planPathMigration({ role: 'library', fromRoot: source, toRoot: path.join(root, 'target') })
    expect(plan.ok).toBe(true)
    expect(plan.fileCount).toBe(2)
    expect(plan.totalBytes).toBe(9)

    const same = await planPathMigration({ role: 'library', fromRoot: source, toRoot: source })
    expect(same.ok).toBe(false)
    expect(same.problems).toContain('SAME_PATH')

    const nested = await planPathMigration({
      role: 'library',
      fromRoot: source,
      toRoot: path.join(source, 'nested'),
    })
    expect(nested.ok).toBe(false)
    expect(nested.problems).toContain('NESTED_PATH')
  })

  it('rejects a missing source directory', async () => {
    const root = await makeRoot()
    const plan = await planPathMigration({
      role: 'cache',
      fromRoot: path.join(root, 'missing'),
      toRoot: path.join(root, 'target'),
    })
    expect(plan.ok).toBe(false)
    expect(plan.problems).toContain('SOURCE_NOT_DIRECTORY')
  })
})

describe('executePathMigration', () => {
  it('copies across filesystem roots, verifies content, then restores on rollback', async ({ skip }) => {
    const sourceWorkspace = await fs.mkdtemp(path.join(process.cwd(), '.inkchapter-cross-volume-source-'))
    const targetWorkspace = await fs.mkdtemp(path.join(os.tmpdir(), 'inkchapter-cross-volume-target-'))
    roots.push(sourceWorkspace, targetWorkspace)

    const sourceRootName = path.parse(sourceWorkspace).root.toLowerCase()
    const targetRootName = path.parse(targetWorkspace).root.toLowerCase()
    if (sourceRootName === targetRootName) skip()

    const source = await makeSource(sourceWorkspace)
    const target = path.join(targetWorkspace, 'library')
    const backupDir = path.join(sourceWorkspace, 'migration-journal')
    const plan = await planPathMigration({ role: 'library', fromRoot: source, toRoot: target })
    expect(plan.ok).toBe(true)

    const result = await executePathMigration(plan, { backupDir, deleteSource: true })
    expect(result.ok).toBe(true)
    expect(await fs.readFile(path.join(target, 'a.png'), 'utf8')).toBe('alpha')
    await expect(fs.access(path.join(source, 'a.png'))).rejects.toThrow()

    const rolledBack = await rollbackPathMigration(result.journalPath as string)
    expect(rolledBack.ok).toBe(true)
    expect(rolledBack.restored).toBe(2)
    expect(await fs.readFile(path.join(source, 'a.png'), 'utf8')).toBe('alpha')
    expect(await fs.readFile(path.join(source, 'nested', 'b.png'), 'utf8')).toBe('beta')
    await expect(fs.access(path.join(target, 'a.png'))).rejects.toThrow()
  })

  it('copies and verifies files while keeping the source by default', async () => {
    const root = await makeRoot()
    const source = await makeSource(root)
    const target = path.join(root, 'target')
    const backupDir = path.join(root, 'backup')

    const plan = await planPathMigration({ role: 'library', fromRoot: source, toRoot: target })
    const result = await executePathMigration(plan, { backupDir })
    expect(result.ok).toBe(true)
    expect(result.journal?.status).toBe('applied')
    expect(result.journal?.files.every(file => file.state === 'copied')).toBe(true)

    expect(await fs.readFile(path.join(target, 'a.png'), 'utf8')).toBe('alpha')
    expect(await fs.readFile(path.join(target, 'nested', 'b.png'), 'utf8')).toBe('beta')
    expect(await fs.readFile(path.join(source, 'a.png'), 'utf8')).toBe('alpha')
    expect(result.journalPath).toBeTruthy()
  })

  it('preserves a target file changed after migration when rollback detects a content conflict', async () => {
    const root = await makeRoot()
    const source = await makeSource(root)
    const target = path.join(root, 'target')
    const backupDir = path.join(root, 'backup')

    const plan = await planPathMigration({ role: 'library', fromRoot: source, toRoot: target })
    const migrated = await executePathMigration(plan, { backupDir })
    expect(migrated.ok).toBe(true)
    await fs.writeFile(path.join(target, 'a.png'), 'user edit after migration')

    const rolledBack = await rollbackPathMigration(migrated.journalPath as string)

    expect(rolledBack.ok).toBe(false)
    expect(rolledBack.error).toContain('TARGET_CHANGED')
    await expect(fs.readFile(path.join(target, 'a.png'), 'utf8')).resolves.toBe('user edit after migration')
    await expect(fs.readFile(path.join(source, 'a.png'), 'utf8')).resolves.toBe('alpha')
  })

  it('rejects a migration journal with a traversal path before deleting outside files', async () => {
    const root = await makeRoot()
    const source = await makeSource(root)
    const target = path.join(root, 'target')
    const backupDir = path.join(root, 'backup')
    const victim = path.join(root, 'victim.txt')
    await fs.writeFile(victim, 'keep')

    const plan = await planPathMigration({ role: 'library', fromRoot: source, toRoot: target })
    const migrated = await executePathMigration(plan, { backupDir })
    expect(migrated.ok).toBe(true)

    const journalPath = migrated.journalPath as string
    const journal = JSON.parse(await fs.readFile(journalPath, 'utf8')) as {
      files: Array<{ relativePath: string }>
    }
    journal.files[0].relativePath = '../victim.txt'
    await fs.writeFile(journalPath, JSON.stringify(journal), 'utf8')

    const rolledBack = await rollbackPathMigration(journalPath)

    expect(rolledBack).toMatchObject({ ok: false, restored: 0, error: 'INVALID_JOURNAL' })
    await expect(fs.readFile(victim, 'utf8')).resolves.toBe('keep')
    await expect(fs.readFile(path.join(target, 'a.png'), 'utf8')).resolves.toBe('alpha')
  })

  it('deletes the source only when explicitly requested, and rollback restores it', async () => {
    const root = await makeRoot()
    const source = await makeSource(root)
    const target = path.join(root, 'target')
    const backupDir = path.join(root, 'backup')

    const plan = await planPathMigration({ role: 'cache', fromRoot: source, toRoot: target })
    const result = await executePathMigration(plan, { backupDir, deleteSource: true })
    expect(result.ok).toBe(true)
    await expect(fs.access(path.join(source, 'a.png'))).rejects.toThrow()
    expect(await fs.readFile(path.join(target, 'a.png'), 'utf8')).toBe('alpha')

    const rolledBack = await rollbackPathMigration(result.journalPath as string)
    expect(rolledBack.ok).toBe(true)
    expect(rolledBack.restored).toBe(2)
    expect(await fs.readFile(path.join(source, 'a.png'), 'utf8')).toBe('alpha')
    expect(await fs.readFile(path.join(source, 'nested', 'b.png'), 'utf8')).toBe('beta')
    await expect(fs.access(path.join(target, 'a.png'))).rejects.toThrow()
  })

  it('skips identical target files but refuses to overwrite different content', async () => {
    const root = await makeRoot()
    const source = await makeSource(root)
    const target = path.join(root, 'target')
    const backupDir = path.join(root, 'backup')
    await fs.mkdir(path.join(target, 'nested'), { recursive: true })
    await fs.writeFile(path.join(target, 'a.png'), 'alpha')

    const plan = await planPathMigration({ role: 'library', fromRoot: source, toRoot: target })
    const result = await executePathMigration(plan, { backupDir })
    expect(result.ok).toBe(true)
    expect(result.journal?.files.find(file => file.relativePath === 'a.png')?.state).toBe('skipped')
    expect(result.journal?.files.find(file => file.relativePath === 'nested/b.png')?.state).toBe('copied')

    await fs.writeFile(path.join(target, 'nested', 'b.png'), 'different')
    const conflict = await executePathMigration(plan, { backupDir })
    expect(conflict.ok).toBe(false)
    expect(conflict.error).toContain('TARGET_CONFLICT')
    expect(await fs.readFile(path.join(target, 'nested', 'b.png'), 'utf8')).toBe('different')
    expect(await fs.readFile(path.join(source, 'nested', 'b.png'), 'utf8')).toBe('beta')
    expect(conflict.journal?.status).toBe('rolled-back')
  })
})

it.each(['source','target','abort'] as const)('preserves both copies when %s changes after copying',async side=>{
  const root=await makeRoot(), fromRoot=await makeSource(root), toRoot=path.join(root,'new')
  const source=path.join(fromRoot,'a.png'), target=path.join(toRoot,'a.png')
  const plan=await planPathMigration({role:'library',fromRoot,toRoot})
  const result=await executePathMigration(plan,{backupDir:path.join(root,'log'),deleteSource:true,onProgress:done=>{
    if (done !== 1) return
    require('node:fs').writeFileSync(side==='source'?source:target,'new')
    if (side==='abort') throw Error('stop')
  }})
  expect(result.ok).toBe(false)
  expect(await fs.readFile(source,'utf8')).toBe(side==='source'?'new':'alpha')
  expect(await fs.readFile(target,'utf8')).toBe(side==='source'?'alpha':'new')
})

it('preflights the full rollback and never removes a newly recreated target on a repeated rollback',async()=>{
  const root=await makeRoot(), fromRoot=await makeSource(root), toRoot=path.join(root,'new')
  const plan=await planPathMigration({role:'library',fromRoot,toRoot})
  const r=await executePathMigration(plan,{backupDir:path.join(root,'log'),deleteSource:true})
  const second=path.join(fromRoot,'nested','b.png'), target=path.join(toRoot,'a.png')
  await fs.writeFile(second,'new')
  expect(await rollbackPathMigration(r.journalPath!)).toMatchObject({ok:false,restored:0})
  expect(await fs.readFile(target,'utf8')).toBe('alpha')
  await fs.unlink(second)
  expect(await rollbackPathMigration(r.journalPath!)).toMatchObject({ok:true,restored:2})
  await fs.writeFile(target,'alpha')
  expect(await rollbackPathMigration(r.journalPath!)).toMatchObject({ok:true,restored:0})
  expect(await fs.readFile(target,'utf8')).toBe('alpha')
})

it('binds the gallery preview to the reviewed files and preserves both sides on conflict', async () => {
  const root = await makeRoot(), old = path.join(root, 'old'), dest = path.join(root, 'new')
  await fs.mkdir(old); await fs.mkdir(dest)
  await initializeImageLibrary(old); await initializeImageLibrary(dest)
  const images = path.join(old, 'images'), target = path.join(dest, 'images')
  await fs.mkdir(images); await fs.mkdir(target)
  const from = path.join(images, '图.png'), to = path.join(target, '图.png')
  await fs.writeFile(from, 'original'); await fs.writeFile(to, 'conflict')
  await expect(previewLibraryMigration(old, dest)).rejects.toThrow('TARGET_CONFLICT')
  expect(await fs.readFile(to,'utf8')).toBe('conflict')
  await fs.writeFile(to,'original')
  const plan = await previewLibraryMigration(old, dest)
  expect(plan.reused).toBe(1)
  await fs.writeFile(from, 'replaced')
  const result = await executePathMigration(plan,{ backupDir: path.join(root, 'backup') })
  expect(result.error).toBe('SOURCE_CHANGED')
  expect(await fs.readFile(to,'utf8')).toBe('original')
  expect(await fs.readFile(from,'utf8')).toBe('replaced')
  await expect(previewLibraryMigration(old, images)).rejects.toThrow('NESTED_PATH')
})

it('rolls back only the new copies if a gallery migration is interrupted', async () => {
  const root = await makeRoot(), source = await makeSource(root), target = path.join(root,'target')
  const plan = await planPathMigration({ role:'library', fromRoot:source, toRoot:target })
  let active = true
  const result = await executePathMigration(plan, {
    backupDir:path.join(root,'backup'), current:() => active, onProgress:() => { active = false },
  })
  expect(result.error).toBe('CANCELLED')
  expect(result.journal?.status).toBe('rolled-back')
  expect(await fs.readdir(target)).toEqual([])
  expect(await fs.readFile(path.join(source,'a.png'),'utf8')).toBe('alpha')
})
