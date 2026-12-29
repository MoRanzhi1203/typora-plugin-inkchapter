import { describe, expect, it, vi } from 'vitest'
import { DocumentWriteControl } from './document-write-control'

function leaf(path: string) {
  const tab = { viewType: 'core.markdown', parent: { children: [] as unknown[] },
    containerEl: { isConnected: true }, state: { path }, view: { isEditor: () => true } }
  tab.parent.children.push(tab)
  return tab
}

describe('document write control', () => {
  it('restores live tabs, invalidates stale tickets and protects reopened tabs', () => {
    let current = { key: 'a.md', tab: leaf('a.md'), generation: 1 }
    const control = new DocumentWriteControl(() => current)
    expect(control.enabled).toBe(false)
    control.toggle()
    const a = control.capture()!
    expect(a()).toBe(true)
    const original = current.tab
    current = { key: 'b.md', tab: leaf('b.md'), generation: 2 }
    control.switched()
    expect(control.enabled).toBe(false)
    control.toggle()
    const b = control.capture()!
    current = { key: 'a.md', tab: original, generation: 3 }
    control.switched()
    expect(control.enabled).toBe(true)
    expect([a(), b()]).toEqual([false, false])
    current = { key: 'a.md', tab: leaf('a.md'), generation: 4 }
    control.switched()
    expect(control.enabled).toBe(false)
  })

  it('supersedes permission on rapid toggles, Save As and shutdown', () => {
    let current = { key: 'a.md', tab: leaf('a.md'), generation: 1 }
    const control = new DocumentWriteControl(() => current)
    const otherWindow = new DocumentWriteControl(() => current)
    const notified = vi.fn()
    const stop = control.subscribe(notified)
    control.toggle()
    const before = control.capture()!
    control.toggle()
    control.toggle()
    expect(before()).toBe(false)
    expect(otherWindow.enabled).toBe(false)
    expect(notified).toHaveBeenCalledTimes(3)
    current.tab.state.path = 'copy.md'
    current = { ...current, key: 'copy.md', generation: 2 }
    expect(control.enabled).toBe(false)
    control.toggle()
    control.reset()
    expect(control.enabled).toBe(false)
    stop()
    control.toggle()
    expect(notified).toHaveBeenCalledTimes(5)
  })

  it('starts each pathless session protected', () => {
    let generation = 1
    const control = new DocumentWriteControl(() => ({ key: '', tab: undefined, generation }))
    expect(control.available).toBe(true)
    control.toggle()
    const permit = control.capture()!
    generation++
    expect(control.enabled).toBe(false)
    expect(permit()).toBe(false)
  })
})
