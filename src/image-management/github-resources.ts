import { createHash } from 'crypto'
import { fetchRemoteImage } from './image-remote-fetch'
import { sameBytes } from './image-validation'
import { validateRemoteImageUrl } from './image-remote-url'
import { cliRequest } from './github-cli-request'
import { githubContentsRequest,type ContentsWrite } from './github-connection-test'
import { buildRemoteImageUrl, encodeRepoPath, repositoryBytes } from './image-remote-index'
import { resolveCredentialReferenceId } from './image-credential-store'
import type { ImageCredentialStore } from './image-credential-store'
import type { ImageRemoteProfile } from './image-settings'

// Retain only the verified directory SHA, never the directory listing or image data.
const directoryProof = Symbol('verified directory')
export interface Repository {
  [directoryProof]?: { root: string; path: string; sha: string }
  account?: number
  profile: ImageRemoteProfile; branch: string; private: boolean; commit: string; tree: string; writable: boolean; id: number
}
export interface RemoteItem { repo: Repository; path: string; blob: string; size: number; kind: 'image' | 'markdown' }
export const gitBlob = (data: Uint8Array | Buffer) => createHash('sha1').update('blob ' + data.length + '\0').update(new Uint8Array(data.buffer,data.byteOffset,data.byteLength)).digest('hex')
const hash = /^[0-9a-f]{40}$/
const safeSegment = (s: string) => !!s && s !== '.' && s !== '..' && s === s.trim() && !/[\\:?#%\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s)
const check = (valid: unknown) => { if (!valid) throw Error('ACCESS_UNVERIFIED') }
const record = (v: unknown) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('ACCESS_UNVERIFIED')
  return v as Record<string, unknown>
}
export const repositoryName = (p: ImageRemoteProfile) => p.owner + '/' + p.repository
export function validProfile(p: ImageRemoteProfile) {
  return p.enabled && p.provider === 'github' && /^[a-z0-9_-]+$/i.test(p.owner) && /^[a-z0-9._-]+$/i.test(p.repository) &&
    safeSegment(p.repository) && (!p.branch || p.branch.split('/').every(safeSegment)) &&
    (!p.remoteDirectory || p.remoteDirectory.split('/').every(safeSegment))
}
function allowed(p: ImageRemoteProfile, target: string) {
  return target.split('/').every(safeSegment) && (!p.remoteDirectory || target.startsWith(p.remoteDirectory + '/'))
}
export function publicImageLink(repo: Repository, file: string) {
  check(!repo.private && hash.test(repo.commit) && allowed(repo.profile, file))
  const url = buildRemoteImageUrl({ profile: { ...repo.profile, urlStrategy:'raw' }, branch:repo.commit, path:file })
  if (!url) throw Error('REMOTE_PATH_INVALID')
  return url
}
export function permanentLink(repo: Repository, file: string) {
  check(hash.test(repo.commit) && allowed(repo.profile, file))
  return 'https://github.com/' + repositoryName(repo.profile) + '/blob/' + repo.commit + '/' + encodeRepoPath(file).replace(/[()]/g, c => c === '(' ? '%28' : '%29')
}
/** Resolve a document URL only to an already approved branch or pinned commit. Never fetch the URL itself. */
export function locateRepositoryImage(raw: string, repos: Repository[], scope?: 'gallery') {
  check(!/[\\\x00-\x20]|%5c|(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(raw))
  if (scope) check(validateRemoteImageUrl(raw).ok)
  else check(!/[?#]|%2f/i.test(raw))
  const url = new URL(raw)
  check(url.protocol === 'https:' && !url.username && !url.password && !url.port)
  const matches: { repo: Repository; file: string }[] = []
  for (const repo of repos) {
    const api = scope && url.hostname === 'api.github.com'
    const page = url.hostname === 'github.com'
    if (!api && !page && url.hostname !== 'raw.githubusercontent.com') continue
    const prefix = (api ? '/repos/' : '/') + repositoryName(repo.profile) + '/'
    const base = url.pathname.slice(0, prefix.length)
    if (scope ? base.toLowerCase() !== prefix.toLowerCase() : base !== prefix) continue
    let rest = url.pathname.slice(prefix.length)
    if (api) {
      const refs = url.searchParams.getAll('ref')
      if (!rest.startsWith('contents/') || refs.length !== 1 || refs[0] !== repo.branch) continue
      rest = rest.slice('contents/'.length)
    } else {
      if (page) {
        if (!rest.startsWith('blob/') && !(scope && rest.startsWith('raw/'))) continue
        rest = rest.slice(rest.indexOf('/') + 1)
      }
      // Encoded separators belong only to a complete, explicitly approved branch.
      const slash = rest.indexOf('/')
      if (slash < 0) continue
      if (scope && decodeURIComponent(rest.slice(0, slash)) === repo.branch) rest = rest.slice(slash + 1)
      else {
        if (/%2f/i.test(rest)) continue
        const decoded = decodeURIComponent(rest)
        const ref = (scope ? [repo.branch] : [repo.branch, repo.commit]).find(s => decoded.startsWith(s + '/'))
        if (!ref) continue
        rest = rest.split('/').slice(ref.split('/').length).join('/')
      }
    }
    if (/%2f/i.test(rest)) continue
    const file = decodeURIComponent(rest)
    if (repo.profile.remoteDirectory && !file.startsWith(repo.profile.remoteDirectory + '/')) continue
    permanentLink(repo, file)
    matches.push({ repo, file })
  }
  check(matches.length === 1)
  return matches[0]
}
export function shareIndex(destination: Repository, files: RemoteItem[]) {
  check(files.length && files.length <= 64 && destination.writable)
  const links = files.map((item, i) => {
    check(!item.repo.private || destination.private)
    return '- [' + (item.kind === 'image' ? '图片' : '文档') + ' ' + (i + 1) + '](' + permanentLink(item.repo, item.path) + ')'
  })
  return '# 墨章分享清单\n\n打开链接仍需原仓库的访问权限。\n\n' + links.join('\n') + '\n'
}

/** No caller-supplied endpoint, ref or secret. Never follow a redirect or return signed download URLs. */
export class GitHubResources {
  constructor(private credentials: ImageCredentialStore, private signal: AbortSignal,
    private current: () => void, private request = githubContentsRequest, private cli: boolean | 'anonymous' = false,
    private gallery = false) {}
  private async call(profile: ImageRemoteProfile, suffix: string, write:ContentsWrite = {},
    effect?: () => void | Promise<void>, maxBytes?: number) {
    check(validProfile(profile))
    const writing = !!(write.create || write.update || write.remove)
    if (this.cli === 'anonymous' && writing) throw Error('REMOTE_READ_ONLY')
    const input = { path: suffix === '/user' && !writing ? '/user' : '/repos/' + repositoryName(profile) + suffix, signal: this.signal, ...write, maxBytes }
    for (let attempt = 0; ; attempt++) {
      this.current()
      check(!this.signal.aborted)
      let token: string | undefined
      if (this.cli === 'anonymous') token = ''
      else if (!this.cli) {
        const auth = await this.credentials.read(resolveCredentialReferenceId(profile))
        if (!auth.ok || !auth.secret) throw Error('GITHUB_AUTH')
        token = auth.secret
      }
      this.current()
      if (effect) { await effect(); this.current() }
      check(!this.signal.aborted)
      let response
      try {
        response = token === undefined ? await cliRequest(input) : await this.request({ ...input, token })
      } catch (error) {
        if (this.signal.aborted) throw Error(writing ? 'GITHUB_WRITE_UNKNOWN' : 'CANCELLED')
        const transient = error instanceof Error && ['GITHUB_NETWORK_ERROR', 'GITHUB_TIMEOUT'].includes(error.message)
        if (writing && transient) throw Error('GITHUB_WRITE_UNKNOWN')
        if (writing || attempt || !transient || this.signal.aborted) throw error
      }
      if (this.signal.aborted) throw Error(writing ? 'GITHUB_WRITE_UNKNOWN' : 'CANCELLED')
      this.current()
      if (response) {
        const { status } = response
        if (status < 400) return response
        if (status === 429 || (status === 403 && response.limited)) throw Error('GITHUB_LIMIT')
        if (status === 401) throw Error('GITHUB_AUTH')
        if (status === 403) throw Error(writing ? 'REMOTE_READ_ONLY' : 'GITHUB_READ_DENIED')
        if (status === 404) throw Error(!suffix ? 'GITHUB_REPOSITORY' : suffix.startsWith('/branches/') ? 'GITHUB_BRANCH' : 'GITHUB_RESOURCE')
        if (writing && (status === 409 || status === 422)) throw Error('REMOTE_CONFLICT')
        if (writing) throw Error('GITHUB_WRITE_UNKNOWN')
        if (![502, 503, 504].includes(status)) throw Error('ACCESS_UNVERIFIED')
        if (attempt) throw Error('GITHUB_NETWORK_ERROR')
      }
      // One retry, reads only. Recheck both the grant and the credential before sending it.
      await new Promise<void>(resolve => {
        const finish = () => { clearTimeout(timer); this.signal.removeEventListener('abort', finish); resolve() }
        const timer = setTimeout(finish, 250)
        this.signal.addEventListener('abort', finish, { once: true })
      })
    }
  }
  async account(profile: ImageRemoteProfile) {
    const response = await this.call(profile, '/user')
    const id = record(response.json).id
    check(response.status === 200 && Number.isSafeInteger(id) && Number(id) > 0)
    return Number(id)
  }
  async repository(profile: ImageRemoteProfile): Promise<Repository> {
    if (this.gallery && profile.visibility === 'private') throw Error('GALLERY_NOT_PUBLIC')
    const res = await this.call(profile, '')
    const meta = record(res.json)
    if (this.gallery && (meta.private !== false || meta.visibility !== 'public')) throw Error('GALLERY_NOT_PUBLIC')
    check(res.status === 200 && typeof meta.private === 'boolean' && Number.isSafeInteger(meta.id) &&
      String(meta.full_name).toLowerCase() === repositoryName(profile).toLowerCase() &&
      (meta.private ? meta.visibility === 'private' : meta.visibility === 'public'))
    if (profile.visibility && profile.visibility !== meta.visibility) throw Error('VISIBILITY_CHANGED')
    const branch = profile.branch || String(meta.default_branch ?? '')
    check(branch.split('/').every(safeSegment))
    const head = await this.call(profile, '/branches/' + encodeURIComponent(branch))
    const data = record(head.json), commit = String(record(data.commit).sha)
    const tree = String(record(record(record(data.commit).commit).tree).sha)
    check(head.status === 200 && data.name === branch && hash.test(commit) && hash.test(tree))
    return { profile, branch, private: meta.private as boolean, id: Number(meta.id), commit, tree,
      writable: this.cli !== 'anonymous' && !!meta.permissions && record(meta.permissions).push === true && meta.archived === false }
  }
  async recheck(repo: Repository) {
    if (repo.account && await this.account(repo.profile) !== repo.account) throw Error('GITHUB_AUTH')
    const now = await this.repository(repo.profile)
    if (repo.account) now.account = repo.account
    check(now.id === repo.id && now.branch === repo.branch && now.private === repo.private)
    const proof = repo[directoryProof]
    if (proof && proof.root === now.tree && proof.path === now.profile.remoteDirectory) now[directoryProof] = proof
    return now
  }
  // The Contents API may dereference a symlink. Resolve every segment through the
  // pinned Git tree and admit only real directories and regular blobs.
  private trees = new Map<string, Record<string, unknown>[]>()
  private async tree(repo: Repository, sha: string) {
    check(hash.test(sha))
    const key = repo.id + ':' + sha
    const cached = this.trees.get(key)
    if (cached) return cached
    const response = await this.call(repo.profile, '/git/trees/' + sha, undefined, undefined, 4 * 1024 * 1024)
    const data = record(response.json)
    if (response.status !== 200 || data.sha !== sha || data.truncated !== false || !Array.isArray(data.tree) || data.tree.length > 4096)
      throw Error('ACCESS_UNVERIFIED')
    const entries = data.tree.map(record)
    this.trees.set(key, entries)
    return entries
  }
  private async directory(repo: Repository, dir: string, createLeaf = false, createNested = false) {
    let sha = repo.tree
    const proof = repo[directoryProof]
    if (proof && proof.root === repo.tree && proof.path === dir) return this.tree(repo, proof.sha)
    const parts=dir ? dir.split('/') : []
    for (const [i,part] of parts.entries()) {
      const entry = (await this.tree(repo, sha)).find(e => e.path === part)
      // Only a pinned, writable private target may start its final subdirectory.
      // Parents, existing entries, listing and updates still require a real tree.
      if (!entry && createNested && repo.writable && !this.gallery &&
          i >= (repo.profile.remoteDirectory ? repo.profile.remoteDirectory.split('/').length : 0)) return []
      if (!entry && createLeaf && repo.private && repo.writable && dir===repo.profile.remoteDirectory &&
          i>0 && i===parts.length-1) return []
      if (!entry) throw Error('GITHUB_DIRECTORY')
      if (entry.type !== 'tree' || entry.mode !== '040000') throw Error('ACCESS_UNVERIFIED')
      sha = String(entry.sha)
    }
    const entries = await this.tree(repo,sha)
    if ((this.gallery || repo.account) && dir === repo.profile.remoteDirectory) repo[directoryProof] = { root: repo.tree, path: dir, sha }
    return entries
  }
  async checkDirectory(repo: Repository) {
    await this.directory(repo,repo.profile.remoteDirectory)
  }
  /** One pinned directory; reject truncated responses rather than presenting a partial gallery. */
  async browse(repo: Repository, dir: string) {
    check(dir === repo.profile.remoteDirectory || allowed(repo.profile, dir))
    const folders: string[] = [], files: RemoteItem[] = []
    for (const entry of await this.directory(repo, dir)) {
      const name = String(entry.path), file = dir ? dir + '/' + name : name
      if (!safeSegment(name) || name.includes('/') || name.startsWith('.') || !allowed(repo.profile, file)) continue
      if (entry.type === 'tree' && entry.mode === '040000') { folders.push(name); continue }
      if (entry.type !== 'blob' || !['100644','100755'].includes(String(entry.mode)) || !hash.test(String(entry.sha)) || !Number.isSafeInteger(entry.size)) continue
      const kind = /[.](md|mdown|markdown)$/i.test(file) ? 'markdown' : /[.](?:png|jpe?g|gif|webp|svg|bmp)$/i.test(file) ? 'image' : null
      if (kind) files.push({ repo, path: file, blob: String(entry.sha), size: Number(entry.size), kind })
    }
    return { folders, files }
  }
  async list(repo: Repository): Promise<RemoteItem[]> {
    const pending = [repo.profile.remoteDirectory], results: RemoteItem[] = []
    for (let i = 0; i < pending.length; i++) {
      check(pending.length <= 32)
      const sub = pending[i], { files, folders } = await this.browse(repo, sub)
      check(results.length + files.length <= 512)
      results.push(...files)
      for (const name of folders) pending.push(sub ? sub + '/' + name : name)
    }
    return results
  }
  async read(repo: Repository, file: string, expected?: string) {
    check(allowed(repo.profile,file) && hash.test(repo.commit))
    const parts = file.split('/'), name = parts.pop()
    const entry = (await this.directory(repo,parts.join('/'))).find(e => e.path === name)
    check(entry?.type === 'blob' && ['100644','100755'].includes(String(entry.mode)))
    if (this.gallery) {
      if (repo.private) throw Error('GALLERY_NOT_PUBLIC')
      const blob = String(entry?.sha), size = Number(entry?.size)
      check(hash.test(blob) && (!expected || expected === blob) && Number.isSafeInteger(size) && size > 0 && size <= 8 * 1024 * 1024)
      const link = publicImageLink(repo, file)
      this.current()
      const result = await fetchRemoteImage(globalThis.fetch, link, size, this.signal)
      this.current()
      if (!result.ok || result.bytes.length !== size || gitBlob(result.bytes) !== blob) throw Error('PUBLIC_IMAGE_UNVERIFIED')
      return { bytes: Buffer.from(result.bytes.buffer, result.bytes.byteOffset, size), blob }
    }
    if (entry?.size === 0 && /[.]md$/i.test(file)) {
      const bytes = Buffer.alloc(0), blob = gitBlob(bytes)
      check(entry.sha === blob && (!expected || expected === blob))
      return { bytes, blob }
    }
    const response = await this.call(repo.profile, '/contents/' + encodeRepoPath(file) + '?ref=' + repo.commit, undefined, undefined, 2 * 1024 * 1024)
    const data = record(response.json), blob = String(data.sha)
    check(response.status === 200 && data.type === 'file' && data.path === file && entry?.sha === blob && hash.test(blob) && (!expected || expected === blob) && !data.target && !data.submodule_git_url)
    const bytes = await repositoryBytes(data, async id => {
      const raw = await this.call(repo.profile, '/git/blobs/' + id, undefined, undefined, 13 * 1024 * 1024)
      check(raw.status === 200)
      return raw.json
    })
    return { bytes, blob }
  }
  /** Read only the exact destination. A failed read must never be treated as permission to create. */
  async copyImage(repo: Repository, file: string, bytes: Buffer, beforeWrite: () => Promise<void>) {
    check(allowed(repo.profile, file) && bytes.length && bytes.length <= 8 * 1024 * 1024)
    const parts = file.split('/'), name = parts.pop()
    const entry = (await this.directory(repo, parts.join('/'))).find(e => e.path === name)
    if (entry) {
      if (entry.type !== 'blob' || entry.size !== bytes.length) throw Error('REMOTE_CONFLICT')
      const saved = await this.read(repo, file, String(entry.sha))
      if (!sameBytes(saved.bytes, bytes)) throw Error('REMOTE_CONFLICT')
      return { blob: saved.blob, reused: true }
    }
    if (!repo.writable) throw Error('REMOTE_READ_ONLY')
    const saved = await this.create(repo, file, bytes, beforeWrite, true)
    return { blob: saved.blob, reused: false }
  }
  async create(repo: Repository, file: string, bytes: Buffer, effect: () => void | Promise<void>, pinned = false,
    advance?:(saved:Repository,blob:string)=>void) {
    return this.put(repo,file,bytes,effect,pinned,undefined,advance)
  }
  async update(item:RemoteItem,bytes:Buffer,effect:()=>void|Promise<void>) {
    check(hash.test(item.blob))
    return this.put(item.repo,item.path,bytes,effect,true,item)
  }
  /** Document operations use an explicitly configured, public, non-gallery client. */
  async versions(repo:Repository,file:string,page:number) {
    check(!this.gallery && !repo.private && allowed(repo.profile,file) && hash.test(repo.commit) &&
      Number.isSafeInteger(page) && page > 0 && page <= 1000)
    const res = await this.call(repo.profile,'/commits?sha=' + repo.commit + '&path=' +
      encodeURIComponent(file) + '&per_page=20&page=' + page,{},undefined,2 * 1024 * 1024)
    const rows = res.json
    if (res.status !== 200 || !Array.isArray(rows) || rows.length > 20) throw Error('ACCESS_UNVERIFIED')
    return rows.map(row => {
      const data = record(row), commit = record(data.commit), tree = String(record(commit.tree).sha)
      const date = String(record(commit.committer).date)
      check(hash.test(String(data.sha)) && hash.test(tree) && Number.isFinite(Date.parse(date)) && typeof commit.message === 'string')
      return { commit:String(data.sha), tree, date, message:String(commit.message).slice(0,500) }
    })
  }
  async removeDocument(item:RemoteItem,effect:()=>void) {
    const { path:file,blob,repo } = item
    check(!this.gallery && !repo.private && item.kind === 'markdown' && /[.]md$/i.test(file) && hash.test(blob))
    const current = await this.recheck(repo)
    if (!current.writable) throw Error('REMOTE_READ_ONLY')
    if (current.commit !== repo.commit) throw Error('REMOTE_CONFLICT')
    await this.verifyTarget(current,file,item)
    const res = await this.call(current.profile,'/contents/' + encodeRepoPath(file),
      { remove:{ message:'Remove InkChapter document',branch:current.branch,sha:blob } },effect)
    const body = record(res.json), saved = record(body.commit)
    const commit = String(saved.sha), tree = String(record(saved.tree).sha)
    check(res.status === 200 && body.content === null && hash.test(commit) && hash.test(tree) && commit !== current.commit)
    const after = { ...current,commit,tree }
    // The final file in a directory may remove that directory from the Git tree.
    try { await this.verifyTarget(after,file) }
    catch (error) { if (!(error instanceof Error && error.message === 'GITHUB_DIRECTORY')) throw error }
    return after
  }
  async putDocumentResource(repo:Repository,file:string,bytes:Buffer,effect:()=>void,expected?:RemoteItem) {
    check(!this.gallery && !repo.private && repo.profile.visibility === 'public' &&
      /[.](md|png|jpe?g|gif|webp|bmp)$/i.test(file) &&
      (!expected || (expected.repo === repo && expected.path === file && hash.test(expected.blob))))
    return this.put(repo,file,bytes,effect,true,expected,undefined,true)
  }
  async verifyTarget(repo:Repository,file:string,expected?:RemoteItem,nested = false) {
    check(allowed(repo.profile,file))
    const parts = file.split('/'), name = parts.pop()
    const entry = (await this.directory(repo,parts.join('/'),!expected,nested)).find(e => e.path === name)
    if (!expected) return check(!entry)
    check(entry?.type === 'blob' && entry.mode === '100644' && entry.sha === expected.blob && entry.size === expected.size)
  }
  private async put(repo:Repository,file:string,bytes:Buffer,effect:()=>void|Promise<void>,pinned:boolean,expected?:RemoteItem,advance?: (saved:Repository,blob:string)=>void,documentResource = false) {
    const current = await this.recheck(repo)
    check((!pinned || current.commit === repo.commit) && current.writable && allowed(current.profile, file) && (bytes.length || (documentResource && /[.]md$/i.test(file))) && bytes.length <= 8 * 1024 * 1024)
    const target = '/contents/' + encodeRepoPath(file)
    await this.verifyTarget(current,file,expected,documentResource)
    const payload = { branch:current.branch,content:bytes.toString('base64') }
    const created = await this.call(current.profile,target,expected ?
      { update:{ ...payload,message:'Update InkChapter resource',sha:expected.blob } } :
      { create:{ ...payload,message:'Add InkChapter resource' } },effect)
    check(created.status === (expected ? 200 : 201))
    const body = record(created.json), commit = String(record(body.commit).sha), blob = String(record(body.content).sha)
    check(hash.test(commit) && hash.test(blob))
    const tree = String(record(record(body.commit).tree).sha)
    check(hash.test(tree))
    const saved = { ...current, commit, tree }
    try {
      const result = await this.read(saved, file, blob)
      check(sameBytes(result.bytes, bytes))
    } catch (error) {
      // The write has a commit and blob receipt. Never retry it as a failed upload.
      if (this.gallery) throw Error('PUBLIC_UPLOAD_UNVERIFIED')
      throw error
    }
    if (advance) {
      const parents = record(body.commit).parents
      check(pinned && commit !== current.commit && Array.isArray(parents) && parents.length === 1 && record(parents[0]).sha === current.commit)
      advance(saved,blob)
    }
    if (documentResource) check(blob === gitBlob(bytes))
    return { saved, link: this.gallery ? publicImageLink(saved, file) : permanentLink(saved, file), blob }
  }
}
