import { factPages, index, label } from '../core/fact-pages'
import { CapabilityError, type Binding } from '../core/capability-registry'
import { object } from '../core/contract-schema'
import type { NumberingPersistenceService } from '../heading-numbering/numbering-persistence-service'
import { applySourcePatches } from '../infrastructure/source-patches'

const heading = object({ line: index, level: index, title: { type: 'string', maxLength: 16000 },
  expected: label, source: label, effective: label, ownership: label, action: label })
const issue = object({ line: index, level: index, code: label, severity: label, fix: label })
export function headingFactActions(service: () => NumberingPersistenceService | undefined) {
  const ready = () => !!service()
  return [
    factPages('heading.facts','标题编号事实','源码行、层级、标题、已有编号、结构预期编号及策略生效值。行号从 1 开始。',heading,ready,
      () => service()?.planCurrent()?.headings.map(h => ({ line: h.line, level: h.level, title: h.title,
        expected: h.expectedNumber, source: h.detected?.numberText ?? '', effective: h.effectiveNumber,
        ownership: h.ownership, action: h.action }))),
    factPages('heading.conflicts','检查编号冲突','沿用设置页的当前同步时机和冲突规则。',issue,ready,
      () => service()?.checkConflicts()?.issues.map(({ line, level, code, severity, fix }) => ({ line, level, code, severity, fix }))),
  ]
}

const offset = { type: 'integer', minimum: 0, maximum: 524288 } as const
const fragment = { type: 'string', maxLength: 12000 } as const
const outputSchema = object({ summary: { type: 'string', maxLength: 80 }, patches: { type: 'array', maxItems: 24,
  items: object({ start: offset, end: offset, before: fragment, after: fragment }) } })
const commands = [
  ['write','将标题编号写入源码','沿用本文源码策略；渲染、导出或只检测模式先单独修改设置。'],
  ['fill','补齐缺失的标题编号','仅在源码模式补齐缺号，保留已有编号。'],
  ['sync','重新同步标题编号','按当前源码策略重算并修复标题编号。'],
  ['renumber','刷新标题编号','按自适应规则显式修复，保留原有自动维护开关。'],
  ['remove','移除受管标题编号','只移除有归属证明且可以安全重写的前缀。'],
  ['clear-manual','清除指定标题的手工编号','仅清除指定一基源码行已确认的编号前缀。'],
] as const

export function headingActions(service: () => NumberingPersistenceService | undefined): Binding[] {
  return [...headingFactActions(service),...headingSourceActions(service),ownershipAction(service)]
}
function ownershipAction(service: () => NumberingPersistenceService | undefined): Binding {
  const summary = '按当前全文核对标题编号归属'
  return { contract:{ id:'heading.reconcile',title:summary,description:'仅校准本稿标题编号归属，不填号、不改正文。可用当前归属冲突 diagnosticId，须明确 intent=explicit。',
    schemaVersion:1,target:'document',effect:'resource-write',editOwnership:'document-exclusive',permissions:['document.write','heading.ownership'],
    inputSchema:object({ intent:{ type:'string',maxLength:8,enum:['explicit'] },diagnosticId:{ type:'string',minLength:32,maxLength:32 } },['intent']),
    outputSchema:object({ summary:{ type:'string',maxLength:80 },patches:{ type:'array',maxItems:0,items:object() },
      added:offset,updated:offset,removed:offset }),idempotency:'none',preview:true,rollback:'none' },
    ready:() => !!service()?.isCurrentEditor(),execute(_input,source) {
      const owner = service(), plan = source && owner?.prepareOwnershipRepair(source.markdown)
      if (!plan || !source) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      source.stage?.({ proof:plan.proof,ledger:plan.counts,current:() => service() === owner && plan.current(),
        verified:(next,connected) => service() === owner && plan.verified(next,connected) })
      return { summary,patches:[],...plan.counts }
    } }
}
function headingSourceActions(service: () => NumberingPersistenceService | undefined): Binding[] {
  return commands.map(([command,title,description]) => ({
    contract: { id: 'heading.' + command, title, description, schemaVersion: 1, target: 'document',
      inputSchema: command === 'clear-manual' ? object({ line: { ...offset, minimum: 1 } }) :
        object({ lines: { type: 'array', minItems: 1, maxItems: 24, items: { ...offset, minimum: 1 } } },[]), outputSchema,
      permissions: ['document.write'], effect: 'buffer-write', editOwnership: 'document-exclusive',
      idempotency: 'none', preview: true, rollback: 'undo' },
    ready: () => !!service()?.isCurrentEditor(),
    execute(input,source) {
      if (!source || source.markdown.length > offset.maximum) throw new CapabilityError('LIMIT_EXCEEDED')
      const owner = service()
      const lines = Array.isArray(input.lines) ? new Set<number>(input.lines) : undefined
      if (Array.isArray(input.lines) && lines?.size !== input.lines.length) throw new CapabilityError('INVALID_REQUEST')
      const plan = owner?.prepareSourceCommand(command,source.markdown,input.line as number | undefined,lines)
      if (!plan) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      if (plan.patches.length > 24) throw new CapabilityError('LIMIT_EXCEEDED')
      const starts = [0]
      for (const m of source.markdown.matchAll(/\r\n|\r|\n/g)) starts.push(m.index! + m[0].length)
      const patches = plan.patches.map(({ line, before, after }) => {
        // Keep unchanged titles (including links, code and math) out of the change itself.
        let a = 0, b = 0
        while (a < before.length && before[a] === after[a]) a++
        while (b < Math.min(before.length,after.length) - a && before.at(-b-1) === after.at(-b-1)) b++
        const start = starts[line-1] + a, end = starts[line-1] + before.length - b
        return { start, end, before: before.slice(a,before.length-b), after: after.slice(a,after.length-b) }
      })
      if (applySourcePatches(source.markdown,patches) !== plan.next) throw new CapabilityError('READBACK_FAILED')
      source.stage?.({ proof: plan.proof, current: () => service() === owner && plan.current(),
        verified: next => service() === owner && plan.verified(next) })
      return { summary: title, patches }
    },
  }))
}
