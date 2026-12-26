import { createHash } from 'crypto'
import { CapabilityError } from '../core/capability-registry'
import type { Binding } from '../core/capability-registry'
import { object } from '../core/contract-schema'
import type { SourceLease } from '../infrastructure/document-source-transaction'

/** A DOM range is rendered text, never a Markdown offset or an edit locator. */
export function selectedText(lease: SourceLease): string {
  const root = lease.root, range = root?.ownerDocument.getSelection()
  return root?.isConnected && range?.rangeCount === 1 && !range.isCollapsed &&
    root.contains(range.getRangeAt(0).commonAncestorContainer) ? range.toString() : ''
}
const index = { type: 'integer', minimum: 0, maximum: 0x7fffffff } as const
const selection = { type: 'string', minLength: 64, maxLength: 64 } as const
export const textPageInput = { offset: index, selection }
export const textPageOutput = object({ selection, text: { type: 'string', maxLength: 4096 }, offset: index, more: { type: 'boolean' }, next: index })
export function textPage(text: string, input: Record<string, unknown>, context = '') {
  const offset = Number(input.offset ?? 0)
  const fingerprint = createHash('sha256').update(context).update(text,'utf16le').digest('hex')
  if ((offset || input.selection !== undefined) && input.selection !== fingerprint) throw new CapabilityError('STALE_PLAN')
  const splits = (i: number) => /[\ud800-\udbff]/.test(text.charAt(i-1)) && /[\udc00-\udfff]/.test(text.charAt(i))
  if (offset > text.length || splits(offset)) throw new CapabilityError('INVALID_REQUEST')
  let next = Math.min(text.length,offset + 4096)
  if (splits(next)) next--
  return { selection: fingerprint, text: text.slice(offset,next), offset, next, more: next < text.length }
}

export function selectionAction(read: () => SourceLease): Binding {
  return {
    contract: {
      id: 'document.selection', title: '读取正文选区', description: '只读取当前文档编辑区内的选中文字；按 UTF-16 偏移分页，续页带回 selection；非源码位置。',
      schemaVersion: 1, inputSchema: object(textPageInput, []), target: 'document', permissions: ['document.read'],
      outputSchema: textPageOutput,
      effect: 'read', editOwnership: 'none', idempotency: 'read-only', preview: false, rollback: 'none',
    },
    ready: () => !!read().root?.isConnected,
    execute(input) {
      return textPage(selectedText(read()), input)
    },
  }
}
