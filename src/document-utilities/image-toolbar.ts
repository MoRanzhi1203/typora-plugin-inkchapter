import { ImageEditSurface, imageIcon, positionImagePanel, type ImageEditSession } from './image-edit-surface'
import { resolveContentBlockTarget, resolveContentBlockTargetFromElement, type ContentBlockTarget } from './content-block-toolbar-target'
import { buildImageActions, type ImageActionAvailability } from './content-block-toolbar-image-actions'
import {
  clipEditorRect,
  computeImageToolbarPlacement,
} from './content-block-toolbar-image-placement'
import { bindButtonFocusGuard, iconSvg, CONTENT_TOOLBAR_CLASS, CONTENT_TOOLBAR_ATTR, FEEDBACK_RESET_MS, type ContentBlockToolbarCopyResult } from './toolbar-controls'
/** 图片操作条的稳定锚点：Typora 的 `.md-image` 包裹层（无则退回业务块）。 */
export const IMAGE_ANCHOR_CLASS = 'inkchapter-image-actions-anchor'
/** 图片被点击/选中时保持操作条可见。 */
export const IMAGE_SELECTED_CLASS = 'inkchapter-image-actions-selected'
/** 操作条可见状态（CSS 与测试共用）。 */
export const IMAGE_BAR_VISIBLE_ATTR = 'data-visible'
/** jsdom / 隐藏态下测不到 offsetWidth 时的保守尺寸。 */
const IMAGE_BAR_FALLBACK_WIDTH = 64
const IMAGE_BAR_FALLBACK_HEIGHT = 32
export type ImageAssetMenuDestination = 'project' | 'library' | 'offline' | 'custom'

function isPlainLeftClick(event: MouseEvent): boolean {
  return !event.button && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
}

/** 图片资产扩展动作（图名 + 下载）；缺省时保持原有复制菜单。 */
export interface ContentBlockToolbarImageAssetActions {
  begin?: (img: HTMLImageElement) => ImageEditSession
  managedCaptions?: boolean
  captionImage?: (caption: HTMLElement) => HTMLImageElement | null
  /** 当前可用的下载目标；用于决定菜单项显隐。 */
  downloadTargets?: () => ImageAssetMenuDestination[]
  /** 执行下载；replaceReference 仅在用户显式选择时传 true。 */
  download?: (input: {
    img: HTMLImageElement
    url: string
    destination: ImageAssetMenuDestination
    replaceReference: boolean
  }) => Promise<{ ok: boolean; message: string }>
}

export interface ImageToolbarOptions {
  actions: {
    copyText: (text: string) => Promise<ContentBlockToolbarCopyResult>
    copyImage: (img: HTMLImageElement | null) => Promise<ContentBlockToolbarCopyResult>
  }
  getEditorRoot: () => HTMLElement | null
  getDocumentKey?: () => string | null
  imageAssetActions?: ContentBlockToolbarImageAssetActions
  emitAudit?: (event: string, payload: Record<string, unknown>) => void
  /** 当前文档目录：用于把图片相对路径解析为“复制本地路径”的绝对路径。 */
  getDocumentDir?: () => string | null
}
/** 把剪贴板/资源错误码翻译成可理解的中文。 */
export function imageCopyFailureText(reason: string | null | undefined): string {
  switch (reason) {
    case 'IMAGE_ELEMENT_MISSING': return '未找到图片元素'
    case 'IMAGE_NOT_LOADED': return '图片尚未加载完成'
    case 'RESOURCE_UNRESOLVED': return '无法解析图片地址'
    case 'REMOTE_FETCH_FAILED': return '远程图片下载失败'
    case 'IMAGE_DECODE_FAILED': return '图片解码失败'
    case 'CANVAS_TAINTED': return '远程图片受跨域限制'
    case 'CANVAS_UNAVAILABLE': return '当前环境无法绘制图片'
    case 'CLIPBOARD_UNAVAILABLE': return '剪贴板不可用'
    case 'CLIPBOARD_WRITE_FAILED': return '剪贴板写入失败'
    case 'CLIPBOARD_VERIFY_FAILED': return '剪贴板校验失败'
    case 'CLIPBOARD_ITEM_UNAVAILABLE': return '当前环境不支持图片剪贴板'
    case 'UNKNOWN_ERROR': return '未知错误'
    default: return reason ? String(reason) : '未知错误'
  }
}

/** 图片加载失败：已完成加载但没有任何像素。 */
export function isImageLoadFailed(img: HTMLImageElement | null): boolean {
  if (!img) return false
  return img.complete === true && (img.naturalWidth === 0 || img.naturalHeight === 0)
}

const embeddedImage = '.md-image[data-is-data-src="true"] > img'
const payloadClass = 'inkchapter-image-payload'

// Typora puts HTML attributes in the same text run as src. Markdown may
// also include the title in the URL span. Only wrap the exact payload.
function foldImageData(img: Element): void {
  const url = img.getAttribute('src') ?? ''
  const header = /^data:image\/[^,]+,/i.exec(url)?.[0]
  if (!header || url.length <= header.length) return
  // Reference images keep the actual URL in a separate, editable definition.
  if (img.parentElement?.getAttribute('md-inline') === 'refimg') {
    img.closest('#write')?.querySelectorAll('.md-def-link > .md-def-url').forEach(def => {
      if (!def.childElementCount && def.textContent === url) foldPayload(def,header.length,url.length)
    })
    return
  }
  const meta = img.parentElement?.querySelector(':scope > .md-meta.md-before')
  const text = meta?.querySelector('.md-image-src-span') ?? meta
  if (!text || text.childElementCount || !text.firstChild) return
  const raw = text.textContent ?? ''
  const at = raw.indexOf(url)
  if (at < 0 || raw.indexOf(url, at + 1) !== -1) return

  foldPayload(text,at + header.length,at + url.length)
}

function foldPayload(text: Element, start: number, end: number): void {
  // Chromium splits long runs at 64 KiB. A Range spans those nodes without
  // replacing the editable tag or inserting placeholder text into Markdown.
  const range = text.ownerDocument.createRange()
  for (const node of Array.from(text.childNodes)) {
    if (!(node instanceof Text)) return
    if (start >= 0 && start < node.length) range.setStart(node, start)
    if (end <= node.length) {
      range.setEnd(node, end)
      const span = text.ownerDocument.createElement('span')
      span.className = payloadClass
      range.surroundContents(span)
      return
    }
    start -= node.length
    end -= node.length
  }
}

export class ImageToolbar {
  private surfaceDocumentKey: string | null = null
  private readonly imageBar: HTMLDivElement
  private readonly imageBtn: HTMLButtonElement
  private readonly imageMoreBtn: HTMLButtonElement
  private readonly imageFeedback: HTMLSpanElement
  private readonly imageMenu: HTMLDivElement

  private mounted = false
  private disposed = false
  private boundRoot: HTMLElement | null = null
  private imageTarget: ContentBlockTarget | null = null
  private imageVisible = false
  private imageSession?: ImageEditSession
  private imageEditor?: ImageEditSurface
  private imageActions: ImageActionAvailability = { localPath: null, remoteUrl: null, markdown: null }
  private imageAnchorEl: HTMLElement | null = null
  private imageParent: HTMLElement | null = null
  private imageMenuOpen = false
  private imageFeedbackTimer: number | null = null
  private watchedImage: HTMLImageElement | null = null
  private imageSizeHandler: (() => void) | null = null
  private imagePositionRaf: number | null = null
  private resetTimers = new Map<HTMLElement, number>()
  private readonly onPointerDown: (ev: Event) => void

  constructor(
    private readonly root: HTMLElement,
    private readonly opts: ImageToolbarOptions,
  ) {
    const doc = root.ownerDocument ?? document

    // 图片：单实例操作条，挂在插件 overlay 根（`document.body` 下），绝不进入 `#write`，
    // 因此不会被 Typora 的 Markdown 序列化带进正文。
    this.imageBar = doc.createElement('div')
    this.imageBar.className = `${CONTENT_TOOLBAR_CLASS} ${CONTENT_TOOLBAR_CLASS}--image`
    this.imageBar.setAttribute(CONTENT_TOOLBAR_ATTR, 'true')
    this.imageBar.setAttribute('data-inkchapter-ui-root', 'document-utilities')
    this.imageBar.setAttribute('role', 'toolbar')
    this.imageBar.setAttribute('aria-label', '图片快捷操作')
    this.imageBar.setAttribute('contenteditable', 'false')
    this.imageBar.setAttribute(IMAGE_BAR_VISIBLE_ATTR, 'false')
    this.imageBtn = doc.createElement('button')
    this.imageBtn.type = 'button'
    this.imageBtn.className = `${CONTENT_TOOLBAR_CLASS}__btn ${CONTENT_TOOLBAR_CLASS}__btn--image-copy`
    this.imageBtn.setAttribute('data-action', 'copy-image')
    this.imageBtn.setAttribute('data-inkchapter-ui-root', 'document-utilities')
    this.imageBtn.setAttribute('aria-label', '复制图片')
    this.imageBtn.setAttribute('title', '复制图片')
    this.imageBtn.innerHTML = iconSvg('copy', `${CONTENT_TOOLBAR_CLASS}__icon`)
    this.imageBar.appendChild(this.imageBtn)
    bindButtonFocusGuard(this.imageBtn)
    this.imageBtn.addEventListener('click', (ev) => {
      ev.preventDefault()
      ev.stopPropagation()
      void this.copyImage()
    })

    this.imageFeedback = doc.createElement('span')
    this.imageFeedback.className = `${CONTENT_TOOLBAR_CLASS}__feedback`
    this.imageFeedback.setAttribute('role', 'status')
    this.imageFeedback.setAttribute('aria-live', 'polite')
    this.imageBar.appendChild(this.imageFeedback)

    this.imageMoreBtn = doc.createElement('button')
    this.imageMoreBtn.type = 'button'
    this.imageMoreBtn.className = `${CONTENT_TOOLBAR_CLASS}__btn ${CONTENT_TOOLBAR_CLASS}__btn--image-more`
    this.imageMoreBtn.setAttribute('data-action', 'more-image-actions')
    this.imageMoreBtn.setAttribute('data-inkchapter-ui-root', 'document-utilities')
    this.imageMoreBtn.setAttribute('aria-label', '更多图片操作')
    this.imageMoreBtn.setAttribute('title', '更多图片操作')
    this.imageMoreBtn.setAttribute('aria-haspopup', 'menu')
    this.imageMoreBtn.setAttribute('aria-expanded', 'false')
    this.imageMoreBtn.hidden = true
    this.imageMoreBtn.innerHTML = iconSvg('more', `${CONTENT_TOOLBAR_CLASS}__icon`)
    this.imageBar.appendChild(this.imageMoreBtn)
    bindButtonFocusGuard(this.imageMoreBtn)
    this.imageMoreBtn.addEventListener('click', (ev) => {
      ev.preventDefault()
      ev.stopPropagation()
      this.toggleImageMenu()
    })

    this.imageMenu = doc.createElement('div')
    this.imageMenu.className = `${CONTENT_TOOLBAR_CLASS}__menu`
    this.imageMenu.setAttribute('role', 'menu')
    this.imageMenu.setAttribute('data-inkchapter-ui-root', 'document-utilities')
    this.imageMenu.setAttribute('contenteditable', 'false')
    this.imageMenu.hidden = true
    this.imageBar.appendChild(this.imageMenu)
    this.onPointerDown = (ev) => this.handlePointerDown(ev)
  }

  // ── 生命周期 ───────────────────────────────────────────────

  mount(): void {
    if (this.mounted || this.disposed) return
    this.mounted = true
    document.addEventListener('pointerdown',this.onPointerDown,true)
    document.addEventListener('dblclick',this.onCaptionActivate,true)
    document.addEventListener('contextmenu',this.onCaptionActivate,true)
    document.addEventListener('mousedown',this.onNativeImageClick,true)
    document.addEventListener('click',this.onNativeImageClick,true)
    document.addEventListener('keydown',this.onImageKey,true)
    this.surfaceDocumentKey = this.documentKey()
    this.rebindEditorSurface()
  }
  rebindEditorSurface(): void {
    if (!this.mounted || this.disposed) return
    const root = this.opts.getEditorRoot()
    if (root === this.boundRoot) return
    this.unbindImages()
    this.boundRoot = root
    root?.addEventListener('load', this.onImageLoad, true)
    root?.querySelectorAll(embeddedImage).forEach(foldImageData)
  }
  private readonly onImageLoad = (event: Event) => {
    const img = event.target
    if (img instanceof HTMLImageElement && img.matches(embeddedImage)) foldImageData(img)
  }
  private unbindImages(): void {
    this.boundRoot?.removeEventListener('load', this.onImageLoad, true)
    this.boundRoot?.querySelectorAll(':is(.md-meta,.md-def-url) > .' + payloadClass + ', .md-image-src-span > .' + payloadClass).forEach(span => {
      span.replaceWith(...Array.from(span.childNodes))
    })
    this.boundRoot = null
  }
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.mounted = false
    document.removeEventListener('pointerdown',this.onPointerDown,true)
    document.removeEventListener('dblclick',this.onCaptionActivate,true)
    document.removeEventListener('contextmenu',this.onCaptionActivate,true)
    document.removeEventListener('mousedown',this.onNativeImageClick,true)
    document.removeEventListener('click',this.onNativeImageClick,true)
    document.removeEventListener('keydown',this.onImageKey,true)
    this.unbindImages()
    this.dropImageBar()
    if (this.imagePositionRaf !== null) {
      try { cancelAnimationFrame(this.imagePositionRaf) } catch { /* noop */ }
      this.imagePositionRaf = null
    }
    for (const id of this.resetTimers.values()) window.clearTimeout(id)
    this.resetTimers.clear()
  }
  resetForDocument(): void {
    this.surfaceDocumentKey = this.documentKey()
    this.dropImageBar()
  }
  syncGeometry(): void {
    if (this.disposed || !this.mounted) return
    if (this.documentKey() !== this.surfaceDocumentKey) this.resetForDocument()
    if (this.imageVisible && this.imageTarget) this.positionImageBar()
  }
  onEditorScroll(): void {
    if (!this.disposed && this.imageVisible && this.imageTarget) this.scheduleImagePosition()
  }
  isVisible(): boolean { return this.imageVisible }
  getActiveKey(): string | null { return this.imageTarget?.key ?? null }

  // ── 图片操作条（绑定图片容器，默认隐藏） ──────────────────────

  private async copyImage(): Promise<void> {
    const target = this.imageTarget
    if (!target) return
    const img = target.element as HTMLImageElement
    if (isImageLoadFailed(img)) {
      this.showImageFeedback('error', '图片加载失败，无法复制')
      this.opts.emitAudit?.('CONTENT-BLOCK-TOOLBAR-COPY-IMAGE', {
        decision: 'FAIL', reason: 'IMAGE_LOAD_FAILED', blockKey: target.key,
      })
      return
    }
    const btn = this.imageBtn
    btn.classList.add('is-loading')
    btn.disabled = true
    try {
      const result = await this.opts.actions.copyImage(img)
      if (this.disposed || this.imageTarget !== target) return
      if (result.ok && !result.verified) {
        this.showImageFeedback('notice', '已请求复制，无法核验剪贴板')
        btn.classList.remove('is-error', 'is-success')
        btn.title = '无法核验剪贴板'
      } else if (result.ok) {
        this.showImageFeedback('success', '已复制图片')
        btn.classList.remove('is-error')
        btn.classList.add('is-success')
        btn.setAttribute('title', '已复制图片（已校验）')
      } else {
        const message = imageCopyFailureText(result.reason)
        this.showImageFeedback('error', `复制失败：${message}`)
        btn.classList.remove('is-success')
        btn.classList.add('is-error')
        btn.setAttribute('title', `复制图片失败：${message}`)
      }
      this.opts.emitAudit?.('CONTENT-BLOCK-TOOLBAR-COPY-IMAGE', {
        decision: result.ok ? 'PASS' : 'FAIL',
        reason: result.reason ?? null,
        verified: result.verified === true,
        note: result.note ?? null,
        blockKey: target.key,
      })
    } catch (error) {
      if (this.disposed || this.imageTarget !== target) return
      this.showImageFeedback('error', '复制失败：未知错误')
      btn.classList.remove('is-success')
      btn.classList.add('is-error')
      this.opts.emitAudit?.('CONTENT-BLOCK-TOOLBAR-COPY-IMAGE', {
        decision: 'FAIL', reason: 'THREW', message: String(error), blockKey: target.key,
      })
    } finally {
      if (this.imageTarget === target && !this.disposed) this.resetImageCopy()
    }
  }

  private resetImageCopy(): void {
      const btn = this.imageBtn
      btn.disabled = false
      window.clearTimeout(this.resetTimers.get(btn))
      const timer = window.setTimeout(() => {
        this.resetTimers.delete(btn)
        btn.classList.remove('is-loading', 'is-success', 'is-error')
        this.updateImageButtonTitle()
      }, FEEDBACK_RESET_MS)
      this.resetTimers.set(btn, timer)
  }

  /** 操作条锚点：优先 Typora 的 `.md-image`（宽度贴合图片），否则退回业务块。 */
  private resolveImageAnchor(target: ContentBlockTarget): HTMLElement {
    const img = target.element
    const wrapper = img.closest<HTMLElement>('.md-image')
    return wrapper ?? target.block ?? img
  }

  /** Only a single replacement within the same surviving paragraph can inherit selection.
   * Never transfer a draft or use a document ordinal as identity. */
  private rebindDisconnectedImage(oldTarget: ContentBlockTarget): boolean {
    const root = this.boundRoot, parent = this.imageParent
    if (!parent || !root?.contains(parent) || parent === root) return false
    const images = parent.querySelectorAll<HTMLImageElement>('img')
    if (images.length !== 1) return false
    const replacement = images[0]
    const target = resolveContentBlockTargetFromElement(replacement, root)
    if (target?.kind !== 'image' || replacement.alt !== (oldTarget.element as HTMLImageElement).alt) return false
    if (this.imageSession && target.key !== oldTarget.key) return false
    const anchor = this.resolveImageAnchor(target)
    if (this.imageAnchorEl && this.imageAnchorEl !== anchor) {
      this.imageAnchorEl.classList.remove(IMAGE_ANCHOR_CLASS, IMAGE_SELECTED_CLASS)
    }
    this.imageAnchorEl = anchor
    anchor.classList.add(IMAGE_ANCHOR_CLASS)
    anchor.classList.add(IMAGE_SELECTED_CLASS)
    this.closeImageMenu()
    this.startImageSession(replacement)
    this.imageTarget = target
    this.imageParent = anchor.parentElement
    if (this.imageBar.parentElement !== this.root) this.root.appendChild(this.imageBar)
    this.updateImageActions()
    this.updateImageBarState(replacement)
    this.watchImageSize(replacement)
    this.positionImageBar()
    this.imageBar.setAttribute(IMAGE_BAR_VISIBLE_ATTR, 'true')
    this.opts.emitAudit?.('CONTENT-BLOCK-TOOLBAR-IMAGE-REBOUND', {
      reason: 'DISCONNECTED_IMAGE_REPLACED',
      keyMatched: target.key === oldTarget.key,
    })
    return true
  }

  private startImageSession(img: HTMLImageElement): void {
    this.imageEditor?.dispose()
    this.imageEditor = undefined
    this.imageSession = undefined
    try {
      const session = this.opts.imageAssetActions?.begin?.(img)
      if (!session) return
      this.imageSession = session
      this.imageEditor = new ImageEditSurface(img,this.imageBar,session,()=>this.scheduleImagePosition(),
        ()=>this.dropImageBar(),message=>this.showImageFeedback('error',message),
        (label,text)=>void this.copyImageText(label,text))
    } catch { this.showImageFeedback('error','无法确认此引用，仅可复制') }
  }

  private showImageBar(target: ContentBlockTarget): void {
    const anchor = this.resolveImageAnchor(target)
    if (this.imageAnchorEl !== anchor) {
      this.releaseImageAnchor()
      this.imageAnchorEl = anchor
      anchor.classList.add(IMAGE_ANCHOR_CLASS, IMAGE_SELECTED_CLASS)
    }
    // P0: 操作条/菜单必须挂在插件 overlay 根，绝不能进入 Typora 可编辑图片段落。
    // overlay 根是 position:fixed 全视口层，left/top 使用视口坐标。
    if (this.imageBar.parentElement !== this.root) this.root.appendChild(this.imageBar)
    this.imageTarget = target
    this.imageVisible = true
    this.startImageSession(target.element as HTMLImageElement)
    this.imageParent = anchor.parentElement
    this.updateImageActions()
    this.updateImageBarState(target.element as HTMLImageElement)
    this.watchImageSize(target.element as HTMLImageElement)
    // 先按图片真实边界定位，再显示，避免出现“先显示在块右侧再跳回”的闪烁。
    this.positionImageBar()
    this.imageBar.setAttribute(IMAGE_BAR_VISIBLE_ATTR, 'true')
  }

  /**
   * 以**实际图片矩形**为参照，写入 overlay 根内的 left/top。
   * overlay 根是 position:fixed;inset:0 的全视口层，因此 left/top 即视口坐标；
   * 滚动时由 onEditorScroll 以单帧 rAF 重新定位，不使用轮询。
   */
  private positionImageBar(): void {
    const target = this.imageTarget
    const anchor = this.imageAnchorEl
    if (!target || !anchor || !this.imageBar.isConnected) return
    const img = target.element as HTMLImageElement
    if (!img.isConnected) {
      // 上传成功会重建图片节点：先按稳定身份找替代节点并继续显示，
      // 找不到替代节点才隐藏，避免“上传完成后工具栏消失”。
      if (this.rebindDisconnectedImage(target)) return
      this.dropImageBar()
      return
    }
    if (document.body.classList.contains('typora-sourceview-on') || (this.imageSession && !this.imageSession.current())) {
      this.dropImageBar()
      return
    }
    const anchorRect = anchor.getBoundingClientRect()
    const imageRect = img.getBoundingClientRect()
    const rootRect = this.root.getBoundingClientRect()
    const root = this.opts.getEditorRoot()
    const rawEditor = (root?.closest('content, #content') ?? root)?.getBoundingClientRect() ?? anchorRect
    const viewportWidth = window.innerWidth || rawEditor.right || 1024
    const viewportHeight = window.innerHeight || rawEditor.bottom || 768
    const editorRect = clipEditorRect(rawEditor, viewportWidth, viewportHeight)
    const offscreen = !editorRect.width || !editorRect.height ||
      imageRect.bottom <= editorRect.top || imageRect.top >= editorRect.bottom ||
      imageRect.right <= editorRect.left || imageRect.left >= editorRect.right
    this.imageBar.style.visibility = offscreen ? 'hidden' : ''
    if (offscreen) {
      this.imageBar.removeAttribute('data-bar-clipped')
      return
    }
    // Keep the slider anchored during preview, even across layout thresholds.
    if (this.imageEditor?.slidingWidth) {
      this.imageEditor.position(imageRect,editorRect)
      this.clipImageBar(this.imageBar.getBoundingClientRect(), editorRect)
      return
    }
    const room = Math.max(editorRect.right - imageRect.right, imageRect.left - editorRect.left)
    this.imageBar.dataset.compact = String(editorRect.width < 540 || (room < 270 && room >= 174))
    this.imageBar.style.maxWidth = Math.max(1,editorRect.width - 4)+'px'
    const placement = computeImageToolbarPlacement({
      imageRect,
      // overlay 根作为定位坐标系；其 left/top 通常为 0，但仍按真实矩形换算。
      anchorRect: {
        left: rootRect.left,
        top: rootRect.top,
        right: rootRect.right,
        bottom: rootRect.bottom,
        width: rootRect.width,
        height: rootRect.height,
      },
      editorRect,
      barWidth: this.imageBar.offsetWidth || IMAGE_BAR_FALLBACK_WIDTH,
      barHeight: this.imageBar.offsetHeight || IMAGE_BAR_FALLBACK_HEIGHT,
    })
    this.imageBar.setAttribute('data-placement', placement.mode)
    this.imageBar.style.left = `${placement.left}px`
    this.imageBar.style.top = `${placement.top}px`
    this.imageEditor?.position(imageRect,editorRect)
    if (this.imageMenuOpen) positionImagePanel(this.imageMenu,this.imageBar,editorRect)
    // 运行时定位取证：以视口坐标记录“图片边缘 → 操作条边缘”的真实间距。
    // 每次定位只读一次几何（非滚动路径、非轮询）。
    const barRect = this.imageBar.getBoundingClientRect()
    this.clipImageBar(barRect, editorRect)
    const measuredGap = placement.mode === 'right'
      ? barRect.left - imageRect.right
      : placement.mode === 'left'
        ? imageRect.left - barRect.right
        : null
    this.opts.emitAudit?.('CONTENT-BLOCK-TOOLBAR-IMAGE-PLACEMENT', {
      mode: placement.mode,
      gap: placement.gap,
      measuredGapPx: measuredGap === null ? null : Math.round(measuredGap * 10) / 10,
      topDeltaPx: Math.round((barRect.top - imageRect.top) * 10) / 10,
      imageWidth: Math.round(imageRect.width),
      blockWidth: Math.round(anchorRect.width),
      barWidth: Math.round(barRect.width),
    })
  }

  private clipImageBar(bar: DOMRect, editor: ReturnType<typeof clipEditorRect>): void {
    // One clip for the bar and its fixed descendants (selection, grip and menus).
    // Negative insets preserve the visible image beyond the bar's own bounds.
    const edges = [editor.top - bar.top, bar.right - editor.right, bar.bottom - editor.bottom, editor.left - bar.left]
    this.imageBar.style.clipPath = 'inset(' + edges.map(n => n + 'px').join(' ') + ')'
    this.imageBar.toggleAttribute('data-bar-clipped', bar.bottom <= editor.top || bar.top >= editor.bottom)
  }

  /** 图片异步加载完成后尺寸会变化：只监听这一次 load/error，不做轮询。 */
  private watchImageSize(img: HTMLImageElement): void {
    if (this.watchedImage === img) return
    this.unwatchImageSize()
    this.watchedImage = img
    this.imageSizeHandler = () => {
      if (this.disposed || this.imageTarget?.element !== img) return
      this.updateImageBarState(img)
      this.positionImageBar()
    }
    img.addEventListener('load', this.imageSizeHandler)
    img.addEventListener('error', this.imageSizeHandler)
  }

  private unwatchImageSize(): void {
    const img = this.watchedImage
    const handler = this.imageSizeHandler
    if (img && handler) {
      img.removeEventListener('load', handler)
      img.removeEventListener('error', handler)
    }
    this.watchedImage = null
    this.imageSizeHandler = null
  }

  /** 计算当前图片可用的“更多操作”，没有资源的项不渲染。 */
  private updateImageActions(): void {
    const target = this.imageTarget
    if (!target) {
      this.imageActions = { localPath: null, remoteUrl: null, markdown: null }
      this.imageMoreBtn.hidden = true
      return
    }
    const img = target.element as HTMLImageElement
    const wrapper = img.closest<HTMLElement>('.md-image')
    const meta = wrapper?.querySelector<HTMLElement>('.md-meta')?.textContent ?? null
    let baseDir: string | null = null
    try {
      baseDir = this.opts.getDocumentDir?.() ?? null
    } catch {
      baseDir = null
    }
    this.imageActions = buildImageActions({
      src: img.getAttribute('src'),
      dataSrc: wrapper?.getAttribute('data-src') ?? null,
      alt: img.getAttribute('alt') ?? meta,
      baseDir,
    })
    const canDownload = !!this.imageActions.remoteUrl && !!this.opts.imageAssetActions?.download
    const canName = !!this.imageEditor
    this.imageMoreBtn.hidden = !(this.imageActions.localPath
      || this.imageActions.remoteUrl
      || this.imageActions.markdown
      || canDownload
      || canName)
    if (this.imageMoreBtn.hidden) this.closeImageMenu()
  }

  private updateImageBarState(img: HTMLImageElement): void {
    const failed = isImageLoadFailed(img)
    this.imageBtn.disabled = failed
    this.imageBtn.setAttribute('aria-disabled', failed ? 'true' : 'false')
    this.imageBtn.classList.toggle('is-error', failed)
    this.imageBtn.setAttribute('title', failed ? '图片加载失败，无法复制原图' : '复制图片')
    this.imageBtn.setAttribute('aria-label', failed ? '图片加载失败，无法复制原图' : '复制图片')
    if (this.imageMoreBtn.hidden) this.closeImageMenu()
  }

  private updateImageButtonTitle(): void {
    const img = this.imageTarget?.element as HTMLImageElement | undefined
    if (img && isImageLoadFailed(img)) {
      this.imageBtn.setAttribute('title', '图片加载失败，无法复制原图')
      return
    }
    this.imageBtn.setAttribute('title', '复制图片')
  }

  private showImageFeedback(kind: 'success' | 'notice' | 'error', text: string): void {
    if (this.imageFeedbackTimer !== null) {
      window.clearTimeout(this.imageFeedbackTimer)
      this.imageFeedbackTimer = null
    }
    this.imageFeedback.textContent = text
    this.imageFeedback.classList.toggle('is-success', kind === 'success')
    this.imageFeedback.classList.toggle('is-error', kind === 'error')
    this.imageBar.setAttribute('data-feedback', kind)
    // 反馈文字会改变按钮条宽度，重新按图片边界校正位置。
    this.positionImageBar()
    this.imageFeedbackTimer = window.setTimeout(() => {
      this.imageFeedbackTimer = null
      this.clearImageFeedback()
    }, FEEDBACK_RESET_MS)
  }

  private clearImageFeedback(): void {
    if (this.imageFeedbackTimer !== null) {
      window.clearTimeout(this.imageFeedbackTimer)
      this.imageFeedbackTimer = null
    }
    this.imageFeedback.textContent = ''
    this.imageFeedback.classList.remove('is-success', 'is-error')
    this.imageBar.removeAttribute('data-feedback')
    this.positionImageBar()
  }

  private toggleImageMenu(): void {
    if (this.imageMenuOpen) this.closeImageMenu()
    else this.openImageMenu()
  }

  private openImageMenu(): void {
    const actions = this.imageActions
    this.imageMenu.textContent = ''
    if (this.imageEditor && !this.imageEditor.finish()) return
    const session = this.imageSession
    const selected = this.imageTarget
    const addItem = (label: string, run: () => void, icon = 'copy', checked?: boolean): void => {
      const item = (this.imageBar.ownerDocument ?? document).createElement('button')
      item.type = 'button'
      item.className = `${CONTENT_TOOLBAR_CLASS}__menu-item`
      item.setAttribute('role', 'menuitem')
      item.setAttribute('aria-label',label)
      if (icon === 'info' && this.imageMenu.childElementCount) item.dataset.divider = ''
      item.append(imageIcon(label.includes('下载') ? 'transfer' : icon),label)
      if (checked !== undefined) {
        item.setAttribute('role','menuitemcheckbox'); item.setAttribute('aria-checked',String(checked))
      }
      bindButtonFocusGuard(item)
      item.addEventListener('click', (ev) => {
        ev.preventDefault()
        ev.stopPropagation()
        if (selected !== this.imageTarget || (session && !session.current())) { this.dropImageBar(); return }
        this.closeImageMenu()
        try { run() } catch (e) { this.showImageFeedback('error',(e as Error).message) }
      })
      this.imageMenu.appendChild(item)
    }
    const assetActions = this.opts.imageAssetActions
    const img = this.imageTarget?.element as HTMLImageElement | undefined
    this.imageEditor?.menu(addItem)
    if (assetActions?.download && actions.remoteUrl && img && (session?.writable() ?? !assetActions.begin)) {
      const targets = assetActions.downloadTargets?.() ?? ['project']
      const run = async (
        destination: ImageAssetMenuDestination,
        replaceReference: boolean,
        successText: string,
      ): Promise<void> => {
        const result = await assetActions.download!({
          img,
          url: actions.remoteUrl as string,
          destination,
          replaceReference,
        })
        if (selected !== this.imageTarget || this.disposed) return
        this.showImageFeedback(result.ok ? 'success' : 'error', result.ok ? successText : result.message)
      }
      if (targets.includes('project')) {
        addItem('下载图片', () => run('project', false, '图片已下载'))
        addItem('下载并替换为本地引用', () => run('project', true, '已下载并替换为本地引用'))
      }
      if (targets.includes('library')) {
        addItem('下载到全局图库', () => run('library', false, '已下载到全局图库'))
      }
      if (targets.includes('offline')) {
        addItem('下载到离线区', () => run('offline', false, '已下载到离线区'))
      }
      if (targets.includes('custom')) {
        addItem('选择目录下载…', () => run('custom', false, '图片已下载'))
      }
    }
    if (actions.localPath) {
      addItem('复制本地路径', () => this.copyImageText('本地路径', actions.localPath as string))
    }
    if (actions.remoteUrl) {
      addItem('复制云端链接', () => this.copyImageText('云端链接', actions.remoteUrl as string))
    }
    if (session?.markdown || actions.markdown) {
      addItem('复制 Markdown 引用', () => this.copyImageText('Markdown 引用', session?.markdown || actions.markdown as string))
    }
    if (this.imageMenu.childElementCount === 0) {
      this.closeImageMenu()
      return
    }
    this.imageMenuOpen = true
    this.imageMenu.hidden = false
    this.imageMoreBtn.setAttribute('aria-expanded', 'true')
    this.positionImageBar()
    this.imageMenu.querySelector('button')?.focus({preventScroll:true})
  }

  private closeImageMenu(): void {
    this.imageMenuOpen = false
    this.imageMenu.replaceChildren()
    this.imageMenu.hidden = true
    this.imageMoreBtn.setAttribute('aria-expanded', 'false')
  }

  private async copyImageText(label: string, text: string): Promise<void> {
    const selected = this.imageTarget
    try {
      const result = await this.opts.actions.copyText(text)
      if (this.disposed || selected !== this.imageTarget) return
      if (result.ok && !result.verified) {
        this.showImageFeedback('notice', '已请求复制，无法核验剪贴板')
      } else if (result.ok) {
        this.showImageFeedback('success', `已复制${label}`)
      } else {
        this.showImageFeedback('error', `复制${label}失败：${imageCopyFailureText(result.reason)}`)
      }
    } catch {
      if (!this.disposed && selected === this.imageTarget) this.showImageFeedback('error', `复制${label}失败：未知错误`)
    }
  }

  dropImageBar(): void {
    if (!this.imageVisible && !this.imageAnchorEl) return
    if (this.imagePositionRaf !== null) {
      try { cancelAnimationFrame(this.imagePositionRaf) } catch { /* noop */ }
      this.imagePositionRaf = null
    }
    this.closeImageMenu()
    this.imageVisible = false
    this.imageTarget = null
    this.imageBar.setAttribute(IMAGE_BAR_VISIBLE_ATTR, 'false')
    this.releaseImageAnchor()
    this.clearImageFeedback()
    const timer = this.resetTimers.get(this.imageBtn)
    if (timer != null) window.clearTimeout(timer)
    this.resetTimers.delete(this.imageBtn)
    this.imageBtn.classList.remove('is-loading','is-success','is-error')
  }

  /** 从当前图片容器移除操作条与锚点类；图片本身不受影响。 */
  private releaseImageAnchor(): void {
    this.imageEditor?.dispose()
    this.imageEditor = this.imageSession = undefined
    this.imageActions = {localPath:null,remoteUrl:null,markdown:null}
    this.unwatchImageSize()
    const anchor = this.imageAnchorEl
    this.imageAnchorEl = null
    this.imageParent = null
    if (!anchor) {
      this.imageBar.remove()
      return
    }
    anchor.classList.remove(IMAGE_ANCHOR_CLASS, IMAGE_SELECTED_CLASS)
    // 操作条属于插件 overlay 根：隐藏时移除，重新显示时再挂回根；
    // 任何情况下都不把 UI 放回文档流。
    this.imageBar.remove()
  }

  /** 滚动时只做一帧重新定位，跟随图片可视锚点；不轮询、不新增观察器。 */
  private scheduleImagePosition(): void {
    if (this.imagePositionRaf !== null) return
    try {
      this.imagePositionRaf = requestAnimationFrame(() => {
        this.imagePositionRaf = null
        if (!this.disposed && this.imageVisible && this.imageTarget) this.positionImageBar()
      })
    } catch {
      this.imagePositionRaf = null
      this.positionImageBar()
    }
  }

  // ── 事件 ───────────────────────────────────────────────────

  openImageEditor(img: HTMLImageElement, caption?: HTMLElement): void {
    if (this.disposed || !img.isConnected || !this.boundRoot?.contains(img) || document.body.classList.contains('typora-sourceview-on')) return
    const target = resolveContentBlockTargetFromElement(img,this.boundRoot)
    if (target?.kind !== 'image') return
    if (this.imageTarget?.element !== img) {
      if (this.imageEditor && !this.imageEditor.finish()) return
      this.dropImageBar()
      this.showImageBar(target)
    }
    this.closeImageMenu()
    if (caption) this.imageEditor?.open('name',caption)
    else this.openImageMenu()
  }

  private readonly onImageKey = (event: KeyboardEvent) => {
    if (!this.imageVisible || event.isComposing) return
    if (event.key === 'Escape') {
      if (this.imageMenuOpen) { this.closeImageMenu(); this.imageMoreBtn.focus({preventScroll:true}) }
      else if (!this.imageEditor?.escape()) this.dropImageBar()
      event.preventDefault(); event.stopPropagation()
    } else if (event.key === 'Tab' && !this.imageBar.style.visibility && !this.imageBar.hasAttribute('data-bar-clipped') &&
        !this.imageBar.contains(event.target as Node) && !event.shiftKey) {
      const first = this.imageBar.querySelector<HTMLButtonElement>('button:not([disabled]):not([hidden])')
      if (first) { event.preventDefault(); first.focus({preventScroll:true}) }
    } else if (this.imageMenuOpen && ['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
      const items = Array.from(this.imageMenu.querySelectorAll('button'))
      const at = items.indexOf(document.activeElement as HTMLButtonElement)
      const next = event.key==='Home'?0:event.key==='End'?items.length-1:(at+(event.key==='ArrowDown'?1:-1)+items.length)%items.length
      items[next]?.focus(); event.preventDefault(); event.stopPropagation()
    }
  }

  private readonly onNativeImageClick = (e: MouseEvent) => {
    if (e.target !== this.imageTarget?.element || !isPlainLeftClick(e) || !e.detail) return
    if (e.detail > 1) { this.dropImageBar(); return }
    if ((e.target as HTMLImageElement).naturalWidth) { e.preventDefault(); e.stopPropagation() }
  }

  private readonly onCaptionActivate = (event: MouseEvent) => {
    if (!(event.target instanceof Element)) return
    if (event.type === 'contextmenu' ? event.button !== 2 : !isPlainLeftClick(event)) return
    this.handleCaption(event, event.target)
  }

  private handleCaption(event: MouseEvent, el: Element): boolean {
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || this.opts.imageAssetActions?.managedCaptions) return false
    const link = el.closest('a.md-inner-link')
    const caption = el.closest<HTMLElement>('.inkchapter-caption-figure') ??
      (link?.getAttribute('title')?.split(':',2).join(':') === 'ic:figure'
        ? link.closest<HTMLElement>('.inkchapter-source-caption-figure') : null)
    if (!caption || !this.boundRoot?.contains(caption)) return false
    const image = this.opts.imageAssetActions?.captionImage?.(caption)
    if (!image) return false
    // Typora can deliver multiple contextmenu events for one right press.
    // Toggle on the press only; consume the menu without toggling again.
    event.preventDefault()
    event.stopPropagation()
    if (event.type === 'dblclick' || (event.type === 'pointerdown' && event.button === 2)) {
      this.openImageEditor(image, caption)
    }
    return true
  }

  private handlePointerDown(ev: Event): void {
    const e = ev as PointerEvent
    const el = e.target
    if (!(el instanceof Element)) return
    if (this.imageBar.contains(el)) {
      if (!this.imageMenu.contains(el) && !this.imageMoreBtn.contains(el)) this.closeImageMenu()
      if (el.closest('[data-action="copy-image"],[data-action="more-image-actions"],.ic-image-align') && this.imageEditor && !this.imageEditor.finish()) {
        e.preventDefault(); e.stopPropagation()
      }
      return
    }
    const plain = isPlainLeftClick(e)
    if ((plain || e.button === 2) && this.handleCaption(e, el)) return
    if (this.imageEditor && !this.imageEditor.finish()) {
      e.preventDefault(); e.stopPropagation(); return
    }
    this.dropImageBar()
    if (!plain || !(el instanceof HTMLImageElement) || !this.boundRoot?.contains(el)) return
    if (el.closest('a,dialog,[data-inkchapter-ui-root]')) return
    const target = resolveContentBlockTarget(el, this.boundRoot)
    if (target?.kind !== 'image') return
    if (el.naturalWidth) e.preventDefault()
    this.showImageBar(target)
  }

  private documentKey(): string | null {
    try {
      return this.opts.getDocumentKey?.() ?? null
    } catch {
      return null
    }
  }
}
