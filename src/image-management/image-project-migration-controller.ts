import * as fs from 'fs'
import * as path from 'path'
import {
  cleanupProjectImageSources,
  executeProjectImageMigration,
  planProjectImageMigration,
  rollbackProjectImageMigration,
  type ProjectMigrationPlan,
} from './image-project-migration'

export interface OpenDocumentSnapshot {
  complete: boolean
  paths: readonly string[]
}

type WorkspaceNode = {
  type?: string
  state?: { path?: unknown }
  parent?: WorkspaceNode | null
  children?: unknown
}

/** Read the workspace tree without assuming that activeFile lists every open tab. */
export function collectOpenDocumentSnapshot(workspace: unknown): OpenDocumentSnapshot {
  const source = workspace as {
    activeFile?: unknown
    activeLeaf?: WorkspaceNode | null
    rootSplit?: WorkspaceNode | null
  } | null
  const paths = new Set<string>()
  const add = (value: unknown) => {
    if (typeof value === 'string' && path.isAbsolute(value) && /\.(?:md|markdown|mdown)$/i.test(value)) {
      paths.add(path.resolve(value))
    }
  }
  add(source?.activeFile)
  let root = source?.rootSplit ?? source?.activeLeaf ?? null
  const ancestry = new Set<WorkspaceNode>()
  while (root?.parent && !ancestry.has(root.parent)) {
    ancestry.add(root)
    root = root.parent
  }
  if (!root) return { complete: source?.activeFile == null, paths: [...paths] }
  let complete = true
  const seen = new Set<WorkspaceNode>()
  const visit = (value: unknown) => {
    if (!value || typeof value !== 'object') return
    const node = value as WorkspaceNode
    if (seen.has(node)) return
    seen.add(node)
    add(node.state?.path)
    if (node.children === undefined) {
      if (node.type === 'tabs' || node.type === 'split') complete = false
      return
    }
    if (!Array.isArray(node.children)) {
      complete = false
      return
    }
    for (const child of node.children) visit(child)
  }
  visit(root)
  return { complete, paths: [...paths] }
}

export interface ProjectMigrationControllerHost {
  pickDirectory(description: string, initialDirectory?: string): Promise<string | null>
  begin?(): { progress(text:string):void; close():void }
  confirm(message: string): boolean
  notify(message: string, kind?: 'info' | 'error'): void
  backupRoot: string | null
  initialProjectRoot(): string | null
  openDocuments(): OpenDocumentSnapshot
  protectedDocument?(file: string): boolean
}

export type ProjectMigrationRunResult =
  | { status: 'applied'; journalPath: string; plan: ProjectMigrationPlan }
  | { status: 'cancelled' | 'blocked' | 'failed'; reason: string; plan?: ProjectMigrationPlan }

function pathKey(value: string): string {
  const resolved = path.resolve(value).replace(/\\/g, '/')
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate))
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
}

export class ImageProjectMigrationController {
  private running = false
  private journalPath: string | null = null

  constructor(private readonly host: ProjectMigrationControllerHost) {}

  get lastJournalPath(): string | null { return this.journalPath }

  private async resolveJournalPath(): Promise<string | null> {
    if (this.journalPath) return this.journalPath
    const root = this.host.backupRoot
    if (!root) return null
    try {
      const entries = await fs.promises.readdir(root, { withFileTypes: true })
      const candidates: Array<{ file: string; createdAt: number }> = []
      for (const entry of entries) {
        if (!entry.isFile() || entry.isSymbolicLink() || !/^project-migration-projmig_\d+_\d+(?:_[a-f0-9]+)?\.json$/.test(entry.name)) continue
        const file = path.join(root, entry.name)
        const stat = await fs.promises.lstat(file)
        if (!stat.isFile() || stat.isSymbolicLink()) continue
        const parsed = JSON.parse(await fs.promises.readFile(file, 'utf8')) as { status?: unknown; createdAt?: unknown }
        if (parsed.status !== 'applied') continue
        const createdAt = typeof parsed.createdAt === 'string' ? Date.parse(parsed.createdAt) : Number.NaN
        candidates.push({ file, createdAt: Number.isFinite(createdAt) ? createdAt : stat.mtimeMs })
      }
      candidates.sort((a, b) => b.createdAt - a.createdAt || b.file.localeCompare(a.file))
      this.journalPath = candidates[0]?.file ?? null
      return this.journalPath
    } catch { return null }
  }

  private documentsAreClosed(plan: ProjectMigrationPlan): boolean {
    const open = this.host.openDocuments()
    if (!open.complete) {
      this.host.notify('无法可靠核对全部打开文档，已停止项目迁移。请关闭项目文档后从全局命令重试。', 'error')
      return false
    }
    const known = new Set(open.paths.map(pathKey))
    const blocked = plan.documents.filter(document => known.has(pathKey(document.absolutePath)) || this.host.protectedDocument?.(document.absolutePath))
    if (blocked.length) {
      this.host.notify(`有 ${blocked.length} 篇文档仍打开或有未解决的恢复记录，已停止迁移。请处理后重试。`, 'error')
      return false
    }
    return true
  }

  async migrate(): Promise<ProjectMigrationRunResult> {
    if (this.running) return { status: 'blocked', reason: 'TASK_RUNNING' }
    this.running = true
    let task: ReturnType<NonNullable<typeof this.host.begin>> | undefined
    try {
      if (!this.host.backupRoot) {
        this.host.notify('无法确定墨章私有备份目录，未执行项目迁移。', 'error')
        return { status: 'blocked', reason: 'BACKUP_ROOT_UNAVAILABLE' }
      }
      const projectRoot = await this.host.pickDirectory('选择包含 Markdown 文档的项目根目录', this.host.initialProjectRoot() ?? undefined)
      if (!projectRoot) return { status: 'cancelled', reason: 'PROJECT_NOT_SELECTED' }
      const assetRoot = await this.host.pickDirectory('选择当前图片资源根目录', projectRoot)
      if (!assetRoot) return { status: 'cancelled', reason: 'ASSET_ROOT_NOT_SELECTED' }
      const targetRoot = await this.host.pickDirectory('选择项目内的新图库目录', projectRoot)
      if (!targetRoot) return { status: 'cancelled', reason: 'TARGET_NOT_SELECTED' }
      if (!inside(projectRoot, assetRoot) || !inside(projectRoot, targetRoot) || pathKey(projectRoot) === pathKey(targetRoot)) {
        this.host.notify('旧资源根和目标图库都必须位于项目目录内，且目标不能是项目根。', 'error')
        return { status: 'blocked', reason: 'DIRECTORY_OUTSIDE_PROJECT' }
      }
      const targetDirectory = path.relative(projectRoot, targetRoot).replace(/\\/g, '/')
      task = this.host.begin?.()
      const plan = await planProjectImageMigration({ projectRoot, assetRoot, targetDirectory })
      if (!plan.ok) {
        this.host.notify(`项目迁移预检未通过：${plan.problems.slice(0, 4).join('；') || '未知问题'}`, 'error')
        return { status: 'failed', reason: 'PLAN_REJECTED', plan }
      }
      if (!this.documentsAreClosed(plan)) return { status: 'blocked', reason: 'DOCUMENT_OPEN_OR_UNKNOWN', plan }
      const summary = `将复制 ${plan.summary.filesToCopy} 个文件，跳过 ${plan.summary.filesSkipped} 个相同文件，改写 ${plan.summary.documents} 篇文档中的 ${plan.summary.references} 处引用。\n\n目标：${plan.targetRoot}\n\n执行前会写入可回滚备份。继续？`
      if (!this.host.confirm(summary) || !this.documentsAreClosed(plan)) {
        return { status: 'cancelled', reason: 'USER_CANCELLED_OR_DOCUMENT_OPEN', plan }
      }
      task?.progress('正在备份并迁移项目图库')
      const result = await executeProjectImageMigration(plan, {
        backupDir: this.host.backupRoot,
        isDocumentOpen: file => {
          const open = this.host.openDocuments()
          return !!this.host.protectedDocument?.(file) || !open.complete || open.paths.some(item => pathKey(item) === pathKey(file))
        },
      })
      if (!result.ok || !result.journalPath) {
        this.host.notify(`项目迁移未完成：${result.error ?? '执行失败'}。原文档不会被当作成功迁移。`, 'error')
        return { status: 'failed', reason: result.error ?? 'EXECUTION_FAILED', plan }
      }
      this.journalPath = result.journalPath
      this.host.notify(`项目迁移完成：${plan.summary.documents} 篇文档、${plan.summary.references} 处引用。可使用“回滚上次项目图库迁移”恢复。`)
      return { status: 'applied', journalPath: result.journalPath, plan }
    } catch (error) {
      this.host.notify('项目迁移中断，请检查目录权限和备份记录。', 'error')
      return { status: 'failed', reason: String(error) }
    } finally {
      task?.close()
      this.running = false
    }
  }

  async rollbackLast(): Promise<boolean> {
    const journalPath = this.running ? null : await this.resolveJournalPath()
    if (this.running || !journalPath) {
      this.host.notify(this.running ? '项目图片任务正在运行。' : '没有找到可回滚的项目迁移记录。')
      return false
    }
    if (!this.host.confirm('回滚上次项目图库迁移？迁移后又被修改的文件会被保留并报告冲突。')) return false
    const open = () => {
      const snapshot = this.host.openDocuments()
      return { snapshot, set: new Set(snapshot.paths.map(pathKey)) }
    }
    const result = await rollbackProjectImageMigration(journalPath, file => {
      const state = open()
      return !!this.host.protectedDocument?.(file) || !state.snapshot.complete || state.set.has(pathKey(file))
    })
    if (!result.ok) {
      this.host.notify(`回滚未完成：${result.error ?? '未知错误'}`, 'error')
      return false
    }
    this.journalPath = null
    this.host.notify(`已回滚 ${result.restoredDocuments} 篇文档；迁移目标文件按日志安全处理。`)
    return true
  }

  async cleanupLast(): Promise<boolean> {
    const journalPath = this.running ? null : await this.resolveJournalPath()
    if (this.running || !journalPath) {
      this.host.notify(this.running ? '项目图片任务正在运行。' : '没有找到可清理的项目迁移记录。')
      return false
    }
    if (!this.host.confirm('删除上次迁移中已经确认无引用的旧图片？该操作会再次扫描项目；有引用、变化或打开文档时会拒绝。')) return false
    const result = await cleanupProjectImageSources(journalPath, file => {
      const snapshot = this.host.openDocuments()
      return !!this.host.protectedDocument?.(file) || !snapshot.complete || snapshot.paths.some(item => pathKey(item) === pathKey(file))
    })
    if (!result.ok) {
      this.host.notify(`旧资源清理未完成：${result.error ?? '未知错误'}`, 'error')
      return false
    }
    this.host.notify(`已清理 ${result.removed} 个确认无引用的旧图片，跳过 ${result.skipped} 个无需删除的文件。`)
    return true
  }
}
