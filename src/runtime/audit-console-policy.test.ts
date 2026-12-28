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
