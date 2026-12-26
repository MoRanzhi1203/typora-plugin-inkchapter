// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { InkChapterSettingsHome } from './inkchapter-settings-home'

it('mounts sections on demand, preserves drafts across switches and releases once per session', () => {
  const home = new InkChapterSettingsHome()
  const page = (id: string) => {
    const containerEl = document.createElement('div')
    const view = { containerEl, onshow: vi.fn(() => { containerEl.innerHTML = '<input>' }), onhide: vi.fn() }
    const suspend = vi.fn()
    return { view, suspend, remove: home.addPage({ id, title: id, view, suspend }) }
  }
  const a = page('first'), b = page('second')
  document.body.append(home.containerEl)
  const select = (id: string) => home.containerEl.querySelector<HTMLButtonElement>('[data-section="' + id + '"]')!.click()
  home.onshow()
  expect(home.name).toBe('墨章 InkChapter')
  expect(home.containerEl.querySelector('.inkchapter-brand')?.textContent).toBe(home.name)
  expect(b.view.onshow).not.toHaveBeenCalled()
  a.view.containerEl.querySelector('input')!.value = 'draft'
  select('second')
  expect(a.view.containerEl.hidden).toBe(true)
  expect(a.suspend).toHaveBeenCalledOnce()
  expect(a.view.onhide).not.toHaveBeenCalled()
  expect(document.activeElement?.textContent).toBe('second')
  select('first')
  expect(a.view.containerEl.querySelector('input')!.value).toBe('draft')
  a.remove()
  expect(home.containerEl.querySelectorAll('.inkchapter-brand')).toHaveLength(1)
  expect(b.view.containerEl.hidden).toBe(false)
  expect(a.view.onhide).toHaveBeenCalledOnce()
  home.onhide()
  home.dispose()
  expect(b.view.onhide).toHaveBeenCalledOnce()
  expect(home.containerEl.isConnected).toBe(false)
})

it('ends and restores the active section when the framework only hides its wrapper', async () => {
  const home = new InkChapterSettingsHome(), wrapper = document.createElement('div')
  wrapper.className = 'typ-modal__wrapper'
  wrapper.append(home.containerEl)
  const view = { containerEl: document.createElement('div'), onshow: vi.fn(), onhide: vi.fn() }
  home.addPage({ id: 'navigation', title: '目录', view })
  home.onshow()
  wrapper.style.display = 'none'
  await Promise.resolve()
  expect(view.onhide).toHaveBeenCalledOnce()
  expect(home.containerEl.childElementCount).toBe(0)
  wrapper.style.display = ''
  await Promise.resolve()
  expect(view.onshow).toHaveBeenCalledTimes(2)
  home.dispose()
  wrapper.style.display = 'none'
  await Promise.resolve()
  expect(view.onhide).toHaveBeenCalledTimes(2)
})

it('uses identical self-contained vector geometry with an opaque plate in both schemes', () => {
  const logo = (name: string, plate: string, ink: string) => {
    const source = readFileSync('assets/branding/logo-' + name + '.svg', 'utf8')
    const doc = new DOMParser().parseFromString(source, 'image/svg+xml')
    expect(doc.doctype).toBeNull()
    expect(doc.documentElement.getAttribute('viewBox')).toBe('0 0 128 128')
    const elements = Array.from(doc.querySelectorAll('*'))
    expect(elements.map(el => el.tagName)).toEqual(['svg', 'rect', 'g', 'rect', 'rect', 'rect', 'path'])
    for (const el of elements) {
      for (const attr of el.getAttributeNames()) expect(attr).toMatch(/^(xmlns|viewBox|width|height|x|y|rx|fill|d)$/)
    }
    expect(elements.filter(el => el.hasAttribute('fill')).map(el => el.getAttribute('fill'))).toEqual([plate, ink])
    expect(elements[1].getAttribute('fill')).toBe(plate)
    expect(elements[2].getAttribute('fill')).toBe(ink)
    return source.replace(plate, 'plate').replace(ink, 'ink')
  }
  expect(logo('light', '#111111', '#FFFFFF')).toBe(logo('dark', '#FFFFFF', '#111111'))
})
