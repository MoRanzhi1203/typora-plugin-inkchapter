/**
 * 图片目录迁移（P3）。
 *
 * 安全约束：
 * - 先计划、后执行；计划只读。
 * - 复制到目标后逐文件 SHA-256 校验，绝不覆盖目标中不同内容的同名文件。
 * - 写入回滚日志；失败自动回滚本次新建的副本，源文件保持不变。
 * - 默认不删除源文件；只有显式 `deleteSource` 才在全部校验通过后清理。
 * - 不跟随符号链接 / junction。
 */

import * as fs from 'fs/promises'
import { constants } from 'fs'
import { randomBytes } from 'crypto'
import * as path from 'path'
import { isPathInside, normalizeLocalPathForKey } from './image-asset-model'
import { inspectImageLibraryTarget } from './image-library-inspection'
import { sha256File } from './image-asset-index'
import {
  inspectDirectoryUsage,
  inspectImagePathTarget,
  type DirectoryUsage,
} from './image-path-policy'
import type { ImagePathRole } from './image-data-paths'

import { migrationPathExists } from './migration-path-exists'
export { migrationPathExists } from './migration-path-exists'

export async function checkMigrationFile(file: string, expected: string, error: string) {
  if (!await migrationPathExists(file) || (await sha256File(file)).sha256 !== expected) throw Error(error)
}

/** No check-then-rename over a concurrently created target. Leave a conflicting
 * copy intact if another writer changes it during verification. */
export async function copyMigrationFile(source: string, target: string, digest: string, check?: () => void) {
  await checkMigrationFile(source,digest,'SOURCE_CHANGED')
  if (await migrationPathExists(target)) throw Error('TARGET_CONFLICT')
  check?.()
  await fs.mkdir(path.dirname(target),{recursive:true})
  await migrationPathExists(path.dirname(target),true)
  check?.()
  await fs.copyFile(source,target,constants.COPYFILE_EXCL)
  await checkMigrationFile(target,digest,'COPY_VERIFY_FAILED')
}

async function checkPair(journal: PathMigrationJournal, record: MigrationFileRecord) {
  const source = path.join(journal.fromRoot,record.relativePath)
  const target = path.join(journal.toRoot,record.relativePath)
  await checkMigrationFile(source,record.sha256,'SOURCE_CHANGED:'+record.relativePath)
  await checkMigrationFile(target,record.sha256,'TARGET_CHANGED:'+record.relativePath)
  return {source,target}
}

export interface PathMigrationPlan {
  ok: boolean
  role: ImagePathRole
  fromRoot: string
  toRoot: string
  fileCount: number
  totalBytes: number
  freeBytes: number | null
  reviewed?: ReadonlyMap<string,string>
  usage: DirectoryUsage
  problems: string[]
  warnings: string[]
}

export interface PlanPathMigrationInput {
  role: ImagePathRole
  fromRoot: string
  toRoot: string
  maxEntries?: number
  signal?: AbortSignal
}

/** 只读预览：文件数、容量、目标可用空间、路径冲突与符号链接风险。 */
export async function planPathMigration(input: PlanPathMigrationInput): Promise<PathMigrationPlan> {
  const problems: string[] = []
  const warnings: string[] = []

  const from = input.fromRoot ? path.resolve(input.fromRoot) : ''
  const to = input.toRoot ? path.resolve(input.toRoot) : ''
  if (!from) problems.push('SOURCE_EMPTY')
  if (!to) problems.push('TARGET_EMPTY')
  if (from && to && normalizeLocalPathForKey(from) === normalizeLocalPathForKey(to)) {
    problems.push('SAME_PATH')
  }
  if (from && to && (isPathInside(from, to) || isPathInside(to, from))) {
    problems.push('NESTED_PATH')
  }

  let usage: DirectoryUsage = { fileCount: 0, totalBytes: 0, skippedLinks: 0, truncated: false, errors: [] }
  let freeBytes: number | null = null

  if (from && !await migrationPathExists(from,true).then(()=>true,()=>false)) problems.push('SOURCE_REDIRECTED_OR_INVALID')
  else if (from) {
    const sourceInspection = await inspectImagePathTarget(from)
    if (!sourceInspection.exists || !sourceInspection.isDirectory) problems.push('SOURCE_NOT_DIRECTORY')
    if (sourceInspection.isSymbolicLink || sourceInspection.isRedirected) warnings.push('SOURCE_REDIRECTED')
    usage = await inspectDirectoryUsage(from, { maxEntries: input.maxEntries, signal: input.signal })
    if (usage.truncated) problems.push('SOURCE_TOO_LARGE')
    if (usage.errors.length > 0) warnings.push('SOURCE_PARTIAL_READ')
    if (usage.skippedLinks > 0) warnings.push('SOURCE_LINKS_SKIPPED')
  }

  if (to && !await migrationPathExists(to,true).then(()=>true,()=>false)) problems.push('TARGET_REDIRECTED_OR_INVALID')
  else if (to) {
    const targetInspection = await inspectImagePathTarget(to)
    if (targetInspection.exists && !targetInspection.isDirectory) problems.push('TARGET_NOT_DIRECTORY')
    if (targetInspection.exists && targetInspection.writable === false) problems.push('TARGET_NOT_WRITABLE')
    if (targetInspection.isSymbolicLink || targetInspection.isRedirected) warnings.push('TARGET_REDIRECTED')
    freeBytes = targetInspection.freeBytes
    if (freeBytes !== null && usage.totalBytes > 0 && freeBytes < usage.totalBytes) {
      problems.push('INSUFFICIENT_SPACE')
    }
  }

  return {
    ok: problems.length === 0,
    role: input.role,
    fromRoot: from,
    toRoot: to,
    fileCount: usage.fileCount,
    totalBytes: usage.totalBytes,
    freeBytes,
    usage,
    problems,
    warnings,
  }
}

/** Only the initialized gallery's images directory is in scope. No document rewrite. */
export async function previewLibraryMigration(source: string, target: string, signal?: AbortSignal) {
  if (isPathInside(source,target) || isPathInside(target,source)) throw Error('NESTED_PATH')
  if (!await migrationPathExists(source,true) || !await migrationPathExists(target,true)) throw Error('INVALID_ROOT')
  const from = await inspectImageLibraryTarget(source), to = await inspectImageLibraryTarget(target)
  if (!from.hasLibraryMarker || !to.ok || to.code === 'DIRECTORY_NOT_EMPTY') throw Error('INVALID_ROOT')
  const plan = await planPathMigration({ role:'library', fromRoot:path.join(source,'images'), toRoot:path.join(target,'images'), signal })
  // Recheck capacity below once we know which destination files can be reused.
  const problem = plan.problems.find(code => code !== 'INSUFFICIENT_SPACE')
  if (problem || plan.warnings.length || !plan.fileCount) throw Error(problem || 'INCOMPLETE_SOURCE')
  const reviewed = new Map<string,string>()
  let reused = 0, required = 0
  for (const file of await listSourceFiles(plan.fromRoot,plan.fileCount,signal)) {
    if (signal?.aborted) throw Error('CANCELLED')
    await migrationPathExists(file.absolutePath)
    const digest = await sha256File(file.absolutePath), dest = path.join(plan.toRoot,file.relativePath)
    if (await migrationPathExists(dest)) {
      if ((await sha256File(dest)).sha256 !== digest.sha256) throw Error('TARGET_CONFLICT:' + file.relativePath)
      reused++
    } else required += digest.sizeBytes
    reviewed.set(file.relativePath,digest.sha256)
  }
  const freeBytes = plan.freeBytes ?? to.freeBytes
  if (freeBytes === null || required > freeBytes) throw Error('INSUFFICIENT_SPACE')
  if (reviewed.size !== plan.fileCount) throw Error('SOURCE_CHANGED')
  return { ...plan, ok:true, problems:[], reviewed, reused, required, freeBytes }
}

export type MigrationFileState = 'pending' | 'copied' | 'skipped' | 'failed'

export interface MigrationFileRecord {
  relativePath: string
  sizeBytes: number
  sha256: string
  state: MigrationFileState
}

export type MigrationStatus = 'in-progress' | 'applied' | 'rolled-back' | 'failed'

export interface PathMigrationJournal {
  schemaVersion: 1
  operationId: string
  role: ImagePathRole
  fromRoot: string
  toRoot: string
  status: MigrationStatus
  deleteSource: boolean
  createdAt: string
  files: MigrationFileRecord[]
  error: string | null
}

export interface ExecutePathMigrationOptions {
  backupDir: string
  deleteSource?: boolean
  now?: Date
  current?: () => boolean
  onProgress?: (done: number, total: number) => void
}

export interface ExecutePathMigrationResult {
  ok: boolean
  journal: PathMigrationJournal | null
  journalPath: string | null
  error?: string
}

interface SourceFile {
  relativePath: string
  absolutePath: string
}

async function listSourceFiles(root: string, maxEntries: number, signal?: AbortSignal): Promise<SourceFile[]> {
  const out: SourceFile[] = []
  const stack: Array<{ dir: string; relative: string }> = [{ dir: root, relative: '' }]
  while (stack.length > 0) {
    if (signal?.aborted) throw Error('CANCELLED')
    const current = stack.pop() as { dir: string; relative: string }
    await migrationPathExists(current.dir,true)
    const entries = await fs.readdir(current.dir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const relativePath = current.relative ? `${current.relative}/${entry.name}` : entry.name
      const absolutePath = path.join(current.dir, entry.name)
      if (entry.isDirectory()) {
        stack.push({ dir: absolutePath, relative: relativePath })
        continue
      }
      if (!entry.isFile()) continue
      out.push({ relativePath, absolutePath })
      if (out.length > maxEntries) throw new Error('SOURCE_TOO_LARGE')
    }
  }
  return out.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
}

async function writeJournal(journalPath: string, journal: PathMigrationJournal): Promise<void> {
  const temporary = journalPath+'.tmp-'+randomBytes(8).toString('hex')
  await migrationPathExists(journalPath)
  await fs.mkdir(path.dirname(journalPath), { recursive: true })
  await fs.writeFile(temporary, JSON.stringify(journal, null, 2), {encoding:'utf8',flag:'wx'})
  await fs.rename(temporary, journalPath)
}

function migrationJournalPath(backupDir: string, operationId: string): string {
  return path.join(backupDir, `migration-${operationId}.json`)
}

function isSafeMigrationRelativePath(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.includes('\0') || path.isAbsolute(value)) return false
  const segments = value.replace(/\\/g, '/').split('/')
  return segments.length > 0
    && segments.every(segment => !!segment && segment !== '.' && segment !== '..' && !segment.includes(':'))
}

function isChildPath(base: string, candidate: string): boolean {
  const relative = path.relative(base, candidate)
  return !!relative && relative !== '..'
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative)
}

/** 执行迁移：复制 + 校验 + 回滚日志；默认保留源文件。 */
export async function executePathMigration(
  plan: PathMigrationPlan,
  options: ExecutePathMigrationOptions,
): Promise<ExecutePathMigrationResult> {
  if (!plan.ok) {
    return { ok: false, journal: null, journalPath: null, error: plan.problems.join(',') || 'PLAN_NOT_READY' }
  }

  const now = options.now ?? new Date()
  const operationId = `mig_${now.getTime()}_${process.pid}_`+randomBytes(8).toString('hex')
  const journalPath = migrationJournalPath(options.backupDir, operationId)
  const journal: PathMigrationJournal = {
    schemaVersion: 1,
    operationId,
    role: plan.role,
    fromRoot: plan.fromRoot,
    toRoot: plan.toRoot,
    status: 'in-progress',
    deleteSource: options.deleteSource === true,
    createdAt: now.toISOString(),
    files: [],
    error: null,
  }

  let files: SourceFile[]
  try {
    files = await listSourceFiles(plan.fromRoot, plan.reviewed?.size ?? 100_000)
    if (plan.reviewed && files.length !== plan.reviewed.size) throw Error('SOURCE_CHANGED')
  } catch (error) {
    journal.status = 'failed'
    journal.error = error instanceof Error ? error.message : String(error)
    await writeJournal(journalPath, journal)
    return { ok: false, journal, journalPath, error: journal.error }
  }

  const check = () => { if (options.current && !options.current()) throw Error('CANCELLED') }
  // 先写入 pending 日志，确保中断后仍可识别本次操作。
  for (const file of files) {
    journal.files.push({
      relativePath: file.relativePath,
      sizeBytes: 0,
      sha256: '',
      state: 'pending',
    })
  }
  await writeJournal(journalPath, journal)

  try {
    for (let index = 0; index < files.length; index++) {
      check()
      const source = files[index]
      const target = path.join(plan.toRoot, source.relativePath)
      const record = journal.files[index]
      await migrationPathExists(source.absolutePath)
      const digest = await sha256File(source.absolutePath)
      if (plan.reviewed && plan.reviewed.get(source.relativePath) !== digest.sha256) throw Error('SOURCE_CHANGED')
      record.sizeBytes = digest.sizeBytes
      record.sha256 = digest.sha256

      const targetExists = await migrationPathExists(target)
      if (targetExists) {
        const existing = await sha256File(target)
        if (existing.sha256 === digest.sha256) {
          record.state = 'skipped'
          options.onProgress?.(index + 1, files.length)
          continue
        }
        throw new Error(`TARGET_CONFLICT:${source.relativePath}`)
      }

      await copyMigrationFile(source.absolutePath,target,digest.sha256,check)
      record.state = 'copied'
      options.onProgress?.(index + 1, files.length)
    }

    // Check the entire batch before deleting even the first original. After
    // cleanup starts a target may be the only copy: never auto-delete it.
    for (const record of journal.files) { check(); await checkPair(journal,record) }
    check()
    journal.status = 'applied'
    await writeJournal(journalPath, journal)
    if (journal.deleteSource) {
      for (const record of journal.files) {
        if (record.state !== 'copied') continue
        const {source} = await checkPair(journal,record)
        await fs.unlink(source)
      }
    }
    return { ok: true, journal, journalPath }
  } catch (error) {
    let conflict = journal.status === 'applied'
    if (!conflict) for (const record of journal.files) {
      if (record.state !== 'copied') continue
      try {
        const {target} = await checkPair(journal,record)
        await fs.unlink(target)
        record.state = 'failed'
      } catch { conflict = true }
    }
    journal.status = conflict ? 'failed' : 'rolled-back'
    journal.error = error instanceof Error ? error.message : String(error)
    await writeJournal(journalPath, journal)
    return { ok: false, journal, journalPath, error: journal.error }
  }
}

export interface RollbackPathMigrationResult {
  ok: boolean
  restored: number
  error?: string
}

/**
 * 撤销一次已应用的迁移：
 * - 把本次复制到目标、且源已删除的文件复制回源目录并校验；
 * - 删除本次在目标新建的副本；
 * - `skipped` 文件不处理（它们原本就在目标）。
 */
export async function rollbackPathMigration(journalPath: string): Promise<RollbackPathMigrationResult> {
  let journal: PathMigrationJournal
  try {
    await migrationPathExists(journalPath)
    journal = JSON.parse(await fs.readFile(journalPath, 'utf8')) as PathMigrationJournal
  } catch (error) {
    return { ok: false, restored: 0, error: error instanceof Error ? error.message : String(error) }
  }
  if (!journal || journal.schemaVersion !== 1 || !Array.isArray(journal.files) ||
      !['in-progress','applied','failed','rolled-back'].includes(journal.status)) {
    return { ok: false, restored: 0, error: 'INVALID_JOURNAL' }
  }
  if (typeof journal.fromRoot !== 'string' || typeof journal.toRoot !== 'string'
    || !path.isAbsolute(journal.fromRoot) || !path.isAbsolute(journal.toRoot)
    || journal.fromRoot === journal.toRoot
    || isChildPath(journal.fromRoot, journal.toRoot)
    || isChildPath(journal.toRoot, journal.fromRoot)
    || journal.files.some(record => !record || typeof record !== 'object'
      || !isSafeMigrationRelativePath(record.relativePath)
      || ((record.state === 'copied' || record.state === 'failed') && !/^[0-9a-f]{64}$/i.test(record.sha256))
      || !['pending', 'copied', 'skipped', 'failed'].includes(record.state))) {
    return { ok: false, restored: 0, error: 'INVALID_JOURNAL' }
  }

  if (journal.status === 'rolled-back') return {ok:true,restored:0}
  let restored = 0
  try {
    const copies = journal.files.filter(record => record.state === 'copied')
    for (const record of copies) {
      const source = path.join(journal.fromRoot,record.relativePath)
      const target = path.join(journal.toRoot,record.relativePath)
      const present = await migrationPathExists(source)
      if (present) await checkMigrationFile(source,record.sha256,'SOURCE_CHANGED:'+record.relativePath)
      if (await migrationPathExists(target)) await checkMigrationFile(target,record.sha256,'TARGET_CHANGED:'+record.relativePath)
      else if (!present) throw Error('BOTH_COPIES_MISSING:'+record.relativePath)
    }
    for (const record of copies) {
      const source = path.join(journal.fromRoot,record.relativePath)
      const target = path.join(journal.toRoot,record.relativePath)
      if (!await migrationPathExists(source)) {
        await copyMigrationFile(target,source,record.sha256)
        restored++
      }
      if (!await migrationPathExists(target)) continue
      await checkPair(journal,record)
      await fs.unlink(target)
    }
    journal.status = 'rolled-back'
    journal.error = null
    await writeJournal(journalPath, journal)
    return { ok: true, restored }
  } catch (error) {
    return {ok:false,restored,error:error instanceof Error ? error.message : String(error)}
  }
}
