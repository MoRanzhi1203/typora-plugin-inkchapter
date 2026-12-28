import { gitBlob, locateRepositoryImage, permanentLink } from '../image-management/github-resources'
import type { GitHubResources, Repository, RemoteItem } from '../image-management/github-resources'
import { checkPath, checkSize } from './model'
import type { ResourceStore, Revision } from './model'

const version = (item:RemoteItem) => ({ path:item.path, size:item.size, version:item.blob })
const join = (a:string,b:string) => [a,b].filter(Boolean).join('/')

/** A store is a short-lived, pinned view. Mutations advance only this view. */
export class GitHubStore implements ResourceStore {
  constructor(private api:GitHubResources, private repo:Repository, private current:()=>void,
    private historical = false) {
    if (repo.private || repo.profile.visibility !== 'public') throw Error('VISIBILITY_CHANGED')
    checkPath(repo.profile.remoteDirectory,true)
  }
  get capabilities() {
    const writable = !this.historical && this.repo.writable
    return { writable, remove:writable, history:true, atomicMove:false }
  }
  get head() { return this.repo.commit }
  get branch() { return this.repo.branch }
  get scope() { return String(this.repo.id) }
  private target(file:string) { return join(this.repo.profile.remoteDirectory,checkPath(file)) }
  link(file:string) { return permanentLink(this.repo,this.target(file)) }
  /** Resolve only this approved repository, root and current branch/commit. Never request the supplied URL. */
  imagePath(url:string) {
    let file:string
    try { file = locateRepositoryImage(url,[this.repo]).file } catch { return }
    if (!/\.(png|jpe?g|gif|webp|bmp)$/i.test(file)) return
    const root = this.repo.profile.remoteDirectory
    return checkPath(root ? file.slice(root.length+1) : file)
  }
  async list(directory:string) {
    const root = this.repo.profile.remoteDirectory
    const view = await this.api.browse(this.repo,join(root,checkPath(directory,true)))
    this.current()
    return { folders:view.folders, files:view.files.map(item => ({
      ...version(item), path:root ? item.path.slice(root.length+1) : item.path })) }
  }
  async stat(file:string) {
    checkPath(file)
    try {
      const result = await this.list(file.split('/').slice(0,-1).join('/'))
      return result.files.find(row => row.path === file)
    } catch (error) {
      if (!(error instanceof Error && error.message === 'GITHUB_DIRECTORY')) throw error
      // Confirm the configured root still exists before treating a child as absent.
      await this.api.checkDirectory(this.repo)
    }
  }
  async read(file:string, expected?:string) {
    const { bytes, blob } = await this.api.read(this.repo,this.target(file),expected)
    this.current()
    if (gitBlob(bytes) !== blob) throw Error('READBACK_FAILED')
    return bytes
  }
  private async match(file:string, expected:string):Promise<RemoteItem> {
    const item = await this.stat(file)
    if (!item || item.version !== expected) throw Error('REMOTE_CONFLICT')
    return { repo:this.repo, path:this.target(file), kind:/\.md$/i.test(file) ? 'markdown' : 'image',
      blob:expected, size:item.size }
  }
  async put(file:string, bytes:Buffer, expected?:string, guard?:()=>void) {
    if (!this.capabilities.writable) throw Error('REMOTE_READ_ONLY')
    checkSize(bytes.length)
    const existing = expected === undefined ? undefined : await this.match(file,expected)
    if (!existing && await this.stat(file)) throw Error('REMOTE_CONFLICT')
    const receipt = await this.api.putDocumentResource(this.repo,this.target(file),bytes,() => { this.current(); guard?.() },existing)
    this.repo = receipt.saved
    return { path:file, version:receipt.blob, size:bytes.length }
  }
  async remove(file:string, expected:string) {
    if (!this.capabilities.remove || !/\.md$/i.test(file)) throw Error('REMOTE_READ_ONLY')
    this.repo = await this.api.removeDocument(await this.match(file,expected),this.current)
  }
  private revisions = new Set<Revision>()
  async history(file:string, page = 1) {
    const rows = await this.api.versions(this.repo,this.target(file),page)
    for (const row of rows) this.revisions.add(Object.freeze(row))
    return rows
  }
  at(revision:Revision) {
    if (!this.revisions.has(revision)) throw Error('ACCESS_UNVERIFIED')
    return new GitHubStore(this.api,{ ...this.repo, commit:revision.commit, tree:revision.tree, writable:false },
      this.current,true)
  }
}
