// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TocNumberingController } from './toc-numbering-controller'
import { startTocNavigation, type TocNavigationSettings } from './toc-numbering-lifecycle'

describe('startTocNavigation', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    document.getElementById('inkchapter-toc-visibility-style')?.remove()
  })

  it('starts and controls the native TOC when heading numbering is unavailable', () => {
    document.body.innerHTML = '<main id="write"><div class="md-toc"><a href="#chapter">Chapter</a></div></main>'
    const controller = new TocNumberingController(() => document.getElementById('write'))
    const settingsListeners: Array<(settings: TocNavigationSettings | undefined) => void> = []
    const registered: Array<() => void> = []
    const nativeLink = document.querySelector<HTMLAnchorElement>('.md-toc a')!
    const originalHtml = nativeLink.innerHTML

    startTocNavigation({
      controller,
      initialSettings: { bodyTocVisible: true, bodyTocNumberingEnabled: true },
      onSettingsChange: listener => settingsListeners.push(listener),
      // Intentionally omit the optional heading-numbering label publisher.
      register: dispose => registered.push(dispose),
    })

    expect(document.querySelector('.md-toc a')?.innerHTML).toBe(originalHtml)
    expect(document.querySelector('.md-toc')?.classList.contains('inkchapter-toc-hidden')).toBe(false)

    settingsListeners[0]({ bodyTocVisible: false, bodyTocNumberingEnabled: false })
    expect(document.querySelector('.md-toc')?.classList.contains('inkchapter-toc-hidden')).toBe(true)
    expect(document.querySelector('.md-toc a')?.getAttribute('href')).toBe('#chapter')
    expect(document.querySelector('.md-toc a')?.innerHTML).toBe(originalHtml)

    registered[0]()
    expect(document.querySelector('.md-toc')?.classList.contains('inkchapter-toc-hidden')).toBe(false)
    expect(document.querySelector('.md-toc a')?.innerHTML).toBe(originalHtml)
    settingsListeners[0]({ bodyTocVisible: false })
    expect(document.querySelector('.inkchapter-toc-hidden')).toBeNull()
  })

  it('forwards effective labels only when a numbering service provides them', () => {
    document.body.innerHTML = '<main id="write"><div class="md-toc"><a href="#chapter">Chapter</a></div><h1 id="chapter">Chapter</h1></main>'
    const controller = new TocNumberingController(() => document.getElementById('write'))
    const stops: Array<() => void> = []
    let publish: ((targets: readonly { element: Element | null; label: string }[]) => void) | undefined

    startTocNavigation({
      controller,
      onSettingsChange: () => {},
      onHeadingLabels: listener => { publish = listener },
      register: dispose => stops.push(dispose),
    })

    publish?.([{ element: document.getElementById('chapter'), label: '1' }])
    expect(document.querySelector('.md-toc a')?.textContent).toBe('1 Chapter')
    stops[0]()
    publish?.([{ element: document.getElementById('chapter'), label: '2' }])
    expect(document.querySelector('.md-toc a')?.textContent).toBe('Chapter')
  })
})

it('follows the active document override, restores inheritance and ignores late events after unload', () => {
  document.body.innerHTML = '<main id="write"><div class="md-toc">目录</div></main>'
  const controller = new TocNumberingController(() => document.getElementById('write'))
  let key: string | null = 'a/report.md'
  let switched!: () => void, dispose!: () => void, update!: (v: TocNavigationSettings) => void
  startTocNavigation({
    controller, documentKey: () => key,
    initialSettings: { bodyTocVisible: true, bodyTocOverrides: { 'a/report.md': false } },
    onSettingsChange: cb => { update = cb }, onDocumentChange: cb => { switched = cb },
    register: cb => { dispose = cb },
  })
  const hidden = () => document.querySelector('.md-toc')!.classList.contains('inkchapter-toc-hidden')
  expect(hidden()).toBe(true)
  key = 'b/report.md'; switched()
  expect(hidden()).toBe(false)
  update({ bodyTocVisible: false, bodyTocOverrides: { 'b/report.md': true } })
  expect(hidden()).toBe(false)
  key = null; switched()
  expect(hidden()).toBe(true)
  dispose(); switched()
  expect(hidden()).toBe(false)
  expect(document.querySelector('.md-toc')?.textContent).toBe('目录')
  document.body.replaceChildren()
})
