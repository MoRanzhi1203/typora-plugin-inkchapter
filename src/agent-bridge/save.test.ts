import { describe as suite, expect, it, vi } from 'vitest'
import { describe } from '../infrastructure/document-version-io'
import { saveOnce } from './save'

const version = (bytes: string) => ({ ...describe(Buffer.from(bytes)), document: 'doc', physical: 'file', modified: 'mtime' })
const lease = { markdown: '修订\n', editor: {}, renderer: 'window', key: 'doc', generation: 1, revision: 1 }
function port() {
  const base = version('初稿\r\n')
  let disk = base
  return { base, current: vi.fn(() => true), read: vi.fn(() => disk), confirm: vi.fn(() => true),
    start: vi.fn(async () => { disk = version('修订\r\n'); return true }) }
}

suite('verified in-place save', () => {
  it('verifies the bytes and format after the native writer completes', async () => {
    const p = port()
    const result = await saveOnce(lease,p)
    expect(result).toEqual({ status: 'DISK_VERIFIED', sha256: version('修订\r\n').sha, bytes: 8, eol: 'CRLF', encoding: 'utf8' })
    expect(p.start).toHaveBeenCalledTimes(1)
  })
  it('refuses a replaced file before dispatch even when bytes are identical', () => {
    const p = port()
    p.read.mockReturnValue({ ...p.base, physical: 'other' })
    expect(() => saveOnce(lease,p)).toThrow('SOURCE_DISK_CONFLICT')
    expect(p.start).not.toHaveBeenCalled()
  })
  it.each(['修订\n','\uFEFF修订\r\n','修订','other\r\n'])('does not attest unexpected disk bytes %j', async text => {
    const p = port()
    p.read.mockReturnValueOnce(p.base).mockReturnValue(version(text))
    expect(await saveOnce(lease,p)).toEqual({ status: 'DISK_UNCONFIRMED' })
    expect(p.confirm).not.toHaveBeenCalled()
  })
  it('reports a timeout without triggering another write or adopting a late result', async () => {
    const p = port()
    let finish!: (v: boolean) => void
    p.start.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    expect(await saveOnce(lease,p,5)).toEqual({ status: 'OUTCOME_UNKNOWN' })
    finish(true); await Promise.resolve()
    expect(p.confirm).not.toHaveBeenCalled()
    expect(p.start).toHaveBeenCalledTimes(1)
  })
})
