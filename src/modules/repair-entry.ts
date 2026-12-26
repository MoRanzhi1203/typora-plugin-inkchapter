import { planAgentFixes } from '../document-utilities/agent-fix-plan'
import { DiagnosticFixController } from '../document-utilities/document-diagnostic-fix-controller'
import { describeFixCapability } from '../document-utilities/document-diagnostic-fix-v2'
import { buildFixPanel } from '../document-utilities/document-diagnostic-fix-panel'
import { requireSource } from './source-safety-entry'
import { documentKeyReader } from './document-context'
import type { DocumentCheck } from './check-service'
import type { PackageFeature } from './package-host'
import '../document-utilities/repair.scss'

export const activate: PackageFeature = ({ app }, scope) => {
  const source = requireSource(scope), { session } = source
  const checks = scope.get<DocumentCheck>('document.check')
  if (!checks) throw Error('文档检查未就绪')
  const key = documentKeyReader(app)
  const active = () => !scope.signal.aborted && !session.disposed && !!key() && !document.body.classList.contains('typora-sourceview-on')
  const locked = () => !active() || session.composing || session.isSourceWriteBlocked()
  const read = () => {
    try { return active() ? session.lease().markdown : null } catch { return null }
  }
  const timers = new Set<ReturnType<typeof setTimeout>>()
  const controller = new DiagnosticFixController({
    getMarkdown: read, getMarkdownExact: read, isSourceVerified: () => !!read(),
    getSourceVersion: () => active() ? session.generation + ':' + session.revision : null,
    getDocumentKey: key, getSnapshot: checks.snapshot, isLocked: locked,
    applyMarkdown(next, before, fences) {
      if (locked()) return { ok: false, reason: 'WRITE_REJECTED' }
      try {
        const lease = session.lease()
        if (lease.markdown !== before) return { ok: false, reason: 'STALE_SOURCE' }
        session.commit(next, 'diagnostic', lease, fences)
        if (!session.isCurrent({ ...lease, revision: session.revision, markdown: next })) {
          return { ok: false, reason: 'READBACK_MISMATCH' }
        }
        source.reconcileHeadings()
        return { ok: true }
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : 'WRITE_REJECTED' }
      }
    },
    recheck: checks.recheck, notify: checks.message,
    schedule(fn, ms) {
      const timer = setTimeout(() => { timers.delete(timer); if (!scope.signal.aborted) fn() }, ms)
      timers.add(timer)
    },
  }, {
    renderFixPanel: (state, handlers) => checks.preview(buildFixPanel(state, handlers)),
    closeFixPanel: () => checks.preview(null),
  })
  const cancel = () => {
    for (const timer of timers) clearTimeout(timer)
    timers.clear(); controller.cancel()
  }
  scope.own(checks.attach({
    plan: planAgentFixes,
    available: (item, batch) => {
      const spec = describeFixCapability(item.code, false)
      return spec.actionKind === 'source-patches' && (batch ? spec.capability === 'AUTO_SAFE' : !['UNAVAILABLE', 'MANUAL_ONLY'].includes(spec.capability))
    },
    one: id => controller.startDiagnostic(id), all: () => controller.startAllAuto(), cancel,
  }))
  scope.own(cancel)
}
