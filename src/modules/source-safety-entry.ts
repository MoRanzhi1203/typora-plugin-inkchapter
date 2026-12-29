import { selectionAction } from './document-selection'
import { acquireTasks } from './shared-tasks'
import { DocumentEditGuard } from '../document-utilities/document-edit-guard'
import type { ObjectNumberPersistenceService } from '../heading-numbering/object-number-persistence-service'
import type { NumberingPersistenceService } from '../heading-numbering/numbering-persistence-service'
import type { ModuleScope } from '../core/module-runtime'
import { documentKeyReader } from './document-context'
import { SourceSession } from './source-session'
import type { PackageFeature } from './package-host'
import './source-safety.scss'

interface HeadingOwner {
  persistence: NumberingPersistenceService
  reconcile(): void
  allowProperties?(before:string,after:string):boolean
}
interface SourceCapability {
  session: SourceSession
  documentLock(): (NonNullable<ReturnType<DocumentEditGuard['observe']>> & { set(next:boolean):boolean }) | undefined
  reconcileHeadings(): void
  bindHeadings(owner: HeadingOwner): () => void
  numberedCopy(markdown: string): string | undefined
  bindObjects(service: ObjectNumberPersistenceService): () => void
}

export function requireSource(scope: ModuleScope): SourceCapability {
  const api = scope.get<SourceCapability>('document.source')
  if (!api || api.session.disposed) throw Error('文档保护未启动，无法安全编辑。')
  return api
}

/** Required by writers only. Background protection is independent of the settings window. */
export const activate: PackageFeature = (host, scope) => {
  const { app } = host
  const key = documentKeyReader(app)
  const locks = new Set<string>()
  const guard = new DocumentEditGuard({ getDocumentKey: key })
  scope.own(() => { guard.dispose(); locks.clear() })
  let owner: HeadingOwner | undefined
  let previouslyBound = false
  let objects: ObjectNumberPersistenceService | undefined
  const command = (id: string, title: string, callback: () => void) => scope.own(app.commands.register({
    id: 'ranzhi.inkchapter:inkchapter.document.' + id, title, scope: 'global', callback,
  }))
  const syncLock = () => {
    guard.unlock()
    const id = key()
    if (id && locks.has(id) && !guard.lock()) session.tasks.warning('编辑区暂不可用，已暂停墨章写入。')
  }
  const session: SourceSession = new SourceSession({
    app: () => app, register: scope.own, tasks: acquireTasks(host, scope),
    locked: () => {
      const id = key()
      return scope.signal.aborted || !id || locks.has(id) || guard.isLocked()
    },
    changed: () => queueMicrotask(() => { if (!scope.signal.aborted) syncLock() }),
    recoveryCommand: open => command('recovery', '墨章：文档版本与恢复', open),
    headings: () => owner?.persistence,
    allowProperties: (before,after) => owner?.allowProperties?.(before,after) ?? false,
    objects: () => objects,
    reconcile: () => owner?.reconcile(),
  })
  scope.own(() => { owner = undefined; objects = undefined; session.dispose() })
  scope.expose(selectionAction(() => session.lease()))
  const remember = session.listen()
  session.startProtection()
  remember()
  const setLock = (id:string,next:boolean) => {
    if (next) locks.add(id)
    else locks.delete(id)
    syncLock()
    return guard.isLocked() === next
  }
  scope.own(app.commands.register({ id: 'ranzhi.inkchapter:inkchapter.document.toggle-write',
    title: '切换当前文档自动写入', scope: 'editor', hotkey: 'Ctrl+Alt+M', callback: () => session.writeControl.toggle() }))
  command('lock', '墨章：锁定或解锁当前文档', () => {
    const id = key()
    if (!id || session.composing || scope.signal.aborted || document.body.classList.contains('typora-sourceview-on')) {
      session.tasks.warning('请在当前文档编辑区就绪后再切换编辑锁。')
      return
    }
    if (setLock(id,!locks.has(id))) session.tasks.info(guard.isLocked() ? '当前文档已锁定' : '当前文档已解锁')
  })
  scope.provide('document.source', {
    session,
    documentLock() {
      const id = key()
      if (!id || scope.signal.aborted || document.body.classList.contains('typora-sourceview-on')) return
      const state = guard.observe(locks.has(id))
      if (!state) return
      return { ...state,set:(next:boolean) => {
        if (scope.signal.aborted || key() !== id || locks.has(id) !== state.locked || guard.observe(state.locked)?.stamp !== state.stamp) return false
        return (next === state.locked || setLock(id,next)) && guard.observe(next)?.root === state.root
      } }
    },
    reconcileHeadings() {
      if (!owner || scope.signal.aborted) return
      owner.persistence.reconcileOwnership()
      owner.reconcile()
    },
    numberedCopy(markdown) {
      return objects?.materializeNumberedMarkdown(markdown).objectPlan.nextMarkdown
    },
    bindObjects(service) {
      if (scope.signal.aborted || objects) throw Error('重复或已失效的题注持久化服务。')
      objects = service
      return () => { if (objects === service) objects = undefined }
    },
    bindHeadings(value) {
      if (scope.signal.aborted || owner) throw Error('重复或已失效的标题持久化服务。')
      value.persistence.bindEditor(previouslyBound)
      previouslyBound = true
      owner = value
      return () => { if (owner === value) owner = undefined }
    },
  } satisfies SourceCapability)
}
