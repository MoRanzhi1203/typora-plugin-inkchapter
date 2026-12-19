// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { numberedCopy, numberedCopyAction } from './numbered-copy'

it('returns the same numbered fragment as the editor command without silently widening an absent or foreign selection', () => {
  document.body.innerHTML = '<div id="write"><h2 class="inkchapter-numbered-heading" data-inkchapter-heading-number="2." data-inkchapter-heading-gap="space">设计</h2><p>other</p></div><aside>foreign</aside>'
  const full = vi.fn(() => '## 2. 设计\n\nother')
  const host = { UserOp: { prepMarkHtml: (html: string) => ({ html: () => html }), getMarkdownSourceFrom: (html: string) => html } } as unknown as Parameters<typeof numberedCopy>[1]
  const copy = (scope: 'auto' | 'document' | 'selection') => numberedCopy(document,host,full,scope)
  const action = numberedCopyAction(() => true,copy)
  const range = document.getSelection()!, heading = document.querySelector('h2')!
  range.removeAllRanges()
  expect(() => action.execute({ scope: 'selection' })).toThrow('CAPABILITY_UNAVAILABLE')
  range.selectAllChildren(document.querySelector('aside')!)
  expect(() => action.execute({ scope: 'selection' })).toThrow('CAPABILITY_UNAVAILABLE')
  range.selectAllChildren(heading)
  const before = document.body.innerHTML
  expect(copy('auto')).toBe('2. 设计')
  expect(action.execute({ scope: 'selection' }).text).toBe(copy('auto'))
  expect(document.body.innerHTML).toBe(before)
  expect(full).not.toHaveBeenCalled()
  expect(action.execute({ scope: 'document' }).text).toBe('## 2. 设计\n\nother')
})

it('does not join pages across a changed numbering policy or a different scope', () => {
  let value = '文'.repeat(4095) + '😀end'
  const action = numberedCopyAction(() => true, () => value)
  const page = action.execute({ scope: 'document' })
  const next = { scope: 'document', selection: page.selection, offset: page.next }
  expect(action.execute(next).text).toBe('😀end')
  expect(() => action.execute({ ...next, scope: 'selection' })).toThrow('STALE_PLAN')
  value = '1. ' + value
  expect(() => action.execute(next)).toThrow('STALE_PLAN')
})
