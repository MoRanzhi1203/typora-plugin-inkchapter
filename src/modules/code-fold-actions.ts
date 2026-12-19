import { createHash, randomBytes } from 'crypto'
import { CapabilityError } from '../core/capability-registry'
import type { Binding, CapabilityRegistry, Contract } from '../core/capability-registry'
import { object } from '../core/contract-schema'

interface FoldSurface {
  foldState(): { blocks: number; folded: number } | undefined
  codeBlock(index: number): { fence: HTMLElement; text: string; folded: boolean; lines: number; preview: number; hiddenLines: number } | undefined
  setCodeFolded(index: number, fence: HTMLElement, folded: boolean): boolean
  setAllCodeFolded(folded: boolean): void
}
const count = { type: 'integer', minimum: 0, maximum: 0x7fffffff } as const
const outputSchema = object({ blocks: count, folded: count })
const block = { type: 'string', minLength: 64, maxLength: 64 } as const
const flag = { type: 'boolean' } as const
const metadata = { index: count, block, folded: flag, lines: count, preview: count, hiddenLines: count }
export const foldContracts = {
  state: { id: 'code.fold.state', title: '读取代码折叠状态', description: '当前编辑区内代码块总数与已折叠数量。',
    inputSchema: object(), outputSchema, schemaVersion: 1, target: 'document', permissions: ['document.inspect'],
    effect: 'read', editOwnership: 'none', idempotency: 'read-only', preview: false, rollback: 'none' },
  set: { id: 'code.fold.set', title: '折叠或展开全部代码块', description: '沿用编辑器的预览行数和光标保护，返回实际折叠数量。',
    inputSchema: object({ folded: { type: 'boolean' } }), outputSchema, schemaVersion: 1, target: 'document', permissions: ['view.control'],
    effect: 'view', editOwnership: 'document-exclusive', idempotency: 'none', preview: false, rollback: 'inverse' },
  copy: { id: 'code.copy', title: '获取完整代码', description: '按渲染顺序从第 0 块起读取复制内容，不写剪贴板。续页携带 block 和 offset。',
    inputSchema: object({ index: count, block, offset: count },['index']),
    outputSchema: object({ ...metadata, text: { type: 'string', maxLength: 4096 }, offset: count, next: count, more: flag }),
    schemaVersion: 2, target: 'document', permissions: ['document.inspect'], effect: 'read', editOwnership: 'none',
    idempotency: 'read-only', preview: false, rollback: 'none' },
  block: { id: 'code.fold.block', title: '折展单个代码块', description: '传入 code.copy 的 index 和 block，返回实际状态；短代码或光标保护可能阻止折叠。',
    inputSchema: object({ index: count, block, folded: flag }), outputSchema: object({ ...metadata, matched: flag }),
    schemaVersion: 2, target: 'document', permissions: ['view.control'], effect: 'view', editOwnership: 'document-exclusive',
    idempotency: 'none', preview: false, rollback: 'inverse' },
} satisfies Record<string, Contract>

export function foldActions(surface: () => FoldSurface | undefined): Binding[] {
  const ids = new WeakMap<HTMLElement,string>()
  function resolve(index: number, expected?: unknown) {
    const host = surface(), row = host?.codeBlock(index)
    if (!host || !row) throw new CapabilityError(expected === undefined ? 'CAPABILITY_UNAVAILABLE' : 'STALE_PLAN')
    const { text, fence, folded, lines, preview, hiddenLines } = row
    if (!ids.has(fence)) ids.set(fence,randomBytes(16).toString('hex'))
    const block = createHash('sha256').update(ids.get(fence)! + ':' + index + ':').update(text,'utf16le').digest('hex')
    if (expected !== undefined && block !== expected) throw new CapabilityError('STALE_PLAN')
    return { host, fence, text, meta: { block, index, folded, lines, preview, hiddenLines } }
  }
  const ready = () => !!surface()?.foldState()
  function read() {
    const result = surface()?.foldState()
    if (!result) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
    return result
  }
  return [
    { contract: foldContracts.state, ready, execute: read },
    { contract: foldContracts.copy, ready, execute(input) {
      const offset = Number(input.offset ?? 0)
      if (offset && !input.block) throw new CapabilityError('STALE_PLAN')
      const { text, meta } = resolve(Number(input.index),input.block)
      const split = (at: number) => /[\ud800-\udbff]/.test(text.charAt(at - 1)) && /[\udc00-\udfff]/.test(text.charAt(at))
      if (offset > text.length || split(offset)) throw new CapabilityError('INVALID_REQUEST')
      let next = Math.min(text.length,offset + 4096)
      if (split(next)) next--
      return { ...meta, offset, text: text.slice(offset,next), next, more: next < text.length }
    } },
    { contract: foldContracts.block, ready, execute(input) {
      const index = Number(input.index), { host, fence } = resolve(index,input.block)
      if (!host.setCodeFolded(index,fence,input.folded === true)) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      const { meta } = resolve(index,input.block)
      return { ...meta, matched: meta.folded === input.folded }
    } },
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
