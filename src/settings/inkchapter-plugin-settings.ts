import { commitSettings } from '../infrastructure/settings-transaction'
import { migrateIndependentControls } from './independent-controls'
import { Notice, PluginSettings, type App, type PluginManifest } from '@typora-community-plugin/core'
import type { NumberingSection, InkChapterSettings, InkChapterUiSettings } from './settings-model'

// Only in-flight writes survive an instance. The framework reloads the same
// module and repository when returning to a vault in the same window.
const pending = new WeakMap<App['config'], Map<string, string>>()

/** Framework saves are debounced and normally resolve configDir at flush time.
 * A vault switch unloads the plugin before earlier I/O necessarily completes. */
export class InkChapterPluginSettings extends PluginSettings<InkChapterSettings> {
  private readonly destination: App['config']
  private closed = false
  private baseline?: string
  private conflicted = false
  private readonly key: string
  private readonly repository: App['config']

  constructor(private readonly host: App, manifest: PluginManifest, version: number, modularHeadings?: boolean) {
    super(host, manifest, { version })
    this.repository = host.config
    this.key = JSON.stringify([host.config?.configDir, this.filename])
    const accepted = pending.get(this.repository)?.get(this.key)
    if (accepted) {
      const snapshot = JSON.parse(accepted)
      if (snapshot.version === this.version) {
        // Preserve the framework's inherited defaults, not stale disk keys.
        this._data = Object.create(Object.getPrototypeOf(this._data), Object.getOwnPropertyDescriptors(snapshot.settings))
      }
    }
    // The repository uses this.configDir for both mkdir and writeText. Pin it
    // on a private receiver, without changing the framework's shared config.
    this.destination = Object.create(host.config ?? null, {
      configDir: { value: host.config?.configDir },
    })
    // Capture the loaded values before the first migration or UI mutation. A stale
    // renderer must never publish its entire old snapshot over a newer transaction.
    if (this.filename === 'data/ranzhi.inkchapter' && this._data) this.baseline = this.snapshot()
    if (this._data && migrateIndependentControls(this._data, modularHeadings && this._data.moduleEnabled?.headings !== false)) this.save()
  }

  private publishing?: string
  private revision = 0
  get configurationReady() { return !this.closed && !this.conflicted }
  get configurationRevision() { return this.revision }
  /** A synchronous source commit may reconcile the ownership ledger. Never absorb preference changes. */
  pinPreferences(project: (value: InkChapterSettings['numberingPersistence'] | undefined) => unknown,
    projectObjects?: (value: InkChapterSettings['objectNumberingPersistence'] | undefined) => unknown) {
    const snapshot = () => {
      const { numberingPersistence, objectNumberingPersistence, ...rest } = this._data
      const preferences = projectObjects ? numberingPersistence : project(numberingPersistence && { ...numberingPersistence, ownership: {} })
      const objects = projectObjects ? projectObjects(objectNumberingPersistence && { ...objectNumberingPersistence, ownership: {} }) : objectNumberingPersistence
      return JSON.stringify([rest,preferences,objects])
    }
    const before = snapshot()
    return () => !this.closed && !this.conflicted && this.repository === this.host.config && this.repository.configDir === this.destination.configDir &&
      before === snapshot()
  }
  storedUi(): Partial<InkChapterUiSettings> { return Object.hasOwn(this._data,'ui') ? this._data.ui ?? {} : {} }
  commitUi(next: Partial<InkChapterUiSettings>, check: () => void) {
    this.commitSection('ui',next as InkChapterUiSettings,check)
  }
  commitNumbering<K extends NumberingSection>(key: K, next: InkChapterSettings[K], check: () => void) {
    this.commitSection(key,next,check)
  }
  commitImage(next: NonNullable<InkChapterSettings['image']>, check: () => void) { this.commitSection('image',next,check) }
  storedWorkflows(): unknown { return Object.hasOwn(this._data,'workflows') ? this._data.workflows : undefined }
  commitWorkflows(next: unknown, check: () => void) { this.commitSection('workflows',next,check) }
  storedTemplates(): unknown { return Object.hasOwn(this._data,'uiTemplates') ? this._data.uiTemplates : undefined }
  commitTemplates(next: unknown, check: () => void) { this.commitSection('uiTemplates',next,check) }
  private snapshot() { return JSON.stringify({ version: this.version, settings: this._data }) }
  /** Synchronous, bounded transition for the combination manager only. Neither the
   * debounced framework return nor its error-swallowing write is a disk receipt. */
  commitModules(changes: Record<string,boolean>, activate: () => void) {
    this.commitSection('moduleEnabled',{ ...this.get('moduleEnabled'), ...changes },activate)
  }
  private commitSection<K extends NumberingSection | 'image' | 'moduleEnabled' | 'ui' | 'uiTemplates' | 'workflows'>(key: K, next: InkChapterSettings[K], activate: () => void) {
    const current = () => !this.closed && !this.conflicted && this.filename === 'data/ranzhi.inkchapter' && !this.publishing &&
      this.host.config === this.repository && this.repository.configDir === this.destination.configDir &&
      !pending.get(this.repository)?.has(this.key)
    if (!current()) throw Error('CONFIG_CONFLICT')
    const before = this.snapshot()
    const after = JSON.stringify({ version: this.version, settings: { ...this._data, [key]: next } })
    commitSettings(this.destination.configDir,before,after,() => {
      activate()
      if (!current() || this.snapshot() !== before) throw Error('CONFIG_CONFLICT')
    },this.repository.isUsingGlobalConfig)
    this.baseline = after
    this.publishing = after
    try {
      this.set(key,next)
      if (this.snapshot() !== after) throw Error('CONFIG_UNCONFIRMED')
    } catch { this.conflicted = true; throw Error('CONFIG_UNCONFIRMED') }
    finally { this.publishing = undefined }
  }

  override save(): void {
    if (this.closed || !this.destination?.configDir || this.host.config !== this.repository
      || this.host.config.configDir !== this.destination.configDir) return
    this.revision++
    // Detach nested objects too. Only changes accepted before a switch may drain.
    let latest: string
    try {
      latest = this.snapshot()
      if (this.publishing === latest) return
    } catch {
      console.error('[InkChapter] 配置序列化失败')
      return
    }
    if (this.baseline !== undefined) {
      if (this.conflicted || latest === this.baseline) return
      try {
        if (this.publishing) throw Error('CONFIG_CONFLICT')
        commitSettings(this.destination.configDir,this.baseline,latest,() => {
          if (this.closed || this.snapshot() !== latest || this.repository !== this.host.config ||
              this.repository.configDir !== this.destination.configDir) throw Error('CONFIG_CONFLICT')
        },this.repository.isUsingGlobalConfig)
        this.baseline = latest
      } catch {
        this.conflicted = true
        const message = '墨章设置未保存：其他窗口已修改配置，或文件不可写。请重新打开文档库核对设置。'
        try { Notice.error(message) } catch { console.error('[InkChapter]',message) }
      }
      return
    }
    let queue = pending.get(this.repository)
    if (!queue) {
      queue = new Map()
      pending.set(this.repository, queue)
    }
    const writing = queue.has(this.key)
    queue.set(this.key, latest)
    if (!writing) void this.flush(queue)
  }

  private async flush(queue: Map<string, string>): Promise<void> {
    let snapshot: string | undefined
    while ((snapshot = queue.get(this.key)) !== undefined) {
      try {
        await this.destination.writeConfigJson(this.filename, JSON.parse(snapshot))
      } catch {
        console.error('[InkChapter] 配置写入失败')
      }
      if (queue.get(this.key) === snapshot) queue.delete(this.key)
    }
    if (!queue.size) pending.delete(this.repository)
  }

  dispose(): void {
    this.closed = true
  }
}
