import { CapabilityError, type Binding } from '../core/capability-registry'
import { object } from '../core/contract-schema'
import { copyNumberedMarkdown } from '../heading-numbering/numbered-selection'
import { readCodeSourceFromCodeMirror } from '../infrastructure/text-clipboard'
import { textPage, textPageInput, textPageOutput } from './document-selection'

type Editor = typeof import('typora').editor
export function numberedCopy(doc: Document, editor: Editor, full: () => string, scope: 'auto' | 'selection' | 'document') {
  if (scope === 'document') return full()
  const selected = doc.getSelection()
  if (scope === 'selection' && (!selected || selected.isCollapsed || selected.rangeCount !== 1)) return null
  const op = editor.UserOp as unknown as {
    prepMarkHtml(html: string, host: Editor): { html(): string }
    getMarkdownSourceFrom(html: string): string
  }
  return copyNumberedMarkdown(doc, full, fence => readCodeSourceFromCodeMirror(fence, editor),
    html => op.getMarkdownSourceFrom(op.prepMarkHtml(html, editor).html()))
}

export function numberedCopyAction(ready: () => boolean, copy: (scope: 'selection' | 'document') => string | null): Binding {
  return {
    contract: {
      id: 'heading.copy', title: '读取带编号 Markdown', schemaVersion: 1,
      description: 'scope 为 document 或 selection，选区为空不回退全文。续页带回 selection 和 next 作为 offset。',
      inputSchema: object({ scope: { type: 'string', enum: ['document','selection'], maxLength: 9 }, ...textPageInput }, ['scope']),
      outputSchema: textPageOutput, target: 'document', permissions: ['document.inspect'], effect: 'read',
      editOwnership: 'none', idempotency: 'read-only', preview: false, rollback: 'none',
    }, ready,
    execute(input) {
      const scope = input.scope
      if (scope !== 'selection' && scope !== 'document') throw new CapabilityError('INVALID_REQUEST')
      const text = copy(scope)
      if (text == null || scope === 'selection' && !text) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      return textPage(text,input,'numbered:' + scope + ':')
    },
  }
}
