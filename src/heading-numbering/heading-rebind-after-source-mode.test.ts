import { HeadingDomAdapter } from '../infrastructure/heading-dom-adapter'
import { DEFAULT_SETTINGS } from '../settings/default-settings'
import { saveHeadingSettings } from './heading-numbering-scope-store'
import { expect, it, vi } from 'vitest'
import { HeadingNumberingService } from './heading-numbering-service'

vi.mock('@typora-community-plugin/core', () => ({ Notice: { info: vi.fn() } }))

it('exempts the focused native heading across a preset change and reopen without capturing the global format', () => {
  const { window } = new (require('jsdom').JSDOM)('<main id="write"><h1>Title</h1><h2 cid="n3">摘要</h2><h2>目标</h2></main>')
  for (const key of ['window', 'document', 'Element', 'HTMLElement', 'Node']) vi.stubGlobal(key, window[key])
  try {
    const adapter = new HeadingDomAdapter()
    adapter.setEditorRoot(document.querySelector('main'))
    const doc = 'a/one.md'
    const initial = structuredClone(DEFAULT_SETTINGS.headingNumberingScopes!)
    const make = (scopeStore: typeof initial) => Object.assign(Object.create(HeadingNumberingService.prototype), {
      adapter, scopeStore, ctx: { settings: { set: vi.fn() } }, docContext: { documentKey: doc, effectiveSettings: scopeStore.globalDefault, source: 'global' },
      getDocumentKey: () => doc, getActiveFilePath: () => '/vault/' + doc, flushRefresh: vi.fn(),
    })
    const service = make(initial)
    window.getSelection().collapse(document.querySelector('h2')!.firstChild, 0)
    service.setCurrentHeadingOverride('unnumbered')
    const saved = service.getScopeStore()
    expect(saved.documentOverrides[doc]).toBeDefined()
    expect(saved.documentOverrides[doc].settings).toBeUndefined()
    expect(saved.globalDefault._overrides).toBeUndefined()
    const preset = saveHeadingSettings(saved, { scope: 'document', documentKey: doc, settings: initial.globalDefault })
    const reopened = make(JSON.parse(JSON.stringify(preset)))
    const headings = adapter.collectHeadings()
    const map = reopened.buildOverrideMap(headings)
    expect(map.get(headings[1].key)).toBe('unnumbered')
    expect(map.has(headings[2].key)).toBe(false)
    reopened.getDocumentKey = () => 'b/one.md'
    reopened.getActiveFilePath = () => '/vault/b/one.md'
    expect(reopened.buildOverrideMap(headings)?.has(headings[1].key)).not.toBe(true)
  } finally { vi.unstubAllGlobals(); window.close() }
})

it('defers editor mutations until both the workspace scope and the live editor belong to the active file', () => {
  const detectEditorRoot = vi.fn(() => null)
  let key: string | null = 'next.md'
  let binding = { activePath: '/vault/next.md', editorPath: '/vault/next.md', mismatch: false }
  const service = Object.assign(Object.create(HeadingNumberingService.prototype), {
    adapter: { detectEditorRoot }, getDocumentKey: () => key, getDocKey: () => key,
    ctx: { getDocumentBinding: () => binding }, docContext: { documentKey: 'old.md' },
  })
  service.doRefresh('editor-mutation')
  expect(detectEditorRoot).not.toHaveBeenCalled()
  service.docContext.documentKey = key
  binding = { ...binding, editorPath: '/vault/old.md', mismatch: true }
  service.doRefresh('editor-mutation')
  expect(detectEditorRoot).not.toHaveBeenCalled()
  binding = { ...binding, editorPath: binding.activePath, mismatch: false }
  service.doRefresh('file-open')
  expect(detectEditorRoot).toHaveBeenCalledTimes(1)
  key = service.docContext.documentKey = null
  service.ctx.getDocumentBinding = () => ({ editorPath: null, activePath: null, mismatch: true })
  service.doRefresh('initial-load')
  expect(detectEditorRoot).toHaveBeenCalledTimes(2)
})

it('binds formulas to live headings when source mode replaces nodes but preserves keys', () => {
  const { JSDOM }: { JSDOM: new () => { window: Window } } = require('jsdom')
  const dom = new JSDOM()
  const document = dom.window.document
  const root = document.createElement('div')
  document.body.append(root)
  try {
    root.innerHTML = '<h2>A</h2><div></div><h2>B</h2><div></div>'
    const semantic = ['A', 'B'].map(stableIdentity => ({ stableIdentity }))
    const bindings = () => Array.from(root.querySelectorAll('h2'), (element, i) => ({ key: semantic[i].stableIdentity, element, level: 2 }))
    const entries = bindings().map(({ element }, i) => ({ element, stableIdentity: semantic[i].stableIdentity, semanticState: semantic[i] }))
    const service = Object.assign(Object.create(HeadingNumberingService.prototype), {
      getDocumentKey: () => 'fixture', headingBindingGenerationValue: 1,
      headingAuthority: { getCurrent: () => ({ documentKey: 'fixture', revision: 2, semantic }) },
      adapter: { getEditorRoot: () => root, collectHeadingBindings: bindings },
      canonicalHeadingFrame: { documentKey: 'fixture', semanticRevision: 2, entries },
    }) as HeadingNumberingService
    root.innerHTML = '<h2>A</h2><div></div><div></div><h2>B</h2><div></div>'
    const result = service.resolvePrecedingSemanticHeadingBatch(Array.from(root.querySelectorAll('div')))
    expect(result.map(r => r.bound && r.headingStableIdentity)).toEqual(['A', 'A', 'B'])
  } finally { dom.window.close() }
})

it('expires unfinished composition when replacing the editor, without interrupting a live session', () => {
  const { JSDOM } = require('jsdom')
  const { window } = new JSDOM()
  for (const key of ['window','document','Element','HTMLElement','Node','NodeFilter']) vi.stubGlobal(key, window[key])
  let root = document.createElement('main')
  root.id = 'write'
  root.innerHTML = '<p data-inkchapter-indent-mode="force-indent"><br></p><ul><li>item</li></ul>'
  document.body.append(root)
  const service = Object.assign(Object.create(HeadingNumberingService.prototype), {
    adapter: { getEditorRoot: () => root }, getDocumentKey: () => 'fixture',
    levelRangeEnforcer: { dispose: vi.fn() }, imeCompositionSessionSeq: 0, auditImeSelection: vi.fn(), postTextInputLifecycle: {activeObservation:null},
  })
  try {
    const select = () => window.getSelection().collapse(root.firstChild,0)
    const start = () => root.dispatchEvent(new window.CompositionEvent('compositionstart', {bubbles:true}))
    service.bindEditorRoot()
    select()
    start()
    service.bindEditorRoot()
    expect(service.resolveDeleteStructuralBoundary().reason).toBe('IME_COMPOSITION')
    const other = root.appendChild(document.createElement('input'))
    service.projectCurrentParagraphLocally = vi.fn()
    service.requestRefresh = vi.fn()
    service.commitPostTextInputObservation = vi.fn()
    const end = (target: Element) => target.dispatchEvent(new window.CompositionEvent('compositionend', { bubbles: true }))
    end(other)
    expect(service.resolveDeleteStructuralBoundary().reason).toBe('IME_COMPOSITION')
    expect(service.requestRefresh).not.toHaveBeenCalled()
    other.dispatchEvent(new window.CompositionEvent('compositionstart', { bubbles: true }))
    end(other)
    expect(service.resolveDeleteStructuralBoundary().reason).toBe('IME_COMPOSITION')
    end(root)
    expect(service.resolveDeleteStructuralBoundary().blocked).toBe(true)
    expect(service.requestRefresh).toHaveBeenCalledTimes(1)
    other.dispatchEvent(new window.CompositionEvent('compositionstart', { bubbles: true }))
    other.remove()
    expect(service.resolveDeleteStructuralBoundary().blocked).toBe(true)
    start()
    const old = root
    root = old.cloneNode(true) as HTMLElement
    old.replaceWith(root)
    service.bindEditorRoot()
    select()
    expect(service.resolveDeleteStructuralBoundary().blocked).toBe(true)
    start()
    old.dispatchEvent(new window.CompositionEvent('compositionend', {bubbles:true}))
    expect(service.resolveDeleteStructuralBoundary().reason).toBe('IME_COMPOSITION')
    service.unbindEditorRoot()
    service.bindEditorRoot()
    expect(service.resolveDeleteStructuralBoundary().blocked).toBe(true)
  } finally {
    service.unbindEditorRoot()
    vi.unstubAllGlobals()
    window.close()
  }
})
