// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { DocumentDiagnosticsAuthority } from '../document-utilities/document-diagnostics-authority'
import { activate } from './check-entry'

vi.mock('typora', () => ({ File: { filePath: '/vault/sample.md' }, editor: {} }))
vi.mock('@typora-community-plugin/core', () => ({ SettingTab: class {} }))

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function start() {
  vi.useFakeTimers()
  document.body.innerHTML = '<div id="write"><p>sample</p></div>'
  const events = new Map<string, () => void>()
  const on = (name: string, callback: () => void) => { events.set(name, callback); return () => events.delete(name) }
  const ui = { diagnosticsEnabled: true }
  const noop = () => () => {}
  const host = {
    settings: { get: () => ui, onChange: on }, home: { addPage: noop },
    app: { workspace: { on, activeFile: '/vault/sample.md' }, features: { markdownEditor: { on } }, commands: { register: noop } },
  }
  const controller = new AbortController()
  const scope = { signal: controller.signal, own: (close: () => void) => cleanup.push(close), get: () => undefined, provide: noop, expose: noop }
  const compute = vi.spyOn(DocumentDiagnosticsAuthority.prototype, 'recompute').mockImplementation(() => {})
  activate(host as never, scope as never)
  cleanup.push(() => controller.abort())
  vi.advanceTimersByTime(300)
  expect(compute).toHaveBeenCalledTimes(1)
  compute.mockClear()
  return { emit: (name: string) => events.get(name)!(), compute, ui }
}

it('cancels the scheduled check immediately and stays idle on disabled edits', () => {
  const { ui, emit, compute } = start()
  emit('edit')
  ui.diagnosticsEnabled = false
  emit('ui')
  emit('edit')
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(500)
  expect(compute).not.toHaveBeenCalled()
  ui.diagnosticsEnabled = true
  emit('ui')
  vi.advanceTimersByTime(300)
  expect(compute).toHaveBeenCalledTimes(1)
})

it('check alone waits for editor composition to commit, even across a long pause', () => {
  const { emit, compute } = start()
  const paragraph = document.querySelector('p')!
  paragraph.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  emit('edit')
  vi.advanceTimersByTime(600)
  expect(compute).not.toHaveBeenCalled()
  paragraph.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
  vi.advanceTimersByTime(300)
  expect(compute).toHaveBeenCalledTimes(1)
})
