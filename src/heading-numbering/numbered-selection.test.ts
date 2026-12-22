import { describe, expect, it } from 'vitest'
import { numberedFragment, selectedPrefixes } from './numbered-selection'

const { JSDOM }: { JSDOM: new (html: string) => { window: Window } } = require('jsdom')
function sample() {
  const doc = new JSDOM(`<div id="write"><h2 cid="h" class="inkchapter-numbered-heading" data-inkchapter-heading-number="2." data-inkchapter-heading-gap="space"><span>系统设计</span></h2><pre class="md-fences" cid="f" data-inkchapter-caption="true" data-inkchapter-caption-label="代码 2-1" contenteditable="false"><button>复制</button>预览</pre><p>正文</p></div>`).window.document
  const range = doc.createRange()
  range.selectNodeContents(doc.querySelector('#write')!)
  return { doc, range, text: doc.querySelector('span')!.firstChild! }
}
describe('projected selection', () => {
  it('flattens only verified links in rich copies and leaves the source and Markdown copy untouched', () => {
    const {doc,range} = sample()
    const root = doc.getElementById('write')!
    root.innerHTML = '<p data-inkchapter-object-link="caption"><span class="md-link"><a class="md-inner-link" title="ic:table" href="#tab-x">表 1 甲</a><span class="md-url">#tab-x</span></span></p>' +
      '<p>见<span class="md-link"><a data-inkchapter-object-link="ref" title="ic:ref">表 1</a><span class="md-link-title">ic:ref</span></span><a href="#custom">更多</a></p>'
    range.selectNodeContents(root)
    const original = root.innerHTML
    const rich = numberedFragment(range,()=>null)!
    expect(rich.text).toBe('表 1 甲\n见表 1更多')
    expect(rich.html).not.toMatch(/tab-x|ic:ref|ic:table/)
    expect(rich.html).toContain('href="#custom"')
    expect(numberedFragment(range,()=>null,true)?.html).toBe(original)
    expect(root.innerHTML).toBe(original)
  })
  it('copies visible math labels without requiring a heading or retaining overlay controls', () => {
    const { doc, range } = sample()
    const root = doc.getElementById('write')!
    root.innerHTML = '<div class="md-math-block"><button>复制</button><mjx-container>a=b</mjx-container><span contenteditable="false" class="inkchapter-formula-number" style="position:absolute">(1-1)</span></div><p>正文</p>'
    range.selectNode(root.firstChild!)
    expect(numberedFragment(range, () => null)?.text).toBe('a=b (1-1)')
    range.selectNodeContents(root)
    const payload = numberedFragment(range, () => null)!
    expect(payload.text).toBe('a=b (1-1)\n正文')
    expect(payload.html).not.toMatch(/absolute|复制|inkchapter/)
    expect(root.querySelector('span')?.textContent).toBe('(1-1)')
  })
  it('separates captions and block math without copying Typora controls', () => {
    const { doc, range } = sample()
    const root = doc.getElementById('write')!
    root.insertAdjacentHTML('beforeend', '<div class="inkchapter-caption" data-inkchapter-caption="true">图 2-1</div><div class="inkchapter-caption" data-inkchapter-caption="true">表 2-1</div><div class="md-math-block"><div class="md-rawblock-tooltip md-rawblock-control">公式</div><mjx-container>a=b</mjx-container></div><h3>下一节</h3>')
    range.selectNodeContents(root)
    const payload = numberedFragment(range, () => 'print(42)')!
    expect(payload.text).toContain('图 2-1\n表 2-1\na=b\n下一节')
    expect(payload.html).not.toContain('公式')
    expect(root.querySelector('.md-rawblock-tooltip')?.textContent).toBe('公式')
  })
  it('includes full code from the caption host without changing the live DOM', () => {
    const { doc, range } = sample()
    const before = doc.body.innerHTML
    const payload = numberedFragment(range, () => 'a < b\nprint(2)')!
    expect(payload.text).toBe('2. 系统设计\n代码 2-1\na < b\nprint(2)\n正文')
    expect(payload.html).toContain('a &lt; b')
    expect(payload.html).not.toMatch(/inkchapter|复制|预览|cid=/)
    expect(doc.body.innerHTML).toBe(before)
  })
  it('respects inline, partial and cross-block boundaries', () => {
    const { range, text } = sample()
    range.setStart(text, 1)
    expect(selectedPrefixes(range)).toHaveLength(0)
    range.setEnd(text, 4)
    expect(numberedFragment(range, () => null)).toBeNull()
    range.setStart(text, 0)
    expect(numberedFragment(range, () => null)?.text).toBe('2. 系统设计')
    range.setEnd(text, 0)
    expect(selectedPrefixes(range)).toHaveLength(0)
  })
})
