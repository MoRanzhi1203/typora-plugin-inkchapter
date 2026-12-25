import { decodedDimensions } from './image-validation'
import { githubErrorMessage } from './github-connection-test'
import { connectivityError, type GitHubImageSession } from './github-image-session'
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

/** Visible images only. These object URLs are never added to the export selection. */
export class PrivateGalleryPreview {
  private observer?: IntersectionObserver
  private controller = new AbortController()
  private documentKey = ''
  private readonly ready = new Map<string, { blob: string; size: number }>()
  private readonly failed = new Set<string>()
  private readonly original = new Map<HTMLImageElement, { src: string | null; blob: string }>()
  private queue = Promise.resolve()
  private restore(img: HTMLImageElement) {
    const old = this.original.get(img)
    this.original.delete(img)
    if (!old || img.getAttribute('src') !== old.blob) return
    if (old.src === null) img.removeAttribute('src'); else img.setAttribute('src', old.src)
  }
  clear() {
    this.controller.abort()
    this.observer?.disconnect()
    for (const img of this.original.keys()) this.restore(img)
    for (const entry of this.ready.values()) URL.revokeObjectURL(entry.blob)
    this.ready.clear()
    this.failed.clear()
    this.documentKey = ''
    this.queue = Promise.resolve()
  }
  refresh(session: GitHubImageSession, key: string, current: () => boolean,
    offline: (url: string) => Promise<Loaded['image'] | undefined>, notify: (message: string) => void) {
    if (!key || !current() || !session.hasPrivate || typeof IntersectionObserver === 'undefined') return this.clear()
    if (this.documentKey !== key) {
      this.clear()
      this.documentKey = key
      this.controller = new AbortController()
    }
    const { signal } = this.controller
    const live = () => !signal.aborted && current()
    const source = (img: HTMLImageElement) => img.closest('#write .md-image')?.getAttribute('data-src')
    const visible = new Set<HTMLImageElement>()
    const render = async (img: HTMLImageElement, url: string) => {
      const valid = () => live() && img.isConnected && source(img) === url
      if (!valid() || !visible.has(img) || this.failed.has(url)) return
      const target = session.preview(url)
      if (!target) return
      let entry = this.ready.get(url)
      if (!entry) {
        if (this.ready.size + this.failed.size >= 32) return
        let blob: string | undefined
        try {
          let image: Loaded['image'] | undefined
          try {
            if (!session.selected(target.repo.profile)) throw Error('GITHUB_NETWORK_ERROR')
            image = await session.read(target, signal, valid)
          } catch (error) {
            if (!valid() || !connectivityError(error)) throw error
            image = await offline(url)
            if (!image) throw error
          }
          if (!valid()) return
          const size = image.bytes.length
          if ([...this.ready.values()].reduce((sum, item) => sum + item.size, size) > 32 * 1024 * 1024) {
            this.failed.add(url)
            return
          }
          blob = galleryObjectUrl(image)
          await decodedDimensions(blob, signal)
          if (!valid()) return
          entry = { blob, size }
          this.ready.set(url, entry)
          blob = undefined
        } catch (error) {
          if (valid()) {
            this.failed.add(url)
            if (this.failed.size === 1) notify(githubErrorMessage(error) ?? '私有图片未能显示，请检查图库连接和文件路径。')
          }
          return
        } finally { if (blob) URL.revokeObjectURL(blob) }
      }
      if (img.getAttribute('src') === entry.blob) return
      this.original.set(img, { src: img.getAttribute('src'), blob: entry.blob })
      img.setAttribute('src', entry.blob)
    }
    this.observer?.disconnect()
    this.observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const img = entry.target.querySelector('img')
        if (!img) continue
        const url = source(img)
        if (!entry.isIntersecting || !url) { visible.delete(img); continue }
        visible.add(img)
        this.queue = this.queue.then(() => render(img, url)).catch(() => {})
      }
    })
    const urls = new Set<string>()
    // Typora hides a broken img (display:none); its placeholder remains visible.
    for (const wrapper of document.querySelectorAll('#write .md-image[data-src^="https://"]')) {
      const url = wrapper.getAttribute('data-src')
      if (!url || !session.preview(url)) continue
      urls.add(url)
      this.observer.observe(wrapper)
    }
    for (const [img, old] of this.original) if (!img.isConnected || this.ready.get(source(img) ?? '')?.blob !== old.blob) this.restore(img)
    for (const [url, entry] of this.ready) if (!urls.has(url)) { URL.revokeObjectURL(entry.blob); this.ready.delete(url) }
    for (const url of this.failed) if (!urls.has(url)) this.failed.delete(url)
  }
}
