// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { headingNumberingState } from './heading-numbering-state'
import { bindOutlineMenu } from '../infrastructure/outline-toolbar-controller'

const trigger = () => document.querySelector<HTMLButtonElement>('.inkchapter-outline-menu-trigger')
const items = () => [...document.querySelectorAll<HTMLElement>('.inkchapter-outline-menu-item')]
const key = (value: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }))
const root = () => document.getElementById('outline-content')!
const row = (children = '', open = true) =>
  '<li class="outline-item-wrapper' + (open ? ' outline-item-open' : '') +
  '"><div class="outline-item"><span class="outline-expander"></span><span class="outline-label">Title</span></div>' +
  '<ul class="outline-children">' + children + '</ul></li>'
const tree = () => row(row(row()) + row())
const disposers: (() => void)[] = []
const maintain = vi.fn(), show = vi.fn(), refresh = vi.fn()
let enabled: boolean, visible: boolean
const numbering = () => {
  const binding = bindOutlineMenu(document, 'numbering', {
    ready: () => true, state: () => headingNumberingState({ enabled, headingNumberingVisible: visible }),
    refreshNumbering: refresh,
    toggleNumbering: maintain, toggleNumberingVisibility: show,
  })
  disposers.push(binding.dispose)
  return binding
}
const folding = () => {
  const binding = bindOutlineMenu(document, 'folding', () => true)
  disposers.push(binding.dispose)
  return binding
}
function render(markup: string) {
  root().innerHTML = '<ul>' + markup + '</ul>'
  root().querySelectorAll('.outline-expander').forEach(toggle => {
    toggle.addEventListener('click', () => toggle.closest('.outline-item-wrapper')!.classList.toggle('outline-item-open'))
  })
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const labels = () => items().map(item => item.textContent?.trim().replace(/^✓ /, ''))
const last = () => items().at(-1)!
const expanders = () => [...root().querySelectorAll<HTMLElement>('.outline-expander')]

beforeEach(() => {
  enabled = false; visible = true
  maintain.mockClear(); show.mockClear(); refresh.mockClear()
  document.body.innerHTML = '<style>.outline-item-wrapper:not(.outline-item-open) > .outline-children { display:none }</style>' +
    '<div id="typora-sidebar"><div class="info-panel-tab-wrapper"><div class="info-panel-tab active">大纲</div></div>' +
    '<div id="outline-content"></div><div id="native-item"></div></div><input>'
  Object.defineProperty(root(), 'offsetParent', { value: document.body })
  render(tree())
})
afterEach(() => { disposers.splice(0).reverse().forEach(dispose => dispose()); document.body.replaceChildren(); document.body.className = '' })

it('preserves keyboard and outside focus', () => {
  numbering(); folding(); trigger()!.click()
  expect(document.activeElement).toBe(items()[0])
  expect(key('ArrowDown')).toBe(false)
  expect(document.activeElement).toBe(items()[1])
  key('ArrowUp')
  expect(document.activeElement).toBe(items()[0])
  key('Escape')
  expect(items()).toHaveLength(0)
  expect(document.activeElement).toBe(trigger())
  trigger()!.click()
  const input = document.querySelector('input')!
  input.focus(); input.click()
  expect(document.activeElement).toBe(input)
  expect(items()).toHaveLength(0)
})

it('uses native tab identity across locales and leaves file-panel controls alone', async () => {
  numbering()
  const outline = document.querySelector('.info-panel-tab')!
  outline.id = 'info-panel-tab-outline'
  outline.textContent = 'Gliederung'
  const files = document.createElement('div')
  files.className = 'info-panel-tab'
  files.textContent = 'Dateien'
  outline.after(files)
  await flush()
  expect(trigger()?.parentElement?.hidden).toBe(false)
  trigger()!.click()
  outline.classList.remove('active'); files.classList.add('active')
  await flush()
  expect(items()).toHaveLength(0)
  expect(trigger()?.parentElement?.hidden).toBe(true)
  expect(files.isConnected).toBe(true)
})

it.each([[false,false], [false,true], [true,false], [true,true]])('reads independent committed flags %s / %s', (a,b) => {
  const binding = numbering()
  trigger()!.click()
  enabled = a; visible = b; binding.refresh()
  expect(items().map(el => el.getAttribute('aria-checked'))).toEqual([String(b), String(a), null])
  expect(items().map(el => el.getAttribute('aria-disabled'))).toEqual([null, b ? null : 'true', b ? null : 'true'])
  items()[1].click(); expect(maintain).toHaveBeenCalledTimes(Number(b))
  if (b) trigger()!.click()
  items()[2].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  expect(refresh).toHaveBeenCalledTimes(Number(b))
  if (b) trigger()!.click()
  items()[0].click(); expect(show).toHaveBeenCalledTimes(1)
})

it('uses native readback for single and bulk changes, rebuilds, mode and document changes', async () => {
  const feature = folding()
  trigger()!.click(); expect(labels()).toEqual(['折叠所有标题'])
  expanders()[1].click(); await flush()
  trigger()!.click(); expect(labels()).toEqual(['折叠所有标题'])
  last().click()
  expect(root().querySelectorAll('.outline-item-open > .outline-children > .outline-item-wrapper')).toHaveLength(0)
  trigger()!.click(); expect(labels()).toEqual(['展开所有标题'])
  last().click()
  expect(root().querySelectorAll('.outline-item-open > .outline-children > .outline-item-wrapper')).toHaveLength(3)
  document.body.classList.add('typora-sourceview-on'); await flush()
  expect(trigger()).toBeNull()
  document.body.classList.remove('typora-sourceview-on'); await flush()
  expect(trigger()).not.toBeNull()
  trigger()!.click(); feature.documentChanged(); expect(items()).toHaveLength(0)
  render(row()); await flush()
  expect(trigger()).toBeNull()
  render(tree()); await flush()
  expect(trigger()).not.toBeNull()
})

it('releases menu handlers across 20 feature transitions and leaves native UI intact', () => {
  const add = vi.spyOn(document, 'addEventListener'), remove = vi.spyOn(document, 'removeEventListener')
  const windowAdd = vi.spyOn(window, 'addEventListener'), windowRemove = vi.spyOn(window, 'removeEventListener')
  try {
    for (let i = 0; i < 20; i++) {
      const number = numbering(), fold = folding()
      expect(document.querySelectorAll('[data-inkchapter-outline-actions]')).toHaveLength(1)
      trigger()!.click(); expect(labels()).toEqual(['显示标题编号', '自动维护标题编号', '刷新标题编号', '折叠所有标题'])
      expect(document.querySelectorAll('[role=separator]')).toHaveLength(1)
      const stale = items()[0]
      number.dispose(); stale.click()
      expect(labels()).toEqual(['折叠所有标题'])
      expect(document.querySelectorAll('[role=separator]')).toHaveLength(0)
      fold.dispose()
      expect(trigger()).toBeNull()
      expect(items()).toHaveLength(0)
      expect(document.getElementById('native-item')?.isConnected).toBe(true)
    }
    for (const event of ['click', 'keydown']) {
      const calls = add.mock.calls.filter(c => c[0] === event && c[2] === true)
      expect(calls).toHaveLength(20)
      for (const call of calls) expect(remove.mock.calls).toContainEqual(call)
    }
    const resizes = windowAdd.mock.calls.filter(c => c[0] === 'resize')
    expect(resizes).toHaveLength(20)
    for (const call of resizes) expect(windowRemove.mock.calls).toContainEqual(call)
    expect(maintain).not.toHaveBeenCalled()
  } finally { add.mockRestore(); remove.mockRestore(); windowAdd.mockRestore(); windowRemove.mockRestore() }
})
