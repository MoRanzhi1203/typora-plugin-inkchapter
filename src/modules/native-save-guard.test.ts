import { expect, it, vi } from 'vitest'
import { guardNativeSave } from './native-save-guard'

it.each([[], [true], [false, true], [false, false, true], [false, true, true]] as boolean[][])('denies conflicts before native save %j', async (...args) => {
  const saveUseNode = vi.fn(async (..._args: (boolean | undefined)[]) => true)
  const host = { saveUseNode }, warn = vi.fn()
  let authorized = false
  const off = guardNativeSave(host, () => authorized, warn)
  expect(await host.saveUseNode(...args)).toBe(false)
  expect(saveUseNode).not.toHaveBeenCalled()
  expect(warn).toHaveBeenCalledOnce()
  authorized = true
  expect(await host.saveUseNode(...args)).toBe(true)
  expect(saveUseNode).toHaveBeenCalledWith(...args)
  expect(saveUseNode.mock.contexts[0]).toBe(host)
  off()
  expect(host.saveUseNode).toBe(saveUseNode)
})

it('keeps authorized Save As native and does not remove a later owner on unload', async () => {
  const host = { saveUseNode: async (_as?: boolean) => true }
  let bound = true
  const off = guardNativeSave(host, () => { if (!bound) throw Error('switching'); return true }, vi.fn())
  expect(await host.saveUseNode(true)).toBe(true)
  bound = false
  expect(await host.saveUseNode(true)).toBe(false)
  expect(await host.saveUseNode()).toBe(false)
  const saved = host.saveUseNode
  const later = () => saved()
  host.saveUseNode = later
  off()
  expect(host.saveUseNode).toBe(later)
  expect(await later()).toBe(true)
})
