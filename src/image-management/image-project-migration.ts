/**
 * 项目图片整理与迁移（P5）。
 *
 * - 先扫描、再计划、最后显式执行；计划阶段只读。
 * - 只迁移被引用的图片（可选包含未引用），按 SHA-256 校验复制，绝不覆盖不同内容。
 * - 文档在计划后被修改则拒绝执行；执行前备份文档，可完整回滚。
 * - 默认保留旧文件；只有显式调用清理函数并在目标校验通过后才删除。
 */

import * as fs from 'fs/promises'
import * as path from 'path'
import { createHash, randomBytes } from 'crypto'
import { parseDocumentInlineLinks } from '../document-utilities/document-inline-link-authority'
import { computeMarkdownLiteralRanges, isSourceRangeLiteral } from '../document-utilities/document-markdown-literal-exclusion-v1'
import { applySourcePatches } from '../infrastructure/document-source-transaction'
import { migrationPathExists, copyMigrationFile, checkMigrationFile } from './image-path-migration'
import {
  collectReferenceDefinitions,
  decodeHtmlEntities,
  normalizeLocalPathForKey,
  parseMarkdownImageReferences,
  resolveImageDestination,
  type MarkdownImageReference,
} from './image-asset-model'
import { relocatedImageDestination } from './image-path-codec'
import { sha256File } from './image-asset-index'
import { scanProjectImages, type ProjectScanReport } from './image-project-scan'

export interface ProjectMigrationReferenceChange {
  documentRelativePath: string
  documentAbsolutePath: string
  referenceId: string
  syntax: MarkdownImageReference['syntax']
  start: number
  end: number
  oldDestination: string
  newDestination: string
}

export interface ProjectMigrationFileOperation {
  sourceAbsolutePath: string
  sourceRelativePath: string
  targetAbsolutePath: string
  targetRelativePath: string
  sha256: string
  sizeBytes: number
  action: 'copy' | 'skip'
  references: ProjectMigrationReferenceChange[]
}

export interface ProjectMigrationDocumentPlan {
  absolutePath: string
  relativePath: string
  sha256: string
  changes: ProjectMigrationReferenceChange[]
}

export interface ProjectMigrationPlan {
  ok: boolean
  projectRoot: string
  assetRoot: string
  targetRoot: string
  operations: ProjectMigrationFileOperation[]
  documents: ProjectMigrationDocumentPlan[]
  warnings: string[]
  problems: string[]
  summary: {
    filesToCopy: number
    filesSkipped: number
    documents: number
    references: number
    conflicts: number
    unreferenced: number
    longestTargetPath: number
  }
  scan: ProjectScanReport
}

export interface PlanProjectImageMigrationInput {
  projectRoot: string
  assetRoot: string
  /** 目标目录，必须是项目内的相对路径，例如 `assets/images`。 */
  targetDirectory: string
  includeUnreferenced?: boolean
}

function normalizeRelative(value: string): string {
  return value.replace(/\\/g, '/')
}

function relativeSegments(value: string): string[] {
  return value.split('/').filter(segment => segment !== '' && segment !== '.')
}

/** 拒绝 assets/assets、images/images、Project/Project 这类重复层级。 */
export function hasDuplicateAdjacentSegments(segments: readonly string[]): boolean {
  for (let index = 1; index < segments.length; index++) {
    if (segments[index].toLowerCase() === segments[index - 1].toLowerCase()) return true
  }
  return false
}

function validateTargetDirectory(projectRoot: string, targetDirectory: string): {
  ok: boolean
  targetRoot: string
  problems: string[]
} {
  const problems: string[] = []
  const value = typeof targetDirectory === 'string' ? targetDirectory.trim().replace(/\\/g, '/') : ''
  if (!value) problems.push('TARGET_DIRECTORY_EMPTY')
  if (value.startsWith('/') || /^[a-zA-Z]:/.test(value)) problems.push('TARGET_DIRECTORY_NOT_RELATIVE')
  const segments = relativeSegments(value)
  if (segments.length === 0) problems.push('TARGET_DIRECTORY_EMPTY')
  if (segments.some(segment => segment === '..')) problems.push('TARGET_DIRECTORY_TRAVERSAL')
  if (hasDuplicateAdjacentSegments(segments)) problems.push('DUPLICATE_PATH_SEGMENT')
  if (segments.length > 0 && segments[0].toLowerCase() === path.basename(projectRoot).toLowerCase()) {
    problems.push('DUPLICATE_PROJECT_SEGMENT')
  }
  const targetRoot = path.resolve(projectRoot, ...segments)
  const normalizedProject = path.resolve(projectRoot)
  if (targetRoot !== normalizedProject && !targetRoot.startsWith(normalizedProject + path.sep)) {
    problems.push('TARGET_DIRECTORY_OUTSIDE_PROJECT')
  }
  return { ok: problems.length === 0, targetRoot, problems }
}

function extensionOf(filePath: string): string | null {
  const match = /\.([a-zA-Z0-9]{1,8})$/.exec(filePath)
  return match ? match[1].toLowerCase() : null
}

function referenceMap(report: ProjectScanReport): Map<string, Map<string, MarkdownImageReference>> {
  const map = new Map<string, Map<string, MarkdownImageReference>>()
  for (const document of report.documents) {
    const refs = new Map<string, MarkdownImageReference>()
    for (const reference of document.references) refs.set(reference.referenceId, reference)
    map.set(document.relativePath, refs)
  }
  return map
}

function isInsideOrEqual(baseDir: string, candidate: string): boolean {
  const base = path.resolve(baseDir).replace(/\\/g, '/').toLowerCase()
  const target = path.resolve(candidate).replace(/\\/g, '/').toLowerCase()
  return target === base || target.startsWith(base.endsWith('/') ? base : `${base}/`)
}

function buildRelativeDestination(documentPath: string, targetPath: string): string {
  return normalizeRelative(path.relative(path.dirname(documentPath), targetPath))
}

export async function planProjectImageMigration(
  input: PlanProjectImageMigrationInput,
): Promise<ProjectMigrationPlan> {
  const projectRoot = path.resolve(input.projectRoot)
  const assetRoot = path.resolve(input.assetRoot)
  const target = validateTargetDirectory(projectRoot, input.targetDirectory)
  const scan = await scanProjectImages({ projectRoot: input.projectRoot, assetRoot: input.assetRoot })
  const problems = [...target.problems, ...scan.problems]
  const warnings: string[] = []
  if (scan.truncated) problems.push('SCAN_TRUNCATED')
  if (path.resolve(target.targetRoot).toLowerCase() === path.resolve(assetRoot).toLowerCase()) {
    problems.push('TARGET_EQUALS_ASSET_ROOT')
  }
  if (isInsideOrEqual(target.targetRoot, assetRoot) && !isInsideOrEqual(assetRoot, target.targetRoot)) {
    problems.push('TARGET_CONTAINS_ASSET_ROOT')
  }

  const refsByDocument = referenceMap(scan)
  const operations: ProjectMigrationFileOperation[] = []
  const documentChanges = new Map<string, ProjectMigrationReferenceChange[]>()
  const claimedTargets = new Map<string, { sha256: string; sourceRelative: string }>()
  const existingTargetHashes = new Map<string, string | null>()
  let conflicts = 0
  let longestTargetPath = 0

  if (!problems.length) {
    try { await migrationPathExists(target.targetRoot, true) }
    catch { problems.push('INVALID_TARGET_ROOT') }
  }
  const candidates = problems.length ? [] : scan.assets.filter(asset => {
    if (asset.referencedBy.length === 0 && input.includeUnreferenced !== true) return false
    if (isInsideOrEqual(target.targetRoot, asset.absolutePath)) return false
    return true
  })

  for (const asset of candidates) {
    const baseName = path.basename(asset.absolutePath)
    let targetPath = path.join(target.targetRoot, baseName)
    let action: 'copy' | 'skip' = 'copy'

    const existingHash = async (candidatePath: string): Promise<string | null> => {
      const key = candidatePath.toLowerCase()
      if (existingTargetHashes.has(key)) return existingTargetHashes.get(key) ?? null
      const exists = await migrationPathExists(candidatePath).catch(() => {
        problems.push('INVALID_TARGET_FILE')
        return false
      })
      if (!exists) {
        existingTargetHashes.set(key, null)
        return null
      }
      const digest = await sha256File(candidatePath).catch(() => {
        problems.push('TARGET_UNREADABLE')
        return null
      })
      existingTargetHashes.set(key, digest?.sha256 ?? null)
      return digest?.sha256 ?? null
    }

    const claimed = claimedTargets.get(targetPath.toLowerCase())
    const existingSha = await existingHash(targetPath)
    const targetTaken = claimed !== undefined || existingSha !== null
    if (targetTaken) {
      if (claimed?.sha256 === asset.sha256 || existingSha === asset.sha256) {
        // 目标已有相同内容：复用目标，不复制。
        action = 'skip'
      } else {
        conflicts++
        const stem = baseName.replace(/\.[^.]+$/, '')
        const extension = path.extname(baseName) || (extensionOf(baseName) ? `.${extensionOf(baseName)}` : '.img')
        let counter = 0
        do {
          const suffix = counter === 0 ? asset.sha256.slice(0, 8) : `${asset.sha256.slice(0, 8)}-${counter}`
          targetPath = path.join(target.targetRoot, `${stem}-${suffix}${extension}`)
          counter++
        } while (
          claimedTargets.has(targetPath.toLowerCase())
          || (await existingHash(targetPath)) !== null
        )
      }
    }
    claimedTargets.set(targetPath.toLowerCase(), { sha256: asset.sha256, sourceRelative: asset.relativePath })
    longestTargetPath = Math.max(longestTargetPath, targetPath.length)

    const changes: ProjectMigrationReferenceChange[] = []
    for (const use of asset.referencedBy) {
      const reference = refsByDocument.get(use.documentRelativePath)?.get(use.referenceId)
      if (!reference) continue
      const document = scan.documents.find(item => item.relativePath === use.documentRelativePath)
      if (!document) continue
      const relativeDestination = buildRelativeDestination(document.absolutePath, targetPath)
      if (path.isAbsolute(relativeDestination)) {
        problems.push(`CROSS_DRIVE_REFERENCE:${document.relativePath}`)
        continue
      }
      const newDestination = relocatedImageDestination(document.content,reference,relativeDestination)
      const change: ProjectMigrationReferenceChange = {
        documentRelativePath: document.relativePath,
        documentAbsolutePath: document.absolutePath,
        referenceId: reference.referenceId,
        syntax: reference.syntax,
        start: reference.destinationStart,
        end: reference.destinationEnd,
        oldDestination: reference.rawDestination,
        newDestination,
      }
      changes.push(change)
      const list = documentChanges.get(document.relativePath) ?? []
      list.push(change)
      documentChanges.set(document.relativePath, list)
    }

    operations.push({
      sourceAbsolutePath: asset.absolutePath,
      sourceRelativePath: asset.relativePath,
      targetAbsolutePath: targetPath,
      targetRelativePath: normalizeRelative(path.relative(projectRoot, targetPath)),
      sha256: asset.sha256,
      sizeBytes: asset.sizeBytes,
      action,
      references: changes,
    })
  }

  const documents: ProjectMigrationDocumentPlan[] = []
  for (const [relativePath, changes] of documentChanges) {
    const document = scan.documents.find(item => item.relativePath === relativePath)
    if (!document) continue
    documents.push({
      absolutePath: document.absolutePath,
      relativePath,
      sha256: document.sha256,
      changes,
    })
  }

  if (longestTargetPath > 240) warnings.push('LONG_TARGET_PATH')

  return {
    ok: problems.length === 0,
    projectRoot,
    assetRoot,
    targetRoot: target.targetRoot,
    operations,
    documents,
    warnings,
    problems,
    summary: {
      filesToCopy: operations.filter(operation => operation.action === 'copy').length,
      filesSkipped: operations.filter(operation => operation.action === 'skip').length,
      documents: documents.length,
      references: documents.reduce((sum, document) => sum + document.changes.length, 0),
      conflicts,
      unreferenced: scan.unreferencedAssets.length,
      longestTargetPath,
    },
    scan,
  }
}

export type ProjectMigrationStatus = 'in-progress' | 'applied' | 'rolled-back' | 'failed'

export interface ProjectMigrationJournalFile {
  sourceAbsolutePath: string
  targetAbsolutePath: string
  sha256: string
  state: 'pending' | 'copied' | 'skipped' | 'failed'
}

export interface ProjectMigrationJournalDocument {
  relativePath: string
  absolutePath: string
  backupPath: string
  originalHash: string
  /** 迁移写入后的文档哈希；用于回滚时检测用户的新编辑。 */
  writtenHash: string | null
  state: 'pending' | 'written' | 'restored' | 'failed'
}

export interface ProjectMigrationJournal {
  schemaVersion: 1
  operationId: string
  projectRoot: string
  assetRoot: string
  targetRoot: string
  status: ProjectMigrationStatus
  createdAt: string
  error: string | null
  sourcesCleaned: boolean
  files: ProjectMigrationJournalFile[]
  documents: ProjectMigrationJournalDocument[]
}

/** Refresh asynchronous input state, then recheck the live grant at the actual mutation. */
export interface ProjectMigrationGuard {
  prepare: (step:'start'|'backup'|'copy'|'rewrite'|'restore'|'remove') => Promise<void>
  check: () => void
}

export interface ProjectJournalGuard extends ProjectMigrationGuard {
  journalSha256: string
}

async function readProjectJournal(file: string, guard?: ProjectJournalGuard): Promise<ProjectMigrationJournal> {
  await migrationPathExists(file)
  const bytes = await fs.readFile(file)
  if (guard && createHash('sha256').update(new Uint8Array(bytes)).digest('hex') !== guard.journalSha256) throw Error('JOURNAL_CHANGED')
  return JSON.parse(bytes.toString('utf8'))
}

export interface ExecuteProjectMigrationOptions {
  guard?: ProjectMigrationGuard
  backupDir: string
  /** 可选：由运行时提供，阻止迁移仍在编辑器中打开的文档。 */
  isDocumentOpen?: (absolutePath: string) => boolean
  now?: Date
}

export interface ExecuteProjectMigrationResult {
  ok: boolean
  journal: ProjectMigrationJournal | null
  journalPath: string | null
  error?: string
}

async function writeJournal(journalPath: string, journal: ProjectMigrationJournal): Promise<void> {
  await migrationPathExists(journalPath)
  await fs.mkdir(path.dirname(journalPath), { recursive: true })
  const temporary = `${journalPath}.tmp-${process.pid}-${Date.now()}`
  await fs.writeFile(temporary, JSON.stringify(journal, null, 2), {encoding:'utf8',flag:'wx'})
  await fs.rename(temporary, journalPath)
}

function applyDocumentChanges(content: string, document: ProjectMigrationDocumentPlan,
  targets: ReadonlyMap<string, string>): string {
  // Equal bytes at a different offset may be prose or a fenced example.
  // Rebind every planned change to a real image and its own approved copy.
  const references = parseMarkdownImageReferences(content, document.absolutePath)
  const byId = new Map(references.map(ref => [ref.referenceId, ref]))
  const unique = new Map<number, ProjectMigrationReferenceChange>()
  for (const change of document.changes) {
    const ref = byId.get(change.referenceId)
    const target = ref?.resolved.fsPath && targets.get(normalizeLocalPathForKey(ref.resolved.fsPath))
    if (!ref || !target || change.documentAbsolutePath !== document.absolutePath ||
        change.documentRelativePath !== document.relativePath || change.syntax !== ref.syntax ||
        change.start !== ref.destinationStart || change.end !== ref.destinationEnd || change.oldDestination !== ref.rawDestination ||
        change.newDestination !== relocatedImageDestination(content, ref, buildRelativeDestination(document.absolutePath, target))) {
      throw Error('REFERENCE_PLAN_MISMATCH:' + change.referenceId)
    }
    const previous = unique.get(change.start)
    if (change.end !== change.start + change.oldDestination.length || !change.oldDestination ||
        (previous && (change.oldDestination !== previous.oldDestination || change.newDestination !== previous.newDestination))) {
      throw Error('INVALID_SPAN:'+change.referenceId)
    }
    unique.set(change.start,change)
  }
  const output = applySourcePatches(content,Array.from(unique.values(),c=>({start:c.start,before:c.oldDestination,after:c.newDestination})))
  const written = parseMarkdownImageReferences(output, document.absolutePath)
  if (written.length !== references.length || references.some((ref, index) => {
    const next = written[index]
    const target = ref.resolved.fsPath && targets.get(normalizeLocalPathForKey(ref.resolved.fsPath))
    if (ref.syntax !== next.syntax || ref.altText !== next.altText) return true
    return target ? !next.resolved.fsPath || normalizeLocalPathForKey(next.resolved.fsPath) !== normalizeLocalPathForKey(target)
      : ref.rawDestination !== next.rawDestination
  })) throw Error('REFERENCE_READBACK_MISMATCH:' + document.relativePath)
  return output
}

function documentHash(text: string) { return createHash('sha256').update(text).digest('hex') }

async function replaceProjectDocument(file: string, before: string, content: string, open?: (file:string)=>boolean, guard?: ProjectMigrationGuard) {
  const temp = file+'.inkchapter-tmp-'+randomBytes(12).toString('hex')
  await migrationPathExists(file)
  guard?.check()
  await fs.writeFile(temp,content,{encoding:'utf8',flag:'wx'})
  try {
    await checkMigrationFile(temp,documentHash(content),'STAGING_CHANGED')
    await checkMigrationFile(file,before,'DOCUMENT_CHANGED')
    if (open && open(file) !== false) throw Error('DOCUMENT_OPEN')
    guard?.check()
    await fs.rename(temp,file)
  } finally { await fs.unlink(temp).catch(()=>undefined) }
}

function validJournal(j: ProjectMigrationJournal, file: string): boolean {
  const child = (root:string, item:string) => path.isAbsolute(item) && path.resolve(root) !== path.resolve(item) &&
    isInsideOrEqual(root,item) && !path.relative(root,item).split(path.sep).includes('..')
  const hash = (s:string) => /^[a-f0-9]{64}$/.test(s)
  return !!j && j.schemaVersion === 1 && /^projmig_\d+_\d+(?:_[a-f0-9]+)?$/.test(j.operationId) &&
    path.basename(file) === 'project-migration-'+j.operationId+'.json' &&
    path.isAbsolute(j.projectRoot) && (j.assetRoot === j.projectRoot || child(j.projectRoot,j.assetRoot)) && child(j.projectRoot,j.targetRoot) &&
    Array.isArray(j.files) && j.files.every(f=> child(j.assetRoot,f.sourceAbsolutePath) &&
      !isInsideOrEqual(j.targetRoot,f.sourceAbsolutePath) && child(j.targetRoot,f.targetAbsolutePath) && hash(f.sha256)) &&
    Array.isArray(j.documents) && j.documents.every(d=> child(j.projectRoot,d.absolutePath) && /\.md$/i.test(d.absolutePath) &&
      path.resolve(j.projectRoot,d.relativePath) === d.absolutePath && hash(d.originalHash) &&
      d.backupPath === path.join(path.dirname(file),j.operationId,'documents',documentHash(d.relativePath).slice(0,16)+'.md'))
}

async function checkProjectDocuments(j: ProjectMigrationJournal, open?: (file:string)=>boolean) {
  for (const doc of j.documents) {
    if (doc.state !== 'written') continue
    if (!doc.writtenHash || (open && open(doc.absolutePath) !== false)) throw Error('DOCUMENT_OPEN_OR_UNKNOWN:'+doc.relativePath)
    await checkMigrationFile(doc.absolutePath,doc.writtenHash,'DOCUMENT_CHANGED_SINCE_MIGRATION:'+doc.relativePath)
    await checkMigrationFile(doc.backupPath,doc.originalHash,'BACKUP_CHANGED:'+doc.relativePath)
  }
}

export async function executeProjectImageMigration(
  plan: ProjectMigrationPlan,
  options: ExecuteProjectMigrationOptions,
): Promise<ExecuteProjectMigrationResult> {
  if (!plan.ok) {
    return { ok: false, journal: null, journalPath: null, error: plan.problems.join(',') || 'PLAN_NOT_READY' }
  }
  // A caller may replace its preview while asynchronous I/O is in flight.
  plan = { ...plan, operations: plan.operations.map(op => ({ ...op })),
    documents: plan.documents.map(doc => ({ ...doc, changes: doc.changes.map(change => ({ ...change })) })) }
  const now = options.now ?? new Date()
  const operationId = `projmig_${now.getTime()}_${process.pid}_`+randomBytes(8).toString('hex')
  const journalPath = path.join(options.backupDir, `project-migration-${operationId}.json`)
  const operationBackupDir = path.join(options.backupDir, operationId)
  const journal: ProjectMigrationJournal = {
    schemaVersion: 1,
    operationId,
    projectRoot: plan.projectRoot,
    assetRoot: plan.assetRoot,
    targetRoot: plan.targetRoot,
    status: 'in-progress',
    createdAt: now.toISOString(),
    error: null,
    sourcesCleaned: false,
    files: plan.operations.map(operation => ({
      sourceAbsolutePath: operation.sourceAbsolutePath,
      targetAbsolutePath: operation.targetAbsolutePath,
      sha256: operation.sha256,
      state: 'pending',
    })),
    documents: plan.documents.map(document => ({
      relativePath: document.relativePath,
      absolutePath: document.absolutePath,
      backupPath: path.join(operationBackupDir, 'documents', `${createHash('sha256').update(document.relativePath).digest('hex').slice(0, 16)}.md`),
      originalHash: document.sha256,
      writtenHash: null,
      state: 'pending',
    })),
  }
  if (!validJournal(journal,journalPath)) return {ok:false,journal:null,journalPath:null,error:'INVALID_PLAN'}
  const guard = options.guard
  try {
    await guard?.prepare('start')
    guard?.check()
  } catch (error) {
    return {ok:false,journal:null,journalPath:null,error:error instanceof Error ? error.message : 'DENIED'}
  }
  await writeJournal(journalPath, journal)

  try {
    // 1. 文档必须未被修改且未在编辑器打开。
    for (const document of plan.documents) {
      if (options.isDocumentOpen && options.isDocumentOpen(document.absolutePath) !== false) throw new Error(`DOCUMENT_OPEN:${document.relativePath}`)
      await checkMigrationFile(document.absolutePath, document.sha256, 'DOCUMENT_CHANGED:' + document.relativePath)
    }

    // 2. 备份文档。
    for (const document of journal.documents) {
      await guard?.prepare('backup')
      await copyMigrationFile(document.absolutePath, document.backupPath, document.originalHash, guard?.check)
    }
    await writeJournal(journalPath, journal)

    // 3. 复制文件（先复制，后改写文档）。
    for (let index = 0; index < plan.operations.length; index++) {
      const operation = plan.operations[index]
      const record = journal.files[index]
      const exists = await migrationPathExists(operation.targetAbsolutePath)
      if (exists) {
        const existing = await sha256File(operation.targetAbsolutePath)
        if (existing.sha256 !== operation.sha256) throw new Error(`TARGET_CONFLICT:${operation.targetRelativePath}`)
        record.state = 'skipped'
        continue
      }
      await guard?.prepare('copy')
      await copyMigrationFile(operation.sourceAbsolutePath,operation.targetAbsolutePath,operation.sha256,guard?.check)
      record.state = 'copied'
    }
    await writeJournal(journalPath, journal)

    // A skipped, identical destination does not prove that its source is unchanged.
    for (const record of journal.files) {
      await checkMigrationFile(record.sourceAbsolutePath, record.sha256, 'SOURCE_CHANGED')
      await checkMigrationFile(record.targetAbsolutePath, record.sha256, 'TARGET_CHANGED')
    }

    // 4. 改写文档。
    const targets = new Map(journal.files.map(file => [normalizeLocalPathForKey(file.sourceAbsolutePath), file.targetAbsolutePath]))
    for (const documentPlan of plan.documents) {
      const record = journal.documents.find(item => item.relativePath === documentPlan.relativePath)
      if (!record) continue
      const current = await fs.readFile(record.backupPath, 'utf8')
      if (documentHash(current) !== record.originalHash) throw Error('BACKUP_CHANGED:'+record.relativePath)
      const output = applyDocumentChanges(current, documentPlan, targets)
      await guard?.prepare('rewrite')
      await replaceProjectDocument(record.absolutePath,record.originalHash,output,options.isDocumentOpen,guard)
      record.state = 'written'
      record.writtenHash = documentHash(output)
      await checkMigrationFile(record.absolutePath,record.writtenHash,'DOCUMENT_WRITE_FAILED')
    }
    await writeJournal(journalPath, journal)

    // 5. 核验每条新引用都能解析到真实文件。
    const expectedTargets = new Map(journal.files.map(item => [path.resolve(item.targetAbsolutePath).toLowerCase(), item.sha256]))
    const checked = new Set<string>()
    for (const documentPlan of plan.documents) {
      for (const change of documentPlan.changes) {
        const resolved = resolveImageDestination(change.newDestination, path.dirname(documentPlan.absolutePath))
        const digest = resolved.fsPath && expectedTargets.get(path.resolve(resolved.fsPath).toLowerCase())
        if (!resolved.fsPath || !digest) throw Error('REFERENCE_TARGET_MISSING:' + change.referenceId)
        if (!checked.has(resolved.fsPath)) {
          await checkMigrationFile(resolved.fsPath, digest, 'REFERENCE_TARGET_CHANGED:' + change.referenceId)
          checked.add(resolved.fsPath)
        }
      }
    }

    journal.status = 'applied'
    await writeJournal(journalPath, journal)
    return { ok: true, journal, journalPath }
  } catch (error) {
    const recovery = await restoreProject(journal,journalPath,options.isDocumentOpen,guard)
    if (!recovery.ok) journal.status = 'failed'
    journal.error = error instanceof Error ? error.message : String(error)
    await writeJournal(journalPath, journal)
    return { ok: false, journal, journalPath, error: journal.error }
  }
}

export interface RollbackProjectMigrationResult {
  ok: boolean
  restoredDocuments: number
  removedTargets: number
  error?: string
}

// Ordinary downloads, linked thumbnails and reference definitions can keep
// an asset live without contributing any image occurrences to the index.
function linksToRemovedAsset(text: string, file: string, removing: ReadonlySet<string>): boolean {
  const dir = path.dirname(file)
  const used = (raw: string) => {
    // Preserve literal '#' filenames as well as URLs with a query or fragment.
    // Strip URL suffixes before decoding so %23 is still part of the file name.
    for (const candidate of new Set([raw, raw.split(/[?#]/, 1)[0]])) {
      const target = resolveImageDestination(candidate, dir).fsPath
      if (target && removing.has(normalizeLocalPathForKey(target))) return true
    }
    return false
  }
  const literals = computeMarkdownLiteralRanges(text)
  for (const def of collectReferenceDefinitions(text, literals).values()) {
    if (used(def.destination)) return true
  }
  for (const link of text.includes('](') ? parseDocumentInlineLinks(text) : []) {
    if (!isSourceRangeLiteral(literals, link.tokenStart, link.tokenStart + 1) && used(link.target)) return true
  }
  const anchors = /<a\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi
  for (const tag of text.matchAll(anchors)) {
    if (isSourceRangeLiteral(literals, tag.index!, tag.index! + tag[0].length)) continue
    for (const attr of tag[0].matchAll(/\s+href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
      if (used(decodeHtmlEntities(attr[1] ?? attr[2] ?? attr[3]))) return true
    }
  }
  return false
}

// The journal lists only documents rewritten at migration time. A new or
// previously unrelated document can start using either copy afterwards.
async function checkRemovalReferences(journal: ProjectMigrationJournal, paths: string[],
  restoring: boolean, open?: (file: string) => boolean): Promise<void> {
  if (!paths.length) return
  const removing = new Set(paths.map(normalizeLocalPathForKey))
  const scan = await scanProjectImages({ projectRoot: journal.projectRoot, checkRemovalReferences: true,
    assetRoot: restoring ? journal.targetRoot : journal.assetRoot })
  if (!scan.ok || scan.truncated) throw Error('REFERENCE_SCAN_INCOMPLETE')
  const restoringDocs = new Map(journal.documents.filter(doc => restoring && doc.state === 'written')
    .map(doc => [normalizeLocalPathForKey(doc.absolutePath), doc]))
  for (const doc of scan.documents) {
    if (open && open(doc.absolutePath) !== false) throw Error('DOCUMENT_OPEN_OR_UNKNOWN:' + doc.relativePath)
    const original = restoringDocs.get(normalizeLocalPathForKey(doc.absolutePath))
    let text = doc.content
    let references = doc.references
    if (original) {
      // Evaluate what will remain after rollback, relative to the real document.
      if (doc.sha256 !== original.writtenHash) throw Error('DOCUMENT_CHANGED_SINCE_MIGRATION:' + doc.relativePath)
      text = await fs.readFile(original.backupPath, 'utf8')
      if (documentHash(text) !== original.originalHash) throw Error('BACKUP_CHANGED:' + doc.relativePath)
      references = parseMarkdownImageReferences(text, doc.absolutePath)
    }
    if (references.some(ref => ref.resolved.fsPath && removing.has(normalizeLocalPathForKey(ref.resolved.fsPath))) ||
        linksToRemovedAsset(text, doc.absolutePath, removing)) {
      throw Error('IMAGE_STILL_REFERENCED:' + doc.relativePath)
    }
  }
}

async function restoreProject(journal: ProjectMigrationJournal, journalPath:string, open?: (file:string)=>boolean, guard?: ProjectMigrationGuard) {
  let restoredDocuments = 0, removedTargets = 0
  try {
    await checkProjectDocuments(journal,open)
    const assets = journal.files.filter(file => file.state === 'copied' || file.state === 'skipped')
    // No mutation until every document, backup and surviving copy agrees.
    for (const file of assets) {
      if (await migrationPathExists(file.sourceAbsolutePath)) await checkMigrationFile(file.sourceAbsolutePath,file.sha256,'SOURCE_CHANGED')
      await checkMigrationFile(file.targetAbsolutePath,file.sha256,'TARGET_CHANGED')
    }
    const copied = assets.filter(file => file.state === 'copied').map(file => file.targetAbsolutePath)
    await checkRemovalReferences(journal, copied, true, open)
    for (const file of assets) {
      if (!await migrationPathExists(file.sourceAbsolutePath)) {
        await guard?.prepare('restore')
        await copyMigrationFile(file.targetAbsolutePath,file.sourceAbsolutePath,file.sha256,guard?.check)
      }
    }
    for (const doc of journal.documents) {
      if (doc.state !== 'written' || !doc.writtenHash) continue
      const content = await fs.readFile(doc.backupPath,'utf8')
      if (documentHash(content) !== doc.originalHash) throw Error('BACKUP_CHANGED:'+doc.relativePath)
      await guard?.prepare('restore')
      await replaceProjectDocument(doc.absolutePath,doc.writtenHash,content,open,guard)
      await checkMigrationFile(doc.absolutePath,doc.originalHash,'RESTORE_FAILED:'+doc.relativePath)
      doc.state = 'restored'
      restoredDocuments++
    }
    // Restoring documents and assets may have taken time; re-read before unlink.
    if (restoredDocuments) await checkRemovalReferences(journal, copied, false, open)
    for (const file of assets) {
      if (file.state !== 'copied') continue
      await guard?.prepare('remove')
      await checkMigrationFile(file.sourceAbsolutePath,file.sha256,'SOURCE_CHANGED')
      await checkMigrationFile(file.targetAbsolutePath,file.sha256,'TARGET_CHANGED')
      guard?.check()
      await fs.unlink(file.targetAbsolutePath)
      file.state = 'failed'
      removedTargets++
    }
    journal.status = 'rolled-back'
    journal.error = null
    await writeJournal(journalPath,journal)
    return {ok:true,restoredDocuments,removedTargets}
  } catch (error) {
    return {ok:false,restoredDocuments,removedTargets,error:error instanceof Error ? error.message : String(error)}
  }
}

export async function rollbackProjectImageMigration(journalPath: string, isDocumentOpen?: (file:string)=>boolean, guard?: ProjectJournalGuard): Promise<RollbackProjectMigrationResult> {
  try {
    const journal = await readProjectJournal(journalPath,guard)
    if (!validJournal(journal,journalPath) || journal.status !== 'applied' ||
        journal.documents.some(doc=>doc.state !== 'written') || journal.files.some(f=>!['copied','skipped'].includes(f.state))) throw Error('INVALID_JOURNAL')
    return await restoreProject(journal,journalPath,isDocumentOpen,guard)
  } catch (error) {
    return {ok:false,restoredDocuments:0,removedTargets:0,error:error instanceof Error ? error.message : String(error)}
  }
}

export interface CleanupProjectSourcesResult {
  ok: boolean
  removed: number
  skipped: number
  error?: string
}

/**
 * 显式清理迁移前的旧文件：只有目标存在且哈希一致才删除源文件。
 * 必须在迁移成功且用户确认后调用。
 */
export async function cleanupProjectImageSources(journalPath: string, isDocumentOpen?: (file:string)=>boolean, guard?: ProjectJournalGuard): Promise<CleanupProjectSourcesResult> {
  let removed = 0, skipped = 0
  try {
    const journal = await readProjectJournal(journalPath,guard)
    if (!validJournal(journal,journalPath) || journal.status !== 'applied' || journal.documents.some(d=>d.state !== 'written') ||
        journal.files.some(f=>!['copied','skipped'].includes(f.state))) throw Error('JOURNAL_NOT_APPLIED')
    if (journal.sourcesCleaned) return {ok:true,removed,skipped:journal.files.length}
    await checkProjectDocuments(journal,isDocumentOpen)
    const originals: ProjectMigrationJournalFile[] = []
    for (const file of journal.files) {
      await checkMigrationFile(file.targetAbsolutePath,file.sha256,'TARGET_CHANGED')
      if (!await migrationPathExists(file.sourceAbsolutePath)) { skipped++; continue }
      await checkMigrationFile(file.sourceAbsolutePath,file.sha256,'SOURCE_CHANGED')
      originals.push(file)
    }
    await checkRemovalReferences(journal, originals.map(file => file.sourceAbsolutePath), false, isDocumentOpen)
    for (const file of originals) {
      await guard?.prepare('remove')
      await checkMigrationFile(file.targetAbsolutePath,file.sha256,'TARGET_CHANGED')
      await checkMigrationFile(file.sourceAbsolutePath,file.sha256,'SOURCE_CHANGED')
      guard?.check()
      await fs.unlink(file.sourceAbsolutePath)
      removed++
    }
    journal.sourcesCleaned = true
    await writeJournal(journalPath,journal)
    return {ok:true,removed,skipped}
  } catch (error) {
    return {ok:false,removed,skipped,error:error instanceof Error ? error.message : String(error)}
  }
}
