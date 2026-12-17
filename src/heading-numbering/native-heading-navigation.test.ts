import { collectCanonicalHeadingTextKeys, detectLatentAtxMarkers } from '../document-utilities/latent-atx-heading-marker'
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { TocNumberingController } from '../navigation/toc-numbering-controller'
import { findOutlineTextElementsRelaxed, matchHeadingsToOutline } from './outline-numbering-adapter'

const controller = new TocNumberingController(() => document.getElementById('write'))
afterEach(() => { controller.stop(); document.body.replaceChildren() })

function setup() {
  document.body.innerHTML = String.raw`<div id="write"><h3 cid="n21">均值 <span md-inline="inline_math"><span class="md-meta">$</span><span class="md-math-tex"><mjx-container><mi>μ</mi></mjx-container><script type="math/tex">mu</script></span><span class="md-meta">$</span></span></h3>
    <div class="md-toc"><span class="md-toc-item" data-ref="n21"><a class="md-toc-inner">均值 <span class="math-in-toc">μ</span></a></span></div></div>
    <div id="outline-content"><div class="outline-item-wrapper outline-h3"><span class="outline-label" data-ref="n21">均值 mu</span></div></div>`
  const heading = document.querySelector('h3')!
  const text = heading.textContent!
  const outline = document.getElementById('outline-content')!
  const label = outline.querySelector<HTMLElement>('.outline-label')!
  const match = () => matchHeadingsToOutline([{ level: 3, text }], ['2.1'], [label])
  controller.start()
  controller.sync([{ element: heading, label: '2.1' }])
  return { heading, outline, label, match }
}

describe('Typora native heading references', () => {
  it('binds a TeX outline and rendered TOC to the same heading without editing MathJax', () => {
    const { heading, outline, label, match } = setup()
    expect(findOutlineTextElementsRelaxed(outline)).toEqual([label])
    expect(match()).toEqual([{ element: label, label: '2.1', method: 'id' }])
    expect(document.querySelector('.md-toc-inner')?.textContent).toBe('2.1 均值 μ')
    expect(heading.textContent).toBe('均值 $μ\mu$')
  })
  it('also accepts a rendered outline for the same live math reference, never a partial or stale glyph', () => {
    const { heading, label, match } = setup()
    label.textContent = '均值 μ'
    expect(match()).toEqual([{ element: label, label: '2.1', method: 'id' }])
    label.textContent = '均值 σ'
    expect(match()).toEqual([])
    label.textContent = '均值 μ'
    label.dataset.ref = 'old'
    expect(match()).toEqual([])
    label.dataset.ref = 'n21'
    heading.querySelector('mjx-container')!.replaceWith('μ') // same textContent, no rendered math
    expect(match()).toEqual([])
  })
  it('keeps a native TOC rebuilt with TeX after switching documents', () => {
    const { heading } = setup()
    const link = document.querySelector('.md-toc-inner')!
    link.textContent = '均值 mu'
    controller.sync([{ element: heading, label: '2.1' }])
    expect(link.textContent).toBe('2.1 均值 mu')
    link.textContent = '均值 sigma'
    controller.sync([{ element: heading, label: '2.1' }])
    expect(link.textContent).toBe('均值 sigma')
  })
  it('binds the restored inline math container without the transient md-math-tex class', () => {
    const { heading, label, match } = setup()
    const box = heading.querySelector('.md-math-tex')!
    box.className = 'md-inline-math-container'
    const original = heading.outerHTML
    const link = document.querySelector('.md-toc-inner')!
    link.innerHTML = '均值 <mjx-container class="MathJax"></mjx-container><script type="math/tex">mu</script>'
    controller.sync([{ element: heading, label: '2.1' }])
    expect(link.textContent).toBe('2.1 均值 mu')
    label.textContent = '均值 μ'
    expect(match()).toEqual([{ element: label, label: '2.1', method: 'id' }])
    expect(heading.outerHTML).toBe(original)
    box.querySelector('mjx-container')!.remove()
    controller.sync([{ element: heading, label: '2.1' }])
    expect(link.querySelector('.inkchapter-toc-number')).toBeNull()
    expect(match()).toEqual([])
  })
  it('does not fall back by index for stale text, recycled references or duplicate cids', () => {
    const { heading, label, match } = setup()
    label.textContent = '旧标题'
    expect(match()).toEqual([])
    label.textContent = '均值 \mu'
    label.dataset.ref = 'retired'
    expect(match()).toEqual([])
    label.dataset.ref = 'n21'
    const copy = heading.cloneNode(true)
    heading.after(copy)
    expect(match()).toEqual([])
    copy.parentNode!.removeChild(copy)
    heading.prepend('改')
    expect(match()).toEqual([])
  })
})

it('recognises native TeX without treating MathJax accessibility glyphs as source', () => {
  setup()
  const element = document.querySelector('h3')!
  const markup = element.innerHTML
  const keys = collectCanonicalHeadingTextKeys([{ physicalLevel: 3, element, text: element.textContent! }])
  const scan = detectLatentAtxMarkers('### 均值 $mu$\n### 均值 $μmu$', new Set(), keys)
  expect(scan.latent.map(f => f.line)).toEqual([1])
  expect(element.innerHTML).toBe(markup)
})
