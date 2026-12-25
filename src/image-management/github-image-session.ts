import { GitHubResources, locateRepositoryImage } from './github-resources'
import type { Repository } from './github-resources'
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
  constructor(private readonly store: ImageCredentialStore, private readonly profiles: () => ImageRemoteProfile[]) {}

  dispose() { this.lifetime.abort(); this.connected.clear() }
  disconnect(profile: ImageRemoteProfile) { this.connected.delete(profile.remoteProfileId) }
  private current(profile: ImageRemoteProfile) {
    return !this.lifetime.signal.aborted && this.profiles().some(p => p.enabled && JSON.stringify(p) === JSON.stringify(profile))
  }
  selected(profile: ImageRemoteProfile) {
    const repo = this.connected.get(profile.remoteProfileId)
    return repo && this.current(profile) && JSON.stringify(repo.profile) === JSON.stringify(profile) ? repo : undefined
  }
  async connect(profile: ImageRemoteProfile, accept: (repo: Repository) => boolean, cli = true) {
    const check = () => { if (!this.current(profile)) throw Error('SOURCE_CHANGED') }
    check()
    const api = new GitHubResources(this.store, this.lifetime.signal, check, undefined, cli)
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
  async verify(profile: ImageRemoteProfile) {
    const selected = this.selected(profile)
    if (!selected) throw Error('ACCESS_UNVERIFIED')
    const api = this.access(selected, this.lifetime.signal)
    const repo = await api.recheck(selected)
    await api.checkDirectory(repo)
    return repo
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
      const target = locateRepositoryImage(url, repos)
      // Never reinterpret a commit-pinned reference against a moving branch.
      if (new URL(url).pathname.includes('/' + target.repo.commit + '/')) return
      return target
    } catch { return }
  }
  async read(target: { repo: Repository; file: string }, signal?: AbortSignal, current?: () => boolean) {
    const api = this.access(target.repo, signal, current)
    const repo = await api.recheck(target.repo)
    const { bytes } = await api.read(repo, target.file)
    return inspect(bytes)
  }
}
