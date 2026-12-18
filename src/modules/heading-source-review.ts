import type { SourceSession } from './source-session'
import type { NumberingPersistenceService } from '../heading-numbering/numbering-persistence-service'
import { planHeadingNumberPersistence, type HeadingNumberPersistencePlan } from '../heading-numbering/heading-number-persistence'

export class ReviewError extends Error {}

type Action = 'adopt' | 'remove'

/** A confirmation belongs to this editor revision, not to a path or an identical-looking tab. */
export function reviewHeadings(action: Action, session: SourceSession, service: NumberingPersistenceService) {
  const lease = session.lease()
  const writable = () => !session.disposed && !session.composing && !session.isSourceWriteBlocked()
    && !document.body.classList.contains('typora-sourceview-on') && session.isCurrent(lease)
  if (!writable()) throw new ReviewError('请先解除锁定、结束输入并返回当前文档的编辑视图。')
  const facts = service.getDiagnosticsFacts()
  const signature = JSON.stringify(facts)
  const plan = planHeadingNumberPersistence(lease.markdown, action === 'adopt' ? { ...facts.settings, enabled: true } : facts.settings, {
    mode: 'source', policy: action === 'adopt' ? 'adaptive' : facts.policy, adaptiveDocumentStyle: facts.adaptiveDocumentStyle,
    removeManagedOnly: action === 'remove', ownership: facts.ownership,
    overrideEntries: facts.overrideEntries, counterPolicy: facts.counterPolicy,
  })
  const count = plan.stats
  if (action === 'remove' && !count.removed) throw new ReviewError('没有可安全移除的托管编号。')
  if (action === 'adopt' && !plan.changed) throw new ReviewError('没有需要修复或补齐的编号。')
  const summary = action === 'adopt'
    ? '将补齐 ' + count.written + ' 处，调整 ' + count.updated
      + ' 处，移除 ' + count.removed + ' 处。自动编号开关保持不变。'
    : '仅移除 ' + count.removed + ' 个已托管的源码编号。编号开关不变，后续同步可能重新写入。'
  let used = false
  return { summary, patches: plan.patches, apply(selected?: ReadonlySet<number>) {
    if (used || !writable() || JSON.stringify(service.getDiagnosticsFacts()) !== signature
        || !session.disk.allows(lease.key, lease.markdown)) throw new ReviewError('文档、磁盘或设置已变化，请重新预览。')
    used = true
    if (action === 'remove') return service.removeManagedNumbers()
    const approved = plan.patches.filter(p => !selected || selected.has(p.line))
    if (!approved.length || (selected && approved.length !== selected.size)) throw new ReviewError('请选择需要修复的标题。')
    return service.repairReviewed(approved)
  } }
}

export function describeHeadings(plan: HeadingNumberPersistencePlan) {
  const seen = plan.headings.filter(h => h.detected)
  const doubtful = seen.filter(h => h.detected?.confidence === 'weak').length
  const mismatch = seen.filter(h => h.validation.status === 'MISMATCH').length
  const formats = [...new Set(seen.map(h => h.detected!.raw.trim()))].slice(0, 3)
  return '本稿 ' + plan.stats.scanned + ' 个标题，识别到 ' + seen.length + ' 个已有编号'
    + (formats.length ? '（' + formats.join('、') + '）' : '')
    + (doubtful ? '，' + doubtful + ' 个疑似编号' : '') + (mismatch ? '，' + mismatch + ' 处不匹配' : '') + '。'
}
