// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { bindTableCaptionGap, CaptionDomAdapter } from './caption-dom-adapter'

function makeRoot(): HTMLElement {
  const root = document.createElement('div')
  root.id = 'write'
  document.body.appendChild(root)
  return root
}

function img(src: string, parent?: HTMLElement): HTMLElement {
  const p = document.createElement('p')
  const im = document.createElement('img')
  im.setAttribute('src', src)
  p.appendChild(im)
  ;(parent ?? document.body).appendChild(p)
  return im
}

function table(parent?: HTMLElement): HTMLElement {
  const t = document.createElement('table')
  const tr = document.createElement('tr')
  const td = document.createElement('td')
  td.textContent = 'cell'
  tr.appendChild(td)
  t.appendChild(tr)
  ;(parent ?? document.body).appendChild(t)
  return t
}

function code(text: string, parent?: HTMLElement): HTMLElement {
  const pre = document.createElement('pre')
  pre.classList.add('md-fences')
  const c = document.createElement('code')
  c.textContent = text
  pre.appendChild(c)
  ;(parent ?? document.body).appendChild(pre)
  return pre
}

describe('CaptionDomAdapter', () => {
  let root: HTMLElement
  let adapter: CaptionDomAdapter

  beforeEach(() => {
    document.body.innerHTML = ''
    root = makeRoot()
    adapter = new CaptionDomAdapter(() => root)
  })

  it('switches name-only rendering without losing the canonical label or changing the native block', () => {
    table(root)
    const fence = code('x = 1', root)
    const sync = (showNumbering: boolean, title = '甲') => adapter.reconcileCaptions(adapter.collectTargets().map(target => ({
      target, title, label: (target.type === 'code' ? '代码' : '表') + ' 1 ' + title, showNumbering,
      captionId: target.type, position:'above',
    })))
    sync(false)
    const cap = root.querySelector<HTMLElement>('.inkchapter-caption')!
    expect(cap.dataset.inkchapterNameOnly).toBe('甲')
    expect(cap.textContent).toBe('表 1 甲')
    expect(fence.dataset.inkchapterNameOnly).toBe('甲')
    expect(fence.textContent).toBe('x = 1')
    sync(false, '乙')
    expect(cap.firstElementChild?.textContent).toBe('表 1 乙')
    sync(true)
    expect(cap.dataset.inkchapterNameOnly).toBeUndefined()
    expect(cap.childElementCount).toBe(0)
    expect(fence.dataset.inkchapterNameOnly).toBeUndefined()
    sync(false, '')
    expect(root.querySelector('[data-inkchapter-caption]')).toBeNull()
    expect(root.contains(fence)).toBe(true)
  })

  it('keeps source labels editable and never masks rich or stale source text', () => {
    root.innerHTML = '<p><a class="md-inner-link" title="ic:table"><span md-inline="plain">表 17 甲</span></a></p>'
    table(root)
    const target = adapter.collectTargets()[0], link = root.querySelector('a')!
    const sync = (title: string) => adapter.decorateSourceCaptions([{ target, title, position:'above', explicit:true, showNumbering:false }])
    sync('甲')
    expect(link.getAttribute('data-inkchapter-name-only')).toBe('甲')
    expect(link.textContent).toBe('表 17 甲')
    sync('乙')
    expect(link.hasAttribute('data-inkchapter-name-only')).toBe(false)
    link.firstElementChild!.innerHTML = '表 17 <b>甲</b>'
    sync('甲')
    expect(link.hasAttribute('data-inkchapter-name-only')).toBe(false)
    expect(link.querySelector('b')?.textContent).toBe('甲')
  })

  it('keeps the correct label on each native fence when inserting or reordering blocks', () => {
    const a = code('alpha', root), b = code('beta', root)
    const sync = () => adapter.reconcileCaptions(adapter.collectTargets().map(target => ({ target,
      label: '代码 ' + (target.ordinal + 1), title: '', captionId: 'auto-code-' + target.ordinal, position: 'above',
    })))
    sync()
    root.insertBefore(b, a)
    sync()
    expect([b, a].map(el => el.dataset.inkchapterCaptionLabel)).toEqual(['代码 1', '代码 2'])
    const c = code('gamma', root); root.prepend(c); sync()
    expect([c, b, a].map(el => el.dataset.inkchapterCaptionLabel)).toEqual(['代码 1', '代码 2', '代码 3'])
    expect(sync().stats.noOpCount).toBe(3)
    adapter.reconcileCaptions([])
    expect(root.querySelector('[data-inkchapter-caption-owner-key]')).toBeNull()
    expect(Array.from(root.children).map(el => el.textContent)).toEqual(['gamma', 'beta', 'alpha'])
  })

  it('releases the former owner on rebind without stripping an unowned matching marker on unload', () => {
    const first = table(root), second = table(root)
    const [a, b] = adapter.collectTargets()
    const bind = (target: typeof a) => adapter.reconcileCaptions([{ target, label: '表 1', title: '', captionId: 'one', position: 'above' }])
    bind(a)
    const marker = 'data-inkchapter-caption-owner-key'
    const firstKey = first.getAttribute(marker)!
    expect(firstKey).toBeTruthy()
    bind(b)
    expect(first.hasAttribute(marker)).toBe(false)
    first.setAttribute(marker, firstKey)
    adapter.releaseOwnedCaptions()
    expect(first.getAttribute(marker)).toBe(firstKey)
    expect(second.hasAttribute(marker)).toBe(false)
  })

  it('leaves lookalike authored HTML alone during reconcile, targeted removal and clearing', () => {
    root.innerHTML = '<details data-inkchapter-caption-id="c1"><summary>原稿</summary>说明</details><p data-inkchapter-caption-id="other">正文</p>'
    const original = root.innerHTML
    table(root)
    const [target] = adapter.collectTargets()
    adapter.reconcileCaptions([{ target, label: '表 1', title: '', captionId: 'c1', position: 'above' }])
    expect(root.querySelector('details')?.textContent).toBe('原稿说明')
    adapter.removeCaption('c1')
    adapter.clearAllCaptions()
    expect(root.innerHTML.startsWith(original)).toBe(true)
  })

  it('collects table/figure/code targets in document order with per-type ordinals', () => {
    const imA = img('a.png', root)
    const tb = table(root)
    const cd = code('console.log(1)', root)
    const imB = img('b.png', root)

    const targets = adapter.collectTargets()
    expect(targets.map(t => t.type)).toEqual(['figure', 'table', 'code', 'figure'])
    expect(targets[0].ordinal).toBe(0)
    expect(targets[3].ordinal).toBe(1)
    // Figure roots are the wrapping <p>.
    expect(targets[0].root.tagName).toBe('P')
    void imA; void imB
    expect(targets[1].root).toBe(tb)
    expect(targets[2].root).toBe(cd)
  })

  it('gives duplicate images the same contentSignature but distinct ordinals', () => {
    img('same.png', root)
    img('same.png', root)

    const targets = adapter.collectTargets().filter(t => t.type === 'figure')
    expect(targets).toHaveLength(2)
    expect(targets[0].contentSignature).toBeDefined()
    expect(targets[0].contentSignature).toBe(targets[1].contentSignature)
    expect(targets[0].ordinal).toBe(0)
    expect(targets[1].ordinal).toBe(1)
  })

  // V2 §10 — an unfinished `![]()` placeholder is a resource error, not a figure.
  // It must never take a number (otherwise every following figure shifts by one).
  it('excludes the unfinished Typora image-path placeholder from figure targets', () => {
    const p = document.createElement('p')
    p.innerHTML = [
      '<span class="md-image">',
      '<span class="md-image-src-span">',
      '<span class="md-image-btn md-image-input-src-btn"></span>',
      '</span>',
      '<img src="" data-src="">',
      '</span>',
    ].join('')
    root.appendChild(p)
    img('after.png', root)

    const figures = adapter.collectTargets().filter(t => t.type === 'figure')
    expect(figures).toHaveLength(1)
    expect(figures[0].src).toBe('after.png')
    expect(figures[0].ordinal).toBe(0)
  })

  it('admits the same wrapper once the user fills the image path', () => {
    const p = document.createElement('p')
    p.innerHTML = [
      '<span class="md-image">',
      '<span class="md-image-src-span">assets/a.png</span>',
      '<img src="assets/a.png" data-src="assets/a.png">',
      '</span>',
    ].join('')
    root.appendChild(p)

    const figures = adapter.collectTargets().filter(t => t.type === 'figure')
    expect(figures).toHaveLength(1)
    expect(figures[0].src).toBe('assets/a.png')
    expect(figures[0].ordinal).toBe(0)
  })

  // V7 §9 — duplicate-destination figures must never share a caption owner.
  it('gives duplicate-destination figures distinct owner keys (no collision)', () => {
    const imA = img('same.png', root)
    const imB = img('same.png', root)

    const targets = adapter.collectTargets().filter(t => t.type === 'figure')
    expect(targets).toHaveLength(2)
    const capA = adapter.renderCaption(targets[0], '图 1', '', 'c1', 'below')
    const capB = adapter.renderCaption(targets[1], '图 2', '', 'c2', 'below')
    const keyA = capA.getAttribute('data-inkchapter-caption-target-key')
    const keyB = capB.getAttribute('data-inkchapter-caption-target-key')
    expect(keyA).not.toBe('')
    expect(keyB).not.toBe('')
    expect(keyA).not.toBe(keyB)
    // The stamped owner-root marker agrees with each caption's key.
    expect(imA.closest('p')!.getAttribute('data-inkchapter-caption-owner-key')).toBe(keyA)
    expect(imB.closest('p')!.getAttribute('data-inkchapter-caption-owner-key')).toBe(keyB)
  })

  // V7 §9 — an ANONYMOUS figure (no src/alt ⇒ no content signature) must still get
  // a unique key; a constant `1` fallback collided two figures onto `figure:anon:1`.
  it('gives anonymous figures distinct target keys (no figure:anon collision)', () => {
    const imA = img('', root)
    const imB = img('', root)

    const targets = adapter.collectTargets().filter(t => t.type === 'figure')
    expect(targets).toHaveLength(2)
    expect(targets[0].contentSignature).toBeUndefined()
    expect(targets[1].contentSignature).toBeUndefined()
    const keyA = adapter.renderCaption(targets[0], '图 1', '', 'c1', 'below').getAttribute('data-inkchapter-caption-target-key')
    const keyB = adapter.renderCaption(targets[1], '图 2', '', 'c2', 'below').getAttribute('data-inkchapter-caption-target-key')
    expect(keyA).toBe('figure:anon:1')
    expect(keyB).toBe('figure:anon:2')
    void imA; void imB
  })

  it('resolves an internal table cell to the table target root', () => {
    const tb = table(root)
    const td = tb.querySelector('td')!

    const target = adapter.resolveTargetForElement(td)
    expect(target).not.toBeNull()
    expect(target!.type).toBe('table')
    expect(target!.root).toBe(tb)
  })

  it('resolves an image to the figure target root', () => {
    const im = img('x.png', root)
    const target = adapter.resolveTargetForElement(im)
    expect(target!.type).toBe('figure')
  })

  it('resolves a code token to the code target root', () => {
    const pre = code('console.log(1)', root)
    const codeEl = pre.querySelector('code')!
    const target = adapter.resolveTargetForElement(codeEl)
    expect(target!.type).toBe('code')
    expect(target!.root).toBe(pre)
  })

  it('renders table caption above and figure caption below', () => {
    const tb = table(root)
    const targets = adapter.collectTargets()
    const tableTarget = targets.find(t => t.type === 'table')!

    const el = adapter.renderCaption(tableTarget, '表 1  结果', '结果', 'c1', 'above')
    expect(el.className).toContain('inkchapter-caption-table')
    expect(el.getAttribute('data-inkchapter-caption-id')).toBe('c1')
    expect(el.textContent).toBe('表 1  结果')
    // Above → inserted before the table.
    expect(root.childNodes[0]).toBe(el)
    expect(el.nextElementSibling).toBe(tb)
  })

  it('renders figure caption below the image paragraph', () => {
    const im = img('x.png', root)
    const p = im.closest('p')!
    const target = adapter.collectTargets().find(t => t.type === 'figure')!

    const el = adapter.renderCaption(target, '图 1  架构', '架构', 'c2', 'below')
    expect(el.previousElementSibling).toBe(p)
  })

  it('clears all captions and removes a single caption by id', () => {
    const tb = table(root)
    const target = adapter.collectTargets().find(t => t.type === 'table')!
    adapter.renderCaption(target, '表 1  x', 'x', 'c1', 'above')
    adapter.renderCaption(target, '表 2  y', 'y', 'c2', 'above')

    adapter.removeCaption('c1')
    expect(root.querySelectorAll('.inkchapter-caption')).toHaveLength(1)

    adapter.clearAllCaptions()
    expect(root.querySelectorAll('.inkchapter-caption')).toHaveLength(0)
  })

  it('one md-fences containing CodeMirror PRE yields exactly one code target', () => {
    const fence = document.createElement('pre')
    fence.className = 'md-fences'
    const cm = document.createElement('div')
    cm.className = 'CodeMirror'
    const line = document.createElement('pre')
    line.className = 'CodeMirror-line'
    line.textContent = 'console.log(1)'
    cm.appendChild(line)
    fence.appendChild(cm)
    root.appendChild(fence)

    const codeTargets = adapter.collectTargets().filter(t => t.type === 'code')
    expect(codeTargets).toHaveLength(1)
    expect(codeTargets[0].root).toBe(fence)

    const d = adapter.getCodeDiagnostics()
    expect(d.rawPreCount).toBe(2)
    expect(d.rawMdFencesCount).toBe(1)
    expect(d.rawCodeMirrorLineCount).toBe(1)
    expect(d.canonicalFenceCount).toBe(1)
    expect(d.rejectedCodeMirrorInternalCount).toBe(1)
    expect(d.finalCodeTargetCount).toBe(1)
  })

  it('rejects PRE nested inside a canonical fence (nested PRE exclusion)', () => {
    const fence = document.createElement('pre')
    fence.className = 'md-fences'
    const inner = document.createElement('pre')
    inner.textContent = 'nested'
    fence.appendChild(inner)
    root.appendChild(fence)

    const codeTargets = adapter.collectTargets().filter(t => t.type === 'code')
    expect(codeTargets).toHaveLength(1)
    expect(codeTargets[0].root).toBe(fence)

    const d = adapter.getCodeDiagnostics()
    expect(d.rejectedNestedPreCount).toBe(1)
    expect(d.finalCodeTargetCount).toBe(1)
  })

  it('excludes PRE/CodeMirror inside a math block from code targets', () => {
    const math = document.createElement('div')
    math.className = 'md-math-block'
    const pre = document.createElement('pre')
    pre.className = 'CodeMirror-line'
    pre.textContent = 'a+b'
    math.appendChild(pre)
    root.appendChild(math)

    const codeTargets = adapter.collectTargets().filter(t => t.type === 'code')
    expect(codeTargets).toHaveLength(0)

    const d = adapter.getCodeDiagnostics()
    expect(d.rawMathHostCount).toBe(1)
    expect(d.rejectedMathInternalCount).toBe(1)
    expect(d.finalCodeTargetCount).toBe(0)
  })

  it('one code fence + one math block yields one code target', () => {
    const fence = document.createElement('pre')
    fence.className = 'md-fences'
    fence.textContent = 'code'
    root.appendChild(fence)

    const math = document.createElement('div')
    math.className = 'MathJax'
    const pre = document.createElement('pre')
    pre.className = 'CodeMirror-line'
    math.appendChild(pre)
    root.appendChild(math)

    const codeTargets = adapter.collectTargets().filter(t => t.type === 'code')
    expect(codeTargets).toHaveLength(1)

    const d = adapter.getCodeDiagnostics()
    expect(d.finalCodeTargetCount).toBe(1)
    expect(d.rejectedMathInternalCount).toBe(1)
  })

  it('code A + math + code B yields two code targets', () => {
    const fenceA = document.createElement('pre')
    fenceA.className = 'md-fences'
    fenceA.textContent = 'A'
    root.appendChild(fenceA)

    const math = document.createElement('div')
    math.className = 'md-math-block'
    const pre = document.createElement('pre')
    pre.className = 'CodeMirror-line'
    math.appendChild(pre)
    root.appendChild(math)

    const fenceB = document.createElement('pre')
    fenceB.className = 'md-fences'
    fenceB.textContent = 'B'
    root.appendChild(fenceB)

    const codeTargets = adapter.collectTargets().filter(t => t.type === 'code')
    expect(codeTargets).toHaveLength(2)
    expect(codeTargets.map(t => t.ordinal)).toEqual([0, 1])

    const d = adapter.getCodeDiagnostics()
    expect(d.finalCodeTargetCount).toBe(2)
  })

  it('reconcileCaptions is idempotent (CREATE then NO_OP, DOM identity preserved)', () => {
    const tb = table(root)
    const target = adapter.collectTargets().find(t => t.type === 'table')!
    const item = { target, label: '表 1', title: '', captionId: 'c1', position: 'above' as const }

    const r1 = adapter.reconcileCaptions([item])
    expect(r1.stats.createCount).toBe(1)
    const el1 = root.querySelector('[data-inkchapter-caption-id="c1"]')!

    const r2 = adapter.reconcileCaptions([item])
    expect(r2.stats.noOpCount).toBe(1)
    expect(r2.stats.createCount).toBe(0)
    const el2 = root.querySelector('[data-inkchapter-caption-id="c1"]')!
    expect(el2).toBe(el1)
  })

  it('reconcileCaptions updates text in place and removes stale captions', () => {
    const tb = table(root)
    const target = adapter.collectTargets().find(t => t.type === 'table')!
    const item1 = { target, label: '表 1', title: '', captionId: 'c1', position: 'above' as const }
    adapter.reconcileCaptions([item1])
    const el1 = root.querySelector('[data-inkchapter-caption-id="c1"]')!

    const item2 = { target, label: '表 1  结果', title: '结果', captionId: 'c1', position: 'above' as const }
    const r2 = adapter.reconcileCaptions([item2])
    expect(r2.stats.updateCount).toBe(1)
    expect(el1.textContent).toBe('表 1  结果')
    expect(el1).toBe(root.querySelector('[data-inkchapter-caption-id="c1"]')!)

    // A new id means the old one is stale.
    const r3 = adapter.reconcileCaptions([{ target, label: '表 1  结果', title: '结果', captionId: 'c2', position: 'above' as const }])
    expect(r3.stats.removeStaleCount).toBe(1)
    expect(root.querySelector('[data-inkchapter-caption-id="c1"]')).toBeNull()
    expect(root.querySelector('[data-inkchapter-caption-id="c2"]')).not.toBeNull()
  })

  it('resolves a caption decoration back to its owner target', () => {
    const tb = table(root)
    const target = adapter.collectTargets().find(t => t.type === 'table')!
    const el = adapter.renderCaption(target, '表 1  结果', '结果', 'c1', 'above')

    const resolved = adapter.resolveTargetForElement(el)
    expect(resolved).not.toBeNull()
    expect(resolved!.type).toBe('table')
    expect(resolved!.root).toBe(tb)
  })

  it('resolves a CodeMirror-line to the canonical fence', () => {
    const fence = document.createElement('pre')
    fence.className = 'md-fences'
    const cm = document.createElement('div')
    cm.className = 'CodeMirror'
    const line = document.createElement('pre')
    line.className = 'CodeMirror-line'
    line.textContent = 'code'
    cm.appendChild(line)
    fence.appendChild(cm)
    root.appendChild(fence)

    const resolved = adapter.resolveTargetForElement(line)
    expect(resolved).not.toBeNull()
    expect(resolved!.type).toBe('code')
    expect(resolved!.root).toBe(fence)
  })

  it('does not resolve a math internal PRE to a code target', () => {
    const math = document.createElement('div')
    math.className = 'md-math-block'
    const pre = document.createElement('pre')
    pre.className = 'CodeMirror-line'
    math.appendChild(pre)
    root.appendChild(math)

    expect(adapter.resolveTargetForElement(pre)).toBeNull()
  })

  it('table caption above inside a FIGURE wrapper is NO_OP on second reconcile', () => {
    const figure = document.createElement('figure')
    const tb = document.createElement('table')
    const tr = document.createElement('tr')
    const td = document.createElement('td')
    td.textContent = 'cell'
    tr.appendChild(td)
    tb.appendChild(tr)
    figure.appendChild(tb)
    root.appendChild(figure)

    const target = adapter.collectTargets().find(t => t.type === 'table')!
    const item = { target, label: '表 1', title: '', captionId: 'c1', position: 'above' as const }

    adapter.reconcileCaptions([item])
    const r2 = adapter.reconcileCaptions([item])
    expect(r2.stats.noOpCount).toBe(1)
    expect(r2.stats.moveCount).toBe(0)
  })

  it('position change above→below is MOVE once then NO_OP', () => {
    const tb = table(root)
    const target = adapter.collectTargets().find(t => t.type === 'table')!

    const above = { target, label: '表 1', title: '', captionId: 'c1', position: 'above' as const }
    adapter.reconcileCaptions([above])
    const el1 = root.querySelector('[data-inkchapter-caption-id="c1"]')!

    const below = { target, label: '表 1', title: '', captionId: 'c1', position: 'below' as const }
    const r1 = adapter.reconcileCaptions([below])
    expect(r1.stats.moveCount).toBe(1)
    expect(el1.previousElementSibling).toBe(tb)

    const r2 = adapter.reconcileCaptions([below])
    expect(r2.stats.noOpCount).toBe(1)
    expect(r2.stats.moveCount).toBe(0)
  })

  it('name change reuses the same caption node (UPDATE_TEXT, not MOVE/CREATE)', () => {
    const tb = table(root)
    const target = adapter.collectTargets().find(t => t.type === 'table')!
    const item1 = { target, label: '表 1', title: '', captionId: 'c1', position: 'above' as const }
    adapter.reconcileCaptions([item1])
    const el1 = root.querySelector('[data-inkchapter-caption-id="c1"]')!

    const item2 = { target, label: '表 1  实验数据', title: '实验数据', captionId: 'c1', position: 'above' as const }
    const r = adapter.reconcileCaptions([item2])
    expect(r.stats.updateCount).toBe(1)
    expect(r.stats.moveCount).toBe(0)
    expect(r.stats.createCount).toBe(0)
    expect(root.querySelector('[data-inkchapter-caption-id="c1"]')).toBe(el1)
    expect(el1.textContent).toBe('表 1  实验数据')
  })

  it('resolveCaptionOwnerRoot resolves a caption to its figure owner', () => {
    const im = img('x.png', root)
    const target = adapter.collectTargets().find(t => t.type === 'figure')!
    const caption = adapter.renderCaption(target, '图 1  okok', 'okok', 'c1', 'below')

    const owner = adapter.resolveCaptionOwnerRoot(caption)
    expect(owner).not.toBeNull()
    expect(owner!.type).toBe('figure')
    expect(owner!.root).toBe(im.closest('p'))
    expect(owner!.targetKey).not.toBe('')
  })

  it('resolveCaptionOwnerRoot resolves a caption to its table owner', () => {
    const tb = table(root)
    const target = adapter.collectTargets().find(t => t.type === 'table')!
    const caption = adapter.renderCaption(target, '表 1  实验数据', '实验数据', 'c1', 'above')

    const owner = adapter.resolveCaptionOwnerRoot(caption)
    expect(owner).not.toBeNull()
    expect(owner!.type).toBe('table')
    expect(owner!.root).toBe(tb)
  })

  it('resolveCaptionOwnerRoot resolves a caption to its canonical code owner', () => {
    const pre = code('console.log(1)', root)
    const target = adapter.collectTargets().find(t => t.type === 'code')!
    const caption = adapter.renderCaption(target, '代码 1  初始化', '初始化', 'c1', 'above')

    const owner = adapter.resolveCaptionOwnerRoot(caption)
    expect(owner).not.toBeNull()
    expect(owner!.type).toBe('code')
    expect(owner!.root).toBe(pre)
  })

  it('resolveCaptionOwnerRoot blocks when the owner map has no entry', () => {
    const caption = document.createElement('div')
    caption.setAttribute('data-inkchapter-caption', 'true')
    caption.setAttribute('data-inkchapter-caption-type', 'figure')
    caption.setAttribute('data-inkchapter-caption-target-key', 'figure:anon:1')
    root.appendChild(caption)

    expect(adapter.resolveCaptionOwnerRoot(caption)).toBeNull()
  })

  it('targetKey is preserved across UPDATE_TEXT and MOVE', () => {
    const tb = table(root)
    const target = adapter.collectTargets().find(t => t.type === 'table')!
    const above = { target, label: '表 1', title: '', captionId: 'c1', position: 'above' as const }
    adapter.reconcileCaptions([above])
    const el = root.querySelector('[data-inkchapter-caption-id="c1"]')!
    const key1 = el.getAttribute('data-inkchapter-caption-target-key')
    expect(key1).not.toBe('')

    adapter.reconcileCaptions([{ target, label: '表 1  实验数据', title: '实验数据', captionId: 'c1', position: 'above' as const }])
    expect(el.getAttribute('data-inkchapter-caption-target-key')).toBe(key1)

    adapter.reconcileCaptions([{ target, label: '表 1  实验数据', title: '实验数据', captionId: 'c1', position: 'below' as const }])
    expect(el.getAttribute('data-inkchapter-caption-target-key')).toBe(key1)
  })
})

it('keeps the native table toolbar clear of an auto caption inside the figure only during editing', () => {
  const root = makeRoot()
  root.innerHTML = '<figure class="table-figure"><div class="inkchapter-caption-table" data-inkchapter-caption="true">表 1</div>' +
    '<div class="md-table-edit"></div><table><tr><td>cell</td></tr></table></figure>'
  const figure = root.querySelector('figure')!
  const bar = root.querySelector<HTMLElement>('.md-table-edit')!
  const caption = root.querySelector<HTMLElement>('.inkchapter-caption-table')!
  const gap = () => parseFloat(figure.style.getPropertyValue('--ic-table-gap')) || 0
  Object.defineProperty(bar, 'offsetHeight', { value: 25 })
  bar.getBoundingClientRect = () => new DOMRect(0, 214 + gap(), 400, 25)
  caption.getBoundingClientRect = () => new DOMRect(0, 209, 400, 24)
  vi.useFakeTimers()
  const dispose = bindTableCaptionGap()
  const refresh = () => { document.dispatchEvent(new Event('selectionchange')); vi.advanceTimersByTime(200) }
  try {
    window.getSelection()!.collapse(root.querySelector('td')!, 0)
    refresh()
    expect(bar.getBoundingClientRect().top).toBeGreaterThan(caption.getBoundingClientRect().bottom)
    const settled = gap()
    refresh()
    expect(gap()).toBe(settled)
    window.getSelection()!.removeAllRanges()
    refresh()
    expect(gap()).toBe(0)
  } finally { dispose(); vi.useRealTimers(); root.remove() }
})

it('keeps the table still when the caption fits between toolbar buttons, including after a resize', () => {
  const root = makeRoot()
  root.innerHTML = '<figure class="table-figure"><div class="inkchapter-caption-table" data-inkchapter-caption="true">表 1</div>' +
    '<div class="md-table-edit"><button>对齐</button><button>删除</button></div><table><tr><td>cell</td></tr></table></figure>'
  const figure = root.querySelector('figure')!
  const bar = root.querySelector<HTMLElement>('.md-table-edit')!
  const caption = root.querySelector<HTMLElement>('.inkchapter-caption-table')!
  const gap = () => parseFloat(figure.style.getPropertyValue('--ic-table-gap')) || 0
  Object.defineProperty(bar, 'offsetHeight', { value: 25 })
  bar.getBoundingClientRect = () => new DOMRect(0, 214 + gap(), 400, 25)
  caption.getBoundingClientRect = () => new DOMRect(0, 209, 400, 24)
  const [left, right] = bar.querySelectorAll('button')
  left.getBoundingClientRect = () => new DOMRect(0, 215 + gap(), 92, 22)
  right.getBoundingClientRect = () => new DOMRect(360, 215 + gap(), 40, 22)
  let lines = [new DOMRect(180, 211, 40, 20)]
  const range = document.createRange()
  range.getClientRects = () => lines as unknown as DOMRectList
  vi.useFakeTimers()
  const dispose = bindTableCaptionGap()
  const refresh = () => { window.dispatchEvent(new Event('resize')); vi.advanceTimersByTime(400) }
  try {
    window.getSelection()!.collapse(root.querySelector('td')!, 0)
    const spy = vi.spyOn(document, 'createRange').mockReturnValue(range)
    try {
      refresh(); refresh()
      expect(gap()).toBe(0)
      lines = [new DOMRect(0, 188, 400, 20), new DOMRect(180, 211, 40, 20)]
      refresh()
      expect(gap()).toBe(0)
      lines = [new DOMRect(60, 211, 280, 20)]
      refresh()
      expect(left.getBoundingClientRect().top).toBeGreaterThan(lines[0].bottom)
      lines = [new DOMRect(180, 211, 40, 20)]
      refresh()
      expect(gap()).toBe(0)
    } finally { spy.mockRestore() }
  } finally { dispose(); vi.useRealTimers(); root.remove() }
})
