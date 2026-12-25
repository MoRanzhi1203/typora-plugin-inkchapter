import { afterEach, describe, expect, it, vi } from 'vitest'
import { GitHubImageSession } from './github-image-session'
import { GitHubResources, type Repository } from './github-resources'
import type { ImageCredentialStore } from './image-credential-store'
import { DEFAULT_IMAGE_SETTINGS, type ImageRemoteProfile } from './image-settings'

const profile: ImageRemoteProfile = { remoteProfileId: 'private', provider: 'github', owner: 'example', repository: 'pictures',
  enabled: true, visibility: 'private', branch: 'main', remoteDirectory: 'images', urlStrategy: 'raw', customUrlBase: '', credentialReferenceId: 'reference' }
const url = 'https://raw.githubusercontent.com/example/pictures/main/images/a.png'
const repo: Repository = { id: 8, profile, branch: 'main', commit: '1'.repeat(40), tree: '2'.repeat(40), private: true, writable: true }
function setup() {
  const records = new Map<string, string>()
  const store: ImageCredentialStore = { backend: 'windows-dpapi',
    async status(key) { return { backend: 'windows-dpapi', configured: records.has(key), updatedAt: null } },
    async read(key) { return records.has(key) ? { ok: true, secret: records.get(key)! } : { ok: false, code: 'CREDENTIAL_NOT_FOUND' } },
    async write(key, data) { records.set(key, data); return { ok: true } },
    async delete(key) { records.delete(key); return { ok: true } } }
  const account = vi.spyOn(GitHubResources.prototype, 'account').mockResolvedValue(12)
  const repository = vi.spyOn(GitHubResources.prototype, 'repository').mockImplementation(async p => ({ ...repo, profile: p }))
  vi.spyOn(GitHubResources.prototype, 'checkDirectory').mockResolvedValue(undefined)
  const notify = vi.fn()
  const open = (p = profile) => new GitHubImageSession(store, () => [p], undefined, { store, root: 'test', notify })
  const connect = async (remember = true) => {
    const session = open()
    await session.connect(profile, () => true, true, undefined, remember)
    return session
  }
  return { open, records, connect, account, repository, notify, store }
}
afterEach(() => vi.restoreAllMocks())

describe('private gallery grants', () => {
  it('restores only the chosen directory and forgets it on explicit disconnect', async () => {
    const { connect, open, records, account } = setup()
    const first = await connect()
    first.dispose()
    expect(records.size).toBe(1)
    const next = open()
    await next.restore()
    expect(next.preview(url)?.repo.account).toBe(12)
    expect(next.preview(url.replace('images/', 'other/'))).toBeUndefined()
    expect(next.preview(url.replace('/main/', '/dev/'))).toBeUndefined()
    expect(next.selected(profile)?.remembered).toBe(true)
    await next.disconnect(profile)
    expect(next.preview(url)).toBeUndefined()
    await open().restore()
    expect(account).toHaveBeenCalledTimes(2)
  })
  it('never persists an unchecked or declined connection', async () => {
    const { connect, open, records } = setup()
    const session = await connect(false)
    expect(session.preview(url)).toBeDefined()
    expect(await open().connect(profile, () => false, true, undefined, true)).toBe(false)
    expect(records.size).toBe(0)
  })
  it('checks saved scope before making a request, then rejects a changed account or repository', async () => {
    const { connect, open, account, repository } = setup()
    ;(await connect()).dispose()
    for (const p of [{ ...profile, remoteDirectory: '' }, { ...profile, credentialReferenceId: 'other' }, { ...profile, enabled: false }]) {
      await open(p).restore()
    }
    expect(account).toHaveBeenCalledTimes(1)
    account.mockResolvedValueOnce(91)
    const other = open()
    await other.restore()
    expect(repository).toHaveBeenCalledTimes(1)
    expect(other.preview(url)).toBeUndefined()
    repository.mockResolvedValueOnce({ ...repo, id: 99 })
    const replaced = open()
    await replaced.restore()
    expect(replaced.preview(url)).toBeUndefined()
  })
  it('drops an active preview when the account changes and keeps the forget action available', async () => {
    const { connect, account, notify } = setup()
    const session = await connect()
    account.mockResolvedValue(99)
    await expect(session.read(session.preview(url)!)).rejects.toThrow('GITHUB_AUTH')
    expect(session.preview(url)).toBeUndefined()
    expect(session.remembered(profile)).toBe(true)
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('重新连接'))
  })
  it('does not resurrect a disconnected connection after a late network response', async () => {
    const { connect, open, account, records } = setup()
    ;(await connect()).dispose()
    const next = open()
    let resolve!: (id: number) => void
    account.mockReturnValueOnce(new Promise<number>(r => { resolve = r }))
    const pending = next.restore()
    await vi.waitFor(() => expect(account).toHaveBeenCalledTimes(2))
    await next.disconnect(profile)
    resolve(12)
    await pending
    expect(next.selected(profile)).toBeUndefined()
    expect(records.size).toBe(0)
  })
  it('only permits offline lookup on network failure, never after an access denial', async () => {
    const { connect, open, account } = setup()
    ;(await connect()).dispose()
    account.mockRejectedValueOnce(Error('GITHUB_NETWORK_ERROR')).mockRejectedValueOnce(Error('GITHUB_READ_DENIED'))
    const offline = open()
    await offline.restore()
    expect(offline.preview(url)).toBeDefined()
    expect(offline.match(url)).toBeUndefined()
    const denied = open()
    await denied.restore()
    expect(denied.preview(url)).toBeUndefined()
  })
})

it('recognizes private conversion sources without guessing from paths or unverified profiles', async () => {
  const { open } = setup()
  expect(open().privateSource(url)).toBe(true)
  const auto = { ...profile, visibility: undefined }
  const session = open(auto)
  const settings = { ...DEFAULT_IMAGE_SETTINGS, enabled: true, uploadService: 'github' as const, remoteProfiles: [auto] }
  expect(session.privateCloud(settings)).toBe(false)
  expect(session.privateCloud({ ...settings, remoteProfiles: [profile] })).toBe(true)
  expect(session.privateSource(url)).toBe(false)
  await session.connect(auto, () => true)
  expect(session.privateCloud(settings)).toBe(true)
  for (const link of [url, 'https://github.com/Example/Pictures/blob/main/a.png', 'https://api.github.com/repos/example/pictures/contents/a.png']) {
    expect(session.privateSource(link)).toBe(true)
  }
  expect(session.privateSource(url.replace('pictures/', 'pictures-public/'))).toBe(false)
  expect(session.privateSource(url.replace('githubusercontent.com','example.com'))).toBe(false)
  await expect(session.readSelected(url, new AbortController().signal, () => true)).rejects.toThrow('PRIVATE_CONVERSION')
  expect(session.preview(url)?.repo.private).toBe(true)
})

describe('public gallery transport', () => {
  afterEach(() => vi.unstubAllGlobals())
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  async function connected() {
    const { open, repository } = setup()
    const p = { ...profile, visibility: 'public' as const }
    const host = { ...repo, profile:p, private:false }
    repository.mockResolvedValue(host)
    const session = open(p)
    await session.connect(p, () => true)
    const copy = vi.spyOn(GitHubResources.prototype,'copyImage').mockResolvedValue({blob:'f'.repeat(40),reused:false})
    return { session, active:session.selected(p)!, copy }
  }
  it('withholds the public link when an authenticated upload returns different anonymous bytes', async () => {
    const { session, active, copy } = await connected()
    const fetcher = vi.fn(async () => new Response(new Uint8Array(bytes.length), { headers:{'content-type':'image/png'} }))
    vi.stubGlobal('fetch',fetcher)
    await expect(session.upload(active,'images/a.png',bytes,async()=>{})).rejects.toThrow('PUBLIC_UPLOAD_UNVERIFIED')
    expect(copy).toHaveBeenCalledOnce()
    expect(fetcher).toHaveBeenCalledWith(url,expect.objectContaining({credentials:'omit',redirect:'error'}))
  })
  it('checks reused content anonymously and accepts the exact bytes only', async () => {
    const { session, active, copy } = await connected()
    copy.mockResolvedValue({blob:'f'.repeat(40),reused:true})
    const fetcher = vi.fn(async () => new Response(new Uint8Array(bytes), {headers:{'content-type':'image/png'}}))
    vi.stubGlobal('fetch',fetcher)
    await expect(session.upload(active,'images/a.png',bytes,async()=>{})).resolves.toMatchObject({link:url,reused:true})
    expect(fetcher).toHaveBeenCalledOnce()
  })
})
