// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { bindHostGuides } from './host-guides'

const hint = '<p class="ty-enter-mode-warning-header">Use <strong>Cmd</strong> + <a href="#">a link</a></p>' +
  '<div><div class="ty-enter-mode-warning-body">&nbsp;</div><div><label>' +
  '<input type="checkbox" id="ty-suppress-mode-warning-input">Again</label>' +
  '<button id="ty-suppress-mode-warning-close-btn">Dismiss</button></div></div>'
function fixture() {
  document.body.innerHTML = '<content><div class="md-notification-container"><div id="md-notification"></div></div>' +
    '<div id="write" contenteditable="true"><details>Mine</details></div></content>'
  const root = document.getElementById('md-notification')!
  return { root, box: root.parentElement! }
}
afterEach(() => document.body.replaceChildren())

it('styles the original guide once, preserving focus, checkbox and delegated actions', async () => {
  const { root, box } = fixture()
  const first = bindHostGuides('1.6.7'), last = bindHostGuides('1.6.7')
  const change = vi.fn(), click = vi.fn()
  root.addEventListener('change', change); root.addEventListener('click', click)
  root.innerHTML = hint
  const input = root.querySelector('input')!
  input.focus()
  await Promise.resolve()
  expect(box.dataset.inkchapterGuide).toBe('link')
  expect(document.activeElement).toBe(input)
  expect(input.checked).toBe(false)
  expect(change).not.toHaveBeenCalled()
  input.click(); root.querySelector('button')!.click()
  expect(change).toHaveBeenCalledTimes(1); expect(click).toHaveBeenCalledTimes(2)
  first(); first()
  expect(box.dataset.inkchapterGuide).toBe('link')
  last()
  expect(box.dataset.inkchapterGuide).toBeUndefined()
  expect(root.querySelector('input')).toBe(input)
  expect(input.checked).toBe(true)
  root.innerHTML = hint
  await Promise.resolve()
  expect(box.dataset.inkchapterGuide).toBeUndefined()
})

it('releases the shared container for progress, spelling warnings and unknown updates', async () => {
  const {root, box} = fixture()
  root.innerHTML = hint.replace('&nbsp;', 'Details')
  const off = bindHostGuides('1.6.7')
  expect(box.dataset.inkchapterGuide).toBe('hint')
  for (const html of ['<progress></progress>', '<button id="ty-spell-check-dict-missing-close-btn">x</button>',
    '', hint.replace('type="checkbox"', 'type="text"')]) {
    root.innerHTML = html
    await Promise.resolve()
    expect(box.dataset.inkchapterGuide).toBeUndefined()
  }
  off()
})

it('falls back for other hosts, user-authored HTML and non-owned markers', () => {
  const {root, box} = fixture()
  root.innerHTML = hint
  bindHostGuides('1.7.0')()
  expect(box.dataset.inkchapterGuide).toBeUndefined()
  box.dataset.inkchapterGuide = 'foreign'
  bindHostGuides('1.6.7')()
  expect(box.dataset.inkchapterGuide).toBe('foreign')
  delete box.dataset.inkchapterGuide
  document.querySelector('details')!.append(box)
  bindHostGuides('1.6.7')()
  expect(box.dataset.inkchapterGuide).toBeUndefined()
})

it('follows the five-bar export slot and native results without capturing a rich error', async () => {
  const { root, box } = fixture()
  const off = bindHostGuides('1.6.7')
  root.innerHTML = '<p>Exporting<div class="typora-search-spinner typora-export-spinner">' +
    [1,2,3,4,5].map(i => '<div class="rect' + i + '"></div>').join('') + '</div></p>'
  await Promise.resolve()
  expect(box.dataset.inkchapterGuide).toBe('progress')
  root.innerHTML = '<div class="md-notification-content"><p>Done</p><span class="btn btn-xs btn-default" data-index="0">Show</span><span class="btn btn-xs ok-btn">Close</span></div>'
  await Promise.resolve()
  expect(box.dataset.inkchapterGuide).toBe('result')
  root.querySelector('p')!.innerHTML = '<button>Details</button>'
  await Promise.resolve()
  expect(box.dataset.inkchapterGuide).toBeUndefined()
  off()
})
