// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { InputGuard } from './input-guard'

it('tracks composition across editor children independently of source changes and untrusted ends', () => {
  document.body.innerHTML = '<div id="write"><b></b><i></i></div><div id="typora-source"></div><input>'
  const guard = new InputGuard()
  const fire = (selector: string, event: Event) => document.querySelector(selector)!.dispatchEvent(event)
  try {
    fire('input', new CompositionEvent('compositionstart'))
    expect(guard.blocked).toBe(false)
    fire('b', new CompositionEvent('compositionupdate'))
    fire('i', new CompositionEvent('compositionend'))
    fire('i', new KeyboardEvent('keyup', { isComposing: false }))
    expect(guard.blocked).toBe(true)
    fire('#typora-source', new KeyboardEvent('keydown', { key: 'Process' }))
    document.querySelector('#write')!.remove()
    expect(guard.blocked).toBe(true)
    document.querySelector('#typora-source')!.remove()
    expect(guard.blocked).toBe(false)
  } finally { guard.dispose() }
})

it('guards isComposing without a preceding start and detaches listeners on unload', () => {
  document.body.innerHTML = '<div id="write"></div>'
  const stop = vi.fn()
  const guard = new InputGuard(stop), root = document.querySelector('#write')!
  root.dispatchEvent(new InputEvent('beforeinput', { isComposing: true }))
  expect(guard.blocked).toBe(true)
  expect(stop).toHaveBeenCalledTimes(1)
  root.dispatchEvent(new CompositionEvent('compositionupdate'))
  expect(stop).toHaveBeenCalledTimes(1)
  guard.dispose()
  root.dispatchEvent(new CompositionEvent('compositionstart'))
  expect(guard.blocked).toBe(false)
  expect(stop).toHaveBeenCalledTimes(1)
})
