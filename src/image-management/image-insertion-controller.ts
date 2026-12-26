/**
 * 原生插入后的图片策略执行器（V5.0）。
 *
 * 职责边界：
 * - 只消费 `planInsertionActions` 的决策，不自行猜测图片语义；
 * - 上传 / 本地化 / 引用改写全部通过注入的回调完成，便于测试与复用；
 * - 默认策略关闭时完全不动作，Typora 原生插入结果原样保留；
 * - 对同一 (token, destination) 只处理一次，且改写后重新取 Markdown，
 *   避免一次插入触发无限上传 / 重复改写。
 */

import type { InsertionActionKind, InsertionDecision } from './image-insertion-policy'
import { planInsertionActions } from './image-insertion-policy'
import type { ImageSettings } from './image-settings'

interface InsertionSource {
  current: () => boolean
  rewrite: (rawDestination: string, newDestination: string) => boolean
}

export interface InsertionControllerDeps {
  saveAdded?: (previous: string, next: string, current: () => boolean) => Promise<number>
  /** 当前文档的生效配置（已合并 folder / document scope）。 */
  getSettings: () => ImageSettings
  getMarkdown: () => string | null
  getDocumentPath: () => string | null
  /** 上传本地绝对路径图片；返回远程 URL。 */
  upload?: (filePath: string, current: () => boolean, settings: ImageSettings) => Promise<{ ok: boolean; url?: string; message?: string }>
  /** 下载远程图片到当前文档资源目录；返回新的 Markdown 目标。 */
  localize: (url: string, current: () => boolean, settings: ImageSettings) => Promise<{ ok: boolean; destination?: string; message?: string }>
  getGeneration?: () => number
  getUploadSignal?: () => AbortSignal
  /** Capture once before I/O; the returned writer owns this exact source revision. */
  captureSource: (decision: InsertionDecision) => InsertionSource | null
  notify?: (message: string, kind: 'info' | 'error') => void
  debounceMs?: number
  now?: () => number
}

export interface InsertionRunResult {
  attempted: number
  uploaded: number
  localized: number
  rewritten: number
  failed: number
  skipped: number
}

const EMPTY_RESULT: InsertionRunResult = {
  attempted: 0, uploaded: 0, localized: 0, rewritten: 0, failed: 0, skipped: 0,
}

export class ImageInsertionController {
  private timer: ReturnType<typeof setTimeout> | null = null
  private lastMarkdown: string | null = null
  private lastDocumentPath: string | null = null
  private readonly handled = new Set<string>()
  /** 插件自己产出的目标（上传后的 URL / 本地化后的路径），绝不被下一轮再次接管。 */
  private readonly produced = new Set<string>()
  private readonly debounceMs: number
  private readonly now: () => number
  private generation = 0
  private documentGeneration?: number
  private disposed = false
  private running: Promise<InsertionRunResult> | null = null

  constructor(private readonly deps: InsertionControllerDeps) {
    this.debounceMs = Math.max(0, deps.debounceMs ?? 900)
    this.now = deps.now ?? (() => Date.now())
    this.lastMarkdown = deps.getMarkdown()
    this.lastDocumentPath = deps.getDocumentPath()
    this.documentGeneration = deps.getGeneration?.()
  }

  /** 编辑器 edit 事件入口：按文档隔离，文档切换时重置基线。 */
  notifyEdit(): void {
    if (this.disposed) return
    const documentPath = this.deps.getDocumentPath()
    if (documentPath !== this.lastDocumentPath || this.documentGeneration !== this.deps.getGeneration?.()) {
      this.documentGeneration = this.deps.getGeneration?.()
      if (this.timer != null) clearTimeout(this.timer)
      this.timer = null
      this.generation++
      this.handled.clear()
      this.produced.clear()
      this.lastDocumentPath = documentPath
      this.lastMarkdown = this.deps.getMarkdown()
      return
    }
    if (this.timer != null) clearTimeout(this.timer)
    const signal = this.deps.getUploadSignal?.()
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush(signal)
    }, this.debounceMs)
  }

  /** A committed file insertion is already handled; don't feed its new link back to the native edit observer. */
  acceptInserted(markdown:string) {
    if (!this.disposed && this.lastDocumentPath === this.deps.getDocumentPath() && this.deps.getMarkdown() === markdown)
      this.lastMarkdown = markdown
  }

  /** 立即处理一次（测试 / 文档关闭前冲刷）。 */
  async flush(signal = this.deps.getUploadSignal?.()): Promise<InsertionRunResult> {
    if (this.disposed) return { ...EMPTY_RESULT }
    if (this.running) {
      const previous = this.running
      await previous
      if (this.disposed) return { ...EMPTY_RESULT }
      // Several edit timers may expire during one transfer. Only the first
      // waiter starts a new pass over the latest document.
      if (this.running) return this.running
    }
    this.running = this.process(signal)
      .then(result => {
        this.lastRunAt = this.now()
        return result
      })
      .finally(() => { this.running = null })
    return this.running
  }

  private async process(signal?: AbortSignal): Promise<InsertionRunResult> {
    const path = this.deps.getDocumentPath()
    if (this.lastDocumentPath !== path || this.documentGeneration !== this.deps.getGeneration?.()) {
      this.notifyEdit()
      return { ...EMPTY_RESULT }
    }
    const generation = this.generation
    const settings = this.deps.getSettings()
    const policy = JSON.stringify(settings)
    const sameDocument = () => !this.disposed && generation === this.generation && path === this.deps.getDocumentPath()
      && this.documentGeneration === this.deps.getGeneration?.()
    const current = () => sameDocument() && this.lastMarkdown === this.deps.getMarkdown() && policy === JSON.stringify(this.deps.getSettings())
    const nextMarkdown = this.deps.getMarkdown()
    if (nextMarkdown == null || !path) {
      this.lastMarkdown = null
      return { ...EMPTY_RESULT }
    }
    const previous = this.lastMarkdown
    this.lastMarkdown = nextMarkdown

    if (settings.enabled && this.deps.saveAdded && previous !== null && nextMarkdown !== previous) {
      const result = { ...EMPTY_RESULT }
      try {
        const count = await this.deps.saveAdded(previous, nextMarkdown, current)
        result.rewritten = result.attempted = count
        if (count && sameDocument()) this.lastMarkdown = this.deps.getMarkdown()
        if (count || !current()) return result
      } catch (error) {
        result.failed++
        this.deps.notify?.(`未完成新图保存：${(error as Error).message}`, 'error')
        return result
      }
    }

    // The editor receives trusted File objects separately; a pasted Markdown path is not a file grant.
    const planned = planInsertionActions({ settings:this.deps.upload ? settings : {...settings,autoUpload:false}, previousMarkdown: previous, nextMarkdown })
      .filter(decision => !this.produced.has(decision.rawDestination))
    const result: InsertionRunResult = { ...EMPTY_RESULT }
    for (const decision of planned) {
      if (!current()) break
      const cancelled = () => decision.action === 'UPLOAD' && signal?.aborted
      if (cancelled()) { result.skipped++; continue }
      const key = `${decision.action}|${decision.rawDestination}\u0000${decision.rawToken}`
      if (this.handled.has(key)) {
        result.skipped++
        continue
      }
      const source = this.deps.captureSource(decision)
      if (!source || !source.current()) { result.skipped++; continue }
      result.attempted++
      const outcome = await this.execute(decision, () => !cancelled() && current() && source.current(), source.rewrite, settings)
      if (cancelled()) { result.skipped++; continue }
      if (outcome && sameDocument()) {
        this.handled.add(key)
        this.lastMarkdown = this.deps.getMarkdown()
        if (decision.action === 'UPLOAD') result.uploaded++
        else result.localized++
        result.rewritten += outcome.rewritten ? 1 : 0
      } else {
        result.failed++
      }
    }
    return result
  }

  private async execute(decision: InsertionDecision, current: () => boolean,
    rewrite: InsertionSource['rewrite'], settings: ImageSettings): Promise<{ rewritten: boolean } | null> {
    try {
      if (decision.action === 'UPLOAD' && this.deps.upload) {
        const uploaded = await this.deps.upload(decision.rawDestination, current, settings)
        if (!current()) return null
        if (!uploaded.ok || !uploaded.url || !rewrite(decision.rawDestination, uploaded.url)) {
          this.deps.notify?.(
            `墨章：插入了本地图片，但自动上传未完成（${uploaded.message ?? '未返回可用 URL'}）；图片保持原样。`,
            'error',
          )
          return null
        }
        this.deps.notify?.('墨章：已按当前文档设置上传插入的图片并更新引用。', 'info')
        this.produced.add(uploaded.url)
        return { rewritten: true }
      }
      if (decision.action === 'LOCALIZE') {
        const localized = await this.deps.localize(decision.rawDestination, current, settings)
        if (!current()) return null
        if (!localized.ok || !localized.destination
          || !rewrite(decision.rawDestination, localized.destination)) {
          this.deps.notify?.(
            `墨章：插入了远程图片，但自动下载未完成（${localized.message ?? '未返回本地路径'}）；图片保持原样。`,
            'error',
          )
          return null
        }
        this.deps.notify?.('墨章：已按当前文档设置下载插入的图片并更新引用。', 'info')
        this.produced.add(localized.destination)
        return { rewritten: true }
      }
      return null
    } catch (error) {
      this.deps.notify?.(`墨章：插入策略执行失败 — ${(error as Error)?.message ?? String(error)}`, 'error')
      return null
    }
  }

  getLastRunAt(): number | null {
    return this.lastRunAt
  }

  private lastRunAt: number | null = null

  dispose(): void {
    this.disposed = true
    if (this.timer != null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}

export type { InsertionActionKind }
