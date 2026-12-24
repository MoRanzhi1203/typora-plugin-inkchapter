import { describe, expect, it } from 'vitest'
import { HostUpdateReminder } from './host-update-reminder'

function profile(value?: boolean) {
  const calls: unknown[][] = []
  const store = new Map<string, string>()
  let tail: Promise<unknown> = Promise.resolve()
  const locks = { request(_key: string, fn: () => Promise<boolean>) {
    const job = tail.then(fn)
    tail = job.catch(() => {})
    return job
  } } as unknown as LockManager
  const invoke = async (method: string, ...args: unknown[]) => {
    calls.push([method, ...args])
    if (method === 'setting.get') return value
    if (method === 'setting.put') value = args[1] as boolean | undefined
  }
  return { calls, store, read: () => value, native: (next: boolean) => { value = next },
    open: () => new HostUpdateReminder(invoke, {
      getItem: key => store.get(key) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k),
    }, locks) }
}

describe('Typora startup update preference', () => {
  it.each([true, false, undefined])('defaults on once, preserves opt-out and supports re-enabling from %s', async original => {
    const host = profile(original), first = host.open(), second = host.open()
    expect(await Promise.all([first.start(), second.start()])).toEqual([true, true])
    expect(host.read()).toBe(false)
    expect(host.calls.filter(([key]) => key === 'setting.put')).toHaveLength(original === false ? 0 : 1)
    expect(await second.set(false)).toBe(false)
    await first.dispose()
    const reopened = host.open()
    expect(await reopened.start()).toBe(false)
    expect(await reopened.inspect()).toEqual({ native: original ?? null, original: null, suppressed: false })
    expect(host.read()).toBe(original)
    expect(await reopened.set(true)).toBe(true)
    await reopened.dispose()
    expect(host.read()).toBe(original)
    expect(host.store.size).toBe(0)
    expect(host.calls.some(([key]) => key === 'updater.checkForUpdates')).toBe(false)
  })
  it('keeps native edits across later starts without reasserting the default', async () => {
    const host = profile(true)
    await host.open().start()
    host.native(true)
    expect(await host.open().start()).toBe(false)
    expect(await host.open().start()).toBe(false)
    expect(host.read()).toBe(true)
  })
  it.each([true, false, undefined])('round trips %s across restart without reapplying the preference', async original => {
    const host = profile(original)
    const first = host.open()
    expect(await first.status()).toBe(false)
    expect(host.calls).toEqual([])
    await Promise.all([first.set(true), host.open().set(true)])
    expect(host.read()).toBe(false)
    const next = host.open()
    expect(await next.status()).toBe(true)
    await next.checkManually()
    expect(host.calls.at(-1)).toEqual(['updater.checkForUpdates', true])
    await next.set(false)
    await next.dispose()
    expect(host.read()).toBe(original)
    expect([...host.store.values()]).toEqual(['off'])
    expect(host.calls.filter(([k]) => k === 'setting.put')).toHaveLength(original === false ? 0 : 2)
  })
  it('relinquishes a changed preference even when the native value later changes back', async () => {
    const host = profile(true), service = host.open()
    await service.set(true)
    host.native(true)
    expect(await service.status()).toBe(false)
    host.native(false)
    await service.dispose()
    expect(host.read()).toBe(false)
    expect([...host.store.values()]).toEqual(['off'])
  })
  it('never writes a stale default over a native edit on disable or unload', async () => {
    const host = profile(), service = host.open()
    await service.set(true)
    host.native(true)
    await service.dispose()
    await service.set(true)
    expect(host.read()).toBe(true)
    expect([...host.store.values()]).toEqual(['off'])
  })
  it('drains an outstanding enable before releasing the lease', async () => {
    const host = profile(true), service = host.open()
    await Promise.all([service.set(true), service.dispose()])
    expect(host.read()).toBe(true)
    expect(host.store.size).toBe(0)
  })
})
