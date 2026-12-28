// @vitest-environment jsdom
import { isHeadingCounter, SourceHeadingView, sourceHeadingRanges } from './source-heading-view'
import { planHeadingNumberPersistence } from './heading-number-persistence'
import { afterEach, expect, it } from 'vitest'
import { managedHeadingPrefix, protectHeadingNumbers } from './managed-heading-edit'
import { NumberingPersistenceService, type NumberingPersistenceDeps } from './numbering-persistence-service'
import { createDefaultNumberingPersistenceConfig } from './numbering-persistence-settings'
import { getPresetLevels } from './presets'

let dispose: (() => void) | undefined
afterEach(() => { dispose?.(); document.body.className = ''; document.body.replaceChildren() })

function setup() {
  let key = 'a.md', markdown = '# 题目\n\n## 背景\n\n## 2. 手写'
  let config = createDefaultNumberingPersistenceConfig()
  const service = new NumberingPersistenceService({
    settings: { get: () => config, set: (_: string, v: typeof config) => { config = v }, save: async () => {} } as unknown as NumberingPersistenceDeps['settings'],
    getDocumentKey: () => key, getActiveFilePath: () => key, getMarkdown: () => markdown,
    getHeadingSettings: () => ({ enabled: true, numberingStart: 'h2',
      preset: 'decimal-hierarchical', maxDepth: 6, levels: getPresetLevels('decimal-hierarchical') }),
    getSourceOverrideEntries: () => ({ entries: [], counterPolicy: 'skip' }),
    reloadContentPreservingUndo: next => { markdown = next },
  })
  service.bindEditor()
  expect(service.writeNumbersToSource().status).toBe('APPLIED')
  document.body.innerHTML = '<div id="write"><h1>题目</h1><h2><span>1. 背景</span></h2><h2>2. 手写</h2></div>'
  const [owned, manual] = document.querySelectorAll('h2')
  dispose = protectHeadingNumbers(h => managedHeadingPrefix(h, service))
  function allowed(e: Event, start: number, end = start) {
    const node = owned.firstElementChild!.firstChild!
    document.getSelection()!.setBaseAndExtent(node, start, node, end)
    return owned.dispatchEvent(e)
  }
  return { owned, manual, service, allowed, switchFile: () => { key = 'b.md' } }
}
const key = (key: string) => new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key })
const input = (inputType: string, isComposing = false) => new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType, isComposing })

it('protects valid existing prefixes regardless of author but rejects stale bindings', () => {
  const { owned, manual, service, switchFile } = setup()
  expect(managedHeadingPrefix(owned, service)).toBe('1. ')
  expect(managedHeadingPrefix(manual, service)).toBe('2. ')
  service.setSettings({ protectManagedNumbers: false }, 'global')
  expect(managedHeadingPrefix(owned, service)).toBeNull()
  service.setSettings({ protectManagedNumbers: true }, 'document')
  expect(managedHeadingPrefix(owned, service)).toBe('1. ')
  service.setSettings({ protectManagedNumbers: undefined }, 'document')
  expect(managedHeadingPrefix(owned, service)).toBeNull()
  service.setSettings({ protectManagedNumbers: true }, 'global')
  owned.firstElementChild!.textContent = '1. 改名'
  expect(managedHeadingPrefix(owned, service)).toBeNull()
  owned.firstElementChild!.textContent = '1. 背景'
  switchFile()
  expect(managedHeadingPrefix(owned, service)).toBeNull()
})

it('suppresses only pure heading counters without swallowing custom icons, lists or strings', () => {
  expect(isHeadingCounter('counter(h2) "." counter(h3) " "')).toBe(true)
  expect(isHeadingCounter('"第" counter(chapter, cjk-ideographic) "章"')).toBe(true)
  for (const css of ['counter(list-item)', 'counter(custom)', '"★" counter(h1)', '"counter(h2)"', 'none']) {
    expect(isHeadingCounter(css)).toBe(false)
  }
})

it('places a single click inside a valid prefix at the editable boundary and leaves selections intact', () => {
  const { owned, allowed } = setup()
  const click = () => new MouseEvent('click', { detail: 1, bubbles: true })
  allowed(click(), 1)
  expect(document.getSelection()?.anchorOffset).toBe(3)
  allowed(click(), 1, 4)
  expect(document.getSelection()?.toString()).toBe('. 背')
  dispose?.(); allowed(click(), 1)
  expect(document.getSelection()?.anchorOffset).toBe(1)
})

it('blocks prefix damage only; keeps native editing, IME, history, selection and disposal', () => {
  const { allowed } = setup()
  expect(allowed(key('Backspace'), 3)).toBe(false)
  expect(allowed(key('Delete'), 0)).toBe(false)
  expect(allowed(input('insertFromPaste'), 0, 2)).toBe(false)
  expect(allowed(input('insertText'), 1)).toBe(false)
  expect(allowed(input('insertText'), 3)).toBe(true)
  expect(allowed(key('Backspace'), 4)).toBe(true)
  expect(allowed(key('Delete'), 0, 5)).toBe(true)
  expect(allowed(key('ArrowLeft'), 1)).toBe(true)
  expect(allowed(input('insertText', true), 1)).toBe(true)
  expect(allowed(input('historyUndo'), 1)).toBe(true)
  document.body.classList.add('typora-sourceview-on')
  expect(allowed(key('Delete'), 0)).toBe(true)
  document.body.classList.remove('typora-sourceview-on')
  dispose?.()
  expect(allowed(key('Delete'), 0)).toBe(true)
})

it('locates a verified nested label and its dedicated source gap in the editor, outline and TOC, leaving malformed source alone', () => {
  const md = '# Report\n## **_1._** Intro\n## **2. unfinished'
  const plan = planHeadingNumberPersistence(md, { enabled: true, numberingStart: 'h2',
    preset: 'decimal-hierarchical', maxDepth: 6, levels: getPresetLevels('decimal-hierarchical') },
    { mode: 'source', policy: 'adopt' })
  document.body.innerHTML = '<div id="write"><h1>Report</h1><h2 cid="x"><strong><em>1.</em></strong> Intro</h2>' +
    '<h2 cid="y">**2. unfinished</h2><div class="md-toc-item" data-ref="x"><a class="md-toc-inner">1. Intro</a></div></div>' +
    '<div id="outline-content"><span class="outline-label" data-ref="x">1. Intro</span></div>'
  const before = document.body.innerHTML
  const ranges = sourceHeadingRanges(plan, document)
  expect(ranges.map(r => r.toString())).toEqual(['1.', ' ', '1. ', '1. '])
  expect(document.body.innerHTML).toBe(before)
  expect(plan.nextMarkdown).toBe(md)
})

it('reuses source-bound prefix nodes across visibility changes and unwraps them on teardown', async () => {
  const plan = planHeadingNumberPersistence('# Document\n## 1. Topic', {
    enabled: true, numberingStart: 'h2', preset: 'decimal-hierarchical', maxDepth: 6,
    levels: getPresetLevels('decimal-hierarchical'),
  }, { mode: 'source', policy: 'adopt' })
  document.body.innerHTML = '<div id="write"><h1>Document</h1><h2>1. Topic</h2></div>'
  const original = document.body.innerHTML
  const view = new SourceHeadingView()
  const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  try {
    view.sync(true, () => plan)
    await frame()
    const node = document.querySelector('[data-inkchapter-hidden-heading-prefix]')
    expect(node?.textContent).toBe('1. ')
    expect(document.body.hasAttribute('data-inkchapter-hide-heading-prefixes')).toBe(true)
    view.sync(false, () => plan)
    expect(document.body.hasAttribute('data-inkchapter-hide-heading-prefixes')).toBe(false)
    view.sync(true, () => plan)
    await frame()
    expect(document.querySelector('[data-inkchapter-hidden-heading-prefix]')).toBe(node)
    expect(document.body.hasAttribute('data-inkchapter-hide-heading-prefixes')).toBe(true)
  } finally { view.clear() }
  expect(document.body.innerHTML).toBe(original)
  expect(document.body.hasAttribute('data-inkchapter-hide-heading-prefixes')).toBe(false)
})
