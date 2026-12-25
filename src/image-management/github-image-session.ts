import { createHash } from 'crypto'
import { resolveCredentialReferenceId } from './image-credential-store'
import { GitHubResources, locateRepositoryImage } from './github-resources'
import type { RemoteItem, Repository } from './github-resources'
import type { ImageRemoteProfile } from './image-settings'
import type { ImageCredentialStore } from './image-credential-store'
import { readLocal } from './image-inline'
import { inspect, sameBytes, single } from './image-validation'
import { fetchRemoteImage, verifyPublicImage } from './image-remote-fetch'
import type { ImageSettings } from './image-settings'
import { buildRemoteImageUrl } from './image-remote-index'

type Connection = Repository & { cli: boolean; remembered: boolean }
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const key = (p: ImageRemoteProfile) => 'gallery-' + digest(p.remoteProfileId)
const scope = (p: ImageRemoteProfile, root: string) => digest([1, root, p.remoteProfileId, p.provider, p.owner, p.repository,
  p.branch, p.remoteDirectory, p.visibility, resolveCredentialReferenceId(p)])
export const connectivityError = (e: unknown) => e instanceof Error && ['GITHUB_NETWORK_ERROR','GITHUB_TIMEOUT'].includes(e.message)

/** A grant is a local choice of account and repository, never a GitHub credential. */
export class GitHubImageSession {
  readonly readLocal = readLocal
  private readonly connected = new Map<string, Connection>()
  private readonly saved = new Map<string, Connection>()
  private readonly stored = new Set<string>()
  private readonly revisions = new Map<string, number>()
  private readonly lifetime = new AbortController()
  private writes = Promise.resolve()
  constructor(private readonly store: ImageCredentialStore, private readonly profiles: () => ImageRemoteProfile[],
    private readonly invalidate?: () => void,
    private readonly grants?: { store: ImageCredentialStore; root: string; notify: (message: string) => void }) {}

  dispose() { this.lifetime.abort(); this.connected.clear(); this.saved.clear(); this.stored.clear(); this.invalidate?.() }
  get canRemember() { return this.grants?.store.backend === 'windows-dpapi' }
  get hasPrivate() { return this.saved.size > 0 || [...this.connected.values()].some(repo => repo.private) }
  remembered(profile: ImageRemoteProfile) { return this.stored.has(profile.remoteProfileId) }
  private begin(profile: ImageRemoteProfile, signal: AbortSignal) {
    const id = profile.remoteProfileId, version = (this.revisions.get(id) ?? 0) + 1
    this.revisions.set(id, version)
    return () => {
      if (this.revisions.get(id) !== version || signal.aborted || !this.current(profile)) throw Error('SOURCE_CHANGED')
    }
  }
  private persist(profile: ImageRemoteProfile, repo?: Connection, check?: () => void) {
    const grants = this.grants
    if (!grants) return Promise.resolve(!repo)
    const task = this.writes.then(async () => {
      check?.()
      const id = key(profile)
      if (!repo) return (await grants.store.delete(id)).ok
      const { account, branch, cli, commit } = repo
      const data = JSON.stringify({ scope: scope(profile, grants.root), account, branch, cli, commit, id: repo.id })
      if (!(await grants.store.write(id, data)).ok) return false
      try { check?.() } catch (error) { await grants.store.delete(id); throw error }
      return true
    })
    this.writes = task.then(() => {}, () => {})
    return task
  }
  async disconnect(profile: ImageRemoteProfile) {
    const id = profile.remoteProfileId
    this.revisions.set(id, (this.revisions.get(id) ?? 0) + 1)
    this.connected.delete(id)
    this.saved.delete(id)
    this.invalidate?.()
    const ok = await this.persist(profile)
    if (ok) this.stored.delete(id)
    else this.grants?.notify('本窗口已断开，但本机授权未能删除，请重试。')
    return ok
  }
  async restore() {
    const grants = this.grants
    if (!grants || !this.canRemember) return
    for (const profile of this.profiles()) {
      const id = profile.remoteProfileId
      if (!this.current(profile) || profile.visibility === 'public' || this.revisions.has(id)) continue
      const check = this.begin(profile, this.lifetime.signal)
      try {
        const result = await grants.store.read(key(profile))
        check()
        if (!result.ok) {
          if (result.code === 'CREDENTIAL_NOT_FOUND') continue
          throw Error('GITHUB_AUTH')
        }
        this.stored.add(id)
        const data = JSON.parse(result.secret)
        if (data.scope !== scope(profile, grants.root) || typeof data.cli !== 'boolean' || !Number.isSafeInteger(data.account) || data.account <= 0 ||
          !Number.isSafeInteger(data.id) || data.id <= 0 || typeof data.branch !== 'string' || !data.branch || !/^[a-f0-9]{40}$/.test(data.commit)) throw Error('GITHUB_AUTH')
        const saved = { profile, id: data.id, branch: data.branch, account: data.account, commit: data.commit,
          private: true, writable: false, tree: '', cli: data.cli, remembered: true }
        this.saved.set(id, saved)
        const api = new GitHubResources(this.store, this.lifetime.signal, check, undefined, saved.cli)
        const repo = await api.recheck(saved)
        await api.checkDirectory(repo)
        check()
        this.connected.set(id, { ...repo, cli: saved.cli, remembered: true })
      } catch (e) {
        try { check() } catch { continue }
        if (!connectivityError(e)) {
          this.saved.delete(id)
          grants.notify(profile.owner + '/' + profile.repository + '：无法恢复私有图库，请检查账号与访问权限后重新连接。')
        } else grants.notify('GitHub 暂时不可达，仅显示本稿已固定的离线图片。')
      }
      this.invalidate?.()
    }
  }
  private current(profile: ImageRemoteProfile) {
    return !this.lifetime.signal.aborted && this.profiles().some(p => p.enabled && JSON.stringify(p) === JSON.stringify(profile))
  }
  selected(profile: ImageRemoteProfile) {
    const repo = this.connected.get(profile.remoteProfileId)
    return repo && this.current(profile) && JSON.stringify(repo.profile) === JSON.stringify(profile) ? repo : undefined
  }
  async connect(profile: ImageRemoteProfile, accept: (repo: Repository) => boolean, cli = true,
    signal = this.lifetime.signal, remember = false) {
    const check = this.begin(profile, signal)
    check()
    const api = new GitHubResources(this.store, signal, check, undefined, cli)
    const repo = await api.repository(profile)
    if (repo.private) repo.account = await api.account(profile)
    await api.checkDirectory(repo)
    check()
    if (!accept(repo)) return false
    check()
    const id = profile.remoteProfileId
    const connection = { ...repo, cli, remembered: remember && repo.private }
    if (!await this.persist(profile, connection.remembered ? connection : undefined, check)) throw Error('GALLERY_GRANT')
    check()
    if (connection.remembered) {
      this.stored.add(id)
      this.saved.set(id, connection)
    } else {
      this.stored.delete(id)
      this.saved.delete(id)
    }
    this.connected.set(id, connection)
    this.invalidate?.()
    return true
  }
  private galleryProfiles(url: string) {
    let link: URL
    try { link = new URL(url) } catch { return }
    if (link.protocol !== 'https:' || link.username || link.password || link.port ||
      !['raw.githubusercontent.com','github.com','api.github.com'].includes(link.hostname)) return
    const base = link.hostname === 'api.github.com' ? '/repos/' : '/'
    const pathname = link.pathname.toLowerCase()
    return this.profiles().filter(p => p.enabled && p.visibility !== 'public' &&
      pathname.startsWith((base + p.owner + '/' + p.repository + '/').toLowerCase()))
  }
  connectionFor(url: string) {
    if (this.match(url)) return
    const profiles = this.galleryProfiles(url) ?? []
    if (profiles.length === 1) return profiles[0]
  }
  private isPrivate(profile: ImageRemoteProfile) {
    if (profile.visibility === 'private') return true
    const id = profile.remoteProfileId
    const repo = this.connected.get(id) ?? this.saved.get(id)
    return !!repo?.private && JSON.stringify(repo.profile) === JSON.stringify(profile)
  }
  privateSource(url: string) {
    return !!this.galleryProfiles(url)?.some(profile => this.isPrivate(profile))
  }
  preview(url: string) {
    const repos = new Map([...this.saved, ...this.connected])
    try {
      const match = locateRepositoryImage(url, [...repos.values()].filter(repo => this.current(repo.profile)), 'gallery')
      if (match.repo.private) return match
    } catch { /* Unconfigured or ambiguous URLs are never fetched. */ }
  }
  private access(repo: Repository, signal: AbortSignal | undefined, current?: () => boolean) {
    const check = () => {
      if (this.selected(repo.profile) !== repo || signal?.aborted || current && !current()) throw Error('SOURCE_CHANGED')
    }
    check()
    return new GitHubResources(this.store, signal ?? this.lifetime.signal, check, undefined, this.selected(repo.profile)!.cli)
  }
  async verify(profile: ImageRemoteProfile, signal = this.lifetime.signal) {
    const selected = this.selected(profile)
    if (!selected) throw Error('ACCESS_UNVERIFIED')
    const api = this.access(selected, signal)
    const repo = await api.recheck(selected)
    await api.checkDirectory(repo)
    return repo
  }
  async browse(repo: Repository, parts: readonly string[], signal: AbortSignal, current: () => boolean) {
    const api = this.access(repo, signal, current)
    const head = await api.recheck(repo)
    const dir = [head.profile.remoteDirectory, ...parts].filter(Boolean).join('/')
    const { folders, files } = await api.browse(head, dir)
    return {
      folders, files: files.filter(f => f.kind === 'image'),
      // Only this open directory owns the pinned metadata. No shared response or image cache.
      preview: async (item: RemoteItem) => {
        if (!files.includes(item) || item.kind !== 'image' || item.size > single) throw Error('ACCESS_UNVERIFIED')
        return inspect((await api.read(head, item.path, item.blob)).bytes)
      },
    }
  }
  async compare(repo: Repository, file: string, bytes: Buffer, signal: AbortSignal, current: () => boolean) {
    const api = this.access(repo, signal, current)
    const head = await api.recheck(repo)
    const page = await api.browse(head, repo.profile.remoteDirectory)
    const entry = page.files.find(f => f.path === file)
    if (!entry) return '未找到对应文件'
    if (entry.size !== bytes.length) return '内容不同'
    const saved = await api.read(head, file, entry.blob)
    return sameBytes(saved.bytes, bytes) ? '已同步' : '内容不同'
  }
  async upload(repo: Repository, file: string, bytes: Buffer, beforeWrite: () => Promise<void>, signal?: AbortSignal, current?: () => boolean) {
    const api = this.access(repo, signal, current)
    const head = await api.recheck(repo)
    const profile = { ...head.profile, urlStrategy: 'raw' as const }
    const link = buildRemoteImageUrl({ profile, branch: head.branch, path: file })
    if (!link) throw Error('REMOTE_PATH_INVALID')
    if (head.private) throw Error('GALLERY_NOT_PUBLIC')
    const result = await api.copyImage(head, file, bytes, beforeWrite)
    await verifyPublicImage(link, bytes, !result.reused, signal ?? this.lifetime.signal)
    if (this.selected(repo.profile) !== repo || current && !current()) throw Error('SOURCE_CHANGED')
    return { link, ...result }
  }
  private defaultGallery(settings: ImageSettings) {
    if (!settings.enabled || settings.uploadService !== 'github') return
    return settings.remoteProfiles.find(p => p.enabled && (!settings.defaultRemoteProfileId || p.remoteProfileId === settings.defaultRemoteProfileId))
  }
  privateCloud(settings: ImageSettings) {
    const profile = this.defaultGallery(settings)
    return !!profile && this.isPrivate(profile)
  }
  destination(settings: ImageSettings) {
    const profile = this.defaultGallery(settings)
    return profile && this.selected(profile)
  }
  async readSelected(url: string, signal: AbortSignal, current: () => boolean) {
    if (this.privateSource(url)) throw Error('PRIVATE_CONVERSION')
    const fetched = await fetchRemoteImage(globalThis.fetch, url, single, signal)
    if (!fetched.ok || !current()) throw Error('远端图片不可用，请核对链接和图库授权')
    return inspect(Buffer.from(fetched.bytes.buffer, fetched.bytes.byteOffset, fetched.bytes.byteLength))
  }
  match(url: string) {
    const repos = [...this.connected.values()].filter(repo => this.selected(repo.profile) === repo)
    if (!repos.length) return
    try {
      return locateRepositoryImage(url, repos, 'gallery')
    } catch { return }
  }
  async read(target: { repo: Repository; file: string; blob?: string }, signal?: AbortSignal, current?: () => boolean) {
    const api = this.access(target.repo, signal, current)
    try {
      const repo = await api.recheck(target.repo)
      const { bytes } = await api.read(repo, target.file, target.blob)
      return inspect(bytes)
    } catch (error) {
      if (target.repo.private && this.selected(target.repo.profile) === target.repo && error instanceof Error &&
        ['GITHUB_AUTH','GITHUB_READ_DENIED','GITHUB_REPOSITORY','GITHUB_BRANCH','VISIBILITY_CHANGED'].includes(error.message)) {
        const id = target.repo.profile.remoteProfileId
        this.connected.delete(id)
        this.saved.delete(id)
        this.invalidate?.()
        this.grants?.notify('私有图库的账号或访问权限已变化，请重新连接。')
      }
      throw error
    }
  }
}
