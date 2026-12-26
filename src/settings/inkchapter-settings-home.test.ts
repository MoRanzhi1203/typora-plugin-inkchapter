// @vitest-environment jsdom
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
  expect(home.name).toBe('墨章（InkChapter）')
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
