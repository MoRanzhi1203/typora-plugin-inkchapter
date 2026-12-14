import { expect, it, vi } from 'vitest'
import { HeadingNumberingService } from './heading-numbering-service'

vi.mock('@typora-community-plugin/core', () => ({ Notice: vi.fn() }))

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
