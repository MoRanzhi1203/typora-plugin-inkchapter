// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { TocNumberingController } from './toc-numbering-controller'

function heading(level: number, id: string, text: string): HTMLElement {
  const el = document.createElement(`h${level}`)
  el.id = id
  el.textContent = text
  document.body.appendChild(el)
  return el
}

function toc(entries: Array<{ href: string; text: string }>): HTMLElement {
  const root = document.createElement('div')
  root.className = 'md-toc'
  const list = document.createElement('ul')
  for (const entry of entries) {
    const li = document.createElement('li')
    li.className = 'md-toc-item'
    const link = document.createElement('a')
    link.className = 'md-toc-inner'
    link.setAttribute('href', entry.href)
    link.textContent = entry.text
    li.appendChild(link)
    list.appendChild(li)
  }
  root.appendChild(list)
  ;(document.getElementById('write') ?? document.body).appendChild(root)
  return root
}

describe('R96 — rendered TOC numbering consumer', () => {
  let controller: TocNumberingController

  beforeEach(() => {
    document.body.innerHTML = ''
    controller = new TocNumberingController(() => document.getElementById('write'))
    controller.start()
  })

  afterEach(() => {
    controller.stop()
  })

  it('prepends the effective label only for an unnumbered heading', () => {
    const write = document.createElement('div')
    write.id = 'write'
    document.body.appendChild(write)
    const unnumbered = heading(3, '3d', '3D模型分析')
    const sourced = heading(3, 'py', '4.2 Python 3.12 环境')
    write.append(unnumbered, sourced)
    toc([
      { href: '#3d', text: '3D模型分析' },
      { href: '#py', text: '4.2 Python 3.12 环境' },
    ])

    controller.sync([
      { element: unnumbered, label: '4.1' },
      { element: sourced, label: '' },
    ])

    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('.md-toc a'))
    expect(links[0].textContent).toBe('4.1 3D模型分析')
    expect(links[0].getAttribute('href')).toBe('#3d')
    expect(links[1].textContent).toBe('4.2 Python 3.12 环境')
    expect(document.querySelectorAll('.inkchapter-toc-number')).toHaveLength(1)
    controller.sync([{ element: unnumbered, label: '第一节', gap: 'none' }])
    expect(links[0].textContent).toBe('第一节3D模型分析')
  })

  it('uses native data-ref for equal titles and never reuses a retired cid', async () => {
    const root = document.createElement('div')
    root.id = 'write'
    document.body.append(root)
    const a = heading(2, '', '同名'), b = heading(2, '', '同名')
    a.setAttribute('cid', 'n3'); b.setAttribute('cid', 'n7')
    root.append(a, b)
    const list = toc([])
    list.innerHTML = ['n7', 'n3'].map(ref =>
      `<span class="md-toc-item md-toc-h2" data-ref="${ref}"><a class="md-toc-inner">同名</a></span>`).join('')
    controller.sync([{ element: a, label: '1.' }, { element: b, label: '2.' }])
    const links = Array.from(list.querySelectorAll('a'))
    expect(links.map(link => link.textContent)).toEqual(['2. 同名', '1. 同名'])
    links[0].parentElement!.dataset.ref = 'n0'
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(links[0].textContent).toBe('同名')
    expect(links[1].textContent).toBe('1. 同名')
  })

  it('routes only the focused native TOC item, even with numbering off, and releases owned tab stops', () => {
    const root = document.createElement('div')
    root.id = 'write'
    root.innerHTML = '<h2 cid="n7">同名</h2><div class="md-toc"><span class="md-toc-item" data-ref="n7">'
      + '<a class="md-toc-inner">同名</a><a class="md-toc-inner" tabindex="-1">宿主项</a></span></div>'
    document.body.append(root)
    const [link, ownedByHost] = root.querySelectorAll('a')
    const target = root.querySelector('h2')!
    let jumps = 0
    target.scrollIntoView = () => { jumps++ }
    controller.sync([{ element: target, label: '2.' }])
    controller.setNumberingEnabled(false)
    const key = (value: string) => link.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }))
    expect(key('Enter')).toBe(true)
    link.focus()
    expect(key('Tab')).toBe(true)
    expect(key('Enter')).toBe(false)
    expect(key(' ')).toBe(false)
    target.setAttribute('cid', 'new')
    key('Enter')
    expect(jumps).toBe(2)
    controller.stop()
    expect(link.hasAttribute('tabindex')).toBe(false)
    expect(ownedByHost.tabIndex).toBe(-1)
    expect(key(' ')).toBe(true)
  })

  it('never creates a TOC when the host has rendered none', () => {
    const target = heading(2, 'chapter', '第一章')
    controller.sync([{ element: target, label: '1' }])
    expect(document.querySelector('.md-toc')).toBeNull()
    expect(document.querySelector('.inkchapter-toc-number')).toBeNull()
  })

  it('is idempotent and removes the span when the source number takes ownership', () => {
    const write = document.createElement('div')
    write.id = 'write'
    document.body.appendChild(write)
    const target = heading(3, '3d', '3D模型分析')
    write.appendChild(target)
    toc([{ href: '#3d', text: '3D模型分析' }])

    controller.sync([{ element: target, label: '4.1' }])
    controller.sync([{ element: target, label: '4.1' }])
    expect(document.querySelectorAll('.inkchapter-toc-number')).toHaveLength(1)

    controller.sync([{ element: target, label: '' }])
    expect(document.querySelectorAll('.inkchapter-toc-number')).toHaveLength(0)
    expect(document.querySelector('.md-toc a')?.textContent).toBe('3D模型分析')
  })

  it('applies to a TOC rendered AFTER sync (late render)', async () => {
    const write = document.createElement('div')
    write.id = 'write'
    document.body.appendChild(write)
    const target = heading(3, '3d', '3D模型分析')
    write.appendChild(target)

    controller.sync([{ element: target, label: '4.1' }])
    toc([{ href: '#3d', text: '3D模型分析' }])
    await new Promise(resolve => setTimeout(resolve, 250))

    expect(document.querySelector('.md-toc a')?.textContent).toBe('4.1 3D模型分析')
  })

  it('hides and restores rendered native TOCs without touching their source or fold state', async () => {
    const write = document.createElement('div')
    write.id = 'write'
    document.body.appendChild(write)
    const target = heading(2, 'chapter', '第一章')
    write.appendChild(target)
    const first = toc([{ href: '#chapter', text: '第一章' }])
    const second = toc([{ href: '#chapter', text: '第一章' }])
    const firstItem = first.querySelector('.md-toc-item')!
    firstItem.setAttribute('aria-expanded', 'false')
    firstItem.classList.add('collapsed')
    const source = '[TOC]'

    controller.setDisplayEnabled(false)
    expect(first.classList.contains('inkchapter-toc-hidden')).toBe(true)
    expect(second.classList.contains('inkchapter-toc-hidden')).toBe(true)
    expect(document.getElementById('inkchapter-toc-visibility-style')?.textContent)
      .toContain('visibility:hidden')
    expect(firstItem.getAttribute('aria-expanded')).toBe('false')
    expect(firstItem.classList.contains('collapsed')).toBe(true)
    expect(source).toBe('[TOC]')

    controller.setDisplayEnabled(true)
    expect(first.classList.contains('inkchapter-toc-hidden')).toBe(false)
    expect(second.classList.contains('inkchapter-toc-hidden')).toBe(false)
    expect(document.getElementById('inkchapter-toc-visibility-style')).toBeNull()

    controller.setDisplayEnabled(false)
    const late = toc([{ href: '#chapter', text: '第一章' }])
    await new Promise(resolve => setTimeout(resolve, 250))
    expect(late.classList.contains('inkchapter-toc-hidden')).toBe(true)
  })

  it('does not change native fold attributes when numbering is refreshed', () => {
    const write = document.createElement('div')
    write.id = 'write'
    document.body.appendChild(write)
    const target = heading(2, 'chapter', '第一章')
    write.appendChild(target)
    const root = toc([{ href: '#chapter', text: '第一章' }])
    const item = root.querySelector('.md-toc-item')!
    item.setAttribute('aria-expanded', 'false')
    item.classList.add('collapsed')

    controller.sync([{ element: target, label: '1' }])

    expect(item.getAttribute('aria-expanded')).toBe('false')
    expect(item.classList.contains('collapsed')).toBe(true)
    expect(root.querySelector('a')?.textContent).toBe('1 第一章')
  })

  it('turns off only InkChapter TOC numbering while preserving native links and fold state', () => {
    const write = document.createElement('div')
    write.id = 'write'
    document.body.appendChild(write)
    const target = heading(2, 'chapter', '第一章')
    write.appendChild(target)
    const root = toc([{ href: '#chapter', text: '第一章' }])
    const item = root.querySelector('.md-toc-item')!
    item.setAttribute('aria-expanded', 'false')
    item.classList.add('collapsed')

    controller.sync([{ element: target, label: '1' }])
    expect(root.querySelector('a')?.textContent).toBe('1 第一章')
    controller.setNumberingEnabled(false)

    expect(root.querySelector('a')?.textContent).toBe('第一章')
    expect(root.querySelector('a')?.getAttribute('href')).toBe('#chapter')
    expect(item.getAttribute('aria-expanded')).toBe('false')
    expect(item.classList.contains('collapsed')).toBe(true)
    expect(document.querySelectorAll('.inkchapter-toc-number')).toHaveLength(0)
  })

  it('stop() releases every decorated span', () => {
    const write = document.createElement('div')
    write.id = 'write'
    document.body.appendChild(write)
    const target = heading(3, '3d', '3D模型分析')
    write.appendChild(target)
    toc([{ href: '#3d', text: '3D模型分析' }])
    controller.sync([{ element: target, label: '4.1' }])
    expect(document.querySelectorAll('.inkchapter-toc-number')).toHaveLength(1)

    controller.stop()
    expect(document.querySelectorAll('.inkchapter-toc-number')).toHaveLength(0)
  })
})

it('updates reused anchors, releases a detached write root and never hides an unrelated TOC', async () => {
  document.body.innerHTML = '<aside><div class="md-toc">Outside</div></aside><main id="write"><h2 id="a">Same</h2><h2 id="b">Same</h2></main>'
  const root = document.getElementById('write')!
  const link = toc([{href:'#a',text:'Same'}]).querySelector('a')!
  const controller = new TocNumberingController(() => document.getElementById('write'))
  try {
    controller.start()
    controller.sync(Array.from(root.querySelectorAll('h2'), (element, index) => ({element, label:String(index+1)})))
    expect(link.textContent).toBe('1 Same')
    await new Promise(resolve => setTimeout(resolve, 180))
    link.setAttribute('href', '#b')
    await new Promise(resolve => setTimeout(resolve, 180))
    expect(link.textContent).toBe('2 Same')
    controller.setDisplayEnabled(false)
    root.remove()
    controller.setDisplayEnabled(false)
    expect(link.textContent).toBe('Same')
    expect(controller.getProbe().targetCount).toBe(0)
    expect(root.querySelector('.inkchapter-toc-hidden')).toBeNull()
    expect(document.querySelector('aside .inkchapter-toc-hidden')).toBeNull()
    expect(document.getElementById('inkchapter-toc-visibility-style')).toBeNull()
  } finally { controller.stop() }
})
