/**
 * R10 — Object caption/number persistence runtime service.
 *
 * Owns what the pure planner cannot: the live buffer, the write→listener→write
 * recursion guard, the ownership ledger, debounce and the user commands.
 *
 * The write always goes through the SAME undo-preserving reload the heading
 * service uses, so Ctrl+Z restores the exact pre-write buffer.
 */

import { createHash } from 'crypto'
import { DocumentObjectRegistry } from './document-object-registry'
import { captureNumberingDocument } from '../infrastructure/document-binding'
import type { PluginSettings } from '@typora-community-plugin/core'
import type { InkChapterSettings } from '../settings/settings-model'
import type { HeadingNumberingSettings, UnnumberedCounterPolicy } from './heading-types'
import {
  analyzeObjectNumbers,
  computeObjectStructureSignature,
  planObjectNumberPersistence,
  type NumberedObjectKind,
  type ObjectCaptionPolicy,
  type ObjectNumberPersistencePlan,
  type ObjectNumberPersistenceSettings,
  type ObjectNumberPlanStats,
  type ObjectNumberingConfigs,
  type ObjectNumberStorageMode,
  type ObjectNumberSyncTiming,
} from './object-number-persistence'
import type { SourceOverrideEntry } from './heading-number-persistence'
import { planHeadingNumberPersistence } from './heading-number-persistence'
import {
  getObjectDocumentOwnership,
  normalizeObjectNumberPersistenceConfig,
  resolveObjectNumberPersistenceSettings,
  withObjectDocumentOwnership,
  withObjectNumberPersistenceSettings,
  type ObjectNumberPersistenceConfig,
} from './object-number-persistence-settings'

export const OBJECT_NUMBER_PERSISTENCE_SETTINGS_KEY = 'objectNumberingPersistence'

const AUTO_SYNC_DEBOUNCE_MS = 400

export interface ObjectNumberPersistenceDeps {
  settings: PluginSettings<InkChapterSettings>
  getDocumentKey: () => string | null
  getMarkdown: () => string | null
  getHeadingSettings: () => HeadingNumberingSettings
  getSourceOverrideEntries: () => { entries: SourceOverrideEntry[]; counterPolicy: UnnumberedCounterPolicy }
  getObjectNumberingConfigs: (markdown?:string) => ObjectNumberingConfigs
  /**
   * Export copies mirror what the document currently shows: when adaptive
   * document-style heading numbering is active, the copy writes `第一章`
   * instead of the plugin-style `1.`.
   */
  shouldUseAdaptiveDocumentStyle?: () => boolean
  getActiveFilePath?: () => string | null
  reloadContentPreservingUndo?: (markdown: string, removeOwned?: boolean, current?: () => boolean) => void
  reloadContent?: (markdown: string, removeOwned?: boolean, current?: () => boolean) => void
  writeExportFile?: (fileName: string, content: string) => string | null
  notify?: (kind: 'info' | 'warning' | 'error', message: string) => void
  automaticWriteRevision?: () => number | null
  onEditorEdit?: (listener: () => void) => () => void
  onBeforeSave?: (listener: () => void) => () => void
  onDocumentSwitch?: (listener: () => void) => () => void
  /**
   * R11 — heading/document structure commits (chapter move, heading level/text
   * change). Used to auto-repair SOURCE numbers that became stale even when the
   * user's sync timing is `manual`.
   */
  onHeadingStructureChange?: (listener: () => void) => () => void
  registerDisposable?: (fn: () => void) => void
}

export type ObjectNumberSyncStatus = 'APPLIED' | 'UNCHANGED' | 'SKIPPED' | 'FAILED'

export interface ObjectNumberSyncResult {
  ok: boolean
  status: ObjectNumberSyncStatus
  reason: string
  detail?: string
  patchCount: number
  stats: ObjectNumberPlanStats | null
  /** Present when a combined save transaction plans without writing. */
  nextMarkdown?: string
  commitOwnership?: (verifiedMarkdown: string) => void
}

export interface ObjectNumberExportResult extends ObjectNumberSyncResult {
  materialization?: ReturnType<ObjectNumberPersistenceService['materializeNumberedMarkdown']>
  markdown: string | null
  fileName: string | null
}

export interface ObjectNumberStatusSummary {
  storageMode: ObjectNumberStorageMode
  policy: ObjectCaptionPolicy
  syncTiming: ObjectNumberSyncTiming
  objectsByKind: Record<NumberedObjectKind, number>
  captionedCount: number
  managedCount: number
  adoptedCount: number
  duplicateCaptionCount: number
  chapterMismatchCount: number
  missingCaptionCount: number
}

export interface ObjectNumberPreviewRow {
  kind: NumberedObjectKind
  line: number
  before: string
  after: string
  action: string
}

export class ObjectNumberPersistenceService {
  private static readonly EXPORT_SUFFIX = '.numbered.md'

  private registry?: { view: DocumentObjectRegistry; settingsKey: string }
  private revision = 0
  private disposed = false
  private writing = false
  private lastWrittenHash: number | null = null
  private lastSignature: string | null = null
  private autoTimer: ReturnType<typeof setTimeout> | null = null
  /** R11 — structure-change stale-number repair in edit mode. */
  private structureTimer: ReturnType<typeof setTimeout> | null = null
  private listeners = new Set<() => void>()
  private disposers: Array<() => void> = []
  private sourceUnavailable = false
  private sourceEdit?: { before:string; current:() => boolean }
  private lastResult: ObjectNumberSyncResult | null = null

  constructor(private readonly deps: ObjectNumberPersistenceDeps) {}

  start(): void {
    this.disposed = false
    if (this.deps.onEditorEdit) this.disposers.push(this.deps.onEditorEdit(() => this.scheduleAutoSync()))
    if (this.deps.onBeforeSave) this.disposers.push(this.deps.onBeforeSave(() => this.handleBeforeSave()))
    if (this.deps.onDocumentSwitch) this.disposers.push(this.deps.onDocumentSwitch(() => this.resetDocumentState()))
    if (this.deps.onHeadingStructureChange) {
      this.disposers.push(this.deps.onHeadingStructureChange(() => this.scheduleStructureRepair()))
    }
    for (const dispose of this.disposers) this.deps.registerDisposable?.(dispose)
  }

  dispose(): void {
    this.disposed = true
    this.sourceEdit = undefined
    this.invalidateRegistry()
    this.cancelPendingSync()
    for (const dispose of this.disposers.splice(0)) dispose()
    this.listeners.clear()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  // ── settings ───────────────────────────────────────────

  getConfig(): ObjectNumberPersistenceConfig {
    return normalizeObjectNumberPersistenceConfig(
      this.deps.settings.get(OBJECT_NUMBER_PERSISTENCE_SETTINGS_KEY as keyof InkChapterSettings),
    )
  }

  getSettings(): ObjectNumberPersistenceSettings {
    return resolveObjectNumberPersistenceSettings(this.getConfig(), this.deps.getDocumentKey())
  }

  setSettings(
    patch: Partial<ObjectNumberPersistenceSettings>,
    scope: 'global' | 'document' = 'document',
  ): ObjectNumberPersistenceSettings {
    const documentKey = this.deps.getDocumentKey()
    const next = withObjectNumberPersistenceSettings(this.getConfig(), patch, scope, documentKey)
    this.deps.settings.set(OBJECT_NUMBER_PERSISTENCE_SETTINGS_KEY as keyof InkChapterSettings, next as never)
    this.notifyListeners()
    return resolveObjectNumberPersistenceSettings(next, documentKey)
  }

  getLastResult(): ObjectNumberSyncResult | null {
    return this.lastResult
  }

  private sourceConfigs(settings: ObjectNumberPersistenceSettings, automatic = false,
    configs = this.deps.getObjectNumberingConfigs()): ObjectNumberingConfigs {
    const writable = (kind: NumberedObjectKind) => {
      const rule = configs[kind]
      if ((settings.codeOnly && kind !== 'code') || (automatic && kind !== 'formula' && rule.maintainNumbering === false)) {
        return { ...rule, enabled: false }
      }
      return rule
    }
    return { code: writable('code'), figure: writable('figure'), table: writable('table'), formula: writable('formula') }
  }

  /** R10 combined-save transaction: record the final Markdown written once. */
  markCommitted(markdown: string): void {
    this.lastWrittenHash = hashMarkdown(markdown)
    this.lastSignature = computeObjectStructureSignature(markdown)
    this.notifyListeners()
  }

  // ── planning ───────────────────────────────────────────

  planCurrent(markdownOverride?: string, modeOverride?: ObjectNumberStorageMode, policyOverride?: ObjectCaptionPolicy): ObjectNumberPersistencePlan | null {
    const markdown = markdownOverride ?? this.deps.getMarkdown()
    if (markdown == null) return null
    const settings = this.getSettings()
    const overrides = this.deps.getSourceOverrideEntries()
    return planObjectNumberPersistence(markdown, {
      mode: modeOverride ?? settings.storageMode,
      policy: policyOverride ?? settings.existingCaptionPolicy,
      configs: this.sourceConfigs(settings),
      headingSettings: this.deps.getHeadingSettings(),
      overrideEntries: overrides.entries,
      counterPolicy: overrides.counterPolicy,
      ownership: getObjectDocumentOwnership(this.getConfig(), this.deps.getDocumentKey()),
    })
  }

  getDiagnosticsFacts(markdown?:string): {
    enabled: boolean
    storageMode: ObjectNumberStorageMode
    policy: ObjectCaptionPolicy
    dedupeProjectedNumbers: boolean
    headingSettings: HeadingNumberingSettings
    overrideEntries: readonly SourceOverrideEntry[]
    counterPolicy: UnnumberedCounterPolicy
    configs: ObjectNumberingConfigs
    ownership: ReturnType<typeof getObjectDocumentOwnership>
  } {
    const settings = this.getSettings()
    const overrides = this.deps.getSourceOverrideEntries()
    const configs = this.deps.getObjectNumberingConfigs(markdown)
    return {
      enabled: this.isAnyKindEnabled(this.sourceConfigs(settings,false,configs),markdown),
      storageMode: settings.storageMode,
      policy: settings.existingCaptionPolicy,
      dedupeProjectedNumbers: settings.dedupeProjectedNumbers,
      headingSettings: this.deps.getHeadingSettings(),
      overrideEntries: overrides.entries,
      counterPolicy: overrides.counterPolicy,
      configs,
      ownership: getObjectDocumentOwnership(this.getConfig(), this.deps.getDocumentKey()),
    }
  }

  private invalidateRegistry(): void {
    this.registry = undefined
    this.revision++
  }

  /** Only the active buffer is retained; editing invalidates without scanning on the input path. */
  getObjectRegistry(expectedMarkdown?: string): DocumentObjectRegistry | null {
    return this.registryFor(expectedMarkdown, false)
  }

  getObjectPresentation(): Pick<DocumentObjectRegistry,'objects'|'references'> | null {
    return this.registryFor(undefined, true)
  }

  private registryFor(expectedMarkdown:string | undefined, presentation:boolean): DocumentObjectRegistry | null {
    if (this.disposed) return null
    const documentKey = this.deps.getDocumentKey()
    const markdown = this.deps.getMarkdown()
    if (markdown == null) { this.invalidateRegistry(); return null }
    if (expectedMarkdown !== undefined && markdown !== expectedMarkdown) return null
    // Unsaved buffers without a document key must not share runtime identities.
    if (!documentKey) this.invalidateRegistry()
    const source = { documentKey, markdown, sourceRevision: this.revision }
    const facts = this.getDiagnosticsFacts(markdown)
    const settingsKey = JSON.stringify(facts)
    if (this.registry?.settingsKey === settingsKey && (this.registry.view.matches(source) ||
        presentation && this.registry.view.samePresentation(source))) return this.registry.view
    const view = new DocumentObjectRegistry(source, facts)
    this.registry = { view, settingsKey }
    return view
  }

  getStatusSummary(): ObjectNumberStatusSummary {
    const settings = this.getSettings()
    const registry = this.getObjectRegistry()
    const ownership = Object.values(getObjectDocumentOwnership(this.getConfig(), this.deps.getDocumentKey()))
    const objectsByKind: Record<NumberedObjectKind, number> = { figure: 0, table: 0, code: 0, formula: 0 }
    let captionedCount = 0
    let missingCaptionCount = 0
    let duplicateCaptionCount = 0, chapterMismatchCount = 0
    for (const { numbering: object } of registry?.objects ?? []) {
      duplicateCaptionCount += object.duplicateCaptionLines.length
      if (object.chapterMismatch) chapterMismatchCount++
      objectsByKind[object.kind]++
      if (object.captionLine != null) captionedCount++
      else missingCaptionCount++
    }
    return {
      storageMode: settings.storageMode,
      policy: settings.existingCaptionPolicy,
      syncTiming: settings.syncTiming,
      objectsByKind,
      captionedCount,
      managedCount: ownership.filter(r => r.ownership === 'inkchapter' || r.ownership === 'adopted').length,
      adoptedCount: ownership.filter(r => r.ownership === 'adopted' || r.ownership === 'user-preserved').length,
      duplicateCaptionCount, chapterMismatchCount,
      missingCaptionCount,
    }
  }

  getPreview(limit = 12): { rows: ObjectNumberPreviewRow[]; changed: boolean; stats: ObjectNumberPlanStats | null } {
    const plan = this.planCurrent()
    if (!plan) return { rows: [], changed: false, stats: null }
    const rows = plan.objects
      .filter(o => o.before !== o.after || o.action === 'update' || o.action === 'write')
      .slice(0, limit)
      .map(o => ({
        kind: o.kind,
        line: o.captionLine ?? o.startLine,
        before: o.before ?? '',
        after: o.after ?? '',
        action: o.action,
      }))
    return { rows, changed: plan.changed, stats: plan.stats }
  }

  // ── commands ───────────────────────────────────────────

  writeObjectNumbersToSource(): ObjectNumberSyncResult {
    if (this.getSettings().existingCaptionPolicy === 'detect-only') {
      this.setSettings({ storageMode: 'source', existingCaptionPolicy: 'adopt' })
    } else {
      this.setSettings({ storageMode: 'source' })
    }
    return this.runSync('command-write-object-source', 'source')
  }

  adoptExistingCaptions(): ObjectNumberSyncResult {
    this.setSettings({ storageMode: 'source', existingCaptionPolicy: 'adopt' })
    return this.runSync('command-adopt-object-captions', 'source')
  }

  resynchronizeAll(): ObjectNumberSyncResult {
    if (this.getSettings().storageMode !== 'source') {
      return this.skipped('command-object-resync', 'NOT_SOURCE_MODE', '当前不是源码持久化模式，请先切换存储模式')
    }
    return this.runSync('command-object-resync', 'source')
  }

  removeManagedCaptions(): ObjectNumberSyncResult {
    const markdown = this.deps.getMarkdown()
    if (markdown == null) return this.skipped('command-object-remove', 'NO_MARKDOWN', '无法读取当前文档')
    const documentKey = this.deps.getDocumentKey()
    const ownership = getObjectDocumentOwnership(this.getConfig(), documentKey)
    if (Object.keys(ownership).length === 0) {
      return this.skipped('command-object-remove', 'NO_OWNERSHIP', '没有墨章管理的题注记录')
    }
    const settings = this.getSettings()
    const configs = this.sourceConfigs(settings)
    const overrides = this.deps.getSourceOverrideEntries()
    const plan = planObjectNumberPersistence(markdown, {
      mode: 'source',
      policy: settings.existingCaptionPolicy,
      configs,
      headingSettings: this.deps.getHeadingSettings(),
      overrideEntries: overrides.entries,
      counterPolicy: overrides.counterPolicy,
      ownership,
      removeManagedOnly: true,
    })
    if (!plan.changed) {
      const result: ObjectNumberSyncResult = {
        ok: true,
        status: 'UNCHANGED',
        reason: 'command-object-remove',
        patchCount: 0,
        stats: plan.stats,
      }
      this.lastResult = result
      return result
    }
    if (!this.writeMarkdown(plan.nextMarkdown, true)) {
      return this.failed('command-object-remove', 'WRITE_FAILED', '写入失败：编辑器不支持内容替换')
    }
    this.persistOwnership(documentKey, configs, {})
    const result: ObjectNumberSyncResult = {
      ok: true,
      status: 'APPLIED',
      reason: 'command-object-remove',
      detail: `已移除 ${plan.stats.removed} 个墨章管理的题注`,
      patchCount: plan.edits.length,
      stats: plan.stats,
    }
    this.lastResult = result
    this.lastSignature = computeObjectStructureSignature(plan.nextMarkdown)
    return result
  }

  /** Plan only. Changing storage or adoption policy requires a separate configuration transaction. */
  prepareSourceCommand(command: 'write' | 'sync' | 'adopt' | 'remove', markdown: string) {
    const active = captureNumberingDocument(this.deps), id = this.deps.getDocumentKey(), settings = this.getSettings()
    if (!id || !active() || this.writing || this.deps.getMarkdown() !== markdown) return null
    const remove = command === 'remove'
    if (!remove && (settings.storageMode !== 'source' || settings.existingCaptionPolicy === 'detect-only' ||
        command === 'adopt' && settings.existingCaptionPolicy !== 'adopt')) return null
    const facts = this.getDiagnosticsFacts(), configs = this.sourceConfigs(settings)
    const digest = () => createHash('sha256').update(JSON.stringify([id,this.getSettings(),this.getDiagnosticsFacts()]),'utf16le').digest('hex')
    const proof = digest()
    const current = () => active() && !this.writing && this.deps.getMarkdown() === markdown && digest() === proof
    const plan = planObjectNumberPersistence(markdown,{ mode:'source', policy:settings.existingCaptionPolicy, configs,
      headingSettings:facts.headingSettings, overrideEntries:facts.overrideEntries, counterPolicy:facts.counterPolicy,
      ownership:facts.ownership, maintainManaged:command === 'write', removeManagedOnly:remove })
    if (!plan.writable || !current()) return null
    const adoptions = plan.objects.filter(row => !remove && configs[row.kind].enabled && row.captionLine &&
      row.ownership === 'adopted' && (facts.ownership[row.identity]?.ownership !== 'adopted' ||
        facts.ownership[row.identity]?.numberText !== row.detectedNumber)).map(row => row.captionLine!)
    const verified = (next: string) => {
      if (next !== plan.nextMarkdown || !active() || this.writing || this.deps.getMarkdown() !== next || digest() !== proof) return false
      const records = remove ? {} : plan.ownership
      this.persistOwnership(id,configs,records)
      const actual = getObjectDocumentOwnership(this.getConfig(),id)
      const enabled = (ledger: typeof actual) => Object.values(ledger).filter(r => r.kind !== 'formula' && configs[r.kind].enabled)
      if (!active() || this.deps.getMarkdown() !== next || JSON.stringify(enabled(actual)) !== JSON.stringify(enabled(records))) return false
      this.markCommitted(next)
      return true
    }
    return { proof, current, verified, adoptions, patches:plan.patches, next:plan.nextMarkdown }
  }

  /** Detect-only conflict summary for the settings card and diagnostics. */
  checkConflicts(): ObjectNumberPersistencePlan | null {
    return this.planCurrent(undefined, 'render', 'detect-only')
  }

  /**
   * Export a numbered copy WITHOUT touching the open document:
   * heading numbers are materialised first, then figure/table/code/formula
   * captions on top of that copy.
   */
  materializeNumberedMarkdown(markdown: string) {
    const overrides = this.deps.getSourceOverrideEntries()
    // §18 — the export copy fills MISSING numbers and preserves REAL source
    // numbers. It never silently repairs a wrong number the user has not fixed.
    const headingSettings = this.deps.getHeadingSettings()
    const headingPlan = planHeadingNumberPersistence(markdown, headingSettings, {
      mode: 'export',
      policy: 'preserve',
      overrideEntries: overrides.entries,
      counterPolicy: overrides.counterPolicy,
      adaptiveDocumentStyle: this.deps.shouldUseAdaptiveDocumentStyle?.() === true,
    })
    const { plan:objectPlan, scan, references } = analyzeObjectNumbers(headingPlan.nextMarkdown, {
      mode: 'export',
      policy: 'preserve',
      configs: this.deps.getObjectNumberingConfigs(),
      headingSettings,
      overrideEntries: overrides.entries,
      counterPolicy: overrides.counterPolicy,
      // A copy preserves existing source numbers, even if the owner is known.
    })
    return { headingPlan, objectPlan, scan, references, showHeadingNumbers:headingSettings.headingNumberingVisible !== false }
  }

  exportNumberedMarkdown(): ObjectNumberExportResult {
    const markdown = this.deps.getMarkdown()
    if (markdown == null) {
      return { ...this.skipped('command-object-export', 'NO_MARKDOWN', '无法读取当前文档'), markdown: null, fileName: null }
    }
    const materialization = this.materializeNumberedMarkdown(markdown)
    const { headingPlan, objectPlan } = materialization
    const fileName = this.resolveExportFileName()
    const written = this.deps.writeExportFile?.(fileName, objectPlan.nextMarkdown) ?? null
    if (written == null) {
      return {
        ok: false,
        status: 'FAILED',
        reason: 'command-object-export',
        detail: '导出失败：无法写入编号副本',
        patchCount: objectPlan.edits.length,
        stats: objectPlan.stats,
        markdown: objectPlan.nextMarkdown,
        fileName: null,
      }
    }
    const result: ObjectNumberExportResult = {
      ok: true,
      status: objectPlan.changed || headingPlan.changed ? 'APPLIED' : 'UNCHANGED',
      reason: 'command-object-export',
      detail: `已导出带编号副本：${written}`,
      patchCount: objectPlan.edits.length,
      stats: objectPlan.stats,
      markdown: objectPlan.nextMarkdown,
      fileName: written,
    }
    this.lastResult = result
    return { ...result, materialization }
  }

  runSync(
    reason: string,
    modeOverride?: ObjectNumberStorageMode,
    options?: { markdown?: string; write?: boolean },
  ): ObjectNumberSyncResult {
    if (this.writing) return this.skipped(reason, 'WRITE_IN_PROGRESS', '正在写入编号，已跳过')
    const markdown = options?.markdown ?? this.deps.getMarkdown()
    if (markdown == null) return this.skipped(reason, 'NO_MARKDOWN', '无法读取当前文档')
    const settings = this.getSettings()
    const mode = modeOverride ?? settings.storageMode
    if (mode !== 'source') return this.skipped(reason, 'NOT_SOURCE_MODE', '当前存储模式不写入源码')
    const automatic = ['save-object', 'auto-edit-object', 'auto-structure-stale-repair', 'activate-object'].includes(reason)
    const current = automatic ? this.captureAutomaticWrite() : undefined
    if (current && !current()) return this.skipped(reason, 'WRITE_DENIED', '当前文档自动写入已暂停')
    const configs = this.sourceConfigs(settings, automatic)
    if (!this.isAnyKindEnabled(configs)) return this.skipped(reason, 'NUMBERING_DISABLED', '图表与代码编号均已关闭，源码保持不变')

    const overrides = this.deps.getSourceOverrideEntries()
    const documentKey = this.deps.getDocumentKey()
    const plan = planObjectNumberPersistence(markdown, {
      mode: 'source',
      policy: settings.existingCaptionPolicy,
      configs,
      headingSettings: this.deps.getHeadingSettings(),
      overrideEntries: overrides.entries,
      counterPolicy: overrides.counterPolicy,
      ownership: getObjectDocumentOwnership(this.getConfig(), documentKey),
      maintainManaged: automatic || reason === 'command-write-object-source',
      removeDuplicateCaptions: false,
    })
    const commitOwnership = (verifiedMarkdown: string) => {
      if (documentKey === this.deps.getDocumentKey() && verifiedMarkdown === this.deps.getMarkdown()) {
        this.persistOwnership(documentKey, configs, plan.ownership, automatic)
      }
    }

    if (!plan.changed) {
      if (options?.write !== false) commitOwnership(markdown)
      const result: ObjectNumberSyncResult = {
        ok: true,
        status: 'UNCHANGED',
        reason,
        patchCount: 0,
        stats: plan.stats,
      }
      this.lastResult = result
      return { ...result, ...(options?.write === false ? { nextMarkdown: markdown } : {}) }
    }
    if (options?.write === false) {
      // Combined save transaction: one Ctrl+S plans heading + objects and writes
      // the merged Markdown exactly once.
      const result: ObjectNumberSyncResult = {
        ok: true,
        status: 'APPLIED',
        reason,
        detail: `已计划 ${plan.edits.length} 处对象编号/题注`,
        patchCount: plan.edits.length,
        stats: plan.stats,
        nextMarkdown: plan.nextMarkdown,
        commitOwnership,
      }
      return result
    }
    if (!this.writeMarkdown(plan.nextMarkdown, false, current)) {
      return this.failed(reason, 'WRITE_FAILED', '写入失败：编辑器不支持内容替换')
    }
    commitOwnership(plan.nextMarkdown)
    this.lastWrittenHash = hashMarkdown(plan.nextMarkdown)
    this.lastSignature = computeObjectStructureSignature(plan.nextMarkdown)
    const result: ObjectNumberSyncResult = {
      ok: true,
      status: 'APPLIED',
      reason,
      detail: `已更新 ${plan.edits.length} 处对象编号/题注`,
      patchCount: plan.edits.length,
      stats: plan.stats,
    }
    this.lastResult = result
    this.notifyListeners()
    return result
  }

  // ── internals ──────────────────────────────────────────

  private isAnyKindEnabled(configs:ObjectNumberingConfigs, markdown?:string): boolean {
    return configs.figure.enabled || configs.table.enabled || configs.code.enabled
      || (configs.formula.enabled && /(?:"ic:equation"|\\label\{eq-ic-)/.test(markdown ?? this.deps.getMarkdown() ?? ''))
  }

  private writeMarkdown(markdown: string, removeOwned = false, current?: () => boolean): boolean {
    const write = this.deps.reloadContentPreservingUndo ?? this.deps.reloadContent
    if (!write) {
      this.sourceUnavailable = true
      return false
    }
    this.writing = true
    try {
      if (current && !current()) return false
      write(markdown, removeOwned, current)
      if (this.deps.getMarkdown() !== markdown) return false
      return true
    } catch {
      return false
    } finally {
      this.writing = false
    }
  }

  private persistOwnership(
    documentKey: string | null,
    planned: ObjectNumberingConfigs,
    records: ObjectNumberPersistencePlan['ownership'],
    automatic = false,
  ): void {
    if (!documentKey || documentKey !== this.deps.getDocumentKey()) return
    const config = this.getConfig()
    const current = getObjectDocumentOwnership(config, documentKey)
    const active = this.sourceConfigs(resolveObjectNumberPersistenceSettings(config, documentKey), automatic)
    // A combined save may finish after settings changed. Never replace another module's records.
    const writable = (kind: NumberedObjectKind) => kind !== 'formula' && planned[kind]?.enabled && active[kind]?.enabled
    const merged = { ...current }
    for (const [id, record] of Object.entries(current)) if (writable(record.kind)) delete merged[id]
    for (const [id, record] of Object.entries(records)) if (writable(record.kind)) merged[id] = record
    if (JSON.stringify(current) === JSON.stringify(merged)) return
    const next = withObjectDocumentOwnership(config, documentKey, merged)
    this.deps.settings.set(OBJECT_NUMBER_PERSISTENCE_SETTINGS_KEY as keyof InkChapterSettings, next as never)
  }

  reconcileOnAuthorization(): void {
    this.cancelPendingSync()
    const hot = this.readHotSettings()
    if (hot.storageMode === 'source' && hot.syncTiming !== 'manual' && this.captureAutomaticWrite()()) {
      this.runSync('activate-object')
    }
  }

  private captureAutomaticWrite() {
    const revision = this.deps.automaticWriteRevision?.(), bound = captureNumberingDocument(this.deps)
    return () => revision !== null && revision === this.deps.automaticWriteRevision?.() && bound()
  }

  /** A source-mode edit may not emit an editor edit when Typora remounts #write. */
  sourceViewChanged(source:boolean): void {
    if (this.disposed) return
    this.invalidateRegistry()
    const previous = this.sourceEdit
    this.sourceEdit = undefined
    if (!source) {
      if (previous?.current()) this.scheduleAutoSync(previous.before)
      return
    }
    this.cancelPendingSync()
    const hot = this.readHotSettings()
    if (hot.storageMode !== 'source' || hot.syncTiming !== 'edit') return
    const before = this.deps.getMarkdown()
    if (before != null) this.sourceEdit = { before, current:this.captureAutomaticWrite() }
  }

  private scheduleAutoSync(before?:string): void {
    this.invalidateRegistry()
    if (this.sourceEdit) return
    const hot = this.readHotSettings()
    if (hot.storageMode !== 'source' || hot.syncTiming !== 'edit') return
    if (this.autoTimer !== null) clearTimeout(this.autoTimer)
    const current = this.captureAutomaticWrite()
    this.autoTimer = setTimeout(() => {
      this.autoTimer = null
      if (current() && (before == null || this.deps.getMarkdown() !== before)) this.handleAutoEdit()
    }, AUTO_SYNC_DEBOUNCE_MS)
  }

  private handleAutoEdit(): void {
    const hot = this.readHotSettings()
    if (hot.storageMode !== 'source' || hot.syncTiming !== 'edit') return
    const markdown = this.deps.getMarkdown()
    if (markdown == null) return
    if (this.lastWrittenHash !== null && hashMarkdown(markdown) === this.lastWrittenHash) return
    const signature = computeObjectStructureSignature(markdown)
    if (signature === this.lastSignature) return
    this.runSync('auto-edit-object')
  }

  private handleBeforeSave(): void {
    const hot = this.readHotSettings()
    if (hot.storageMode !== 'source' || hot.syncTiming !== 'save') return
    this.runSync('save-object')
  }

  /** A structure event is an edit, never a save or manual authorization. */
  private scheduleStructureRepair(): void {
    // Invalidate every edit handle. Keep the one view for read-only caption
    // projection if the heading remount was only a change in presentation.
    this.revision++
    if (this.sourceEdit) return
    const hot = this.readHotSettings()
    if (hot.storageMode !== 'source' || hot.syncTiming !== 'edit') return
    const policy = this.getSettings().existingCaptionPolicy
    if (policy !== 'adopt' && policy !== 'replace') return
    if (this.writing) return
    if (this.structureTimer !== null) clearTimeout(this.structureTimer)
    const current = this.captureAutomaticWrite()
    this.structureTimer = setTimeout(() => {
      this.structureTimer = null
      if (current()) this.handleStructureRepair()
    }, AUTO_SYNC_DEBOUNCE_MS)
  }

  private handleStructureRepair(): void {
    const hot = this.readHotSettings()
    if (hot.storageMode !== 'source' || hot.syncTiming !== 'edit') return
    const policy = this.getSettings().existingCaptionPolicy
    if (policy !== 'adopt' && policy !== 'replace') return
    const markdown = this.deps.getMarkdown()
    if (markdown == null) return
    // Self-write echo guard: a structure commit caused by our own write must
    // never trigger another write.
    if (this.lastWrittenHash !== null && hashMarkdown(markdown) === this.lastWrittenHash) return
    this.runSync('auto-structure-stale-repair')
  }

  private readHotSettings(): Pick<ObjectNumberPersistenceSettings, 'storageMode' | 'syncTiming'> {
    try {
      const raw = this.deps.settings.get(OBJECT_NUMBER_PERSISTENCE_SETTINGS_KEY as keyof InkChapterSettings) as unknown as {
        global?: { storageMode?: unknown; syncTiming?: unknown }
        documentOverrides?: Record<string, { storageMode?: unknown; syncTiming?: unknown } | undefined>
      } | null
      const docKey = this.deps.getDocumentKey()
      const override = docKey ? raw?.documentOverrides?.[docKey] : undefined
      const storageMode = override?.storageMode ?? raw?.global?.storageMode
      const syncTiming = override?.syncTiming ?? raw?.global?.syncTiming
      return {
        storageMode: storageMode === 'source' || storageMode === 'export' ? storageMode : 'render',
        syncTiming: syncTiming === 'edit' || syncTiming === 'save' ? syncTiming : 'manual',
      }
    } catch {
      return { storageMode: 'render', syncTiming: 'manual' }
    }
  }

  private cancelPendingSync(): void {
    if (this.autoTimer !== null) {
      clearTimeout(this.autoTimer)
      this.autoTimer = null
    }
    if (this.structureTimer !== null) {
      clearTimeout(this.structureTimer)
      this.structureTimer = null
    }
  }

  private resetDocumentState(): void {
    this.invalidateRegistry()
    this.sourceEdit = undefined
    this.cancelPendingSync()
    this.writing = false
    this.lastWrittenHash = null
    this.lastSignature = null
    this.sourceUnavailable = false
  }

  private resolveExportFileName(): string {
    const activePath = this.deps.getActiveFilePath?.() ?? ''
    const base = activePath.replace(/\\/g, '/').split('/').pop() ?? ''
    const stem = base.replace(/\.md$/i, '') || 'document'
    return `${stem}${ObjectNumberPersistenceService.EXPORT_SUFFIX}`
  }

  private skipped(reason: string, code: string, detail: string): ObjectNumberSyncResult {
    const result: ObjectNumberSyncResult = {
      ok: false,
      status: 'SKIPPED',
      reason,
      detail: `${code}:${detail}`,
      patchCount: 0,
      stats: null,
    }
    this.lastResult = result
    return result
  }

  private failed(reason: string, code: string, detail: string): ObjectNumberSyncResult {
    const result: ObjectNumberSyncResult = {
      ok: false,
      status: 'FAILED',
      reason,
      detail: `${code}:${detail}`,
      patchCount: 0,
      stats: null,
    }
    this.lastResult = result
    return result
  }

  private notifyListeners(): void {
    this.invalidateRegistry()
    for (const listener of Array.from(this.listeners)) {
      try { listener() } catch { /* UI listener errors must not break a write */ }
    }
  }

  isSourceUnavailable(): boolean {
    return this.sourceUnavailable
  }
}

/** Small non-cryptographic hash — change detection only. */
export function hashMarkdown(markdown: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < markdown.length; i++) {
    hash ^= markdown.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}
