import { describe, expect, it, vi } from 'vitest'
import { EditOwnership, type EditTarget } from './edit-ownership'

function setup() {
  const edit = new EditOwnership(vi.fn())
  const target: EditTarget = { session: 'authenticated', grant: 'grant-1', host: 'window', docId: 'doc', generation: 4,
    identity: ['canonical', 'physical'], lease: { editor: {}, renderer: 'a', key: 'note', generation: 3, revision: 8, markdown: 'A' } }
  const barrier = { current: vi.fn(() => true), release: vi.fn() }
  const request = () => { const ticket = edit.request(target); expect(edit.validating(ticket)).toBe(true); return ticket }
  const start = () => {
    expect(edit.accept(request(),target,() => barrier)).toBe(true)
    return edit.status(target.session).ownerEpoch!
  }
  return { edit, target, barrier, request, start }
}
const advance = (target: EditTarget, markdown: string) => ({ ...target,
  lease: { ...target.lease, revision: target.lease.revision + 1, markdown } })

describe('active editor handoff', () => {
  it('never accepts a delayed probe after reclaim, even during a second request', () => {
    const { edit, target, request, barrier } = setup()
    const first = request()
    edit.release()
    const next = request()
    expect(edit.accept(first,target,() => barrier)).toBe(false)
    expect(edit.accept(next,advance(target,'A'),() => barrier)).toBe(false)
    expect(edit.busy).toBe(false)
    expect(edit.status(target.session).ownerEpoch).toBeUndefined()
  })
  it('chains two verified transactions, but refuses another session or a reclaimed epoch', () => {
    const { edit, target, start } = setup(), epoch = start()
    expect(edit.status('other').ownerEpoch).toBeUndefined()
    const run = (t: EditTarget, text: string) => edit.transact(epoch,t,ok => {
      expect(ok()).toBe(true); return advance(t,text)
    }, after => ({ target: after, expected: text }))
    expect(() => run({ ...target, session: 'other' },'x')).toThrow('EDIT_OWNERSHIP_REQUIRED')
    expect(run(run(target,'B'),'C').lease.markdown).toBe('C')
    edit.release()
    expect(start()).not.toBe(epoch)
    expect(() => run(target,'D')).toThrow('EDIT_OWNERSHIP_REQUIRED')
  })
  it('stops new writes immediately but holds the barrier until a verified transaction returns', () => {
    const { edit, target, start, barrier } = setup(), epoch = start()
    const after = advance(target,'B')
    edit.transact(epoch,target,current => {
      edit.release()
      expect(current()).toBe(false)
      expect(edit.phase).toBe('RETURN_REQUESTED')
      expect(barrier.release).not.toHaveBeenCalled()
      expect(() => edit.transact(epoch,target,vi.fn(),vi.fn())).toThrow('EDIT_OWNERSHIP_REQUIRED')
    }, () => ({ target: after, expected: 'B' }))
    expect(edit.phase).toBe('USER_OWNED')
    expect(barrier.release).toHaveBeenCalledTimes(1)
  })
  it.each(['generation','physical','grant','renderer','revision','root','lock'])('refuses a changed %s before entering the writer', mode => {
    const { edit, target, start, barrier } = setup(), epoch = start(), write = vi.fn()
    const changed = { ...target, lease: { ...target.lease } }
    if (mode === 'generation') changed.generation++
    if (mode === 'physical') changed.identity = ['canonical','replacement']
    if (mode === 'grant') changed.grant = 'new'
    if (mode === 'renderer') changed.lease.renderer = 'b'
    if (mode === 'revision') changed.lease.revision++
    if (mode === 'root') changed.lease.root = {} as Element
    if (mode === 'lock') barrier.current.mockReturnValue(false)
    expect(() => edit.transact(epoch,changed,write,vi.fn())).toThrow('STALE_SOURCE')
    expect(write).not.toHaveBeenCalled()
    expect(edit.phase).toBe('INVALIDATED')
  })
  it('blocks a second write after uncertain readback and allows recovery of a failed unlock', () => {
    const { edit, target, start, barrier } = setup(), epoch = start()
    barrier.release.mockImplementationOnce(() => { throw Error('host') })
    expect(() => edit.transact(epoch,target,vi.fn(),() => ({ target, expected: 'B' }))).toThrow('READBACK_FAILED')
    expect(() => edit.transact(epoch,target,vi.fn(),vi.fn())).toThrow('RECOVERY_REQUIRED')
    edit.release()
    expect(edit.phase).toBe('USER_OWNED')
  })
})
