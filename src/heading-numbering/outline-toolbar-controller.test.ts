// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OutlineToolbarController } from './outline-toolbar-controller'
import { findOutlineTextElements } from './outline-numbering-adapter'

let toolbar: OutlineToolbarController
const trigger = () => document.querySelector<HTMLButtonElement>('.inkchapter-outline-menu-trigger')!
const items = () => document.querySelectorAll<HTMLElement>('.inkchapter-outline-menu-item')
const key = (value: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }))
const rows = '<div class="outline-item-wrapper outline-h2"><span class="outline-label" data-ref="n2">A</span></div>'
  + '<div class="outline-item-wrapper outline-h3"><span class="outline-label" data-ref="n3">B</span></div>'

beforeEach(() => {
  document.body.innerHTML = '<div id="typora-sidebar"><div class="info-panel-tab-wrapper"><div class="info-panel-tab active">大纲</div></div>'
    + '<div id="outline-content">' + rows + '</div></div><input>'
  toolbar = new OutlineToolbarController({
    isNumberingEnabled: () => false, toggleNumbering: vi.fn(),
    isNumberingVisible: () => true, toggleNumberingVisibility: vi.fn(),
    getEffectiveHeadingMode: () => 'strict',
    toggleHeadingStructureMode: vi.fn(), isShowLevelOne: () => false, toggleLevelOneNumber: vi.fn(),
  })
  toolbar.setDocumentKey('first')
  toolbar.start()
})
afterEach(() => { toolbar.stop(); document.body.replaceChildren() })

it('skips disabled items, returns focus on Escape and leaves an outside input focused', async () => {
  trigger().click()
  await new Promise(requestAnimationFrame)
  expect(document.activeElement).toBe(items()[0])
  expect(key('ArrowDown')).toBe(false)
  expect(document.activeElement).toBe(items()[1])
  key('ArrowUp')
  expect(document.activeElement).toBe(items()[0])
  key('Escape')
  expect(items()).toHaveLength(0)
  expect(document.activeElement).toBe(trigger())
  trigger().click()
  const input = document.querySelector('input')!
  input.focus(); input.click()
  expect(document.activeElement).toBe(input)
  expect(items()).toHaveLength(0)
})

it('exposes maintenance and presentation as separate menu controls', () => {
  trigger().click()
  expect(items()).toHaveLength(4)
  expect(items()[0].textContent).toContain('自动维护标题编号')
  expect(items()[1].textContent).toContain('显示标题编号')
})

it('keeps collapsed native descendants in the numbering inventory and scopes the filter to the current document', async () => {
  const root = document.getElementById('outline-content')!
  Object.defineProperty(root, 'offsetParent', { get: () => document.body })
  Object.defineProperty(root.querySelector('.outline-label')!, 'offsetParent', { get: () => root })
  trigger().click(); items()[3].click()
  expect(root.dataset.inkchapterCollapseDepth).toBe('2')
  expect(findOutlineTextElements(root).map(row => row.dataset.ref)).toEqual(['n2', 'n3'])
  trigger().click(); toolbar.setDocumentKey('second')
  expect(items()).toHaveLength(0)
  expect(root.dataset.inkchapterCollapseDepth).toBeUndefined()
  toolbar.setDocumentKey('first')
  root.innerHTML = rows
  await Promise.resolve()
  expect(root.dataset.inkchapterCollapseDepth).toBe('2')
  expect(root.querySelector('.outline-h3')!.getAttribute('data-inkchapter-heading-level')).toBe('3')
  toolbar.stop()
  expect(root.querySelector('[data-inkchapter-heading-level]')).toBeNull()
  expect(root.hasAttribute('data-inkchapter-collapse-depth')).toBe(false)
})
