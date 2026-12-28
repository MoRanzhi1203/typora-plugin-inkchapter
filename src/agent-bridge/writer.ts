import { editor,File } from 'typora'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import { verifiedCopyLoader,markdownOpener, invokeEditorRedo, invokeEditorUndo, nativeCursor, type TyporaUndoApi } from '../infrastructure/typora-adapter'
import { verifySourceLease } from '../infrastructure/document-source-transaction'
import { DocumentEditGuard } from '../document-utilities/document-edit-guard'
import { saveOnce } from './save'
import { describe, digest } from '../infrastructure/document-version-io'
import { versionState } from '../core/document-version'
import type { SourceSession } from '../modules/source-session'
import { Refusal } from './document'
import type { SourcePort } from './document'

/** A native undo and redo can both finish before the debounced edit event.
 * Observe only while the bridge is open; leave command registration to Typora. */
export function observeHistory(source: SourceSession) {
  const manager = (editor as unknown as import('../infrastructure/typora-adapter').TyporaUndoApi).undo
  if (!manager || !manager.undo || !manager.redo) throw new Refusal('DOCUMENT_UNBOUND')
  const cleanup: (() => void)[] = []
  const release = () => { for (const restore of cleanup) restore() }
  try {
    for (const key of ['undo', 'redo'] as const) {
      const original = manager[key]!, descriptor = Object.getOwnPropertyDescriptor(manager, key)
      const observed = function (this: typeof manager, ...args: [unknown?]) {
        source.revision++
        return original.apply(this, args)
      }
      manager[key] = observed
      cleanup.push(() => {
        if (manager[key] !== observed) return
        if (descriptor) Object.defineProperty(manager, key, descriptor)
        else delete manager[key]
      })
    }
    return release
  } catch (error) { release(); throw error }
}

/** Never change focus, commit composition text or change the user's own lock setting.
 * A trusted interaction returns control before the editor receives that event. */
export function editorBarrier(source: SourceSession, blocked: () => boolean): NonNullable<SourcePort['lockEditor']> {
  return (lease, reclaim, unlockOnly = false, automatic = false) => {
    const root = lease.root
    if (!root?.isConnected || document.getElementById('write') !== root || blocked() ||
        !automatic && (!document.hasFocus() || document.hidden) || !source.isCurrent(lease)) throw new Refusal('DOCUMENT_LOCKED')
    const guard = new DocumentEditGuard({ decoration: 'inkchapter-agent-owned' })
    const unlock = source.holdEditor(reclaim,unlockOnly)
    // Switching apps does not transfer ownership. A frozen or unloading renderer cannot maintain the barrier.
    const events = ['keydown','beforeinput','input','compositionstart','compositionupdate','pointerdown','paste','cut','drop','wheel','pagehide','freeze']
    const interrupt = (e: Event) => {
      if (!e.isTrusted) return
      if (e.type === 'keydown') {
        const key = e as KeyboardEvent
        if (!key.isComposing && key.keyCode !== 229 && (key.key === 'Alt' || key.key === 'Meta' || key.altKey && key.key === 'Tab')) return
      }
      reclaim()
    }
    const release = () => {
      for (const name of events) window.removeEventListener(name,interrupt,true)
      guard.unlock()
      unlock()
    }
    try {
      if (!guard.lock()) throw new Refusal('DOCUMENT_LOCKED')
      for (const name of events) window.addEventListener(name,interrupt,true)
      return { release, unlockOnly, current: () => source.delegated && !source.disposed && source.matchesLock(unlockOnly) && !blocked() &&
        guard.observe(true)?.root === root && source.generation === lease.generation && source.activeEditor(lease.key) &&
        !document.body.classList.contains('typora-sourceview-on') }
    } catch (error) { release(); throw error }
  }
}

/** The adapter has no save path. Only the existing source authority may touch the editor. */
export function agentWriter(source: SourceSession, refresh?: () => void, inputBlocked = () => false): NonNullable<SourcePort['writer']> {
  const api = editor as unknown as TyporaUndoApi
  const reconcile = (presentationOnly=false) => {
    try { source.refreshAfterAgent(presentationOnly); if (!presentationOnly) refresh?.() } catch { source.tasks.warning('已写入编辑器，请重新检查大纲和诊断。') }
  }
  const gate = (lease:SourceLease,allowLocked:boolean) => {
    if (source.composing || inputBlocked()) throw new Refusal('IME_ACTIVE')
    if ((!allowLocked && source.userLocked()) || document.body.classList.contains('typora-sourceview-on')) throw new Refusal('DOCUMENT_LOCKED')
    if (!source.isCurrent(lease) || !lease.root?.isConnected || source.binding().activePath !== lease.key) throw new Refusal('STALE_SOURCE')
    if (!source.protection || source.disk.bound !== lease.key) throw new Refusal('DOCUMENT_UNBOUND')
  }
  const baseline = (lease:SourceLease,allowLocked:boolean) => {
    gate(lease,allowLocked)
    if (!source.disk.allows(lease.key, lease.markdown)) throw new Refusal('SOURCE_DISK_CONFLICT')
    const base = source.disk.base
    if (!base || source.disk.bound !== lease.key) throw new Refusal('SOURCE_DISK_CONFLICT')
    return [base.document, base.physical, base.sha, base.modified].join('/')
  }
  const writer: NonNullable<SourcePort['writer']> = {
    opener: () => markdownOpener(editor),
    savedCopyLoader(lease,target) {
      writer.baseline(lease)
      if (source.protection?.hasRecovery(lease.key)!==false || source.protection.hasRecovery(target)!==false)
        throw new Refusal('RECOVERY_REQUIRED')
      return verifiedCopyLoader(File)
    },
    history: nativeCursor(api) && {
      snapshot: () => nativeCursor(api),
      witnessed: command => source.witnessedAgentReload(command),
      apply(lease,direction,expected,current,matches) {
        writer.baseline(lease)
        if (!source.delegated || !current()) throw new Refusal('DOCUMENT_LOCKED')
        try { verifySourceLease(lease,source.lease(),lease.markdown,true) } catch { throw new Refusal('STALE_SOURCE') }
        if (!matches(false) || !current()) throw new Refusal('STALE_PLAN')
        try {
          const result = direction === 'undo' ? invokeEditorUndo(api) : invokeEditorRedo(api)
          if (!result.ok || !matches(true) || !current()) throw Error('SOURCE_READBACK_FAILED')
          verifySourceLease(lease,source.lease(),expected,false)
        } catch { source.revision++; throw new Refusal('READBACK_FAILED') }
        reconcile()
      },
    },
    identity(lease) {
      const base = source.disk.base
      if (!base || source.disk.bound !== lease.key) throw new Refusal('SOURCE_DISK_CONFLICT')
      return [base.document, digest(base.physical)]
    },
    clean(lease,releaseOnly) {
      if (releaseOnly) this.lockBaseline!(lease)
      else this.baseline(lease)
      return versionState(source.disk.base,describe(lease.markdown),source.disk.sample(lease.key).version) === 'normal'
    },
    recoveryGate: lease => gate(lease,false),
    baseline: lease => baseline(lease,false),
    lockBaseline: lease => baseline(lease,true),
    save(lease, current, recovery) {
      if (recovery) writer.recoveryGate!(lease)
      else this.baseline(lease)
      const service = source.protection
      const base = recovery ? source.disk.sample(lease.key).version : source.disk.base!
      if (recovery && (service?.status !== 'pending-save' || !current() || recovery.diskHash !== base.sha ||
          recovery.candidateHash !== digest(lease.markdown) || source.disk.base?.physical !== base.physical ||
          !service.allowsNativeSave(lease))) throw new Refusal('SOURCE_DISK_CONFLICT')
      return saveOnce(lease, { base,
        current: () => source.isCurrent(lease) && source.binding().activePath === lease.key,
        start: () => source.saveFromOwner(lease,current),
        read: () => source.disk.sample(lease.key).version,
        confirm: () => {
          if (recovery) {
            if (!service || source.protection !== service) return false
            service.check()
            if (service.active || service.warning || !['resolved','normal'].includes(service.status)) return false
          }
          return source.disk.confirm(lease.key,lease.markdown)
        },
      })
    },
    commit(lease, next, approve, delegated, sectionMove, fenceLanguages, reviewedBody) {
      if (delegated && reviewedBody) throw new Refusal('APPROVAL_REQUIRED')
      if (source.composing || inputBlocked()) throw new Refusal('IME_ACTIVE')
      if (delegated ? !source.delegated || !delegated() :
        source.delegated || !document.hasFocus() || document.hidden || !document.activeElement?.closest('dialog.inkchapter-agent[open]')) throw new Refusal('DOCUMENT_LOCKED')
      try { source.commit(next, 'agent', lease, fenceLanguages, undefined, approve, delegated, sectionMove, reviewedBody) }
      catch (e) {
        if (e instanceof Refusal) throw e
        const message = e instanceof Error ? e.message : ''
        switch (message) {
          case 'SOURCE_DISK_CONFLICT': case 'STALE_SOURCE': case 'APPROVAL_REQUIRED': case 'PROTECTED_SOURCE': throw new Refusal(message)
          case 'SOURCE_WRITE_DENIED': throw new Refusal(source.composing ? 'IME_ACTIVE' : 'DOCUMENT_LOCKED')
          case 'SOURCE_UNBOUND': throw new Refusal('DOCUMENT_UNBOUND')
          default: source.revision++; throw new Refusal('READBACK_FAILED')
        }
      }
      if (lease.markdown === next) return
      reconcile(source.isPropertyWrite?.(lease.markdown,next))
    },
  }
  return writer
}
