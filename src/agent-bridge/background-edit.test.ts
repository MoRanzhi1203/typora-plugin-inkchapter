// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type { SourceSession } from '../modules/source-session'
import { Bridge } from './bridge'
import { agentWriter, editorBarrier } from './writer'
import { InputGuard } from './input-guard'

afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren() })

it('requires foreground consent, keeps only the delegated document on blur, and rejects a lost barrier', () => {
  const focus = vi.spyOn(document,'hasFocus').mockReturnValue(false)
  const root = document.createElement('div')
  root.id = 'write'; document.body.append(root)
  const lease = { key:'review.md',generation:1,renderer:'renderer',editor:{},root,markdown:'draft',revision:1 }
  const commit = vi.fn(), reclaim = vi.fn(), input = new InputGuard(reclaim)
  let delegated = false, active = true
  const source = { generation:1, isCurrent:() => true, get delegated() { return delegated },
    holdEditor:() => { delegated = true; return () => { delegated = false } },
    activeEditor:() => active, matchesLock:() => true, commit, refreshAfterAgent() {} } as unknown as SourceSession
  const acquire = editorBarrier(source,() => input.blocked), writer = agentWriter(source,undefined,() => input.blocked)
  expect(() => acquire(lease,reclaim)).toThrow('DOCUMENT_LOCKED')
  focus.mockReturnValue(true)
  const lock = acquire(lease,reclaim)
  try {
    focus.mockReturnValue(false); window.dispatchEvent(new Event('blur'))
    expect(lock.current()).toBe(true)
    writer.commit(lease,'next',() => true,lock.current)
    expect(commit).toHaveBeenCalledOnce()
    expect(() => writer.commit(lease,'next',() => true)).toThrow('DOCUMENT_LOCKED')
    active = false
    expect(() => writer.commit(lease,'next',() => true,lock.current)).toThrow('DOCUMENT_LOCKED')
    active = true
    root.dispatchEvent(new KeyboardEvent('keydown',{ isComposing:true }))
    expect(reclaim).toHaveBeenCalledOnce()
    expect(() => writer.commit(lease,'next',() => true,lock.current)).toThrow('IME_ACTIVE')
    input.dispose()
    root.classList.remove('inkchapter-agent-owned')
    expect(lock.current()).toBe(false)
    expect(commit).toHaveBeenCalledOnce()
  } finally { lock.release(); input.dispose() }
  expect(delegated).toBe(false)
})

it('discards a native clear across focus changes, never retries active input or accepts delayed replies', () => {
  const bridge = new Bridge({} as ConstructorParameters<typeof Bridge>[0])
  const replies = vi.fn(), send = vi.fn()
  Object.assign(bridge,{ child:{ stdin:{ writableLength:0,write:send } },sessions:{} })
  const answer = (state:string) => {
    const id = send.mock.calls.at(-1)![0].trim().split(' ')[2]
    bridge['probes'].get(id)!(state)
  }
  bridge.input(replies)
  window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus'))
  answer('CLEAR')
  expect(replies).not.toHaveBeenCalled()
  answer('CLEAR')
  expect(replies).toHaveBeenLastCalledWith('CLEAR')
  bridge.input(replies)
  window.dispatchEvent(new Event('blur')); answer('ACTIVE')
  expect(replies).toHaveBeenLastCalledWith('ACTIVE')
  bridge.input(replies)
  for (let i = 0; i < 2; i++) { document.dispatchEvent(new Event('visibilitychange')); answer('CLEAR') }
  expect(replies).toHaveBeenLastCalledWith('UNKNOWN')
  const now = vi.spyOn(Date,'now').mockReturnValue(1000)
  bridge.input(replies)
  now.mockReturnValue(2600); answer('CLEAR')
  expect(replies.mock.calls.map(([state]) => state)).toEqual(['CLEAR','ACTIVE','UNKNOWN','UNKNOWN'])
  expect(bridge['probes'].size).toBe(0)
})
