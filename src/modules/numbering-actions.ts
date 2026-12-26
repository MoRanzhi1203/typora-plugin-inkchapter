import { captionNameAction, type CaptionHost } from './caption-name-actions'
import { documentObjectActions } from './document-object-actions'
import { objectSourceActions } from './object-source-actions'
import { factPages, index, label } from '../core/fact-pages'
import { object } from '../core/contract-schema'
import type { ObjectNumberPersistenceService } from '../heading-numbering/object-number-persistence-service'
import type { PlannedObjectNumber } from '../heading-numbering/object-number-persistence'

const entry = object({ kind: label, ordinal: index, line: index, end: index, captionLine: index, title: { type: 'string', maxLength: 16000 },
  source: label, expected: label, ownership: label, duplicates: index, chapterMismatch: { type: 'boolean' } })
const describe = (o: PlannedObjectNumber) => ({ kind: o.kind, ordinal: o.ordinal, line: o.startLine, end: o.endLine,
  captionLine: o.captionLine ?? 0, title: o.detectedTitle, source: o.detectedNumber, expected: o.expected?.numberText ?? '',
  ownership: o.ownership, duplicates: o.duplicateCaptionLines.length, chapterMismatch: o.chapterMismatch })
export const objectConflict = (o: PlannedObjectNumber) => o.chapterMismatch || o.duplicateCaptionLines.length > 0
export function captionActions(kind: 'figure' | 'table' | 'code', service: () => ObjectNumberPersistenceService | undefined, host?: CaptionHost) {
  const ready = () => !!service()
  const actions = [factPages(kind + '.facts',({ figure: '图', table: '表', code: '代码' })[kind] + '题注事实',
    '按源码顺序读取持久化规划器结果。行号从 1 起，题注行 0 表示缺失，ordinal 从 0 起；未规划编号时预期值为空。',entry,ready,
    () => service()?.planCurrent()?.objects.filter(o => o.kind === kind).map(describe))]
  if (kind === 'code') actions.push(factPages('object.conflicts','检查对象编号冲突','列出章节不匹配或有重复题注的对象。',entry,ready,
    () => service()?.checkConflicts()?.objects.filter(objectConflict).map(describe)))
  if (kind !== 'figure') actions.push(captionNameAction(kind,service,host))
  if (kind === 'code') actions.push(...documentObjectActions(service), ...objectSourceActions(service))
  return actions
}
