import { CapabilityError } from '../core/capability-registry'
import type { Binding, CapabilityRegistry, Contract } from '../core/capability-registry'
import { object } from '../core/contract-schema'

interface FoldSurface {
  foldState(): { blocks: number; folded: number } | undefined
  setAllCodeFolded(folded: boolean): void
}
const count = { type: 'integer', minimum: 0, maximum: 0x7fffffff } as const
const outputSchema = object({ blocks: count, folded: count })
export const foldContracts = {
  state: { id: 'code.fold.state', title: '读取代码折叠状态', description: '当前编辑区内代码块总数与已折叠数量。',
    inputSchema: object(), outputSchema, schemaVersion: 1, target: 'document', permissions: ['document.inspect'],
    effect: 'read', editOwnership: 'none', idempotency: 'read-only', preview: false, rollback: 'none' },
  set: { id: 'code.fold.set', title: '折叠或展开全部代码块', description: '沿用编辑器的预览行数和光标保护，返回实际折叠数量。',
    inputSchema: object({ folded: { type: 'boolean' } }), outputSchema, schemaVersion: 1, target: 'document', permissions: ['view.control'],
    effect: 'view', editOwnership: 'none', idempotency: 'none', preview: false, rollback: 'inverse' },
} satisfies Record<string, Contract>

export function foldActions(surface: () => FoldSurface | undefined): Binding[] {
  const ready = () => !!surface()?.foldState()
  function read() {
    const result = surface()?.foldState()
    if (!result) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
    return result
  }
  return [
    { contract: foldContracts.state, ready, execute: read },
    { contract: foldContracts.set, ready, execute({ folded }) {
      surface()?.setAllCodeFolded(folded === true)
      return read()
    } },
  ]
}

export function foldCommand(actions: CapabilityRegistry, folded: boolean) {
  const { id, schemaVersion } = foldContracts.set
  try { actions.invoke(id,schemaVersion,actions.generation,{ folded },action => action.moduleId === 'code-fold') }
  catch (error) {
    // The editor may be switching files; the original command was a no-op here.
    if (!(error instanceof CapabilityError && error.code === 'CAPABILITY_UNAVAILABLE')) throw error
  }
}
