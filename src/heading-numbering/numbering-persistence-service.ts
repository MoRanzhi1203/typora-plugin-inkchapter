/**
 * R08 — Heading number persistence runtime service.
 *
 * Owns the lifecycle the pure planner cannot: read the live buffer, plan with
 * the SAME unified engine result, guard against write→listener→write recursion,
 * record ownership, and expose the six commands.
 *
 * Safety:
 *   - only headings and verified prefixes on demoted headings may change;
 *   - the write goes through Typora's reload with undo preserved (one undo entry);
 *   - a document switch resets every guard;
 *   - feature-off never deletes persisted numbers.
 */

import { headingNumberingState } from './heading-numbering-state'
import { loadPrefixHistory, savePrefixHistory, transferPrefixes } from './heading-prefix-history'
import type { WrittenPrefixes } from './heading-prefix-history'
import { onlyTableStyleChanged } from './document-properties'
import { SourceHeadingView, captureHeadingCaret } from './source-heading-view'
import { createHash } from 'crypto'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { captureNumberingDocument } from '../infrastructure/document-binding'
import { editSourceLines } from '../infrastructure/source-patches'
import type { PluginSettings } from '@typora-community-plugin/core'
import type { InkChapterSettings } from '../settings/settings-model'
import type { HeadingNumberingSettings, UnnumberedCounterPolicy } from './heading-types'
import {
  parseMarkdownHeadings,
  planHeadingNumberPersistence,
  resolveOwnershipRecord,
  normalizeHeadingTitle,
  type HeadingNumberOwnership,
  type HeadingNumberOwnershipRecord,
  type HeadingNumberPersistenceFacts,
  type HeadingNumberPersistencePlan,
  type HeadingNumberPatch,
  type HeadingNumberPlanStats,
  type ExistingHeadingNumberPolicy,
  type HeadingNumberWriteState,
  type NumberingPersistenceSettings,
  type SourceOverrideEntry,
} from './heading-number-persistence'
import { alphabeticSourceToken, canonicalNumberLabel, scanHeadingNumber } from './heading-number-source-scanner'
import { stripHeadingManualNumberPrefix } from '../document-utilities/document-diagnostics-heading-manual-number-prefix-v1'
import {
  checkNumberingConflicts,
  type NumberingConflictReport,
} from './heading-number-conflict-check'
import {
  getDocumentOwnership,
  normalizeNumberingPersistenceConfig,
  resolveNumberingPersistenceSettings,
  withDocumentOwnership,
  withNumberingPersistenceSettings,
  withoutNumberingPersistenceDocumentOverride,
  type NumberingPersistenceConfig,
} from './numbering-persistence-settings'

const sourceDigest = (text: string) => createHash('sha256').update(text, 'utf16le').digest('hex')

function isStandaloneParagraph(source: string): boolean {
  const { children } = fromMarkdown(source)
  return children.length === 1 && children[0].type === 'paragraph'
}

export const NUMBERING_PERSISTENCE_SETTINGS_KEY = 'numberingPersistence'

export interface NumberingPersistenceDeps {
  prefixStorage?: () => Pick<Storage, 'getItem' | 'setItem'>
  /** A handoff invalidates even timers which fire after control has returned. */
  automaticWriteRevision?: () => number | null
  /** Null while the editor has an unfinished composition or lost its binding. */
  editorRevision?: () => number | null
  settings: PluginSettings<InkChapterSettings>
  getDocumentKey: () => string | null
  getMarkdown: () => string | null
  getHeadingSettings: () => HeadingNumberingSettings
  getSourceOverrideEntries: () => {
    entries: SourceOverrideEntry[]
    counterPolicy: UnnumberedCounterPolicy
  }
  getActiveFilePath?: () => string | null
  history?: () => { generation: number; index: number; commandStack: readonly unknown[] } | undefined
  /**
   * Source writes must use the SAME visible heading grammar as the editor
   * (`第一章`), never the plugin-style engine label (`1.`).
   */
  shouldUseAdaptiveDocumentStyle?: () => boolean
  reloadContentPreservingUndo?: (markdown: string, current?: () => boolean) => void
  reloadContent?: (markdown: string, current?: () => boolean) => void
  /** R04 — invalidate stale heading projections after an authoritative write. */
  onSourceNumberWritten?: () => void
  /** Write the numbered copy next to the document. Returns the written name. */
  writeExportFile?: (fileName: string, content: string) => string | null
  notify?: (kind: 'info' | 'warning' | 'error', message: string) => void
  onEditorEdit?: (listener: () => void) => () => void
  onBeforeSave?: (listener: () => void) => () => void
  onDocumentSwitch?: (listener: () => void) => () => void
  registerDisposable?: (fn: () => void) => void
}

export type NumberingSyncStatus = 'APPLIED' | 'UNCHANGED' | 'SKIPPED' | 'FAILED'

export interface NumberingSyncResult {
  ok: boolean
  status: NumberingSyncStatus
  reason: string
  detail?: string
  patchCount: number
  stats: HeadingNumberPlanStats | null
  conflicts: NumberingConflictReport | null
  /** Present when a combined save transaction plans without writing. */
  nextMarkdown?: string
  current?: () => boolean
  commitOwnership?: (verifiedMarkdown: string) => void
}

export interface NumberingExportResult extends NumberingSyncResult {
  /** The numbered Markdown (never written back to the original document). */
  markdown: string | null
  fileName: string | null
}

export interface NumberingPreviewHeading {
  line: number
  level: number
  title: string
  label: string
  after: string
}

const AUTO_SYNC_DEBOUNCE_MS = 400
/** R58 — automatic triggers that must NOT overwrite a user-edited wrong number. */
const automaticHeadingRules = (settings: HeadingNumberingSettings) =>
  JSON.stringify([settings.numberingStart, settings.maxDepth, settings.s6Configured, settings.levels])
const AUTOMATIC_SYNC_REASONS = new Set(['auto-edit', 'save'])

export class NumberingPersistenceService {
  private static readonly EXPORT_SUFFIX = '.numbered.md'

  private writing = false
  private live = false
  private disposed = false
  private planning = false
  private resumeOnBind = false
  private activation = false
  private lastPolicy?: string
  private displayEpoch = 0
  private lastVisibility?: boolean
  private readonly view = new SourceHeadingView()
  private baseline?: {
    current: () => boolean; plan: HeadingNumberPersistencePlan; enabled: boolean; rules: string
    resuming?: boolean
  }
  private undoTarget?: {
    before: string; after: string; index: number; command: unknown
    generation: number; caret?: () => void; undone: boolean
    previousPrefixes?: WrittenPrefixes; nextPrefixes?: WrittenPrefixes
  }

  /** The native source editor owns its buffer until Typora remounts #write. */
  sourceViewChanged(source: boolean) {
    if (!this.live) return
    if (source) { this.cancelEdit(); this.view.clear(); return }
    this.refreshEditor()
    this.scheduleAutoSync()
  }

  private lastStructure?: string
  private maintenanceEpoch = 0
  private writtenRows?: { current: () => boolean; rows: Set<string> }
  private writtenPrefixes?: WrittenPrefixes
  private historyBound?: () => boolean

  private restoreSavedPrefixes(current: () => boolean) {
    if (this.historyBound?.() || !this.deps.prefixStorage) return
    const file = this.deps.getActiveFilePath?.(), markdown = this.deps.getMarkdown()
    if (!file || !markdown) return
    this.historyBound = current
    try {
      const saved = loadPrefixHistory(this.deps.prefixStorage(), file, markdown)
      if (saved && current()) this.writtenPrefixes = { current, markdown, ...saved }
    } catch { /* Unavailable profile storage never grants ownership. */ }
  }

  recordVerifiedSave(markdown: string) {
    const file = this.deps.getActiveFilePath?.(), proof = this.writtenPrefixes
    if (!this.live || !file || !this.deps.prefixStorage || this.deps.getMarkdown() !== markdown ||
        !this.baseline?.current()) return
    try {
      const titles = proof?.current() ? transferPrefixes(proof, markdown) : new Map<number, string>()
      savePrefixHistory(this.deps.prefixStorage(), file, markdown, titles, this.demotedPrefixes(markdown))
    } catch { /* Profile quota must not interfere with the host save. */ }
  }

  private rememberWrittenPrefixes(plan: HeadingNumberPersistencePlan, before: string, markdown: string, adopted = false) {
    if (before === markdown && !adopted) return
    const written = new Map(plan.headings.filter(row =>
      (row.before !== row.after && (row.action === 'write' || row.action === 'update')) ||
      (adopted && row.ownership === 'adopted' && !row.extra.length)).map(row => [row.line, row]))
    const previous = this.writtenPrefixes
    const retained = previous?.current() && transferPrefixes(previous, before)
    const unchanged = new Set(plan.headings.filter(h => h.before === h.after).map(h => h.line))
    const titles = new Map<number, string>()
    const headings = parseMarkdownHeadings(markdown).headings
    // A combined save can insert captions between headings. Transfer evidence
    // only if the complete ordered heading sequence survived the verified write.
    const planned = markdown === plan.nextMarkdown ? headings : parseMarkdownHeadings(plan.nextMarkdown).headings
    if (planned.length !== headings.length || planned.some((h, i) => h.raw !== headings[i].raw)) return
    for (const [position, heading] of headings.entries()) {
      const row = written.get(planned[position].line)
      const index = planned[position].line - 1
      const priorTitle = retained && retained.get(index)
      if (!row && priorTitle && unchanged.has(index + 1) && heading.text.length > priorTitle.length && heading.text.endsWith(priorTitle)) {
        titles.set(heading.line - 1, priorTitle)
      }
      if (!row || heading.raw !== row.after || !row.title.trim()) continue
      const label = plan.ownership[row.identity]?.numberText
      if (label && heading.text.startsWith(label) && heading.text.endsWith(row.title) &&
        heading.text.length >= label.length + row.title.length &&
        /^[\t \u00a0\u3000]*$/.test(heading.text.slice(label.length, -row.title.length))) {
        titles.set(heading.line - 1, row.title)
      }
    }
    const history = this.deps.history?.()
    const index = history?.index ?? -1
    const command = history?.commandStack[index]
    const current = this.captureSession()
    this.writtenPrefixes = titles.size ? { markdown, titles, current: () => {
      if (!current()) return false
      if (index < 0) return true
      const live = this.deps.history?.()
      return command != null && !!live && live.index >= index && live.commandStack[index] === command
    } } : undefined
  }

  private markerContinuity(previous: string, markdown: string) {
    const eol = /\r\n|\r|\n/
    const before = previous.split(eol), after = markdown.split(eol)
    if (before.length !== after.length) return undefined
    const headingsBefore = new Map(parseMarkdownHeadings(previous).headings.map(h => [h.line - 1, h.text]))
    const headingsAfter = new Map(parseMarkdownHeadings(markdown).headings.map(h => [h.line - 1, h.text]))
    // Only marker changes on the same source lines establish correspondence.
    // In particular, moving text, editing a number, or changing a fence
    // invalidates the proof. Never search the body for a matching number.
    for (const [i, text] of after.entries()) {
      if (text === before[i]) continue
      const oldTitle = headingsBefore.get(i), newTitle = headingsAfter.get(i)
      if ((oldTitle ?? before[i]) !== (newTitle ?? text)) return undefined
    }
    return { before, after, headingsBefore, headingsAfter }
  }

  private writtenHeadingTitles() {
    const proof = this.writtenPrefixes
    if (!proof?.current()) return undefined
    const titles = new Map<string, string>()
    const seen = new Set<string>()
    for (const h of parseMarkdownHeadings(proof.markdown).headings) {
      const title = proof.titles.get(h.line - 1)
      if (seen.has(h.text)) titles.delete(h.text)
      else if (title) titles.set(h.text, title)
      seen.add(h.text)
    }
    return titles
  }

  private demotedPrefixes(markdown: string) {
    const proof = this.writtenPrefixes
    const replacements = new Map<number, string>()
    if (!proof?.current() || (proof.markdown === markdown && !proof.pending?.size)) return replacements
    const continuity = this.markerContinuity(proof.markdown, markdown)
    if (!continuity) return replacements
    const { before, after, headingsBefore, headingsAfter } = continuity
    // Typora can still show a paragraph while its Markdown already parses as
    // an ordered item. Only the exact line of a verified marker-only change
    // may cross that boundary. Never unwrap an existing or multi-item list.
    let blocks: Map<number, string> | undefined
    for (const [i, text] of after.entries()) {
      const pending = text === before[i] ? proof.pending?.get(i) : undefined
      const title = pending ?? (headingsBefore.get(i) === text ? proof.titles.get(i) : undefined)
      if (title && !headingsAfter.has(i) &&
        !after[i - 1]?.trim() && !after[i + 1]?.trim() &&
        isStandaloneParagraph(title)) {
        if (!blocks) {
          blocks = new Map()
          for (const node of fromMarkdown(markdown).children) {
            if (!node.position || node.position.start.line !== node.position.end.line) continue
            if (node.type === 'paragraph' || (node.type === 'list' && node.ordered && node.children.length === 1)) {
              blocks.set(node.position.start.line - 1, node.type)
            }
          }
        }
        if (blocks.has(i)) replacements.set(i, title)
      }
    }
    return replacements
  }

  private get writtenAlphabeticRows() {
    return this.writtenRows?.current() ? this.writtenRows.rows : undefined
  }

  // Bare I/A and dotted I.II are ambiguous once the old preset is gone.
  // Retain only exact rows we just wrote or preserved, never a guessed prefix.
  private rememberAlphabeticRows(plan: HeadingNumberPersistencePlan) {
    const prior = this.writtenAlphabeticRows
    const rows = new Set<string>()
    for (const h of plan.headings) {
      if (h.before === h.after) {
        if (prior?.has(h.before)) rows.add(h.before)
        continue
      }
      const token = alphabeticSourceToken(h.after.replace(/^ {0,3}#{1,6}[ \t]+/, ''))
      if (token && token.title === h.title && token.label === plan.ownership[h.identity]?.numberText) rows.add(h.after)
    }
    this.writtenRows = rows.size ? { current: this.captureSession(), rows } : undefined
  }

  // Some native commands (notably a level change in large documents) publish
  // a new heading tree without firing markdownEditor.edit. Consume the same
  // bindings as navigation; only a structural edge requests a source check.
  refreshStructure = (bindings: readonly { element: Element | null }[]): void => {
    this.refreshEditor()
    if (!this.live || this.writing || !this.baseline?.current()) return
    const shape = bindings.map(({ element }) => element?.tagName + ':' + element?.getAttribute('cid')).join('|')
    const previous = this.lastStructure
    this.lastStructure = shape
    if (previous !== shape && this.autoTimer === null && (previous !== undefined
      || bindings.length !== this.baseline.plan.headings.length
      || bindings.some(({ element }, i) => element?.tagName !== 'H' + this.baseline!.plan.headings[i].level))) {
      this.scheduleAutoSync()
    }
  }

  /** Bind only after both the source session and document scope are available. */
  bindEditor(reactivated = false): void {
    if (this.disposed) return
    this.resumeOnBind = reactivated
    this.live = true
    this.refreshEditor()
  }

  refreshEditor = (): void => {
    if (!this.live || this.writing) return
    const current = this.captureSession()
    if (!current()) { this.view.clear(); return }
    const settings = this.deps.getHeadingSettings()
    const { canShowNumbering } = headingNumberingState(settings)
    const canAutoMaintain = this.deps.automaticWriteRevision?.() !== null && headingNumberingState(settings).canAutoMaintain
    const rules = automaticHeadingRules(settings)
    const policy = JSON.stringify([rules, settings.enabled])
    if (policy !== this.lastPolicy) this.maintenanceEpoch++
    this.lastPolicy = policy
    if (canShowNumbering !== this.lastVisibility) this.displayEpoch++
    this.lastVisibility = canShowNumbering
    const previous = this.baseline
    const sourceView = typeof document !== 'undefined' && document.body.classList.contains('typora-sourceview-on')
    if (!canAutoMaintain && previous?.current()) {
      this.writtenRows = undefined
      this.pendingStructure = false
      previous.enabled = false
      previous.resuming = false
      this.cancelEdit()
    }
    if (sourceView) { this.view.clear(); return }
    if (!previous?.current()) {
      this.restoreSavedPrefixes(current)
      const plan = this.planCurrent()
      if (plan && current()) {
        // Opening or rebinding a draft establishes the comparison baseline only.
        // The current session authorization decides when the baseline may be reconciled.
        this.baseline = { current, plan, enabled: canAutoMaintain, rules }
        const resume = this.resumeOnBind && canAutoMaintain
        this.resumeOnBind = false
        if (resume) {
          this.baseline.resuming = true
          this.scheduleAutoSync(true)
        }
      }
    } else if (canAutoMaintain && (!previous.enabled || previous.rules !== rules)) {
      // Plan against the current rules. The old outline is only an identity
      // witness for level changes, never a source of numbering preferences.
      previous.resuming = true
      previous.enabled = true; previous.rules = rules
      this.scheduleAutoSync(true)
    }
    this.view.sync(!canShowNumbering, () => {
      if (!current()) return null
      const base = this.baseline
      if (!base?.current()) return null
      const text = this.deps.getMarkdown()
      if (text == null) return null
      const rows = parseMarkdownHeadings(text).headings
      return rows.length === base.plan.headings.length && rows.every((r,i) => r.raw === base.plan.headings[i].before)
        ? base.plan : this.planCurrent(text)
    })
  }

  private cancelEdit() {
    if (this.autoTimer !== null) clearTimeout(this.autoTimer)
    this.autoTimer = null
  }

  reconcileOnAuthorization(): void {
    this.activation = this.deps.automaticWriteRevision?.() !== null
    this.refreshEditor()
    if (this.activation && this.baseline?.current() && this.baseline.enabled) {
      this.baseline.resuming = true
      this.scheduleAutoSync(true)
    }
  }

  private editorHasFocus() {
    return typeof document !== 'undefined' && document.getElementById('write')?.contains(document.activeElement) === true
  }

  private readonly onResumeFocusOut = (event: FocusEvent) => {
    const baseline = this.baseline, root = document.getElementById('write')
    if (!baseline?.resuming || !root?.contains(event.target as Node) || root.contains(event.relatedTarget as Node | null)) return
    queueMicrotask(() => {
      if (this.live && this.baseline === baseline && baseline.current() && baseline.resuming && !this.editorHasFocus()) {
        this.scheduleAutoSync(true)
      }
    })
  }

  private continuity(markdown: string) {
    const baseline = this.baseline?.current() ? this.baseline : undefined
    const previous = baseline?.plan
    const continuity = new Set<string>(), historicalGaps = new Set<string>()
    const seen = new Set<string>(), ambiguous = new Set<string>()
    const rows = parseMarkdownHeadings(markdown).headings
    for (const row of rows) {
      if (seen.has(row.text)) ambiguous.add(row.text)
      seen.add(row.text)
    }
    const mixed = previous?.headings.some(h => h.detected)
    const sameLevels = previous && rows.length === previous.headings.length && rows.every((r,i) => r.level === previous.headings[i].level)
    for (const [i,h] of (previous?.headings ?? []).entries()) {
      const text = h.before.replace(/^ {0,3}#{1,6}[ \t]+/, '')
      if (h.validation.status === 'VALID' && !ambiguous.has(text)) continuity.add(text)
      if (mixed && !h.detected && h.label && text.trim()) {
        historicalGaps.add(text)
        // A save can precede the edit debounce. Renaming a historical gap is
        // not permission to fill it, even if its exact text no longer exists.
        if (sameLevels && !seen.has(text)) historicalGaps.add(rows[i].text)
      }
    }
    return { continuity, historicalGaps, changedLevelLines: previous && this.changedLevels(previous, rows) }
  }

  private changedLevels(previous: HeadingNumberPersistencePlan, rows: ReturnType<typeof parseMarkdownHeadings>['headings']) {
    const prior = new Map<string, number>()
    for (const row of previous.headings) {
      const text = row.before.replace(/^ {0,3}#{1,6}[ \t]+/, '')
      prior.set(text, prior.has(text) ? 0 : row.level)
    }
    const lines = new Set<number>()
    for (const row of rows) {
      const level = prior.get(row.text)
      if (level && row.level !== level) lines.add(row.line)
    }
    return lines
  }

  private remember(markdown: string) {
    if (!this.live || markdown !== this.deps.getMarkdown()) return
    this.baseline = undefined
    this.refreshEditor()
  }
  private lastWrittenHash: number | null = null
  private lastSignature: string | null = null
  private caretFrame?: number
  private pendingStructure = false
  private autoTimer: ReturnType<typeof setTimeout> | null = null
  private listeners = new Set<() => void>()
  private sessionEpoch = 0
  private ownershipHistory?: WeakMap<object, {
    key: string; index: number; current: () => boolean; before: string; after: string
    previous: Record<string, HeadingNumberOwnershipRecord>; next: Record<string, HeadingNumberOwnershipRecord>; undone: boolean
  }>
  private disposers: Array<() => void> = []
  private sourceUnavailable = false
  private lastResult: NumberingSyncResult | null = null
  /**
   * R239 — the last REAL write failure, bound to the exact source revision that
   * failed. It is cleared on a successful write, a document switch or any user
   * edit (the hash no longer matches), so a transient failure can never pin the
   * document to an error state forever.
   */
  private lastFailure: { documentKey: string | null; markdownHash: number; detail: string } | null = null

  constructor(private readonly deps: NumberingPersistenceDeps) {}

  // ── lifecycle ──────────────────────────────────────────

  start(): void {
    if (typeof document !== 'undefined') {
      const doc = document
      const afterComposition = (event: Event) => {
        if (this.pendingStructure && this.baseline?.current() &&
            doc.getElementById('write')?.contains(event.target as Node)) this.scheduleAutoSync()
      }
      doc.addEventListener('compositionend', afterComposition, true)
      this.disposers.push(() => doc.removeEventListener('compositionend', afterComposition, true))
      doc.addEventListener('focusout', this.onResumeFocusOut)
      this.disposers.push(() => doc.removeEventListener('focusout', this.onResumeFocusOut))
    }
    if (this.deps.onEditorEdit) {
      this.disposers.push(this.deps.onEditorEdit(() => this.scheduleAutoSync()))
    }
    if (this.deps.onBeforeSave) {
      this.disposers.push(this.deps.onBeforeSave(() => this.handleBeforeSave()))
    }
    if (this.deps.onDocumentSwitch) {
      this.disposers.push(this.deps.onDocumentSwitch(() => this.resetDocumentState()))
    }
    for (const dispose of this.disposers) this.deps.registerDisposable?.(dispose)
  }

  dispose(): void {
    this.disposed = true
    this.live = false
    if (this.caretFrame !== undefined) cancelAnimationFrame(this.caretFrame)
    this.lastStructure = undefined
    this.writtenRows = undefined
    this.writtenPrefixes = undefined
    this.baseline = this.undoTarget = undefined
    this.view.clear()
    this.sessionEpoch++
    this.ownershipHistory = undefined
    if (this.autoTimer !== null) {
      clearTimeout(this.autoTimer)
      this.autoTimer = null
    }
    for (const dispose of this.disposers.splice(0)) dispose()
    this.listeners.clear()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  // ── settings ───────────────────────────────────────────

  /** R130/R137 — read-only active document key (acceptance provenance). */
  getDocumentKey(): string | null {
    return this.deps.getDocumentKey() ?? null
  }

  getConfig(): NumberingPersistenceConfig {
    return normalizeNumberingPersistenceConfig(
      this.deps.settings.get(NUMBERING_PERSISTENCE_SETTINGS_KEY as keyof InkChapterSettings),
    )
  }

  getSettings(): NumberingPersistenceSettings {
    return resolveNumberingPersistenceSettings(this.getConfig(), this.deps.getDocumentKey())
  }

  /** R114 — does the ACTIVE document carry its own settings override? */
  hasDocumentOverride(): boolean {
    const documentKey = this.deps.getDocumentKey()
    if (!documentKey) return false
    return this.getConfig().documentOverrides[documentKey] != null
  }

  /**
   * R114 — restore isolation: delete the ACTIVE document's override instead of
   * writing the resolved values back as a new override. Acceptance uses this in
   * its cleanup so a test run can never leave a permanent document-level patch.
   */
  clearDocumentOverride(): void {
    const documentKey = this.deps.getDocumentKey()
    if (!documentKey) return
    const next = withoutNumberingPersistenceDocumentOverride(this.getConfig(), documentKey)
    this.deps.settings.set(NUMBERING_PERSISTENCE_SETTINGS_KEY as keyof InkChapterSettings, next as never)
    this.notifyListeners()
  }

  private permitsMaintenance(settings: NumberingPersistenceSettings) {
    return settings.storageMode === 'source' && settings.syncTiming !== 'manual' && settings.existingNumberPolicy !== 'detect-only'
  }

  canProtectPrefix(): boolean {
    if (this.deps.automaticWriteRevision?.() === null || !this.isCurrentEditor() || !headingNumberingState(this.deps.getHeadingSettings()).canAutoMaintain) return false
    const settings = this.getSettings()
    return this.permitsMaintenance(settings) && settings.protectManagedNumbers !== false
  }

  isEditorBound(): boolean { return this.live }
  isCurrentEditor(): boolean { return !this.disposed && (!this.live || this.baseline?.current() === true) }

  isSourceMode(): boolean {
    return this.getSettings().storageMode === 'source'
  }

  shouldDedupeProjections(): boolean {
    return this.getSettings().dedupeProjectedNumbers
  }

  setSettings(
    patch: Partial<NumberingPersistenceSettings>,
    scope: 'global' | 'document' = 'document',
  ): NumberingPersistenceSettings {
    const documentKey = this.deps.getDocumentKey()
    const next = withNumberingPersistenceSettings(this.getConfig(), patch, scope, documentKey)
    this.deps.settings.set(NUMBERING_PERSISTENCE_SETTINGS_KEY as keyof InkChapterSettings, next as never)
    this.notifyListeners()
    return resolveNumberingPersistenceSettings(next, documentKey)
  }

  /**
   * Restore the DEFAULT adaptive style behavior: a missing number follows the
   * document's own reliably detected format. Clears the "explicit user choice"
   * marker (and this document's style override) so a default-filled `'plugin'`
   * can never masquerade as a user decision.
   */
  resetAdaptiveNumberingStyle(): void {
    const config = this.getConfig()
    const documentKey = this.deps.getDocumentKey()
    const documentOverrides = { ...config.documentOverrides }
    if (documentKey && documentOverrides[documentKey]) {
      const copy = { ...documentOverrides[documentKey] }
      delete copy.adaptiveNumberingStyle
      if (Object.keys(copy).length > 0) documentOverrides[documentKey] = copy
      else delete documentOverrides[documentKey]
    }
    const next: typeof config = {
      ...config,
      documentOverrides,
      adaptiveNumberingStyleExplicit: false,
    }
    this.deps.settings.set(NUMBERING_PERSISTENCE_SETTINGS_KEY as keyof InkChapterSettings, next as never)
    this.notifyListeners()
  }

  getLastResult(): NumberingSyncResult | null {
    return this.lastResult
  }

  /**
   * R10 combined-save transaction: record the FINAL Markdown that was written
   * once for both heading and object patches, so the write-state surface does
   * not report a stale pending write.
   */
  markCommitted(markdown: string): void {
    this.remember(markdown)
    this.lastWrittenHash = hashMarkdown(markdown)
    this.lastSignature = computeHeadingStructureSignature(markdown)
    this.lastFailure = null
  }

  // ── planning / preview ─────────────────────────────────

  planCurrent(markdownOverride?: string): HeadingNumberPersistencePlan | null {
    const markdown = markdownOverride ?? this.deps.getMarkdown()
    if (markdown == null) return null
    const settings = this.getSettings()
    const overrides = this.deps.getSourceOverrideEntries()
    return planHeadingNumberPersistence(markdown, this.deps.getHeadingSettings(), {
      adaptiveDocumentStyle: this.deps.shouldUseAdaptiveDocumentStyle?.() === true,
      mode: settings.storageMode,
      policy: settings.existingNumberPolicy,
      writtenAlphabeticRows: this.writtenAlphabeticRows,
      ownership: getDocumentOwnership(this.getConfig(), this.deps.getDocumentKey()),
      overrideEntries: overrides.entries,
      counterPolicy: overrides.counterPolicy,
    })
  }

  /**
   * R239 — the ONE authoritative write-state surface consumed by diagnostics.
   * It NEVER equates "no source number" with a failure: only a real write error
   * yields `FAILED`, a disabled / render-only / blocked host never reports a
   * missing-number defect, and an authorised-but-not-yet-fired trigger stays
   * `PENDING_*`.
   */
  getWriteState(): HeadingNumberWriteState {
    return this.resolveWriteState(this.getSettings())
  }

  private resolveWriteState(persistence: NumberingPersistenceSettings): HeadingNumberWriteState {
    const headingSettings = this.deps.getHeadingSettings()
    if (!headingNumberingState(headingSettings).canAutoMaintain) return 'NOT_APPLICABLE'
    if (persistence.storageMode !== 'source') return 'RENDER_ONLY'
    if (this.writing) return 'WRITING'
    if (this.sourceUnavailable) return 'BLOCKED_NO_WRITE_API'
    const markdown = this.deps.getMarkdown()
    if (markdown != null) {
      const currentHash = hashMarkdown(markdown)
      if (this.lastWrittenHash !== null && currentHash === this.lastWrittenHash) return 'WRITTEN'
      if (this.lastFailure != null
        && this.lastFailure.documentKey === this.deps.getDocumentKey()
        && this.lastFailure.markdownHash === currentHash) return 'FAILED'
    }
    return persistence.syncTiming === 'manual' ? 'PENDING_MANUAL' : 'PENDING_AUTO'
  }

  /** R09 — the snapshot consumed by the central diagnostics panel (PURE read). */
  getDiagnosticsFacts(): HeadingNumberPersistenceFacts {
    const headingSettings = this.deps.getHeadingSettings()
    const persistence = this.getSettings()
    const overrides = this.deps.getSourceOverrideEntries()
    return {
      enabled: headingSettings.enabled === true,
      storageMode: persistence.storageMode,
      policy: persistence.existingNumberPolicy,
      dedupeProjectedNumbers: persistence.dedupeProjectedNumbers,
      adaptiveDocumentStyle: this.deps.shouldUseAdaptiveDocumentStyle?.() === true,
      settings: headingSettings,
      overrideEntries: overrides.entries,
      counterPolicy: overrides.counterPolicy,
      writtenAlphabeticRows: this.writtenAlphabeticRows,
      ownership: getDocumentOwnership(this.getConfig(), this.deps.getDocumentKey()),
      writeState: this.resolveWriteState(persistence),
      syncTiming: persistence.syncTiming,
    }
  }

  /** R09 — compact status for the settings card (mode / adopted / conflicts). */
  getStatusSummary(): {
    storageMode: NumberingPersistenceSettings['storageMode']
    policy: NumberingPersistenceSettings['existingNumberPolicy']
    syncTiming: NumberingPersistenceSettings['syncTiming']
    adoptedCount: number
    managedCount: number
    conflictCount: number
    errorCount: number
    hasConflicts: boolean
  } {
    const settings = this.getSettings()
    const ownership = getDocumentOwnership(this.getConfig(), this.deps.getDocumentKey())
    const records = Object.values(ownership)
    const report = this.checkConflicts()
    return {
      storageMode: settings.storageMode,
      policy: settings.existingNumberPolicy,
      syncTiming: settings.syncTiming,
      adoptedCount: records.filter(r => r.ownership === 'adopted' || r.ownership === 'user-preserved').length,
      managedCount: records.filter(r => r.ownership === 'inkchapter' || r.ownership === 'adopted').length,
      conflictCount: report?.issues.length ?? 0,
      errorCount: report?.errorCount ?? 0,
      hasConflicts: report?.hasConflict ?? false,
    }
  }

  /** Preview used by the settings card: source before/after for the current document. */
  getPreview(): {
    before: NumberingPreviewHeading[]
    changed: boolean
    stats: HeadingNumberPlanStats | null
    settings: NumberingPersistenceSettings
  } {
    const plan = this.planCurrent()
    const settings = this.getSettings()
    if (!plan) return { before: [], changed: false, stats: null, settings }
    return {
      before: plan.headings.slice(0, 12).map(h => ({
        line: h.line,
        level: h.level,
        title: h.title,
        label: h.label,
        after: h.after.trim(),
      })),
      changed: plan.changed,
      stats: plan.stats,
      settings,
    }
  }

  // ── commands ───────────────────────────────────────────


  /** Plan against a pinned buffer. The caller owns the source transaction, never the ledger. */
  prepareSourceCommand(command: 'write' | 'fill' | 'sync' | 'renumber' | 'remove' | 'clear-manual', markdown: string, line?: number, lines?: ReadonlySet<number>) {
    const active = this.captureSession(), id = this.getDocumentKey()
    if (!id || !active() || this.writing || this.deps.getMarkdown() !== markdown) return null
    const facts = this.getDiagnosticsFacts()
    if (command !== 'remove' && command !== 'clear-manual' &&
        !headingNumberingState(facts.settings).canRefreshNumbering) return null
    const proofOf = (data: HeadingNumberPersistenceFacts) => sourceDigest(JSON.stringify([
      id, data.settings, data.storageMode, data.policy, data.syncTiming, data.adaptiveDocumentStyle,
      data.overrideEntries, data.counterPolicy, data.ownership, [...(data.writtenAlphabeticRows ?? [])],
    ]))
    const proof = proofOf(facts)
    const current = () => active() && !this.writing && id === this.getDocumentKey() && this.deps.getMarkdown() === markdown &&
      proof === proofOf(this.getDiagnosticsFacts())
    let plan: HeadingNumberPersistencePlan | undefined
    let patches: HeadingNumberPatch[], next: string
    if (command === 'clear-manual') {
      const target = parseMarkdownHeadings(markdown).headings.find(h => h.line === line)
      if (!target) return null
      const after = stripHeadingManualNumberPrefix(target.raw)
      if (!after) return null
      patches = [{ line: target.line, before: target.raw, after }]
      next = editSourceLines(markdown,new Map([[target.line - 1,after]]))
    } else {
      const remove = command === 'remove', repair = command === 'renumber'
      // Changing the storage policy requires a separate settings grant and receipt.
      if (!remove && !repair && (!facts.enabled || facts.storageMode !== 'source' ||
          command === 'write' && facts.policy === 'detect-only')) return null
      plan = planHeadingNumberPersistence(markdown, repair ? { ...facts.settings, enabled: true } : facts.settings, {
        mode: 'source', reconcileAll: repair, policy: repair ? 'adaptive' : command === 'fill' ? 'preserve' : facts.policy,
        ownership: facts.ownership, overrideEntries: facts.overrideEntries, counterPolicy: facts.counterPolicy,
        ...(remove ? { removeManagedOnly: true } : { writtenAlphabeticRows: facts.writtenAlphabeticRows,
          adaptiveDocumentStyle: facts.adaptiveDocumentStyle, autoRepairMismatch: command !== 'write' }),
      })
      if (lines && plan.headings.filter(h => lines.has(h.line)).length !== lines.size) return null
      // Select only after computing counters across the complete outline. Unselected rows confer no ownership.
      const allowed = new Set(plan.headings.filter(row => (!lines || lines.has(row.line)) &&
        (command !== 'fill' || row.action === 'write')).map(row => row.line))
      patches = plan.patches.filter(p => allowed.has(p.line))
      next = patches.length === plan.patches.length ? plan.nextMarkdown :
        editSourceLines(markdown,new Map(patches.map(p => [p.line - 1,p.after])))
      if (patches.length !== plan.patches.length) plan = { ...plan, nextMarkdown: next, patches,
        headings: plan.headings.map(h => allowed.has(h.line) ? h : { ...h, after: h.before }) }
    }
    const record = this.trackOwnership(markdown,next)
    let used = false
    return { patches, next, proof, current, verified: (value: string) => {
      if (used || next === markdown || value !== next || !active() || id !== this.getDocumentKey() || this.deps.getMarkdown() !== next) return false
      used = true
      if (plan && command !== 'remove') {
        // A source edit is not consent to adopt unmodified manual numbers elsewhere.
        if (!this.reconcileOwnership()) return false
        const confirmed = getDocumentOwnership(this.getConfig(),id)
        for (const row of plan.headings) {
          if (row.before !== row.after && (row.action === 'write' || row.action === 'update'))
            confirmed[row.identity] = plan.ownership[row.identity]
        }
        this.persistOwnership(id,{ ...plan, ownership: confirmed })
        if (JSON.stringify(getDocumentOwnership(this.getConfig(),id)) !== JSON.stringify(confirmed)) return false
        if (this.live) this.rememberAlphabeticRows(plan)
      } else if (!this.reconcileOwnership()) return false
      record?.()
      this.remember(next)
      this.lastWrittenHash = hashMarkdown(next)
      this.lastSignature = computeHeadingStructureSignature(next)
      this.lastFailure = null
      return active() && id === this.getDocumentKey() && this.deps.getMarkdown() === next
    } }
  }

  writeNumbersToSource(): NumberingSyncResult {
    const policy = this.getSettings().existingNumberPolicy
    return this.explicitWrite('command-write-source', policy === 'detect-only' ? 'adopt' : undefined)
  }

  adoptExistingNumbers(): NumberingSyncResult {
    return this.explicitWrite('command-adopt', 'adopt')
  }

  private explicitWrite(reason: string, policy?: ExistingHeadingNumberPolicy): NumberingSyncResult {
    const current = this.captureSession()
    if (!current()) return this.skipped(reason, 'SOURCE_UNBOUND', '无法确认当前文档')
    const result = this.runSync(reason, 'source', policy)
    if (result.ok && current()) {
      this.setSettings({ storageMode: 'source', ...(policy ? { existingNumberPolicy: policy } : {}) })
    }
    return result
  }

  refreshNumbering(): NumberingSyncResult {
    return this.runSync('refresh-headings', 'source', 'adaptive')
  }

  repairAll(): NumberingSyncResult {
    return this.runSync('reviewed-repair', 'source', 'adaptive')
  }

  repairReviewed(reviewed: readonly HeadingNumberPatch[]): NumberingSyncResult {
    return this.runSync('reviewed-repair', 'source', 'adaptive', { reviewed })
  }

  resynchronizeAll(): NumberingSyncResult {
    if (!this.isSourceMode()) return this.skipped('command-resync', 'NOT_SOURCE_MODE', '当前不是源码持久化模式')
    return this.runSync('command-resync', 'source')
  }

  /**
   * Reconcile the ownership ledger with the LIVE source, WITHOUT writing.
   *
   * The ledger can never outlive the source it describes: a record is kept ONLY
   * when the live heading still carries the exact number it recorded. Records
   * left behind by a source-mode deletion / external edit / undo / manual-prefix
   * clear are dropped, and a source number is never re-labelled as ours without
   * proof. Safe to call after ANY verified source transaction.
   */
  reconcileOwnership(): boolean {
    const documentKey = this.deps.getDocumentKey()
    const markdown = this.deps.getMarkdown()
    if (!documentKey || markdown == null) return false
    const reconciled = this.reconciledRecords(documentKey,markdown)
    const config = this.getConfig()
    if (JSON.stringify(getDocumentOwnership(config, documentKey)) !== JSON.stringify(reconciled)) {
      this.deps.settings.set(
        NUMBERING_PERSISTENCE_SETTINGS_KEY as keyof InkChapterSettings,
        withDocumentOwnership(config, documentKey, reconciled) as never,
      )
      this.notifyListeners()
    }
    this.lastFailure = null
    return true
  }

  private reconciledRecords(documentKey: string, markdown: string) {
    const settings = this.getSettings()
    const headingSettings = this.deps.getHeadingSettings()
    const overrides = this.deps.getSourceOverrideEntries()
    const previous = getDocumentOwnership(this.getConfig(), documentKey)

    // Plan against an EMPTY ledger: every ownership claim must be re-proven by
    // the live source instead of being inherited from the old records.
    const plan = planHeadingNumberPersistence(markdown, headingSettings, {
      mode: 'render',
      policy: settings.existingNumberPolicy,
      ownership: {},
      overrideEntries: overrides.entries,
      counterPolicy: overrides.counterPolicy,
    })

    const now = Date.now()
    const reconciled: Record<string, HeadingNumberOwnershipRecord> = {}
    for (const heading of plan.headings) {
      const detected = heading.detected
      if (!detected) continue
      const prior = resolveOwnershipRecord(previous, heading.identity, heading.title, detected)
      const proven = prior != null
        && (prior.ownership === 'inkchapter' || prior.ownership === 'adopted')
        && canonicalNumberLabel(prior.numberText) === canonicalNumberLabel(detected.numberText)
      // A source number is never re-labelled as ours without proof; an
      // unverifiable number keeps the `unresolved` state (and its diagnostic).
      const ownership: HeadingNumberOwnership = proven
        ? prior.ownership
        : heading.ownership === 'unresolved' ? 'unresolved' : 'user-preserved'
      reconciled[heading.identity] = {
        identity: heading.identity,
        ownership,
        numberText: detected.numberText,
        updatedAt: now,
      }
    }

    return reconciled
  }

  /** A ledger-only operation never invokes the automatic fill path. Use the
   * same reconciliation as the panel, pin its inputs and publish synchronously. */
  prepareOwnershipRepair(markdown: string) {
    const active = this.captureSession(), key = this.getDocumentKey()
    const store = this.deps.settings as PluginSettings<InkChapterSettings> & {
      commitNumbering?(key:'numberingPersistence', next:NumberingPersistenceConfig, check:()=>void):void
    }
    if (!key || !active() || this.writing || !store.commitNumbering || markdown !== this.deps.getMarkdown()) return null
    const fingerprint = () => {
      const f = this.getDiagnosticsFacts()
      return sourceDigest(JSON.stringify([key,this.getConfig(),f.settings,f.overrideEntries,f.counterPolicy]))
    }
    const proof = fingerprint(), previous = getDocumentOwnership(this.getConfig(),key)
    const next = this.reconciledRecords(key,markdown)
    let added = 0, updated = 0
    for (const [id,row] of Object.entries(next)) {
      const old = previous[id]
      if (!old) added++
      else if (old.numberText !== row.numberText || old.ownership !== row.ownership) updated++
      else next[id] = old
    }
    const removed = Object.keys(previous).filter(id => !Object.hasOwn(next,id)).length
    const counts = { added,updated,removed }
    const current = () => active() && !this.writing && this.getDocumentKey() === key && this.deps.getMarkdown() === markdown && fingerprint() === proof
    let used = false
    return { proof,counts,current,verified:(value:string,connected?:()=>boolean) => {
      if (used || value !== markdown || !current() || !connected?.() || !(added || updated || removed)) return false
      used = true
      const raw = store.get(NUMBERING_PERSISTENCE_SETTINGS_KEY)
      const config = withDocumentOwnership(raw ?? this.getConfig(),key,next)
      store.commitNumbering!(NUMBERING_PERSISTENCE_SETTINGS_KEY,config,() => {
        if (!current() || !connected()) throw Error('CONFIG_CONFLICT')
      })
      this.notifyListeners()
      return active() && this.getDocumentKey() === key && this.deps.getMarkdown() === markdown &&
        JSON.stringify(getDocumentOwnership(this.getConfig(),key)) === JSON.stringify(next)
    } }
  }

  /**
   * Ledger repair for `HEADING_NUMBER_OWNERSHIP_CONFLICT`.
   *
   * Reconciles the ledger with the LIVE source (see `reconcileOwnership`) and
   * NEVER edits the Markdown by itself. Only when automatic persistence is
   * authorised for THIS document (`edit` trigger) does it complete MISSING
   * numbers through the existing fill flow — existing (possibly user-edited)
   * numbers are preserved byte-for-byte by the `preserve` policy.
   *
   * Returns false only when there is no document key / readable source.
   */
  repairHeadingOwnership(): boolean {
    if (!this.reconcileOwnership()) return false
    const settings = this.getSettings()
    if (this.deps.getHeadingSettings().enabled === true
      && settings.storageMode === 'source'
      && settings.syncTiming === 'edit') {
      // Authorised automatic persistence: complete missing numbers now. Wrong
      // or user-edited numbers stay untouched (preserve policy).
      this.fillMissingNumbers()
    }
    return true
  }

  /**
   * R244 — batch-complete ONLY reliably missing numbers. The plan runs with the
   * `preserve` policy, so every existing source number (correct OR wrong) is
   * kept byte-for-byte; a user's `9.` stays `9.` and remains a separate,
   * accurate order diagnostic until they choose an explicit repair.
   */
  fillMissingNumbers(): NumberingSyncResult {
    if (!this.isSourceMode()) {
      return this.skipped('command-fill-missing', 'NOT_SOURCE_MODE', '当前不是源码持久化模式，请先切换存储模式')
    }
    return this.runSync('command-fill-missing', 'source', 'preserve')
  }

  /**
   * Clear ONE heading's CONFIRMED manual number prefix in the LIVE source.
   *
   * Used by the explicit 「清除编号」 entry (and the one-shot command) so the
   * action never depends on a diagnostic still being present. The heading is
   * resolved by its source line + normalized title; an ambiguous/absent prefix
   * is refused (`NOT_APPLICABLE`) and the body is never touched. The write goes
   * through the same verified undo-preserving transaction as every other fix.
   */
  clearHeadingManualNumberAtLine(line1Based: number, expectedText?: string): NumberingSyncResult {
    const markdown = this.deps.getMarkdown()
    if (markdown == null) return this.failed('command-clear-manual', 'NO_MARKDOWN', '无法读取当前文档')
    const parsed = parseMarkdownHeadings(markdown)
    // Both sides are compared by the SAME "title with every confirmed prefix
    // removed" key, so a DOM heading that still shows `2. 标题` matches its
    // source line exactly.
    const expected = normalizeHeadingTitle(scanHeadingNumber(expectedText ?? '').title)
    const candidates = parsed.headings.filter(h =>
      (h.line === line1Based || h.line === line1Based - 1 || h.line === line1Based + 1)
      && (expected === '' || normalizeHeadingTitle(scanHeadingNumber(h.text).title) === expected))
    const target = candidates.find(h => h.line === line1Based)
      ?? (expected && candidates.length === 1 ? candidates[0] : undefined)
    if (!target) {
      return this.skipped('command-clear-manual', 'LINE_NOT_A_HEADING', '未能定位当前标题的源码行')
    }
    const next = stripHeadingManualNumberPrefix(target.raw)
    if (next === '' || next === target.raw) {
      return this.skipped('command-clear-manual', 'NOT_APPLICABLE', '当前标题没有可安全清除的编号')
    }
    if (!this.writeMarkdown(editSourceLines(markdown, new Map([[target.line - 1, next]])))) {
      return this.failed('command-clear-manual', 'WRITE_FAILED', '写入失败：编辑器不支持内容替换')
    }
    this.reconcileOwnership()
    const result: NumberingSyncResult = {
      ok: true,
      status: 'APPLIED',
      reason: 'command-clear-manual',
      detail: '已清除当前标题的手工编号',
      patchCount: 1,
      stats: null,
      conflicts: null,
    }
    this.lastResult = result
    this.lastFailure = null
    return result
  }

  removeManagedNumbers(): NumberingSyncResult {
    const markdown = this.deps.getMarkdown()
    if (markdown == null) return this.skipped('command-remove', 'NO_MARKDOWN', '无法读取当前文档')
    const settings = this.getSettings()
    const overrides = this.deps.getSourceOverrideEntries()
    const ownership = getDocumentOwnership(this.getConfig(), this.deps.getDocumentKey())
    if (Object.keys(ownership).length === 0) {
      return this.skipped('command-remove', 'NO_OWNERSHIP', '没有墨章管理的源码编号记录')
    }
    const plan = planHeadingNumberPersistence(markdown, this.deps.getHeadingSettings(), {
      mode: 'source',
      policy: settings.existingNumberPolicy,
      ownership,
      overrideEntries: overrides.entries,
      counterPolicy: overrides.counterPolicy,
      removeManagedOnly: true,
    })
    if (!plan.changed) {
      const result: NumberingSyncResult = {
        ok: true,
        status: 'UNCHANGED',
        reason: 'command-remove',
        patchCount: 0,
        stats: plan.stats,
        conflicts: null,
      }
      this.lastResult = result
      return result
    }
    const key = this.getDocumentKey()
    const record = this.trackOwnership(markdown, plan.nextMarkdown)
    const written = this.writeMarkdown(plan.nextMarkdown)
    if (!written) return this.failed('command-remove', 'WRITE_FAILED', '写入失败：编辑器不支持内容替换')
    if (key && this.getDocumentKey() === key) {
      const next = withDocumentOwnership(this.getConfig(), key, {})
      this.deps.settings.set(NUMBERING_PERSISTENCE_SETTINGS_KEY as keyof InkChapterSettings, next as never)
      record?.()
    }
    const result: NumberingSyncResult = {
      ok: true,
      status: 'APPLIED',
      reason: 'command-remove',
      detail: `已移除 ${plan.stats.removed} 个墨章管理的编号`,
      patchCount: plan.patches.length,
      stats: plan.stats,
      conflicts: null,
    }
    this.lastResult = result
    this.lastSignature = computeHeadingStructureSignature(plan.nextMarkdown)
    return result
  }

  checkConflicts(): NumberingConflictReport | null {
    const plan = this.planCurrent()
    if (!plan) return null
    const settings = this.getSettings()
    return checkNumberingConflicts(plan, {
      numberingEnabled: this.deps.getHeadingSettings().enabled === true,
      storageMode: settings.storageMode,
      policy: settings.existingNumberPolicy,
      // R239/R243 — the settings-card conflict check uses the SAME write-state
      // authority as the central panel, so a pending save is never a "missing".
      writeState: this.resolveWriteState(settings),
      syncTiming: settings.syncTiming,
    })
  }

  materializeHeadingCopy(markdown: string) {
    const overrides = this.deps.getSourceOverrideEntries()
    // §18 — export copies fill MISSING numbers and preserve real source numbers.
    return planHeadingNumberPersistence(markdown, this.deps.getHeadingSettings(), {
      mode: 'export',
      policy: 'preserve',
      writtenAlphabeticRows: this.writtenAlphabeticRows,
      ownership: getDocumentOwnership(this.getConfig(), this.deps.getDocumentKey()),
      overrideEntries: overrides.entries,
      counterPolicy: overrides.counterPolicy,
      adaptiveDocumentStyle: this.deps.shouldUseAdaptiveDocumentStyle?.() === true,
    })
  }

  exportNumberedMarkdown(): NumberingExportResult {
    const markdown = this.deps.getMarkdown()
    if (markdown == null) {
      return { ...this.skipped('command-export', 'NO_MARKDOWN', '无法读取当前文档'), markdown: null, fileName: null }
    }
    const plan = this.materializeHeadingCopy(markdown)
    const fileName = this.resolveExportFileName()
    const written = this.deps.writeExportFile?.(fileName, plan.nextMarkdown) ?? null
    if (written == null) {
      return {
        ok: false,
        status: 'FAILED',
        reason: 'command-export',
        detail: '导出失败：无法写入编号副本',
        patchCount: plan.patches.length,
        stats: plan.stats,
        conflicts: null,
        markdown: plan.nextMarkdown,
        fileName: null,
      }
    }
    const result: NumberingExportResult = {
      ok: true,
      status: plan.changed ? 'APPLIED' : 'UNCHANGED',
      reason: 'command-export',
      detail: `已导出编号副本：${written}`,
      patchCount: plan.patches.length,
      stats: plan.stats,
      conflicts: null,
      markdown: plan.nextMarkdown,
      fileName: written,
    }
    this.lastResult = result
    return result
  }

  /** Synchronise now (command / save / auto). Never throws. */
  runSync(
    reason: string,
    modeOverride?: 'source',
    policyOverride?: ExistingHeadingNumberPolicy,
    options?: { markdown?: string; write?: boolean; reviewed?: readonly HeadingNumberPatch[] },
  ): NumberingSyncResult {
    if (this.disposed || this.planning) return this.skipped(reason, 'INACTIVE', '任务已失效或正在协调编号')
    this.planning = true
    try {
      return this.synchronize(reason, modeOverride, policyOverride, options)
    } finally {
      this.planning = false
    }
  }

  private synchronize(
    reason: string,
    modeOverride?: 'source',
    policyOverride?: ExistingHeadingNumberPolicy,
    options?: { markdown?: string; write?: boolean; reviewed?: readonly HeadingNumberPatch[] },
  ): NumberingSyncResult {
    if (this.writing) return this.skipped(reason, 'WRITE_IN_PROGRESS', '正在写入编号，已跳过')
    const editorRevision = this.deps.editorRevision?.()
    const refresh = reason === 'refresh-headings'
    const active = this.captureSession()
    const inputSource = this.deps.getMarkdown()
    const markdown = options?.markdown ?? inputSource
    if (markdown == null) return this.skipped(reason, 'NO_MARKDOWN', '无法读取当前文档')
    const settings = this.getSettings()
    const automatic = this.live && AUTOMATIC_SYNC_REASONS.has(reason)
    if (automatic && (!this.permitsMaintenance(settings) || !this.baseline?.current())) {
      return this.skipped(reason, 'LEGACY_WRITE_DISABLED', '原配置未授权自动写入')
    }
    // Some native IMEs keep candidates outside Typora's DOM and deliver only
    // the final insertText. Keep the resume transaction pending while a native
    // editor owns focus so a whole-buffer reload cannot erase an unseen candidate.
    if (automatic && this.baseline?.resuming && !this.activation && this.editorHasFocus()) {
      return this.skipped(reason, 'EDITOR_FOCUSED', '退出正文编辑后恢复标题编号')
    }
    const mode = automatic ? 'source' : modeOverride ?? settings.storageMode
    if (mode !== 'source') {
      return this.skipped(reason, 'NOT_SOURCE_MODE', '当前存储模式不写入源码')
    }
    const writeRevision = this.deps.automaticWriteRevision?.()
    const maintenanceEpoch = this.maintenanceEpoch
    const displayEpoch = this.displayEpoch
    const original = this.deps.getHeadingSettings()
    if (!AUTOMATIC_SYNC_REASONS.has(reason) && !headingNumberingState(original).canRefreshNumbering) {
      return this.skipped(reason, 'NUMBERING_HIDDEN', '显示标题编号后可刷新')
    }
    if (AUTOMATIC_SYNC_REASONS.has(reason) && !headingNumberingState(original).canAutoMaintain) {
      return this.skipped(reason, 'NUMBERING_DISABLED', '自动维护已暂停，源码编号保持不变')
    }
    const full = refresh || (automatic && this.baseline?.resuming === true)
    const syncPolicy = (heading: HeadingNumberingSettings, persistence: NumberingPersistenceSettings) =>
      JSON.stringify([automatic ? { ...heading, headingNumberingVisible: undefined } : heading, persistence])
    const policy = syncPolicy(original, settings)
    const automaticCurrent = () => {
      if (this.disposed || editorRevision === null || editorRevision !== this.deps.editorRevision?.()) return false
      const now = this.deps.getHeadingSettings()
      if (policy !== syncPolicy(now, this.getSettings()) || maintenanceEpoch !== this.maintenanceEpoch ||
          refresh && displayEpoch !== this.displayEpoch) return false
      if (!automatic && !refresh) return true
      return this.live && this.baseline?.current() === true && (refresh
        ? headingNumberingState(now).canRefreshNumbering : headingNumberingState(now).canAutoMaintain) &&
        (refresh || writeRevision !== null && writeRevision === this.deps.automaticWriteRevision?.()) &&
        (refresh || (!(this.baseline.resuming && !this.activation && this.editorHasFocus()) && this.permitsMaintenance(this.getSettings()))) &&
        (typeof document === 'undefined' || !document.body.classList.contains('typora-sourceview-on'))
    }
    const headingSettings = refresh || reason === 'reviewed-repair' ? { ...original, enabled: true } : original
    if (headingSettings.enabled !== true) {
      return this.skipped(reason, 'NUMBERING_DISABLED', '标题编号已关闭，源码编号保持不变')
    }
    const overrides = this.deps.getSourceOverrideEntries()
    const documentKey = this.deps.getDocumentKey()
    if (automatic && (!active() || this.isUndone(markdown))) return this.skipped(reason, 'STALE_OR_UNDONE', '文档已变化或已撤销')
    if (!automaticCurrent()) return this.skipped(reason, 'STALE_POLICY', '自动维护状态已变化')
    const reviewed = options?.reviewed
    const headingPlan = planHeadingNumberPersistence(markdown, headingSettings, {
      mode: 'source',
      reviewedLines: reviewed && new Set(reviewed.map(p => p.line)),
      policy: automatic ? 'adaptive' : policyOverride ?? settings.existingNumberPolicy,
      writtenAlphabeticRows: this.writtenAlphabeticRows,
      ownership: getDocumentOwnership(this.getConfig(), documentKey),
      writtenTitles: automatic || refresh ? this.writtenHeadingTitles() : undefined,
      ...(full && this.baseline ? { reconcileAll: true, changedLevelLines: this.changedLevels(this.baseline.plan, parseMarkdownHeadings(markdown).headings) }
        : automatic ? this.continuity(markdown) : {}),
      overrideEntries: overrides.entries,
      counterPolicy: overrides.counterPolicy,
      // R58 — automatic save/edit sync (default adaptive) diagnoses a user's
      // wrong number instead of overwriting it; explicit commands still repair.
      autoRepairMismatch: !AUTOMATIC_SYNC_REASONS.has(reason) && reason !== 'command-write-source',
      // Adoption changes the policy only after the write succeeds. A gap-only
      // fill still follows the document grammar even though it uses 'preserve'.
      adaptiveDocumentStyle: policyOverride !== 'adopt' && this.deps.shouldUseAdaptiveDocumentStyle?.() === true,
    })
    const demoted = (automatic || refresh) && markdown === inputSource ? this.demotedPrefixes(markdown) : undefined
    const sourceLines = demoted?.size ? markdown.split(/\r\n|\r|\n/) : []
    const plan = demoted?.size ? {
      ...headingPlan,
      nextMarkdown: editSourceLines(headingPlan.nextMarkdown, demoted),
      patches: [...headingPlan.patches, ...Array.from(demoted, ([line, after]) => ({
        line: line + 1, before: sourceLines[line], after,
      }))],
      changed: true,
      stats: { ...headingPlan.stats, removed: headingPlan.stats.removed + demoted.size,
        changedLines: headingPlan.stats.changedLines + demoted.size },
    } : headingPlan
    if (reviewed && (!reviewed.length || reviewed.length !== plan.patches.length || reviewed.some((p, i) => {
      const live = plan.patches[i]
      return live.line !== p.line || live.before !== p.before || live.after !== p.after
    }))) return this.failed(reason, 'STALE_REVIEW', '修复内容已变化，请重新预览。')
    const current = this.captureSession()
    const commitOwnership = (verifiedMarkdown: string) => {
      if (current() && documentKey === this.deps.getDocumentKey() && verifiedMarkdown === this.deps.getMarkdown()) {
        if (!automatic && !refresh) this.persistOwnership(documentKey, plan)
        if (this.live && inputSource != null && (verifiedMarkdown === plan.nextMarkdown || options?.write === false)) {
          this.rememberWrittenPrefixes(plan, inputSource, verifiedMarkdown, reason === 'command-adopt')
        }
      }
    }

    if (!active() || inputSource !== this.deps.getMarkdown() || !automaticCurrent()) {
      return this.skipped(reason, 'STALE_SOURCE', '文档或自动维护状态已变化')
    }
    if (!plan.changed) {
      if ((automatic || refresh) && this.baseline?.current()) {
        this.baseline.plan = plan
        this.baseline.resuming = false
      }
      if (options?.write !== false) commitOwnership(markdown)
      this.lastFailure = null
      const result: NumberingSyncResult = {
        ok: true,
        status: 'UNCHANGED',
        reason,
        patchCount: 0,
        stats: plan.stats,
        conflicts: null,
        ...(options?.write === false ? { nextMarkdown: markdown } : {}),
      }
      this.lastResult = result
      return result
    }
    if (options?.write === false) {
      // Combined save transaction: the caller writes BOTH heading and object
      // patches once, so one Ctrl+S can never discard the other service's work.
      const result: NumberingSyncResult = {
        ok: true,
        status: 'APPLIED',
        reason,
        detail: `已计划 ${plan.patches.length} 个标题编号`,
        patchCount: plan.patches.length,
        stats: plan.stats,
        conflicts: null,
        nextMarkdown: plan.nextMarkdown,
        current: () => active() && inputSource === this.deps.getMarkdown() && automaticCurrent(),
        commitOwnership,
      }
      return result
    }
    const record = policyOverride === 'adopt' ? this.trackOwnership(markdown, plan.nextMarkdown) : undefined
    if (!active() || markdown !== this.deps.getMarkdown() || !automaticCurrent()) return this.skipped(reason, 'STALE_SOURCE', '文档或自动维护状态已变化')
    const caret = automatic || refresh ? captureHeadingCaret(!!demoted?.size) : undefined
    const written = this.writeMarkdown(plan.nextMarkdown, automatic ? automaticCurrent : undefined)
    if (written && caret && active()) {
      if (this.caretFrame !== undefined) cancelAnimationFrame(this.caretFrame)
      this.caretFrame = requestAnimationFrame(() => {
        this.caretFrame = undefined
        if (active() && this.deps.getMarkdown() === plan.nextMarkdown) caret()
      })
    }
    if (!written) {
      // R239 — record the REAL failure against this exact source revision so
      // diagnostics can escalate it instead of silently hiding it.
      this.lastFailure = {
        documentKey,
        markdownHash: hashMarkdown(markdown),
        detail: 'WRITE_FAILED',
      }
      return this.failed(reason, 'WRITE_FAILED', '写入失败：编辑器不支持内容替换')
    }
    this.lastFailure = null

    const previousPrefixes = this.writtenPrefixes
    commitOwnership(plan.nextMarkdown)
    record?.()
    const history = this.deps.history?.()
    if (this.live && history && history.index >= 0) this.undoTarget = {
      before: sourceDigest(markdown), after: sourceDigest(plan.nextMarkdown), index: history.index, command: history.commandStack[history.index],
      generation: history.generation, caret, undone: false,
      previousPrefixes, nextPrefixes: this.writtenPrefixes,
    }
    if (this.live && current()) this.rememberAlphabeticRows(plan)
    this.remember(plan.nextMarkdown)
    this.lastWrittenHash = hashMarkdown(plan.nextMarkdown)
    this.lastSignature = computeHeadingStructureSignature(plan.nextMarkdown)
    const result: NumberingSyncResult = {
      ok: true,
      status: 'APPLIED',
      reason,
      detail: `已更新 ${plan.patches.length} 个标题编号`,
      patchCount: plan.patches.length,
      stats: plan.stats,
      conflicts: null,
    }
    this.lastResult = result
    this.notifyListeners()
    return result
  }

  // ── internals ──────────────────────────────────────────

  private captureSession(): () => boolean {
    const bound = captureNumberingDocument(this.deps)
    const generation = this.deps.history?.()?.generation, epoch = this.sessionEpoch
    return () => !this.disposed && this.sessionEpoch === epoch && bound() && this.deps.history?.()?.generation === generation
  }

  private writeMarkdown(markdown: string, permit?: () => boolean): boolean {
    const current = this.captureSession()
    if (!current()) return false
    const write = this.deps.reloadContentPreservingUndo ?? this.deps.reloadContent
    if (!write) {
      this.sourceUnavailable = true
      return false
    }
    this.writing = true
    try {
      write(markdown, permit)
      if (!current() || this.deps.getMarkdown() !== markdown) return false
      // Source revision changed: the old projection plan / decoration cache is
      // stale by definition. Recompute from the NEW source before the next read.
      this.deps.onSourceNumberWritten?.()
      return current()
    } catch {
      return false
    } finally {
      this.writing = false
    }
  }

  private persistOwnership(documentKey: string | null, plan: HeadingNumberPersistencePlan): void {
    if (!documentKey) return
    const config = this.getConfig()
    const current = config.ownership?.[documentKey] ?? {}
    if (JSON.stringify(current) === JSON.stringify(plan.ownership)) return
    const next = withDocumentOwnership(config, documentKey, plan.ownership)
    this.deps.settings.set(NUMBERING_PERSISTENCE_SETTINGS_KEY as keyof InkChapterSettings, next as never)
  }

  /** Attach only to the one native command just issued. Dropped redo branches can be collected. */
  private trackOwnership(before: string, after: string) {
    const prior = this.deps.history?.(), key = this.getDocumentKey()
    if (!prior || !key) return
    const index = prior.index + 1, generation = prior.generation, current = this.captureSession()
    const previous = getDocumentOwnership(this.getConfig(), key)
    return () => {
      const cursor = this.deps.history?.(), command = cursor?.commandStack[index]
      if (!cursor || !current() || cursor.index !== index || cursor.generation !== generation ||
          !command || typeof command !== 'object' || this.deps.getMarkdown() !== after) return
      this.ownershipHistory ??= new WeakMap()
      this.ownershipHistory.set(command, { index, key, current, before: sourceDigest(before), after: sourceDigest(after),
        previous, next: getDocumentOwnership(this.getConfig(), key), undone: false })
    }
  }

  /** Native reload can bypass edit. Neither a matching string nor an index alone proves ownership. */
  reconcileClearHistory(): void {
    if (this.writing || (!this.ownershipHistory && !this.undoTarget)) return
    const cursor = this.deps.history?.()
    if (!cursor) return
    // Native redo of a numbered reload sometimes drops the selection entirely.
    // Only restore the caret for the same command, document and exact result.
    const target = this.undoTarget
    if (target?.command && cursor.generation === target.generation &&
        cursor.commandStack[target.index] === target.command) {
      const replay = target.undone && cursor.index === target.index
      const undo = !target.undone && cursor.index === target.index - 1
      if (undo || replay) {
        const text = this.deps.getMarkdown()
        if (text != null && sourceDigest(text) === (undo ? target.before : target.after)) {
          this.writtenPrefixes = undo ? target.previousPrefixes : target.nextPrefixes
        }
      }
      target.undone = cursor.index < target.index
      if (replay && target.caret) {
        const current = this.captureSession()
        if (this.caretFrame !== undefined) cancelAnimationFrame(this.caretFrame)
        this.caretFrame = requestAnimationFrame(() => {
          this.caretFrame = undefined
          const now = this.deps.history?.()
          if (!current() || this.undoTarget !== target || now?.index !== target.index ||
              now.commandStack[target.index] !== target.command) return
          const text = this.deps.getMarkdown()
          if (text != null && sourceDigest(text) === target.after) target.caret?.()
        })
      }
    }
    if (!this.ownershipHistory) return
    for (const index of [cursor.index + 1, cursor.index]) {
      const command = cursor.commandStack[index]
      if (!command || typeof command !== 'object') continue
      const saved = this.ownershipHistory.get(command), undo = cursor.index < index
      if (!saved || saved.index !== index || undo === saved.undone || !saved.current()) continue
      const text = this.deps.getMarkdown()
      if (text == null || sourceDigest(text) !== (undo ? saved.before : saved.after)) continue
      const config = this.getConfig(), live = getDocumentOwnership(config, saved.key)
      if (JSON.stringify(live) !== JSON.stringify(undo ? saved.next : saved.previous)) continue
      saved.undone = undo
      const next = withDocumentOwnership(config, saved.key, undo ? saved.previous : saved.next)
      this.deps.settings.set(NUMBERING_PERSISTENCE_SETTINGS_KEY as keyof InkChapterSettings, next as never)
      this.notifyListeners()
      return
    }
  }

  private isUndone(markdown: string) {
    const h = this.deps.history?.(), target = this.undoTarget
    return !!(target && h && h.index < target.index && target.command && h.commandStack[target.index] === target.command
      && sourceDigest(markdown) === target.before)
  }

  private scheduleAutoSync(force = false): void {
    if (this.writing) return
    const revision = this.deps.automaticWriteRevision?.()
    const epoch = this.maintenanceEpoch
    const blocked = () => epoch !== this.maintenanceEpoch || revision === null || revision !== this.deps.automaticWriteRevision?.()
    if (blocked()) { this.cancelEdit(); this.pendingStructure = false; return }
    if (this.live) {
      if (!headingNumberingState(this.deps.getHeadingSettings()).canAutoMaintain || (typeof document !== 'undefined' && document.body.classList.contains('typora-sourceview-on'))) return
      this.pendingStructure ||= force
      this.cancelEdit()
      const current = this.captureSession()
      this.autoTimer = setTimeout(() => {
        this.autoTimer = null
        if (blocked()) { this.pendingStructure = false; return }
        if (!current() || !headingNumberingState(this.deps.getHeadingSettings()).canAutoMaintain || (typeof document !== 'undefined' && document.body.classList.contains('typora-sourceview-on'))) return
        const markdown = this.deps.getMarkdown()
        if (markdown == null) return
        const prior = this.baseline?.current() ? this.baseline.plan : undefined
        if (!prior) { this.refreshEditor(); return }
        if (this.deps.editorRevision?.() === null) return
        force = this.pendingStructure
        this.pendingStructure = false
        if (!force && !prior.changed && onlyTableStyleChanged(prior.nextMarkdown, markdown)) return
        const rows = parseMarkdownHeadings(markdown).headings
        const proof = this.writtenPrefixes
        if (proof?.current() && proof.markdown !== markdown && !this.isUndone(markdown) &&
            (rows.length >= prior.headings.length || !this.demotedPrefixes(markdown).size)) {
          const titles = transferPrefixes(proof, markdown)
          this.writtenPrefixes = titles.size ? { current: proof.current, markdown, titles } : undefined
        }
        if (!force && rows.length === prior.headings.length && rows.every((r,i) => r.raw === prior.headings[i].before)) return
        if (!force && rows.length === prior.headings.length && rows.every((r,i) => {
          const old = prior.headings[i]
          if (r.level !== old.level) return false
          if (old.detected) return r.text.startsWith(old.detected.raw)
          // Title-only edits of an unnumbered title or historical omission
          // preserve its exclusion. An empty draft becoming a title is new.
          return r.raw === old.before || (!!old.title.trim() && !scanHeadingNumber(r.text).first)
        })) {
          // Title-only edits keep the old ordinal proof but update its exact spelling.
          rows.forEach((r,i) => { prior.headings[i].before = r.raw })
          return
        }
        if (this.isUndone(markdown)) { this.remember(markdown); return }
        this.runSync('auto-edit')
        this.activation = false
      }, this.activation ? 0 : AUTO_SYNC_DEBOUNCE_MS)
      return
    }
    const hot = this.readHotSettings()
    if (hot.storageMode !== 'source' || hot.syncTiming !== 'edit') return
    if (this.autoTimer !== null) clearTimeout(this.autoTimer)
    const current = this.captureSession()
    this.autoTimer = setTimeout(() => {
      this.autoTimer = null
      if (current() && !blocked()) this.handleAutoEdit()
    }, AUTO_SYNC_DEBOUNCE_MS)
  }

  private handleAutoEdit(): void {
    const hot = this.readHotSettings()
    if (hot.storageMode !== 'source' || hot.syncTiming !== 'edit') return
    const markdown = this.deps.getMarkdown()
    if (markdown == null) return
    if (this.lastWrittenHash !== null && hashMarkdown(markdown) === this.lastWrittenHash) return
    const signature = computeHeadingStructureSignature(markdown)
    if (signature === this.lastSignature) return
    this.runSync('auto-edit')
  }

  private handleBeforeSave(): void {
    const hot = this.readHotSettings()
    if (hot.storageMode !== 'source' || hot.syncTiming !== 'save') return
    this.runSync('save')
  }

  /**
   * HOT-PATH read: the edit listener fires on every keystroke. Read only the
   * two fields that gate the work instead of normalising the whole ownership
   * ledger (which can hold one record per heading).
   */
  private readHotSettings(): Pick<NumberingPersistenceSettings, 'storageMode' | 'syncTiming'> {
    try {
      const raw = this.deps.settings.get(NUMBERING_PERSISTENCE_SETTINGS_KEY as keyof InkChapterSettings) as NumberingPersistenceConfig | undefined
      const docKey = this.deps.getDocumentKey()
      return resolveNumberingPersistenceSettings({
        ...raw,
        ownership: {},
        documentOverrides: docKey && raw?.documentOverrides?.[docKey] ? { [docKey]: raw.documentOverrides[docKey] } : {},
      } as NumberingPersistenceConfig, docKey)
    } catch {
      return { storageMode: 'render', syncTiming: 'manual' }
    }
  }

  private resetDocumentState(): void {
    this.resumeOnBind = false
    this.activation = false
    this.pendingStructure = false
    this.lastStructure = undefined
    this.writtenRows = undefined
    this.writtenPrefixes = undefined
    this.baseline = this.undoTarget = undefined
    if (this.caretFrame !== undefined) cancelAnimationFrame(this.caretFrame)
    this.caretFrame = undefined
    this.view.clear()
    if (this.live) queueMicrotask(() => this.refreshEditor())
    this.lastResult = null
    this.sessionEpoch++
    this.ownershipHistory = undefined
    if (this.autoTimer !== null) {
      clearTimeout(this.autoTimer)
      this.autoTimer = null
    }
    this.writing = false
    this.lastWrittenHash = null
    this.lastSignature = null
    this.sourceUnavailable = false
    this.lastFailure = null
  }

  private resolveExportFileName(): string {
    const path = this.deps.getActiveFilePath?.() ?? ''
    const base = path.replace(/\\/g, '/').split('/').pop() ?? ''
    const withoutExt = base.replace(/\.md$/i, '')
    const stem = withoutExt === '' ? 'document' : withoutExt
    return `${stem}${NumberingPersistenceService.EXPORT_SUFFIX}`
  }

  private skipped(reason: string, code: string, detail: string): NumberingSyncResult {
    const result: NumberingSyncResult = {
      ok: false,
      status: 'SKIPPED',
      reason,
      detail: `${code}:${detail}`,
      patchCount: 0,
      stats: null,
      conflicts: null,
    }
    this.lastResult = result
    return result
  }

  private failed(reason: string, code: string, detail: string): NumberingSyncResult {
    const result: NumberingSyncResult = {
      ok: false,
      status: 'FAILED',
      reason,
      detail: `${code}:${detail}`,
      patchCount: 0,
      stats: null,
      conflicts: null,
    }
    this.lastResult = result
    return result
  }

  private notifyListeners(): void {
    for (const listener of Array.from(this.listeners)) {
      try { listener() } catch { /* UI listener errors must not break a write */ }
    }
  }

  /** True when a previous write failed because no editor write API exists. */
  isSourceUnavailable(): boolean {
    return this.sourceUnavailable
  }
}

/**
 * Structural signature that IGNORES body text and existing numbers: only the
 * heading levels and the titles (prefix stripped). Typing body text therefore
 * never triggers a source rewrite.
 */
export function computeHeadingStructureSignature(markdown: string): string {
  const parsed = parseMarkdownHeadings(markdown)
  return parsed.headings
    .map(h => `${h.level}:${normalizeSignatureTitle(h.text)}`)
    .join('\n')
}

function normalizeSignatureTitle(text: string): string {
  return text
    .replace(/^[\s\u00A0\u3000]+/, '')
    .replace(/[\s\u00A0\u3000]+/g, '')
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
