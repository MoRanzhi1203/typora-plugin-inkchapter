import { decodedDimensions } from './image-validation'
import type { GitHubImageSession } from './github-image-session'
import type { Repository } from './github-resources'
import { galleryObjectUrl } from './gallery-transfer'

interface Loaded {
  source: string
  url: string
  repo: Repository
  image: Awaited<ReturnType<GitHubImageSession['read']>>
}

/** An explicit, document-bound display selection. Never serialize object URLs or responses. */
export class GallerySelection {
  private readonly entries = new Map<string, Loaded>()
  private readonly restore: (() => void)[] = []
  private valid?: () => boolean
  get active() { return this.entries.size > 0 }
  clear() {
    for (const restore of this.restore.splice(0)) restore()
    for (const entry of this.entries.values()) URL.revokeObjectURL(entry.url)
    this.entries.clear()
    this.valid = undefined
  }
  async load(session: GitHubImageSession, selected: { url: string; element?: HTMLImageElement }[],
    signal: AbortSignal, current: () => boolean) {
    const plans = selected.map(item => ({ ...item, match: session.match(item.url) }))
    if (!plans.length || plans.length > 32 || plans.some(p => !p.match)) throw Error('请选择 1–32 处已连接图库的图片。')
    this.clear()
    const valid = () => !signal.aborted && current() && plans.every(({match}) => match && session.selected(match.repo.profile) === match.repo)
    const check = () => { if (valid !== this.valid || !valid()) throw Error('文稿或授权已变化。') }
    this.valid = valid
    let total = 0
    try {
      for (const plan of plans) {
        check()
        const source = new URL(plan.url).href
        if (this.entries.has(source)) continue
        const image = await session.read(plan.match!,signal,valid)
        check()
        total += image.bytes.length
        if (total > 32 * 1024 * 1024) throw Error('选择超过 32 MiB，请减少图片。')
        const url = galleryObjectUrl(image)
        this.entries.set(source,{ source, image, url, repo: plan.match!.repo })
        await decodedDimensions(url,signal)
        check()
      }
      for (const { url, element } of plans) {
        const tag = element?.closest('.md-image')
        if (!element?.isConnected || tag?.getAttribute('data-src') !== url) continue
        const previous = element.getAttribute('src'), blob = this.entries.get(new URL(url).href)!.url
        this.restore.push(() => {
          if (element.getAttribute('src') !== blob) return
          if (previous === null) element.removeAttribute('src'); else element.setAttribute('src', previous)
        })
        element.setAttribute('src', blob)
      }
      return this.entries.size
    } catch (error) { if (this.valid === valid) this.clear(); throw error }
  }
  lookup(src: string) {
    if (!this.valid?.()) { this.clear(); return }
    return src.startsWith('blob:') ? [...this.entries.values()].find(entry => entry.url === src) : this.entries.get(new URL(src).href)
  }
}
