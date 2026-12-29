import { computeHeadingReasonChipPlacement } from './document-heading-diagnostic-marker-v5-12'
import type { HeadingRect } from './document-heading-diagnostic-marker-v5-12'
import { HEADING_REASON_CHIP_BELOW_GAP_PX_V2 } from './document-diagnostic-heading-reason-chip-stability-v2'

/** A group stays outside #write. Only the empty screen-media block below the
 * matching native heading participates in flow. No editable nodes or inline
 * styles are added to the host's Markdown tree. */
export class HeadingBadgeLayout {
  private style?: HTMLStyleElement
  private frame?: number
  private root?: HTMLElement
  private resize?: ResizeObserver
  private changes?: MutationObserver
  private listeners?: AbortController
  private targets = new Set<HTMLElement>()
  private selectionHeading: Element | null = null

  constructor(private readonly repaint: () => void) {}

  private readonly schedule = (): void => {
    if (this.frame != null || !this.root) return
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined
      if (this.root?.isConnected) this.repaint()
      else this.clear()
    })
  }

  private bind(root: HTMLElement): void {
    this.clear()
    this.root = root
    const doc = root.ownerDocument
    const signal = (this.listeners = new AbortController()).signal
    const listen = (target: EventTarget, event: string) =>
      target.addEventListener(event, this.schedule, { capture: true, signal })
    for (const event of ['focusin', 'focusout', 'input', 'compositionupdate', 'compositionend']) listen(root, event)
    doc.addEventListener('selectionchange', () => {
      const anchor = doc.getSelection()?.anchorNode
      const heading = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest('h1,h2,h3,h4,h5,h6') ?? null
      if (heading || this.selectionHeading) this.schedule()
      this.selectionHeading = heading
    }, { signal })
    if (doc.defaultView) listen(doc.defaultView, 'resize')
    if (doc.fonts) listen(doc.fonts, 'loadingdone')
    if (typeof ResizeObserver !== 'undefined') {
      this.resize = new ResizeObserver(this.schedule)
      this.resize.observe(root)
    }
    this.changes = new MutationObserver(records => {
      if (records.some(r => r.target === doc.body || r.target === doc.documentElement ||
        r.target === root || (r.target instanceof Element ? r.target : r.target.parentElement)
          ?.closest('h1,h2,h3,h4,h5,h6'))) this.schedule()
    })
    this.changes.observe(root, { childList: true, subtree: true, characterData: true,
      attributeFilter: ['class', 'style', 'data-inkchapter-heading-number'] })
    for (const el of [doc.documentElement, doc.body]) this.changes.observe(el, { attributeFilter: ['class', 'style'] })
  }

  /** Measure intrinsic widths before deciding whether the group can stay inline.
   * A previously wrapped container must not masquerade as a smaller group. */
  place(chip: HTMLElement, line: HeadingRect, fragments: readonly HeadingRect[], block: HeadingRect, host: { left: number; width: number }, drawerLeft: number | null) {
    const gap = parseFloat(getComputedStyle(chip).columnGap) || 0
    const items = Array.from(chip.children)
    const width = items.reduce((sum, el) => {
      const label = el.firstElementChild
      const clipped = label ? Math.max(0, label.scrollWidth - label.clientWidth) : 0
      return sum + el.getBoundingClientRect().width + clipped
    }, 0) + gap * Math.max(0, items.length - 1)
    const placement = computeHeadingReasonChipPlacement({
      contentRects: [...fragments, line], headingRect: block,
      chipWidth: Math.ceil(width || chip.scrollWidth || 1),
      chipHeight: items[0]?.getBoundingClientRect().height || 24,
      editorLeft: block.left, editorRight: Math.min(block.right, host.width, window.innerWidth - host.left),
      drawerLeft: drawerLeft == null ? null : drawerLeft - host.left,
    })!
    const below = placement.placement === 'BELOW_LAST_LINE'
    chip.dataset.inkLayout = below ? 'below' : 'inline'
    const { left, top } = placement.rect
    chip.style.cssText = `position:absolute;left:${left}px;top:${top}px;max-width:${placement.maxWidthPx}px;`
    return placement
  }

  commit(records: Iterable<{ element?: HTMLElement; wrapper: HTMLElement }>): void {
    const next = new Set<HTMLElement>()
    const rules: string[] = []
    for (const { element, wrapper } of records) {
      if (!element?.isConnected || !wrapper.isConnected) continue
      const chip = wrapper.querySelector<HTMLElement>('.inkchapter-heading-diagnostic-reason')
      if (!chip) continue
      next.add(element)
      next.add(chip)
      const cid = element.getAttribute('cid')
      if (!cid || chip.dataset.inkLayout !== 'below') continue
      const height = Math.ceil(chip.getBoundingClientRect().height + HEADING_REASON_CHIP_BELOW_GAP_PX_V2 * 2)
      const selector = `#write > ${element.localName}[cid="${CSS.escape(cid)}"]::after`
      rules.push(`${selector}{content:"";display:block;position:static;height:${height}px;pointer-events:none}`)
    }
    const first = next.values().next().value
    const root = first?.closest<HTMLElement>('#write')
    if (!root) return this.clear()
    if (root !== this.root) this.bind(root)
    for (const el of this.targets) if (!next.has(el)) this.resize?.unobserve(el)
    for (const el of next) if (!this.targets.has(el)) this.resize?.observe(el)
    this.targets = next
    const css = rules.join('\n')
    if ((this.style?.textContent ?? '') === css) return
    if (!css) {
      this.style?.remove()
      this.style = undefined
    } else {
      if (!this.style) {
        this.style = root.ownerDocument.createElement('style')
        this.style.media = 'screen'
        this.style.dataset.inkchapterOwned = 'heading-badge-space'
        root.ownerDocument.head.appendChild(this.style)
      }
      this.style.textContent = css
    }
    this.schedule()
  }

  clear(): void {
    if (this.frame != null) cancelAnimationFrame(this.frame)
    this.frame = undefined
    this.listeners?.abort()
    this.listeners = undefined
    this.changes?.disconnect()
    this.changes = undefined
    this.resize?.disconnect()
    this.resize = undefined
    this.targets.clear()
    this.selectionHeading = null
    this.style?.remove()
    this.style = undefined
    this.root = undefined
  }
}
