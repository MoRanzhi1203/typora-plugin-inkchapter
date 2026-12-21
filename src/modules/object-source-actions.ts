import { CapabilityError, type Binding } from '../core/capability-registry'
import { object } from '../core/contract-schema'
import type { ObjectNumberPersistenceService } from '../heading-numbering/object-number-persistence-service'
import { applySourcePatches } from '../infrastructure/source-patches'

const offset = { type: 'integer', minimum: 0, maximum: 524288 } as const
const fragment = { type: 'string', maxLength: 12000 } as const
export const objectPatchSchema = object({ summary: { type:'string', maxLength:80 }, patches: { type:'array', maxItems:24,
  items:object({ start:offset, end:offset, before:fragment, after:fragment }) } })
const commands = { write:'写入对象编号', sync:'同步对象编号', adopt:'接管已有题注', remove:'移除受管题注' } as const
export function objectSourceActions(service: () => ObjectNumberPersistenceService | undefined): Binding[] {
  return (Object.keys(commands) as (keyof typeof commands)[]).map(command => ({
    contract: { id:'object.' + command, title:commands[command], description:'按当前作用范围和持久化策略规划整稿题注，不改公式源码。接管需先设为 adopt。',
      schemaVersion:1, inputSchema:object(), outputSchema:objectPatchSchema, permissions:['document.write'], target:'document',
      effect:'buffer-write', editOwnership:'document-exclusive', idempotency:'none', preview:true, rollback:'undo' },
    ready: () => !!service(),
    execute(_,source) {
      if (!source || source.markdown.length > offset.maximum) throw new CapabilityError('LIMIT_EXCEEDED')
      const owner = service(), plan = owner?.prepareSourceCommand(command,source.markdown)
      if (!plan) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      if (plan.patches.length > 24 || plan.adoptions.length > 24) throw new CapabilityError('LIMIT_EXCEEDED')
      // Insertions before a table or fence must not carry that unchanged block into a diff.
      const patches = plan.patches.map(({ start,before,after }) => {
        const suffix = before && after.endsWith(before) ? before.length : 0
        const length = before.length - suffix
        return { start, end:start + length, before:before.slice(0,length), after:after.slice(0,after.length-suffix) }
      })
      if (applySourcePatches(source.markdown,patches) !== plan.next) throw new CapabilityError('READBACK_FAILED')
      source.stage?.({ proof:plan.proof, adoptions:plan.adoptions, current: () => owner === service() && plan.current(),
        verified: next => owner === service() && plan.verified(next) })
      return { summary:commands[command] + (plan.adoptions.length ? ' · 新接管 ' + plan.adoptions.length + ' 处题注' : ''), patches }
    },
  }))
}
