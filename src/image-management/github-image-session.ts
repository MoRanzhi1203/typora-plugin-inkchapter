import { GitHubResources, locateRepositoryImage } from './github-resources'
import type { RemoteItem, Repository } from './github-resources'
import type { ImageRemoteProfile } from './image-settings'
import type { ImageCredentialStore } from './image-credential-store'
import { readLocal } from './image-inline'
import { inspect, single } from './image-validation'
import { fetchRemoteImage } from './image-remote-fetch'
import type { ImageSettings } from './image-settings'
import { buildRemoteImageUrl } from './image-remote-index'

/** Local choice, bound to this window and the exact saved profile. No credential or response cache. */
export class GitHubImageSession {
  readonly readLocal = readLocal
  private readonly connected = new Map<string, Repository & { cli: boolean }>()
  private readonly lifetime = new AbortController()
  constructor(private readonly store: ImageCredentialStore, private readonly profiles: () => ImageRemoteProfile[],
    private readonly invalidate?: () => void) {}

  dispose() { this.lifetime.abort(); this.connected.clear(); this.invalidate?.() }
  disconnect(profile: ImageRemoteProfile) { if (this.connected.delete(profile.remoteProfileId)) this.invalidate?.() }
  private current(profile: ImageRemoteProfile) {
    return !this.lifetime.signal.aborted && this.profiles().some(p => p.enabled && JSON.stringify(p) === JSON.stringify(profile))
  }
  selected(profile: ImageRemoteProfile) {
    const repo = this.connected.get(profile.remoteProfileId)
    return repo && this.current(profile) && JSON.stringify(repo.profile) === JSON.stringify(profile) ? repo : undefined
  }
  async connect(profile: ImageRemoteProfile, accept: (repo: Repository) => boolean, cli = true, signal = this.lifetime.signal) {
    const check = () => { if (signal.aborted || !this.current(profile)) throw Error('SOURCE_CHANGED') }
    check()
    const api = new GitHubResources(this.store, signal, check, undefined, cli)
    const repo = await api.repository(profile)
    await api.checkDirectory(repo)
    check()
    if (!accept(repo)) return false
    check()
    for (const saved of this.connected.values()) if (!this.current(saved.profile)) this.disconnect(saved.profile)
    this.connected.set(profile.remoteProfileId, { ...repo, cli })
    return true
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
    return saved.bytes.equals(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)) ? '已同步' : '内容不同'
  }
  async upload(repo: Repository, file: string, bytes: Buffer, beforeWrite: () => Promise<void>, signal?: AbortSignal, current?: () => boolean) {
    const api = this.access(repo, signal, current)
    const head = await api.recheck(repo)
    const profile = { ...head.profile, urlStrategy: 'raw' as const }
    const link = buildRemoteImageUrl({ profile, branch: head.branch, path: file })
    if (!link) throw Error('REMOTE_PATH_INVALID')
    return { link, ...await api.copyImage(head, file, bytes, beforeWrite) }
  }
  destination(settings: ImageSettings) {
    if (!settings.enabled || settings.uploadService !== 'github') return
    const profile = settings.remoteProfiles.find(p => p.enabled && (!settings.defaultRemoteProfileId || p.remoteProfileId === settings.defaultRemoteProfileId))
    return profile && this.selected(profile)
  }
  async readSelected(url: string, signal: AbortSignal, current: () => boolean) {
    const target = this.match(url)
    if (target) return this.read(target, signal, current)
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
    const repo = await api.recheck(target.repo)
    const { bytes } = await api.read(repo, target.file, target.blob)
    return inspect(bytes)
  }
}
