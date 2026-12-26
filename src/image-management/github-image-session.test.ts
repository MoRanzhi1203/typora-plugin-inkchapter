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
  const open = (p = profile) => new GitHubImageSession(store, () => [p])
  return { open, records, account, repository, store }
}
afterEach(() => vi.restoreAllMocks())

describe('gallery admission and legacy grants', () => {
  it('never reads, removes or restores legacy private grants even on disconnect', async () => {
    const { open, store, records, repository, account } = setup()
    records.set('legacy', 'preserved')
    const read = vi.spyOn(store, 'read'), remove = vi.spyOn(store, 'delete'), write = vi.spyOn(store, 'write')
    const session = open()
    await expect(session.connect(profile, () => true)).rejects.toThrow('GALLERY_NOT_PUBLIC')
    await session.disconnect(profile)
    session.dispose()
    for (const action of [repository, account, read, remove, write]) expect(action).not.toHaveBeenCalled()
    expect(records.get('legacy')).toBe('preserved')
    expect(open().match(url)).toBeUndefined()
  })
  it('cannot restore a declined, stale, changed or disconnected connection', async () => {
    const { open, repository, records } = setup()
    const p = { ...profile, visibility: 'public' as const }, target = { ...repo, profile:p, private:false }
    repository.mockResolvedValue(target)
    const session = open(p)
    expect(await session.connect(p, () => false)).toBe(false)
    expect(session.selected(p)).toBeUndefined()
    let finish!: (value:Repository) => void
    repository.mockReturnValueOnce(new Promise<Repository>(r => { finish = r }))
    const pending = session.connect(p, () => true)
    await session.disconnect(p)
    finish(target)
    await expect(pending).rejects.toThrow('SOURCE_CHANGED')
    expect(session.selected(p)).toBeUndefined()
    await session.connect(p, () => true)
    expect(session.match(url)).toBeDefined()
    expect(session.match(url.replace('images/', 'other/'))).toBeUndefined()
    expect(session.match(url.replace('/main/', '/dev/'))).toBeUndefined()
    expect(session.selected({ ...p, credentialReferenceId:'other' })).toBeUndefined()
    repository.mockRejectedValueOnce(Error('GALLERY_NOT_PUBLIC'))
    await expect(session.connect(p, () => true)).rejects.toThrow('GALLERY_NOT_PUBLIC')
    expect(session.selected(p)).toBeUndefined()
    expect(session.privateSource(url)).toBe(true)
    expect(records.size).toBe(0)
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
  await expect(session.connect(auto, () => true)).rejects.toThrow('GALLERY_NOT_PUBLIC')
  expect(session.privateCloud(settings)).toBe(true)
  for (const link of [url, 'https://github.com/Example/Pictures/blob/main/a.png', 'https://api.github.com/repos/example/pictures/contents/a.png']) {
    expect(session.privateSource(link)).toBe(true)
  }
  expect(session.privateSource(url.replace('pictures/', 'pictures-public/'))).toBe(false)
  expect(session.privateSource(url.replace('githubusercontent.com','example.com'))).toBe(false)
  await expect(session.readSelected(url, new AbortController().signal, () => true)).rejects.toThrow('PRIVATE_CONVERSION')
  expect(session.match(url)).toBeUndefined()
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

it('validates the actual anonymous response before returning its digest, even with a plausible header',async()=>{
  const session=setup().open({...profile,visibility:'public'})
  const bytes=Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64')
  const response=(body:Uint8Array)=>new Response(body,{headers:{'content-type':'image/png'}})
  const fetcher=vi.fn().mockResolvedValueOnce(response(new Uint8Array(bytes))).mockResolvedValueOnce(response(new TextEncoder().encode('<html>missing</html>')))
  vi.stubGlobal('fetch',fetcher)
  try {
    const read=()=>session.readSelected(url,new AbortController().signal,()=>true)
    await expect(read()).resolves.toEqual({bytes,format:'gif',hash:'1e85ec81b9800b4c443d39caca0d0926089a3ac201120db1ceb45b93789480b8'})
    await expect(read()).rejects.toThrow('格式不支持或图片不完整')
  } finally {session.dispose();vi.unstubAllGlobals()}
})
