// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { selectionAction, selectedText } from './document-selection'

it('only returns rendered editor text, avoids broken pairs and refuses a different selection on continuation', () => {
  document.body.innerHTML = '<article></article><aside>private</aside>'
  const root = document.querySelector('article')!, outside = document.querySelector('aside')!
  const lease = { root, editor: {}, generation: 1, revision: 1, markdown: 'untouched', key: 'a', renderer: 'view' }
  root.textContent = '中'.repeat(4095) + '😀文'
  const selected = document.getSelection()!
  const action = selectionAction(() => lease)
  selected.selectAllChildren(root)
  const page = action.execute({})
  expect(page.next).toBe(4095)
  expect(action.execute({ offset: page.next, selection: page.selection }).text).toBe('😀文')
  expect(() => action.execute({ offset: 4096, selection: page.selection })).toThrow('INVALID_REQUEST')
  selected.setBaseAndExtent(root.firstChild!,1,root.firstChild!,4098)
  expect(() => action.execute({ offset: page.next, selection: page.selection })).toThrow('STALE_PLAN')
  selected.setBaseAndExtent(root.firstChild!,0,outside.firstChild!,3)
  expect(selectedText(lease)).toBe('')
  selected.selectAllChildren(outside)
  expect(selectedText(lease)).toBe('')
  root.remove()
  expect(action.ready()).toBe(false)
  document.body.replaceChildren()
})
