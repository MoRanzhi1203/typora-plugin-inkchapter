/**
 * V5.1 — 当前文档图片批量操作执行器。
 *
 * 约束：
 * - 预检（preview）只读；执行前必须 `confirm` 返回 true。
 * - 默认**不改写 Markdown**：上传/下载只落盘/登记；引用改写是独立操作。
 * - 同一目标只处理一次（去重）；失败不中断其它项。
 * - 结果如实区分复用（REUSED_*）与新传输（UPLOADED_NEW / DOWNLOADED_NEW）。
 */

import { verifyLocalLocationContent, type ImageAssetRecord } from './image-asset-index'
import type { MarkdownImageReference } from './image-asset-model'
import { isPermanentLocalLocation, parseMarkdownImageReferences } from './image-asset-model'
import type { ImageSettings } from './image-settings'
import {
  buildDocumentImageBatchPreview,distinctTransfers,
  canExecuteDocumentImageBatch,
  type BatchImageReference,
  type BatchReferenceKnowledge,
  type DocumentImageBatchPreview,
} from './document-image-batch'

export type DocumentImageBatchKind = 'upload' | 'download' | 'dual-link'

export interface DocumentImageBatchUploadResult {
  ok: boolean
  resultKind?: string
  message?: string
}

export interface DocumentImageBatchDownloadResult {
  ok: boolean
  resultKind?: string
  message?: string
}

export interface DocumentImageBatchContext {
  documentPath: string
  projectDirectory: string | null
  settings: ImageSettings
  current: () => boolean
}

/** Limit disk reads to assets referenced by this document. An index entry or
 * a disposable cache file alone cannot satisfy a permanent local copy. */
export async function verifiedBatchLocations(assets: readonly ImageAssetRecord[], urls: ReadonlySet<string>,
  current: () => boolean): Promise<Map<string, BatchReferenceKnowledge>> {
  const found = new Map<string, BatchReferenceKnowledge>()
  const seen = new Map<string, string>()
  for (const asset of assets) {
    const links = asset.locations.filter(loc => loc.type === 'github' && urls.has(loc.locator) &&
      loc.availability === 'available' && loc.sha256 === asset.sha256)
    if (!links.length) continue
    let local = false
    for (const candidate of asset.locations) {
      if (!isPermanentLocalLocation(candidate) || candidate.availability !== 'available' ||
        candidate.sha256 !== asset.sha256) continue
      if (!current()) return new Map()
      if (await verifyLocalLocationContent(candidate) === 'verified') { local = true; break }
    }
    for (const {locator} of links) {
      const previous = seen.get(locator)
      if (previous && previous !== asset.sha256) { found.set(locator, 'unknown'); continue }
      if (!previous) {
        seen.set(locator, asset.sha256)
        found.set(locator, local ? 'both' : 'remote-verified')
      }
    }
  }
  return found
}

export interface DocumentImageBatchDeps {
  getMarkdown: () => string | null
  getDocumentPath: () => string | null
  getGeneration?: () => number
  getRevision?: () => number
  canTransfer?: () => boolean
  getUploadSignal?: () => AbortSignal
  getSettings: () => ImageSettings
  /** 当前文档生效资源目录（绝对路径）；无文档时为 null。 */
  resolveProjectDirectory: (settings: ImageSettings) => string | null
  /** 资产知识：rawDestination → 已验证的本地/远程状态。 */
  getAssetKnowledge: () => ReadonlyMap<string, BatchReferenceKnowledge>
  verifyLocations?: (urls: ReadonlySet<string>, current: () => boolean) => Promise<ReadonlyMap<string, BatchReferenceKnowledge>>
  upload: (filePath: string, context: DocumentImageBatchContext) => Promise<DocumentImageBatchUploadResult>
  download: (url: string, context: DocumentImageBatchContext) => Promise<DocumentImageBatchDownloadResult>
  confirm: (message: string) => boolean
  notify?: (message: string, kind: 'info' | 'error') => void
}

export interface DocumentImageBatchRunResult {
  kind: DocumentImageBatchKind
  preview: DocumentImageBatchPreview
  attempted: number
  reused: number
  transferred: number
  failed: number
  cancelled: boolean
  blockedReason?: string
}

function buildReferences(images: readonly MarkdownImageReference[], knowledge: ReadonlyMap<string, BatchReferenceKnowledge>, missing?: ReadonlySet<string>): BatchImageReference[] {
  const refs: BatchImageReference[] = []
  for (const { resolved } of images) {
    const remote = resolved.remoteUrl
    // Keep every occurrence in the overview. Only file and HTTP(S) targets can transfer.
    const isRemote = !!remote && /^https?:\/\//i.test(remote)
    const rawDestination = remote ?? resolved.raw
    refs.push({ rawDestination, isRemote, isLocal: !remote && !!resolved.fsPath, localExists: resolved.fsPath && missing?.has(resolved.fsPath) ? false : null,
      assetKnown: knowledge.get(rawDestination) ?? 'unknown' })
  }
  return refs
}

export class DocumentImageBatchService {
  constructor(private readonly deps: DocumentImageBatchDeps) {}

  preview(kind: DocumentImageBatchKind, images = parseMarkdownImageReferences(this.deps.getMarkdown() ?? '', this.deps.getDocumentPath() ?? ''), missing?: ReadonlySet<string>): DocumentImageBatchPreview {
    const settings = this.deps.getSettings()
    return buildDocumentImageBatchPreview({
      references: buildReferences(images, this.deps.getAssetKnowledge(), missing),
      settings,
      projectDirectory: this.deps.resolveProjectDirectory(settings),
      uploadAvailable: settings.uploadService === 'github',
    })
  }

  /**
   * 双链补齐按缺失方向传输，正文引用保持原样。
   */
  async run(kind: DocumentImageBatchKind): Promise<DocumentImageBatchRunResult> {
    const documentPath = this.deps.getDocumentPath()
    const signal = kind === 'download' ? undefined : this.deps.getUploadSignal?.()
    const generation = this.deps.getGeneration?.()
    const revision = this.deps.getRevision?.()
    const markdown = this.deps.getMarkdown()
    const settings = this.deps.getSettings()
    const policy = JSON.stringify(settings)
    const projectDirectory = documentPath ? this.deps.resolveProjectDirectory(settings) : null
    const refs = buildReferences(parseMarkdownImageReferences(markdown ?? '', documentPath ?? ''), this.deps.getAssetKnowledge())
    const current = () => {
      if (signal?.aborted || this.deps.canTransfer?.() === false || documentPath !== this.deps.getDocumentPath() ||
          generation !== this.deps.getGeneration?.() || revision !== this.deps.getRevision?.() ||
          markdown !== this.deps.getMarkdown()) return false
      const live = this.deps.getSettings()
      return policy === JSON.stringify(live) && projectDirectory === this.deps.resolveProjectDirectory(live)
    }
    if (this.deps.verifyLocations && kind !== 'upload' && settings.enabled && documentPath && current()) {
      const urls = new Set(refs.filter(r => r.isRemote).map(r => r.rawDestination))
      if (urls.size) {
        const verified = await this.deps.verifyLocations(urls, current)
        for (const ref of refs) if (ref.isRemote) ref.assetKnown = verified.get(ref.rawDestination) ?? 'unknown'
      }
    }
    const preview = buildDocumentImageBatchPreview({references: refs, settings, projectDirectory,
      uploadAvailable: settings.uploadService === 'github'})
    const base: DocumentImageBatchRunResult = {
      kind,
      preview,
      attempted: 0,
      reused: 0,
      transferred: 0,
      failed: 0,
      cancelled: false,
    }
    const stale = () => {
      if (signal?.aborted) return { ...base, cancelled: true, blockedReason: 'UPLOAD_CANCELLED' }
      this.deps.notify?.('文档、锁定状态或图片设置已变化，已取消剩余任务；已完成的传输保留。', 'error')
      return { ...base, cancelled: true, blockedReason: 'STALE_DOCUMENT' }
    }
    if (!documentPath || markdown == null || !settings.enabled) {
      this.deps.notify?.('请先保存当前文档并启用图片管理。', 'error')
      return { ...base, blockedReason: 'UNAVAILABLE' }
    }
    if (!current()) return stale()
    const context = { documentPath, projectDirectory, settings, current }
    const work = kind === 'dual-link' ? preview.pendingUploadCount + preview.pendingDownloadCount
      : kind === 'upload' ? preview.pendingUploadCount : preview.pendingDownloadCount
    if (work === 0) {
      this.deps.notify?.(
        kind === 'dual-link' ? '没有待补齐的双链' : kind === 'upload' ? '没有待上传的本地图片' : '没有待下载的远程图片',
        'info',
      )
      return base
    }
    if (!this.deps.confirm(this.confirmMessage(kind, preview))) {
      return { ...base, cancelled: true }
    }
    const verdict = canExecuteDocumentImageBatch({ ...preview, blockedReasons: preview.blockedReasons.filter(reason =>
      !(kind === 'download' && reason === 'UPLOAD_UNAVAILABLE') && !(kind === 'upload' && reason === 'NO_PROJECT_DIRECTORY')) }, true)
    if (!verdict.ok) {
      this.deps.notify?.('传输条件不满足，请检查上传服务和文档图库目录。', 'error')
      return { ...base, blockedReason: verdict.reason }
    }

    for (const ref of distinctTransfers(refs,kind)) {
      if (!current()) return stale()
      base.attempted++

      if (ref.isLocal) {
        if (ref.assetKnown === 'remote-verified' || ref.assetKnown === 'both') {
          base.reused++
          continue
        }
        try {
          const result = await this.deps.upload(ref.rawDestination, context)
          if (signal?.aborted) return stale()
          if (!result.ok) {
            base.failed++
            continue
          }
          if (result.resultKind === 'REUSED_REMOTE') base.reused++
          else base.transferred++
        } catch {
          base.failed++
        }
        continue
      }

      if (ref.assetKnown === 'local-verified' || ref.assetKnown === 'both') {
        base.reused++
        continue
      }
      try {
        const result = await this.deps.download(ref.rawDestination, context)
        if (!result.ok) {
          base.failed++
          continue
        }
        if (result.resultKind === 'REUSED_LOCAL' || result.resultKind === 'COPIED_EXISTING_LOCAL') base.reused++
        else base.transferred++
      } catch {
        base.failed++
      }
    }
    if (!current()) return stale()
    this.deps.notify?.(
      `${kind === 'dual-link' ? '双链任务' : kind === 'upload' ? '上传' : '下载'}完成：复用 ${base.reused}，新传输 ${base.transferred}，失败 ${base.failed}`,
      base.failed > 0 ? 'error' : 'info',
    )
    return base
  }

  private confirmMessage(kind: DocumentImageBatchKind, preview: DocumentImageBatchPreview): string {
    const lines = [
      kind === 'dual-link' ? '补齐双链？将上传缺少远程副本的本地图片，并下载缺少本地副本的远程图片。' : kind === 'upload' ? '上传当前文档全部本地图片？' : '下载当前文档全部远程图片？',
      preview.summary,
    ]
    if (preview.directoriesToCreate.length > 0) {
      lines.push(`将按需创建目录：${preview.directoriesToCreate.join('、')}`)
    }
    lines.push('默认不会修改 Markdown 引用；已有内容会直接复用。')
    return lines.join('\n')
  }
}
