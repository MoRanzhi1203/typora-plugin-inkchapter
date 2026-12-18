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

// Typora 1.6.7: will-save -> sync -> validate -> markSaved -> async write.
it.each([[], [true], [false,true], [false,false,true]] as boolean[][])('stops a change during native sync before markSaved %j', async (...args) => {
  const mark = vi.fn(), warn = vi.fn()
  let disk = 'base'
  const sync = vi.fn(function (this: unknown) { disk = 'outside'; return 'local' })
  const host = {
    sync,
    async saveUseNode(..._args: (boolean | undefined)[]) {
      const content = this.sync()
      if (content === undefined) return
      mark()
      disk = content
      return true
    },
  }
  const check = vi.fn(() => disk === 'base')
  const off = guardNativeSave(host, check, warn)
  expect(await host.saveUseNode(...args)).toBe(false)
  expect(check).toHaveBeenCalledTimes(2)
  expect(sync.mock.contexts[0]).toBe(host)
  expect(host.sync).toBe(sync)
  expect(mark).not.toHaveBeenCalled()
  expect(warn).toHaveBeenCalledOnce()
  expect(disk).toBe('outside')
  off()
})

it('restores sync before async completion and does not mask throws or replace a later hook', async () => {
  const sync = () => 'content', later = () => 'later'
  const host = {sync, saveUseNode: (): Promise<unknown> => { throw Error('native') }}
  const off = guardNativeSave(host, () => true, vi.fn())
  expect(() => host.saveUseNode()).toThrow('native')
  expect(host.sync).toBe(sync)
  off()
  host.saveUseNode = async () => { const result = host.sync(); host.sync = later; return result }
  const release = guardNativeSave(host, () => true, vi.fn())
  const result = host.saveUseNode()
  expect(host.sync).toBe(later)
  expect(await result).toBe('content')
  release()
  expect(host.sync).toBe(later)
})

it('refuses a new destination even if its disk alone would pass, and releases the hook immediately', async () => {
  const bundle = { filePath: 'current.md' }, sync = () => { bundle.filePath = 'other.md'; return 'old' }
  const write = vi.fn(), warn = vi.fn()
  const host = { bundle, sync, async saveUseNode() {
    const value = this.sync()
    if (value !== undefined) write(bundle.filePath, value)
    return value
  } }
  const off = guardNativeSave(host, () => true, warn)
  const pending = host.saveUseNode()
  expect(host.sync).toBe(sync)
  expect(await pending).toBe(false)
  expect(write).not.toHaveBeenCalled()
  expect(warn).toHaveBeenCalledOnce()
  off()
})
