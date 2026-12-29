import type { App } from '@typora-community-plugin/core'
import type { NumberingPersistenceService } from '../heading-numbering/numbering-persistence-service'
import type { ObjectNumberPersistenceService } from '../heading-numbering/object-number-persistence-service'
import { captureReloadRollback, captureReloadOptions, mountPendingFencesSynchronously, type TyporaFenceApi, type TyporaUndoApi } from '../infrastructure/typora-adapter'
import { emitRuntimeAudit } from '../core/forensic-log-sink'
import { USER_STORAGE_LAYOUT } from '../runtime/inkchapter-path-authority'
import { commitSource, confirmDiskSave, verifySourceLease, type SourceLease, type SourceAction, type SourcePatch } from '../infrastructure/document-source-transaction'
import { DocumentProtection } from '../document-utilities/document-protection'
import { ProtectionInteraction } from '../document-utilities/document-protection-interaction'
import { DocumentRecoveryView } from '../document-utilities/document-recovery-view'
import { DocumentRecoveryStore } from '../infrastructure/document-recovery-store'
import { SourceDiskGuard } from '../infrastructure/source-disk-guard'
import { TaskStatus } from '../document-utilities/task-status'
import { DocumentWriteControl } from '../infrastructure/document-write-control'
import { activeMarkdownEditor, type DocumentBinding } from '../infrastructure/document-binding'
import { pickFolderNative } from '../infrastructure/folder-picker'
import { documentBinding, finishFenceLanguageEdit } from './document-context'
import { guardNativeSave } from './native-save-guard'
import { editor, File } from 'typora'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'


/**
 * R157 — stable per-renderer id for the window-level load receipt. One Typora
 * window == one renderer == one id; a shared global receipt can never prove
 * which window actually executed which build.
 */
export const inkchapterRendererId = (() => {
  try {
    const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
    const uuid = cryptoApi?.randomUUID?.()
    if (typeof uuid === 'string' && uuid !== '') return uuid
  } catch { /* fall through */ }
  return `renderer-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
})()


interface SessionHost {
  tasks?: TaskStatus
  app(): App
  register(dispose: () => void): void
  recoveryCommand(open: () => void): void
  locked(): boolean
  clearHints?(): void
  changed?(): void
  headings?(): NumberingPersistenceService | undefined
  objects?(): ObjectNumberPersistenceService | undefined
  reconcile?(): void
  diagnostics?(reason: string): void
  allowProperties?(before:string, after:string):boolean
  allowIndentMigration?(before: string, after: string): boolean
  allowTagRemoval?(before: string, after: string): boolean
}

/** One observer, disk authority and verified buffer writer per renderer, regardless of installed consumers. */
export class SourceSession {
  constructor(private readonly host: SessionHost) { this.tasks = host.tasks ?? new TaskStatus() }
  numberedExport(kind: 'heading-md' | 'object-md') {
    if (this.disposed) return
    if (kind === 'heading-md') {
      const owner = this.host.headings?.()
      return owner && { owner, render: (md: string) => owner.materializeHeadingCopy(md).nextMarkdown }
    }
    const owner = this.host.objects?.()
    return owner && { owner, render: (md: string) => owner.materializeNumberedMarkdown(md).objectPlan.nextMarkdown }
  }
  private get app() { return this.host.app() }
  private register(fn: () => void) { this.host.register(fn) }
  private stopFences?: () => void
  private settled?: ReturnType<typeof setTimeout>
  private readonly waiting = new Map<ReturnType<typeof setTimeout>, () => void>()
  private wait(ms: number) {
    return new Promise<void>(resolve => {
      const timer = setTimeout(() => { this.waiting.delete(timer); resolve() }, ms)
      this.waiting.set(timer, resolve)
    })
  }
  private cancelPending() {
    this.stopFences?.(); this.stopFences = undefined
    clearTimeout(this.settled); this.settled = undefined
    for (const [timer, resolve] of this.waiting) { clearTimeout(timer); resolve() }
    this.waiting.clear()
    this.pendingSave = undefined
    this.saveObservation++
  }
  private editBarrier?: () => void
  private handoffRevision = 0
  readonly writeControl = new DocumentWriteControl(() => {
    if (this.disposed || this.opening) return
    const { editorPath, activePath, mismatch } = this.binding()
    if (mismatch && (editorPath || activePath)) return
    if (!document.getElementById('write')) return
    return { key: editorPath ?? '', tab: this.app.workspace.activeLeaf, generation: this.generation }
  })
  get automaticWriteRevision() {
    const revision = this.writeControl.revision
    return this.delegated || revision === null ? null : revision + this.handoffRevision
  }
  get delegated() { return !!this.editBarrier }
  holdEditor(reclaim: () => void, unlockOnly = false) {
    if (this.delegated || this.disposed || this.composing || this.host.locked() !== unlockOnly) throw Error('SOURCE_WRITE_DENIED')
    this.handoffRevision++
    this.editBarrier = reclaim
    return () => { if (this.editBarrier === reclaim) this.editBarrier = undefined }
  }
  matchesLock(expected:boolean) {
    try { return this.host.locked() === expected } catch { return false }
  }
  userLocked() {
    try { return this.host.locked() !== false } catch { return true }
  }
  isSourceWriteBlocked() { return this.delegated || this.userLocked() }
  private path?: string
  private opening = false
  private outgoing?: SourceLease
  generation = 0
  revision = 0
  private saveObservation = 0
  private pendingSave?: SourceLease
  readonly disk = new SourceDiskGuard()
  protection?: DocumentProtection
  recoveryView?: DocumentRecoveryView
  interaction?: ProtectionInteraction

  private sameOutgoingDraft(old: SourceLease) {
    const { editorPath, activePath } = this.binding()
    return old.key === editorPath && old.key === activePath && old.key === this.path &&
      old.generation === this.generation &&
      old.root?.isConnected && old.markdown === editor.getMarkdown()
  }

  private stillOutgoing(old: SourceLease) {
    return old.revision === this.revision && this.sameOutgoingDraft(old)
  }

  private onSwitchDialogClosed() {
    // Escape/cancel produces neither a save nor file:open. Loading a new file,
    // including an explicit discard, must keep the transition barrier intact.
    if (!this.opening || !this.outgoing || !document.querySelector('#common-dialog.ty-three-way-buttons:not(.in)')) return
    const host = File as unknown as { isFileLoading?(): boolean; _onFileSwitching?: boolean }
    if (host._onFileSwitching !== false || !host.isFileLoading || host.isFileLoading()) return
    if (!this.stillOutgoing(this.outgoing)) return
    this.opening = false
    this.outgoing = undefined
  }

  private delegatedSave?: { lease: SourceLease; current: () => boolean; started: boolean }
  private protectedSave?: typeof File.saveUseNode
  saveFromOwner(lease: SourceLease, current: () => boolean): Promise<unknown> {
    const save = this.protectedSave
    if (this.delegatedSave || !save || File.saveUseNode !== save || typeof (File as { sync?: unknown }).sync !== 'function' ||
        !this.delegated || !current() || !this.isCurrent(lease)) throw Error('SOURCE_WRITE_DENIED')
    this.delegatedSave = { lease, current, started: false }
    try { return save.call(File, false, false) }
    finally { this.delegatedSave = undefined }
  }
  private allowNativeSave(service: DocumentProtection, switching = false, synchronized = false): boolean {
    if (this.delegated || this.delegatedSave) {
      const ticket = this.delegatedSave
      if (!ticket || !this.delegated || switching || ticket.started !== synchronized || this.composing || this.disposed || this.userLocked() ||
          !ticket.current() || !this.isCurrent(ticket.lease)) return false
      ticket.started = true
      return service.allowsNativeSave(ticket.lease)
    }
    if (this.disposed || (!service.currentFile && !this.opening)) return true
    if (!switching || !this.opening) return service.allowsNativeSave(this.lease())

    // Typora emits will-open BEFORE asking to save the outgoing dirty draft.
    // A veto cancels the switch with no matching open event. Only that exact
    // draft may be inspected here; never bind a transient destination buffer.
    const old = this.outgoing
    if (!old || !this.stillOutgoing(old)) return false
    this.opening = false
    let allowed = false
    try {
      allowed = this.isCurrent(old) && service.allowsNativeSave(old)
      return allowed
    } finally {
      this.opening = allowed
      // The same outgoing lease is needed again after the host's sync().
      if (!allowed || synchronized) this.outgoing = undefined
      if (!allowed) {
        // 1.6.7 leaves the native switch latch set when save returns false
        // before the writer. Mirror its cancel path only for this exact draft;
        // protection may have advanced revision while capturing the conflict.
        const host = File as unknown as { _onFileSwitching?: boolean; _onInitParse?: boolean;
          editor?: { library?: { _onSwitchDocumentTarget?: unknown } } }
        if (host._onFileSwitching === true && !host._onInitParse && host.editor?.library &&
            !host.editor.library._onSwitchDocumentTarget && this.sameOutgoingDraft(old)) {
          host._onFileSwitching = false
        }
        this.interaction?.resume()
      }
    }
  }

  startProtection() {
    const recovery = new DocumentRecoveryStore(path.join(os.homedir(), USER_STORAGE_LAYOUT, 'recovery-v1'))
    const service = this.protection = new DocumentProtection(this.disk,recovery,{
      read: () => this.lease(),
      writable: owner => !this.disposed && !this.composing && !this.userLocked() && (owner ? this.delegated && owner() : !this.delegated) &&
        !document.body.classList.contains('typora-sourceview-on') && !this.binding().mismatch,
      commit: (lease,next,validate,owner) => this.commit(next,'recovery',lease,undefined,validate,undefined,owner),
      invalidate: () => { this.revision++; this.cancelPending() },
      notify: () => this.recoveryView?.update(),
      refresh: () => {
        this.host.reconcile?.()
        this.host.diagnostics?.('DOCUMENT_RECOVERY')
      },
    })
    // Never invoke save ourselves. Ordinary saves and Save As stay native. A disk
    // signal can arrive after the key, so checking only the warning flag is unsafe.
    const allowSave = (switching = false, synchronized = false) => this.allowNativeSave(service, switching, synchronized)
    const warn = () => this.tasks.warning('已暂停本次保存。请在「文档保护」核对编辑内容与磁盘版本，或选择「另存两个版本」。')
    this.register(guardNativeSave(File, allowSave, warn, result => service.trackNativeSave(result)))
    this.protectedSave = File.saveUseNode
    const guardShortcut = (event: KeyboardEvent) => {
      if (this.disposed || event.defaultPrevented || !event.cancelable || (!service.currentFile && !this.opening) ||
          !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey ||
          !(event.code === 'KeyS' || event.key?.toLowerCase() === 's' || event.keyCode === 83)) return
      try {
        if (allowSave()) return
      } catch { /* An unverified source must not silently replace the outside version. */ }
      event.preventDefault()
      event.stopImmediatePropagation()
      warn()
    }
    window.addEventListener('keydown', guardShortcut, true)
    this.register(() => window.removeEventListener('keydown', guardShortcut, true))
    const recheck = () => {
      if (this.disposed) return false
      const binding = this.binding()
      if (binding.mismatch) return false
      if (!binding.editorPath) return !service.currentFile
      if (binding.editorPath !== this.path) {
        this.invalidateSource()
        this.bindSource(binding.editorPath, editor.getMarkdown())
      } else return service.revalidate()
      return true
    }
    const interaction = this.interaction = new ProtectionInteraction(recheck, () => {
      if (!interaction.available) this.host.clearHints?.()
      this.tasks.foreground(interaction.available)
      this.recoveryView?.update()
    }, () => this.onSwitchDialogClosed())
    this.tasks.foreground(interaction.available)
    this.register(this.app.workspace.on('file:will-open' as never, interaction.suspend as never))
    this.register(this.app.workspace.on('file:open' as never, interaction.resume as never))
    this.recoveryView = new DocumentRecoveryView(service,this.tasks,
      () => pickFolderNative({ description: '选择独立 Markdown 副本保存目录' }), message => window.confirm(message),
      () => interaction.available && !this.disposed && !this.composing)
    this.host.recoveryCommand(() => this.recoveryView?.open())
  }

  private openedVersion?: typeof this.disk.base
  verifiedOpening(lease:SourceLease) {
    return !!this.openedVersion && this.disk.bound === lease.key && this.disk.base === this.openedVersion &&
      !!this.protection && !this.protection.warning && this.isCurrent(lease) && this.protection.revalidate() &&
      this.protection.status === 'normal' && !this.protection.warning && this.disk.base === this.openedVersion
  }
  private bindSource(file: string, markdown: string) {
    this.path = file
    if (this.protection) this.protection.bind(file,markdown)
    else this.disk.open(file,markdown)
    this.openedVersion = this.disk.base
  }
  tasks: TaskStatus
  disposed = false
  private readonly composingTargets = new Map<EventTarget, { root: Element | null; key: string | null }>()

  // A removed input or a replaced editor can disappear without compositionend
  // or a workspace switch. Revalidate owners at the point of use.
  get composing(): boolean {
    this.pruneComposition()
    return this.composingTargets.size > 0
  }

  private pruneComposition(): void {
    if (!this.composingTargets.size) return
    const binding = this.binding()
    for (const [target, owner] of this.composingTargets) {
      if ((target instanceof Node && !target.isConnected) ||
        (owner.root && owner.root !== document.getElementById('write')) ||
        (!binding.mismatch && binding.editorPath && owner.key && owner.key !== binding.editorPath))
        this.composingTargets.delete(target)
    }
  }

  lease(): SourceLease {
    const binding = this.binding()
    const key = binding.editorPath
    const root = document.getElementById(document.body?.classList.contains('typora-sourceview-on') ? 'typora-source' : 'write')
    if (binding.mismatch || !key || !root || this.disposed) throw Error('SOURCE_UNBOUND')
    const markdown = editor.getMarkdown()
    // Save As can replace both paths without file:open or an editor remount.
    // Invalidate old work on the path edge, including A → B → A. The guard
    // establishes a baseline only if the new disk bytes match this buffer.
    if (this.path && this.path !== key) {
      if (binding.activePath !== key) throw Error('SOURCE_UNBOUND')
      this.invalidateSource()
      this.bindSource(key, markdown)
    }
    this.path = key
    return { key, renderer: inkchapterRendererId, editor, root, generation: this.generation,
      revision: this.revision, markdown }
  }

  private invalidateSource(): void {
    this.editBarrier?.()
    this.host.clearHints?.()
    this.cancelPending()
    this.tasks.documentChanged()
    if (this.protection) this.protection.detach()
    else this.disk.release()
    this.openedVersion = undefined
    this.path = undefined
    this.generation++
    this.writeControl.switched()
    this.host.changed?.()
  }
  isCurrent(lease: SourceLease): boolean {
    try {
      const live = this.lease()
      return lease.key === this.binding().editorPath && live.key === lease.key &&
        live.renderer === lease.renderer && live.editor === lease.editor && live.root === lease.root && live.generation === lease.generation &&
        live.revision === lease.revision && live.markdown === lease.markdown
    } catch { return false }
  }
  private reloadWitness = new WeakSet<object>()
  witnessedAgentReload(command:object) { return this.reloadWitness.has(command) }
  commit(next: string, action: SourceAction, lease = this.lease(), fenceLanguages?: readonly SourcePatch[], authorizeRecovery?: () => boolean,
    authorizeAgent?: (lease: SourceLease, next: string) => boolean, delegated?: () => boolean,
    sectionMove?: import('../infrastructure/section-rotation').Rotation,
    reviewedBody?: import('../infrastructure/reviewed-object-body').ReviewedBody,
    automatic?: () => boolean): void {
    this.reloadWitness = new WeakSet<object>()
    if (reviewedBody && delegated) throw Error('APPROVAL_REQUIRED')
    if (this.disposed) throw Error('SOURCE_UNBOUND')
    if ((action === 'save' || action === 'migrate-indent' || automatic) && !automatic?.()) throw Error('SOURCE_WRITE_DENIED')
    const sessionPermit = automatic && this.writeControl.capture()
    if (automatic && !sessionPermit) throw Error('SOURCE_WRITE_DENIED')
    const authorized = () => !automatic || !!sessionPermit?.() && automatic()
    const bound = this.binding()
    if (action !== 'recovery' && !this.disk.allows(bound.editorPath ?? bound.activePath, lease.markdown)) {
      emitRuntimeAudit('SOURCE_DISK_CONFLICT', { action, decision: 'REFUSE_WRITE' })
      this.tasks.warning('墨章：磁盘版本已变化或无法核实，已跳过本次插件写入。请核对外部更改。')
      throw Error('SOURCE_DISK_CONFLICT')
    }
    commitSource(lease, action, next, {
      fenceLanguages, authorizeRecovery, authorizeAgent, sectionMove, reviewedBody,
      read: () => this.lease(),
      authorized: () => {
        // A missing lock authority is not evidence that the document is
        // unlocked. Services can initialize before DocumentUtilities, and
        // diagnostics/lock setup may fail; source mutations must wait until
        // the owner of the lock state is available.
        return authorized() && !this.composing && !this.disposed && !this.userLocked() &&
          (delegated ? (action === 'agent' || action === 'recovery' && !!authorizeRecovery) && this.delegated && delegated() : !this.delegated)
      },
      allowProperties: this.host.allowProperties,
      allowIndentMigration: this.host.allowIndentMigration,
      allowTagRemoval: this.host.allowTagRemoval,
      write: markdown => {
        if (!authorized()) throw Error('SOURCE_WRITE_DENIED')
        if (action !== 'recovery' && this.protection && !this.disk.allows(lease.key,lease.markdown)) throw Error('SOURCE_DISK_CONFLICT')
        const bindOptions = action === 'agent' || action === 'recovery' && delegated ? captureReloadOptions(File as unknown as { finalNewline?: boolean }, editor as unknown as TyporaUndoApi) : undefined
        const rollback = action === 'caption' || action === 'properties' || action === 'numbering' || action === 'save'
          ? captureReloadRollback(editor as unknown as TyporaUndoApi) : undefined
        const handoff = this.handoffRevision
        try {
          ;(File.reloadContent as unknown as (text: string, options: Record<string, unknown>) => void)(markdown, {})
          const command = bindOptions?.()
          if (command && action === 'agent') this.reloadWitness.add(command)
          this.stopFences?.()
          this.stopFences = mountPendingFencesSynchronously(editor as unknown as TyporaFenceApi)
        } catch (error) {
          if (rollback) this.rollbackReload(lease,markdown,handoff,rollback)
          throw error
        }
      },
    })
  }
  commitAutomatic(next: string, action: SourceAction, lease: SourceLease, permit: () => boolean): void {
    this.commit(next, action, lease, undefined, undefined, undefined, undefined, undefined, undefined, permit)
  }
  private rollbackReload(lease: SourceLease, next: string, handoff: number, rollback: () => boolean) {
    try {
      const live = this.lease()
      verifySourceLease(lease,live,next,false)
      if (!this.disk.allows(lease.key,lease.markdown) || !this.isCurrent(live) || this.composing ||
          this.isSourceWriteBlocked() || this.handoffRevision !== handoff || !rollback()) return
      verifySourceLease(lease,this.lease(),lease.markdown,false)
      emitRuntimeAudit('CAPTION_RELOAD_ROLLBACK', { decision:'RESTORED' })
    } catch { /* Preserve the original host error. Never retry or overwrite an unverified buffer. */ }
  }
  objectOwner() {
    return this.disposed ? undefined : this.host.objects?.()
  }
  objectConfigs() {
    return this.objectOwner()?.getDiagnosticsFacts().configs
  }
  captionPrefixes() {
    const configs = this.objectConfigs()
    return configs && { figure: configs.figure.prefix, table: configs.table.prefix, code: configs.code.prefix }
  }
  /** Reconcile only after the transaction verified the exact live buffer. Never issue a save. */
  isPropertyWrite(before:string, after:string) {
    return !!this.host.allowProperties?.(before, after)
  }
  refreshAfterAgent(presentationOnly = false) {
    this.revision++
    if (presentationOnly) return
    this.host.headings?.()?.reconcileOwnership()
    this.host.reconcile?.()
    this.host.diagnostics?.('AGENT_BUFFER_VERIFIED')
  }
  /** core.empty can retain the last file path and hidden editor long after its tab was removed. */
  activeEditor(key:string) {
    return activeMarkdownEditor(this.app.workspace.activeLeaf,key)
  }
  binding(): DocumentBinding {
    // Typora changes both paths before it replaces its transient editor buffer.
    // Until file:open, even two matching paths do not prove document identity.
    const binding = documentBinding(this.app)
    return this.opening ? { ...binding, mismatch: true } : binding
  }
  /**
   * ONE Ctrl+S transaction for BOTH persistence services.
   *
   * Order matters: heading numbers are planned first (so objects see the real
   * chapter structure), then object captions on that result, then a SINGLE
   * `File.reloadContent`. Independent listeners previously wrote the whole
   * buffer one after the other and the last writer discarded the other's edits.
   */
  private handlePersistenceSave(): void {
    if (this.binding().mismatch) return
    let lease: SourceLease
    try { lease = this.lease() } catch { return }
    const markdown = lease.markdown
    // will-save cannot cancel Typora's own save. Skip all plugin edits and
    // ownership during composition/lock, but still observe the exact snapshot.
    const permit = this.writeControl.capture()
    const canPlan = !!permit && markdown !== '' && !this.composing && !this.isSourceWriteBlocked()
    const numbering = canPlan ? this.host.headings?.() : undefined
    const objects = canPlan ? this.host.objects?.() : undefined
    const previous = this.pendingSave
    if (previous && previous.key === lease.key && previous.generation === lease.generation &&
        previous.editor === lease.editor && previous.markdown !== markdown && lease.key === this.binding().editorPath) {
      // A second save can precede the first asynchronous readback.
      this.disk.confirm(lease.key, previous.markdown)
    }
    if (this.protection && !this.protection.beforeSave(lease)) return
    const commits: Array<(verified: string) => void> = []
    let next = markdown
    let headingCurrent: (() => boolean) | undefined
    let headingApplied = false
    let objectApplied = false
    try {
      if (numbering) {
        const settings = numbering.getSettings()
        if (numbering.isEditorBound?.() || (settings.storageMode === 'source' && settings.syncTiming === 'save')) {
          const result = numbering.runSync('save', 'source', undefined, { markdown: next, write: false })
          emitRuntimeAudit('COMBINED-SAVE-HEADING', {
            status: result.status,
            reason: result.reason,
            patchCount: result.patchCount,
            hasNext: result.nextMarkdown != null,
          })
          if (result.status === 'APPLIED' && result.nextMarkdown != null) {
            if (result.commitOwnership) commits.push(result.commitOwnership)
            next = result.nextMarkdown
            headingCurrent = result.current
            headingApplied = true
          }
        }
      }
      if (objects) {
        const settings = objects.getSettings()
        emitRuntimeAudit('COMBINED-SAVE-OBJECT-SETTINGS', {
          storageMode: settings.storageMode,
          policy: settings.existingCaptionPolicy,
          syncTiming: settings.syncTiming,
        })
        if (settings.storageMode === 'source' && settings.syncTiming === 'save') {
          const result = objects.runSync('save-object', 'source', { markdown: next, write: false })
          emitRuntimeAudit('COMBINED-SAVE-OBJECT', {
            status: result.status,
            reason: result.reason,
            patchCount: result.patchCount,
            hasNext: result.nextMarkdown != null,
          })
          if (result.status === 'APPLIED' && result.nextMarkdown != null) {
            if (result.commitOwnership) commits.push(result.commitOwnership)
            next = result.nextMarkdown
            objectApplied = true
          }
        }
      }
      emitRuntimeAudit('COMBINED-SAVE-DECISION', { headingApplied, objectApplied })
      const applied = headingApplied || objectApplied
      // Re-check the binding immediately before the real write.
      if (this.binding().mismatch) return
      // A caption plan incorporates the proposed headings. Reject both if
      // their source or owner changed during planning.
      if (headingApplied && (this.host.headings?.() !== numbering || headingCurrent?.() === false)) return
      if (objectApplied && this.host.objects?.() !== objects) return
      if (applied && permit) this.commitAutomatic(next, 'save', lease, permit)
      // reloadContent can advance the edit revision synchronously. Observe
      // the buffer it actually produced, and never transfer an old plan to
      // an identical-looking buffer after undo, reopen or a different tab.
      const saved = this.lease()
      if (saved.key !== lease.key || saved.root !== lease.root || saved.generation !== lease.generation || saved.markdown !== next) return
      const saveGeneration = saved.generation
      this.disk.anticipate(saved.key,next,()=>!this.disposed && this.generation === saveGeneration)
      const pending = this.pendingSave
      if (!applied && pending && pending.key === saved.key && pending.generation === saved.generation &&
          pending.editor === saved.editor && pending.root === saved.root && pending.revision === saved.revision && pending.markdown === next) return
      const observation = ++this.saveObservation
      const file = this.binding().editorPath
      // New keystrokes supersede ownership, not a verified disk version.
      const sameDocument = () => {
        if (this.disposed || observation !== this.saveObservation || this.generation !== saved.generation) return false
        const binding = this.binding()
        return !binding.mismatch && binding.editorPath === file && saved.key === file && saved.editor === editor
      }
      if (file && path.isAbsolute(file)) {
        this.pendingSave = saved
        void confirmDiskSave(next, sameDocument, () => fs.promises.readFile(file, 'utf8'),
          ms => this.wait(ms)).then(status => {
          if (this.pendingSave === saved) this.pendingSave = undefined
          if (this.disposed) return
          emitRuntimeAudit('COMBINED-SAVE-DISK', { status, observation })
          if (status === 'DISK_VERIFIED' && sameDocument()) {
            // A normal save also advances the trusted version. Ownership,
            // however, requires the exact new text even after async readback.
            if (!this.disk.confirm(file, next)) {
              emitRuntimeAudit('SOURCE_DISK_CONFLICT', { action: 'save', decision: 'REFUSE_OWNERSHIP' })
              return
            }
            if (!this.isCurrent(saved) || this.composing || this.isSourceWriteBlocked()) return
            // A disabled/replaced module may not acquire ownership from its old save.
            if ((headingApplied && this.host.headings?.() !== numbering) ||
                (objectApplied && this.host.objects?.() !== objects)) return
            for (const commit of commits) commit(next)
            if (headingApplied) numbering?.markCommitted(next)
            if (objectApplied) objects?.markCommitted(next)
            if (numbering && this.host.headings?.() === numbering) numbering.recordVerifiedSave?.(next)
            if (!applied) return
            this.host.diagnostics?.('COMBINED_SAVE_VERIFIED')
          }
          if (applied && status === 'DISK_UNCONFIRMED' && sameDocument() && this.isCurrent(saved)) this.tasks.warning('墨章：编号已写入编辑器，尚未确认磁盘内容，请检查保存状态。')
        })
      } else emitRuntimeAudit('COMBINED-SAVE-DISK', { status: 'UNBOUND', observation })
      if (!applied) return
      this.host.reconcile?.()
      this.host.diagnostics?.('COMBINED_SAVE_WRITTEN')
      clearTimeout(this.settled)
      this.settled = setTimeout(() => {
        if (!this.isCurrent(saved)) return
        try { this.host.reconcile?.() } catch { /* disposed */ }
        try { this.host.diagnostics?.('COMBINED_SAVE_SETTLED') } catch { /* disposed */ }
      }, 350)
    } catch (e) {
      console.error('[InkChapter] 保存时编号持久化失败')
    }
  }

  private reconcileAuthorized() {
    const permit = this.writeControl.capture()
    this.host.headings?.()?.reconcileOnAuthorization?.()
    if (permit) queueMicrotask(() => {
      if (!permit() || this.composing) return
      const owner = this.host.objects?.()
      if (owner) {
        const timer = setTimeout(() => {
          this.waiting.delete(timer)
          if (permit() && !this.composing && !this.isSourceWriteBlocked() && this.host.objects?.() === owner) {
            owner.reconcileOnAuthorization?.()
          }
        }, 0)
        this.waiting.set(timer, () => {})
      }
    })
  }

  listen() {
    if (this.disposed) this.tasks = this.host.tasks ?? new TaskStatus()
    this.disposed = false
    this.register(this.writeControl.subscribe(() => this.reconcileAuthorized()))
    const rememberDisk = () => {
      const binding = this.binding()
      if (!binding.mismatch && binding.editorPath) {
        this.bindSource(binding.editorPath, editor.getMarkdown())
      }
    }
    const invalidate = () => {
      this.pruneComposition()
      this.invalidateSource()
      const generation = this.generation
      queueMicrotask(() => {
        if (!this.disposed && this.generation === generation) { this.pruneComposition(); rememberDisk() }
      })
    }

    this.register(this.app.workspace.on('file:will-open', () => {
      if (!this.opening) finishFenceLanguageEdit(this.app)
      this.editBarrier?.()
      this.outgoing = undefined
      if (this.protection?.currentFile && this.path && this.path === this.binding().editorPath) {
        try { this.outgoing = this.lease() } catch { /* unidentified drafts cannot authorize a switch save */ }
      }
      this.opening = true
    }))
    this.register(this.app.workspace.on('file:open', () => {
      this.opening = false
      this.outgoing = undefined
      invalidate()
    }))
    this.register(this.app.workspace.on('active-leaf:change' as never, invalidate as never))
    this.register(this.app.features.markdownEditor.on('edit', () => { this.revision++; this.protection?.edited() }) as never)
    // Observe host saves even if one or both numbering services fail to start.
    this.register(this.app.workspace.on('file:will-save' as never, (() => this.handlePersistenceSave()) as never))
    // A settings field's compositionend cannot unlock an unfinished editor input.
    const composition = (e: Event) => {
      if (!e.target) return
      if (e.type === 'compositionstart') {
        const root = e.target instanceof Element ? e.target.closest('#write') : null
        this.composingTargets.set(e.target, { root, key: this.binding().editorPath })
      } else {
        const owner = this.composingTargets.get(e.target)
        this.composingTargets.delete(e.target)
        if (owner?.root && owner.root === document.getElementById('write') && owner.key === this.binding().editorPath && !this.composing)
          this.host.diagnostics?.('DOCUMENT_SOURCE_CHANGED')
      }
      if (this.protection?.warning) this.recoveryView?.update()
    }
    this.register(() => this.composingTargets.clear())
    for (const name of ['compositionstart', 'compositionend']) {
      document.addEventListener(name, composition, true)
      this.register(() => document.removeEventListener(name, composition, true))
    }
    return rememberDisk
  }

  dispose() {
    if (this.disposed) return
    this.editBarrier?.()
    this.disposed = true
    this.opening = false
    this.outgoing = undefined
    this.interaction?.dispose(); this.interaction = undefined
    this.protection?.dispose(); this.protection = undefined
    this.recoveryView?.dispose(); this.recoveryView = undefined
    this.disk.release()
    this.openedVersion = undefined
    this.path = undefined
    this.cancelPending()
    if (!this.host.tasks) this.tasks.dispose()
    else this.tasks.foreground(true)
    this.generation++
    this.writeControl.reset()
  }
}
