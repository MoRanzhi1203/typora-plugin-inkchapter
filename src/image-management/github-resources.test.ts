import { describe, expect, it, vi } from 'vitest'
import { GitHubResources, locateRepositoryImage, permanentLink, shareIndex, validProfile } from './github-resources'
import type { Repository } from './github-resources'
import type { ImageCredentialStore } from './image-credential-store'
import type { githubContentsRequest } from './github-connection-test'

const commit = '1'.repeat(40), tree = '2'.repeat(40), blob = '3'.repeat(40), next = '4'.repeat(40)
const repo: Repository = { id: 42, branch: 'main', commit, tree, private: true, writable: true,
  profile: { enabled: true, provider: 'github', owner: 'example', repository: 'demo', branch: 'main', remoteDirectory: 'images',
    urlStrategy: 'blob', credentialReferenceId: 'test', remoteProfileId: 'test', customUrlBase: '' } }
const target = 'images/a.png', bytes = Buffer.from('sample')
const item = { repo, path: target, blob, size: bytes.length, kind: 'image' as const }
const meta = { private: true, visibility: 'private', id: 42, full_name: 'example/demo', permissions: { push: true }, archived: false }
function fixture(...responses: unknown[]) {
  const store = { read: async () => ({ ok: true, secret: 'fixture' }) } as unknown as ImageCredentialStore
  const request = vi.fn<typeof githubContentsRequest>(async input => {
    if (!responses.length) throw Error('unexpected request')
    return { status: input.create ? 201 : 200, json: responses.shift() }
  })
  return { request, api: new GitHubResources(store, new AbortController().signal, () => {}, request) }
}
const branch = { name: 'main', commit: { sha: commit, commit: { tree: { sha: tree } } } }
const listing = (sha: string, entries: unknown[]) => ({ sha, truncated: false, tree: entries })
const folder = { type: 'tree', mode: '040000', path: 'images', sha: next }
const file = { type: 'blob', mode: '100644', path: 'a.png', sha: blob, size: bytes.length }

describe('pinned GitHub resources', () => {
  it('lists only the selected directory, refuses incomplete trees and never fetches image bytes for listing', async () => {
    const entries = Array.from({ length: 1200 }, (_, i) => ({ ...file, path: '图 ' + i + '.png' }))
    const { api, request } = fixture(listing(tree, [folder]), listing(next, [
      ...entries, { ...folder, path: 'more', sha: commit }, { ...file, path: 'unsafe.png', mode: '120000' },
    ]))
    const page = await api.browse(repo, 'images')
    expect(page.folders).toEqual(['more'])
    expect(page.files).toHaveLength(1200)
    expect(request).toHaveBeenCalledTimes(2)
    await expect(api.browse(repo, 'other')).rejects.toThrow()
    await expect(api.browse(repo, 'images/../other')).rejects.toThrow()
    expect(request).toHaveBeenCalledTimes(2)
    const truncated = fixture(listing(tree, [folder]), { ...listing(next, entries), truncated: true })
    await expect(truncated.api.browse(repo, 'images')).rejects.toThrow()
  })
  it('stops before resolving the branch when a private-only gallery becomes public', async () => {
    const { api, request } = fixture({ ...meta, private: false, visibility: 'public' }, branch)
    await expect(api.repository({ ...repo.profile, visibility: 'private' })).rejects.toThrow('VISIBILITY_CHANGED')
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('reuses the verified directory SHA only while the authenticated root tree is unchanged', async () => {
    const initial = { ...repo, account: 12 }
    await fixture(listing(tree, [folder]), listing(next, [file])).api.checkDirectory(initial)
    const same = fixture({ id: 12 }, meta, branch, listing(next, [file]))
    await same.api.browse(await same.api.recheck(initial), 'images')
    expect(same.request.mock.calls.map(([input]) => input.path)).toEqual([
      '/user', '/repos/example/demo', '/repos/example/demo/branches/main', '/repos/example/demo/git/trees/' + next,
    ])
    const changed = fixture({ id: 12 }, meta, { name: 'main', commit: { sha: commit, commit: { tree: { sha: blob } } } },
      listing(blob, [{ ...folder, mode: '120000' }]))
    await expect(changed.api.browse(await changed.api.recheck(initial), 'images')).rejects.toThrow('ACCESS_UNVERIFIED')
  })
  it('reads existing bytes before reusing and refuses a same-size conflict without PUT', async () => {
    for (const value of [bytes, Buffer.from('differ')]) {
      const { api, request } = fixture(listing(tree, [folder]), listing(next, [file]), {
        type: 'file', path: target, sha: blob, size: value.length, encoding: 'base64', content: value.toString('base64'),
      })
      const effect = vi.fn()
      const result = api.copyImage(repo, target, bytes, effect)
      if (value === bytes) await expect(result).resolves.toEqual({ blob, reused: true })
      else await expect(result).rejects.toThrow('REMOTE_CONFLICT')
      expect(effect).not.toHaveBeenCalled()
      expect(request.mock.calls.every(([args]) => !args.create && !args.update)).toBe(true)
    }
  })
  it('does not infer absence from an incomplete directory or use write permission from another profile', async () => {
    const effect = vi.fn()
    await expect(fixture({ ...listing(tree, []), truncated: true }).api.copyImage(repo, target, bytes, effect)).rejects.toThrow()
    await expect(fixture(listing(tree, [folder]), listing(next, [])).api.copyImage({ ...repo, writable: false }, target, bytes, effect))
      .rejects.toThrow('REMOTE_READ_ONLY')
    expect(effect).not.toHaveBeenCalled()
  })
  it('allows first create in a private leaf only, never an absent parent, link, listing or update',async()=>{
    const scoped={...repo,profile:{...repo.profile,remoteDirectory:'images/qa'}}
    const path='images/qa/a.png'
    const api=fixture(listing(tree,[folder]),listing(next,[])).api
    await expect(api.verifyTarget(scoped,path)).resolves.toBeUndefined()
    await expect(api.checkDirectory(scoped)).rejects.toThrow()
    await expect(api.verifyTarget(scoped,path,item)).rejects.toThrow()
    await expect(api.verifyTarget({...scoped,private:false},path)).rejects.toThrow()
    await expect(fixture(listing(tree,[])).api.verifyTarget(scoped,path)).rejects.toThrow()
    await expect(fixture(listing(tree,[folder]),listing(next,[{...file,path:'qa',mode:'120000'}])).api.verifyTarget(scoped,path)).rejects.toThrow()
  })
  it('never promotes private links or accepts an unreviewed directory', () => {
    expect(() => shareIndex({ ...repo, private: false }, [item])).toThrow('ACCESS_UNVERIFIED')
    expect(() => shareIndex({ ...repo, writable: false }, [item])).toThrow()
    expect(shareIndex(repo, [item])).toContain('/blob/' + commit + '/' + target)
    for (const path of ['outside/a.png', 'images/../a', 'images/%2e%2e/a', 'images/a?sig=1']) expect(() => permanentLink(repo, path)).toThrow()
    expect(validProfile({ ...repo.profile, remoteDirectory: '../docs' })).toBe(false)
  })
  it.each([{id: 43}, {private: false, visibility: 'public'}, {archived: true}])('rechecks identity, visibility and writability before PUT: %j', async change => {
    const { api } = fixture({ ...meta, ...change }, branch), effect = vi.fn()
    await expect(api.create(repo, target, bytes, effect)).rejects.toThrow('ACCESS_UNVERIFIED')
    expect(effect).not.toHaveBeenCalled()
  })
  it.each([['blob','120000'], ['commit','160000']])('refuses redirected trees or blobs (%s %s) before fetching bytes', async (type, mode) => {
    const root = fixture(listing(tree, [{ ...folder, type, mode }]))
    await expect(root.api.read(repo, target)).rejects.toThrow('ACCESS_UNVERIFIED')
    const leaf = fixture(listing(tree,[folder]),listing(next,[{ ...file, type, mode }]))
    await expect(leaf.api.read(repo, target)).rejects.toThrow('ACCESS_UNVERIFIED')
    expect(leaf.request).toHaveBeenCalledTimes(2)
  })
  it('refuses collisions without writing', async () => {
    const { api } = fixture(meta, branch, listing(tree,[folder]), listing(next,[file])), effect = vi.fn()
    await expect(api.create(repo, target, bytes, effect)).rejects.toThrow('ACCESS_UNVERIFIED')
    expect(effect).not.toHaveBeenCalled()
  })
  it.each([true,false])('only creates, verifies the returned commit and compares bytes: %s', async match => {
    const saved = '5'.repeat(40), child = '6'.repeat(40), revision = '7'.repeat(40)
    const { api, request } = fixture(meta, branch, listing(tree,[folder]), listing(next,[]),
      { commit: { sha: revision, tree: { sha: saved } }, content: { sha: blob } },
      listing(saved,[{ ...folder, sha: child }]), listing(child,[file]), { type: 'file', path: target, sha: blob,
        size: bytes.length, encoding: 'base64', content: (match ? bytes : Buffer.from('forged')).toString('base64') })
    const promise = api.create(repo, target, bytes, vi.fn())
    if (match) expect((await promise).link).toContain('/blob/' + revision + '/')
    else await expect(promise).rejects.toThrow('ACCESS_UNVERIFIED')
    const puts = request.mock.calls.filter(([r]) => r.create)
    expect(puts).toHaveLength(1)
    expect(puts[0][0].create).not.toHaveProperty('sha')
    expect(request.mock.calls.at(-1)![0].path).toContain('?ref=' + revision)
  })
})

describe('approved gallery addresses', () => {
  const scoped = { ...repo, branch: 'topic/plots', profile: { ...repo.profile, branch: 'topic/plots' } }
  it('maps gallery aliases to the same exact path without extending Agent grants', () => {
    const urls = [
      'https://github.com/EXAMPLE/Demo/blob/topic%2Fplots/images/图%20片.png?raw=true#L1',
      'https://raw.githubusercontent.com/example/demo/topic/plots/images/图%20片.png?v=2',
      'https://api.github.com/repos/example/demo/contents/images/图%20片.png?ref=topic%2Fplots',
    ]
    for (const url of urls) {
      expect(locateRepositoryImage(url, [scoped], 'gallery')).toMatchObject({ repo: scoped, file: 'images/图 片.png' })
      expect(() => locateRepositoryImage(url, [scoped])).toThrow()
    }
  })
  it('refuses alternate refs, ambiguous scopes, path separators and pinned-to-head substitution', () => {
    const api = 'https://api.github.com/repos/example/demo/contents/images/a.png'
    for (const url of [api, api + '?ref=MAIN', api + '?ref=main&ref=other', permanentLink(repo, target),
      'https://github.com/example/demo/blob/main/images%2Fa.png',
      'https://github.com/example/demo/blob/main/images/%2e%2e/images/a.png']) {
      expect(() => locateRepositoryImage(url, [repo], 'gallery')).toThrow()
    }
    expect(() => locateRepositoryImage(api + '?ref=main', [repo, repo], 'gallery')).toThrow()
  })
})

describe('GitHub transport decisions', () => {
  it.each([[401,'GITHUB_AUTH'], [403,'GITHUB_READ_DENIED'], [404,'GITHUB_REPOSITORY'], [429,'GITHUB_LIMIT']] as const)
    ('stops on HTTP %d without retrying or echoing the response', async (status, code) => {
      const { api, request } = fixture()
      request.mockResolvedValue({ status, json: { message: 'private detail' } })
      await expect(api.repository(repo.profile)).rejects.toThrow(new Error(code))
      expect(request).toHaveBeenCalledTimes(1)
    })
  it('checks cancellation during backoff before reading credentials again', async () => {
    const controller = new AbortController()
    const read = vi.fn(async () => ({ ok: true, secret: 'fixture' }))
    const request = vi.fn(async () => {
      setTimeout(() => controller.abort(), 5)
      return { status: 502, json: null }
    })
    const api = new GitHubResources({ read } as unknown as ImageCredentialStore, controller.signal, () => {}, request)
    await expect(api.repository(repo.profile)).rejects.toThrow('ACCESS_UNVERIFIED')
    expect(read).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('retries one transient read and identifies a missing branch separately', async () => {
    const { api, request } = fixture()
    request.mockResolvedValueOnce({ status: 503, json: null }).mockResolvedValueOnce({ status: 200, json: meta })
      .mockResolvedValueOnce({ status: 404, json: null })
    await expect(api.repository(repo.profile)).rejects.toThrow('GITHUB_BRANCH')
    expect(request).toHaveBeenCalledTimes(3)
  })
  it('never retries an uncertain write or reports that it failed to create', async () => {
    const effect = vi.fn()
    const { api, request } = fixture()
    for (const json of [meta, branch, listing(tree, [folder]), listing(next, [])]) request.mockResolvedValueOnce({ status: 200, json })
    request.mockResolvedValue({ status: 503, json: null })
    await expect(api.create(repo, target, bytes, effect)).rejects.toThrow('GITHUB_WRITE_UNKNOWN')
    expect(effect).toHaveBeenCalledTimes(1)
    expect(request.mock.calls.filter(([r]) => r.create)).toHaveLength(1)
  })
})

describe('public image galleries only', () => {
  it.each([meta, { ...meta, private: false, visibility: 'internal' }, { ...meta, private: false, visibility: undefined }])('rejects a restricted or unverified gallery before reading its branch', async details => {
    const { request } = fixture(details, branch)
    const api = new GitHubResources({} as ImageCredentialStore, new AbortController().signal, () => {}, request, 'anonymous', true)
    await expect(api.repository(repo.profile)).rejects.toThrow('GALLERY_NOT_PUBLIC')
    expect(request).toHaveBeenCalledOnce()
    expect(request.mock.calls[0][0].token).toBe('')
  })
  it('anonymous access never obtains a credential or accepts write permission', async () => {
    const { request } = fixture({ ...meta, private:false, visibility:'public' }, branch)
    const api = new GitHubResources({} as ImageCredentialStore, new AbortController().signal, () => {}, request, 'anonymous', true)
    const head = await api.repository(repo.profile)
    expect(head.writable).toBe(false)
    expect(request.mock.calls.map(([r])=>r.token)).toEqual(['',''])
  })
})

it('uses a public gallery directory proof only for the same pinned tree', async () => {
  const pub = { ...meta, private:false, visibility:'public' }
  const { request } = fixture(pub, branch, listing(tree,[folder]), listing(next,[file]), pub, branch, listing(next,[file]),
    pub, { ...branch, commit:{ sha:commit, commit:{tree:{sha:blob}} } }, listing(blob,[{ ...folder, mode:'120000' }]))
  const open = () => new GitHubResources({} as ImageCredentialStore, new AbortController().signal, () => {}, request, 'anonymous', true)
  const api = open(), initial = await api.repository(repo.profile)
  await api.checkDirectory(initial)
  const same = open()
  await same.browse(await same.recheck(initial),'images')
  expect(request.mock.calls.slice(4).map(([input])=>input.path)).toEqual([
    '/repos/example/demo','/repos/example/demo/branches/main','/repos/example/demo/git/trees/'+next,
  ])
  const changed = open()
  await expect(changed.browse(await changed.recheck(initial),'images')).rejects.toThrow('ACCESS_UNVERIFIED')
})

it('reports a committed gallery write separately when the pinned public read fails',async () => {
  const pub = { ...meta, private:false, visibility:'public' }
  const { request } = fixture(pub,branch,listing(tree,[folder]),listing(next,[]),
    { commit:{sha:next,tree:{sha:commit}},content:{sha:blob} })
  const store = { read:async()=>({ok:true,secret:'fixture'}) } as unknown as ImageCredentialStore
  const api = new GitHubResources(store,new AbortController().signal,()=>{},request,false,true)
  const read = vi.spyOn(api,'read').mockRejectedValueOnce(Error('PUBLIC_IMAGE_UNVERIFIED'))
  const before = vi.fn()
  await expect(api.create({...repo,private:false},target,bytes,before)).rejects.toThrow('PUBLIC_UPLOAD_UNVERIFIED')
  expect(read).toHaveBeenCalledOnce()
  expect(request.mock.calls.filter(([input])=>input.create)).toHaveLength(1)
  expect(before).toHaveBeenCalledOnce()
})
