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
