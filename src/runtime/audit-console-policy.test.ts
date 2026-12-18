// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { promptCaptionTitle } from '../heading-numbering/caption-dialog'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.resetModules()
})

it('keeps audit details and caption text private by default without losing warnings or errors', async () => {
  vi.stubEnv('INKCHAPTER_AUDIT_CONSOLE', undefined)
  const { emitRuntimeAudit } = await import('../core/forensic-log-sink')
  const info = vi.spyOn(console, 'info').mockImplementation(() => {})
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const payload = { source: 'PRIVATE-SOURCE' }
  emitRuntimeAudit('TRACE', payload)
  emitRuntimeAudit('WRITE-BLOCKED', payload, 'warn')
  emitRuntimeAudit('SAVE-FAILED', payload, 'error')
  const title = promptCaptionTitle({ typeLabel: '图名', initialTitle: 'PRIVATE-TITLE' })
  document.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  expect(await title).toBe('PRIVATE-TITLE')
  expect(info).not.toHaveBeenCalled()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('WRITE-BLOCKED'))
  expect(error).toHaveBeenCalledWith(expect.stringContaining('SAVE-FAILED'))
  expect(JSON.stringify([warn.mock.calls, error.mock.calls])).not.toContain('PRIVATE-')
  vi.stubGlobal('__inkchapter_audit_console__', true)
  emitRuntimeAudit('TRACE', payload)
  expect(info).toHaveBeenCalledWith(expect.stringContaining('PRIVATE-SOURCE'))
  vi.stubGlobal('__inkchapter_audit_console__', false)
  emitRuntimeAudit('TRACE', payload)
  expect(info).toHaveBeenCalledTimes(1)
})

it('keeps outline folding independent from console and diagnostic files', async () => {
  vi.stubGlobal('__inkchapter_audit_console__', false)
  vi.stubGlobal('__inkchapter_audit_sink__', false)
  const { OutlineToolbarController } = await import('../heading-numbering/outline-toolbar-controller')
  const writeDiagnosticFile = vi.fn()
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const controller = new OutlineToolbarController({
    isNumberingEnabled: () => true, toggleNumbering: vi.fn(),
    isNumberingVisible: () => true, toggleNumberingVisibility: vi.fn(),
    getEffectiveHeadingMode: () => 'strict',
    toggleHeadingStructureMode: vi.fn(), isShowLevelOne: () => false, toggleLevelOneNumber: vi.fn(), writeDiagnosticFile,
  })
  const outline = document.createElement('div')
  outline.id = 'outline-content'
  outline.innerHTML = '<div class="outline-item-wrapper outline-h2"></div>'
  document.body.appendChild(outline)
  try {
    controller['executeCollapseExpand']()
    expect(outline.dataset.inkchapterCollapseDepth).toBe('2')
    expect(writeDiagnosticFile).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
    vi.stubGlobal('__inkchapter_audit_sink__', true)
    controller['executeCollapseExpand']()
    expect(outline.dataset.inkchapterCollapseDepth).toBeUndefined()
    expect(writeDiagnosticFile).toHaveBeenCalledWith('inkchapter-outline-collapse-runtime.json', expect.any(String))
    expect(log).not.toHaveBeenCalled()
  } finally {
    controller.stop()
    outline.remove()
  }
})
