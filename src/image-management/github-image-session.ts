import { GitHubResources, locateRepositoryImage } from './github-resources'
import type { RemoteItem, Repository } from './github-resources'
import type { ImageRemoteProfile } from './image-settings'
import type { ImageCredentialStore } from './image-credential-store'
import { readLocal } from './image-inline'
import { imageFormat, inspect, sameBytes, single } from './image-validation'
import { fetchRemoteImage, verifyPublicImage } from './image-remote-fetch'
import type { ImageSettings } from './image-settings'
import { buildRemoteImageUrl } from './image-remote-index'

type Connection = Repository & { cli: boolean | 'anonymous' }

/** Public galleries are connected explicitly for the lifetime of this window. */
export class GitHubImageSession {
  readonly readLocal = readLocal
  private readonly connected = new Map<string, Connection>()
  private readonly restricted = new Map<string, string>()
  private readonly revisions = new Map<string, number>()
  private readonly lifetime = new AbortController()
  constructor(private readonly store: ImageCredentialStore, private readonly profiles: () => ImageRemoteProfile[],
    private readonly invalidate?: () => void) {}

  dispose() { this.lifetime.abort(); this.connected.clear(); this.restricted.clear(); this.invalidate?.() }
  private begin(profile: ImageRemoteProfile, signal: AbortSignal) {
    const id = profile.remoteProfileId, version = (this.revisions.get(id) ?? 0) + 1
    this.revisions.set(id, version)
    return () => {
      if (this.revisions.get(id) !== version || signal.aborted || !this.current(profile)) throw Error('SOURCE_CHANGED')
    }
  }
  async disconnect(profile: ImageRemoteProfile) {
    const id = profile.remoteProfileId
    this.revisions.set(id, (this.revisions.get(id) ?? 0) + 1)
    this.connected.delete(id)
    this.invalidate?.()
    return true
  }
  private current(profile: ImageRemoteProfile) {
    return !this.lifetime.signal.aborted && this.profiles().some(p => p.enabled && JSON.stringify(p) === JSON.stringify(profile))
  }
  selected(profile: ImageRemoteProfile) {
    const repo = this.connected.get(profile.remoteProfileId)
    return repo && this.current(profile) && JSON.stringify(repo.profile) === JSON.stringify(profile) ? repo : undefined
  }
  async connect(profile: ImageRemoteProfile, accept: (repo: Repository) => boolean, cli: Connection['cli'] = true,
    signal = this.lifetime.signal) {
    const check = this.begin(profile, signal)
    check()
    if (profile.visibility === 'private') throw Error('GALLERY_NOT_PUBLIC')
    const id = profile.remoteProfileId
    const api = new GitHubResources(this.store, signal, check, undefined, cli, true)
    try {
      const repo = await api.repository(profile)
      check()
      if (repo.private) throw Error('GALLERY_NOT_PUBLIC')
      await api.checkDirectory(repo)
      check()
      if (!accept(repo)) return false
      check()
      this.restricted.delete(id)
      this.connected.set(id, { ...repo, cli })
      this.invalidate?.()
      return true
    } catch (error) {
      check()
      this.rejectRestricted(profile, error)
      throw error
    }
  }
  private rejectRestricted(profile: ImageRemoteProfile, error: unknown) {
    if (error instanceof Error && error.message === 'GALLERY_NOT_PUBLIC') {
      this.restricted.set(profile.remoteProfileId, JSON.stringify(profile))
      this.connected.delete(profile.remoteProfileId)
      this.invalidate?.()
    }
  }
  private galleryProfiles(url: string) {
    let link: URL
    try { link = new URL(url) } catch { return }
    if (link.protocol !== 'https:' || link.username || link.password || link.port ||
      !['raw.githubusercontent.com','github.com','api.github.com'].includes(link.hostname)) return
    const base = link.hostname === 'api.github.com' ? '/repos/' : '/'
    const pathname = link.pathname.toLowerCase()
    return this.profiles().filter(p =>
      pathname.startsWith((base + p.owner + '/' + p.repository + '/').toLowerCase()))
  }
  private isPrivate(profile: ImageRemoteProfile) {
    return profile.visibility === 'private' || this.restricted.get(profile.remoteProfileId) === JSON.stringify(profile)
  }
  privateSource(url: string) {
    return !!this.galleryProfiles(url)?.some(profile => this.isPrivate(profile))
  }
  private access(repo: Repository, signal: AbortSignal | undefined, current?: () => boolean) {
    const check = () => {
      if (this.selected(repo.profile) !== repo || signal?.aborted || current && !current()) throw Error('SOURCE_CHANGED')
    }
    check()
    return new GitHubResources(this.store, signal ?? this.lifetime.signal, check, undefined, this.selected(repo.profile)!.cli, true)
  }
  private async recheck(api: GitHubResources, repo: Repository) {
    try { return await api.recheck(repo) }
    catch (error) {
      if (this.selected(repo.profile) === repo) this.rejectRestricted(repo.profile, error)
      throw error
    }
  }
  async verify(profile: ImageRemoteProfile, signal = this.lifetime.signal) {
    const selected = this.selected(profile)
    if (!selected) throw Error('ACCESS_UNVERIFIED')
    const api = this.access(selected, signal)
    const repo = await this.recheck(api, selected)
    await api.checkDirectory(repo)
    return repo
  }
  async browse(repo: Repository, parts: readonly string[], signal: AbortSignal, current: () => boolean) {
    const api = this.access(repo, signal, current)
    const head = await this.recheck(api, repo)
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
    const head = await this.recheck(api, repo)
    const page = await api.browse(head, repo.profile.remoteDirectory)
    const entry = page.files.find(f => f.path === file)
    if (!entry) return '未找到对应文件'
    if (entry.size !== bytes.length) return '内容不同'
    const saved = await api.read(head, file, entry.blob)
    return sameBytes(saved.bytes, bytes) ? '已同步' : '内容不同'
  }
  async upload(repo: Repository, file: string, bytes: Buffer, beforeWrite: () => Promise<void>, signal?: AbortSignal, current?: () => boolean) {
    const api = this.access(repo, signal, current)
    const head = await this.recheck(api, repo)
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
    // fetchRemoteImage bounded and hashed this exact slice. Still inspect the payload, not its MIME header.
    const bytes = Buffer.from(fetched.bytes.buffer, fetched.bytes.byteOffset, fetched.bytes.byteLength)
    return {bytes, format:imageFormat(bytes), hash:fetched.sha256}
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
    const repo = await this.recheck(api, target.repo)
    const { bytes } = await api.read(repo, target.file, target.blob)
    return inspect(bytes)
  }
}
