import { matchesNativeHeading } from '../infrastructure/native-heading-text'

/**
 * M04 native TOC projection.
 *
 * Typora renders `[TOC]` from the heading TEXT; a plugin projection is a CSS
 * pseudo-element (`data-inkchapter-heading-number`), so an unnumbered heading's
 * generated number never reaches the TOC. This controller decorates the
 * RENDERED TOC anchors with the SAME effective label the body/outline already
 * use — it never recomputes a number and never touches Markdown.
 *
 * Rules:
 *   - a source-numbered heading already carries its number in the TOC text, so
 *     its effective label is '' and this controller leaves it untouched;
 *   - only an unnumbered, eligible heading gets a prepended label span;
 *   - the link href / text / target are preserved;
 *   - idempotent: the span text is updated in place and stale spans are removed.
 */

export interface TocHeadingTarget {
  element: Element | null
  /** Effective projection label (`''` = the TOC text already owns the number). */
  label: string
  gap?: 'space' | 'none'
}

const TOC_CONTAINER_SELECTOR = '.md-toc, [mdtype="toc"], .table-of-contents'
const NATIVE_LINK = '.md-toc .md-toc-item[data-ref] > a.md-toc-inner:not([href])'
const TOC_NUMBER_CLASS = 'inkchapter-toc-number'
const TOC_HIDDEN_CLASS = 'inkchapter-toc-hidden'
const TOC_VISIBILITY_STYLE_ID = 'inkchapter-toc-visibility-style'
const TOC_APPLY_DEBOUNCE_MS = 120

export class TocNumberingController {
  private targets: TocHeadingTarget[] = []
  private observer: MutationObserver | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private projectedRoot: HTMLElement | null = null
  private started = false
  private lastAppliedSignature = ''
  private displayEnabled = true
  private numberingEnabled = true

  private readonly focusable = new Set<HTMLAnchorElement>()

  private releaseLink(link: HTMLAnchorElement): void {
    if (link.getAttribute('tabindex') === '0') link.removeAttribute('tabindex')
    this.focusable.delete(link)
  }

  private syncFocusableLinks(root: HTMLElement): void {
    for (const link of this.focusable) {
      if (!root.contains(link) || !link.matches(NATIVE_LINK) || !this.displayEnabled) this.releaseLink(link)
    }
    if (!this.displayEnabled || !this.started) return
    for (const link of root.querySelectorAll<HTMLAnchorElement>(NATIVE_LINK)) {
      if (link.hasAttribute('tabindex')) continue
      link.tabIndex = 0
      this.focusable.add(link)
    }
  }

  private readonly onLinkKey = (event: KeyboardEvent): void => {
    const link = event.target
    if (!(link instanceof HTMLAnchorElement) || !this.focusable.has(link) || document.activeElement !== link
      || !this.displayEnabled || event.isComposing || event.ctrlKey || event.altKey || event.metaKey
      || event.defaultPrevented || !link.matches(NATIVE_LINK)) return
    const root = this.getRoot()
    if (!root || root !== this.projectedRoot || !root.contains(link)) return
    // Typora otherwise handles Tab as a Markdown edit. Keep browser focus traversal.
    if (event.key === 'Tab') { event.stopImmediatePropagation(); return }
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    event.stopImmediatePropagation()
    const ref = link.parentElement?.dataset.ref
    if (!ref || event.repeat) return
    const matches = Array.from(root.querySelectorAll<HTMLElement>(':scope > :is(h1,h2,h3,h4,h5,h6)[cid]'))
      .filter(heading => heading.getAttribute('cid') === ref)
    if (matches.length === 1 && matchesNativeHeading(matches[0], this.linkTextWithoutNumber(link), 'toc')) {
      matches[0].scrollIntoView({ block: 'center' })
    }
  }

  constructor(private readonly getRoot: () => HTMLElement | null) {}

  /**
   * Hide only the rendered native TOC blocks. The `[TOC]` source and Typora's
   * DOM remain intact so users can restore them through settings or edit the
   * source directly. visibility preserves the host block's layout/caret map.
   */
  setDisplayEnabled(enabled: boolean): void {
    this.displayEnabled = enabled
    this.applyDisplay()
  }

  /** Disable only InkChapter's label projection; Typora's native TOC stays live. */
  setNumberingEnabled(enabled: boolean): void {
    this.numberingEnabled = enabled
    if (!enabled) this.removeNumberingSpans()
    else this.apply()
  }

  start(): void {
    if (this.started) return
    this.started = true
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return
    window.addEventListener('keydown', this.onLinkKey, true)
    this.observer = new MutationObserver(mutations => {
      if (!this.started) return
      for (const mutation of mutations) {
        if (this.isOwnMutation(mutation)) continue
        if (this.isTocMutation(mutation)) {
          this.scheduleApply()
          return
        }
      }
    })
    try {
      this.observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'data-ref'] })
    } catch { /* fail-open */ }
  }

  stop(): void {
    if (this.timer != null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (typeof window !== 'undefined') window.removeEventListener('keydown', this.onLinkKey, true)
    this.observer?.disconnect()
    this.observer = null
    this.started = false
    this.targets = []
    this.lastAppliedSignature = ''
    if (typeof document === 'undefined') return
    try {
      this.releaseRoot()
    } catch { /* fail-open */ }
  }

  /** Push the current authoritative labels; also re-applies after a late TOC render. */
  sync(targets: readonly TocHeadingTarget[]): void {
    const root = this.currentRoot()
    this.targets = targets.filter(target => target.element && root?.contains(target.element))
    this.apply()
    this.scheduleApply()
  }

  private scheduleApply(): void {
    if (this.timer != null) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      this.apply()
    }, TOC_APPLY_DEBOUNCE_MS)
  }

  private releaseRoot(): void {
    for (const link of this.focusable) this.releaseLink(link)
    this.removeNumberingSpans()
    this.projectedRoot?.querySelectorAll<HTMLElement>(`.${TOC_HIDDEN_CLASS}`).forEach(el => el.classList.remove(TOC_HIDDEN_CLASS))
    this.projectedRoot = null
    this.targets = []
    if (typeof document !== 'undefined') document.getElementById(TOC_VISIBILITY_STYLE_ID)?.remove()
  }

  private currentRoot(): HTMLElement | null {
    const root = this.getRoot()
    if (root !== this.projectedRoot) {
      this.releaseRoot()
      this.projectedRoot = root
    }
    return root
  }

  private apply(): void {
    const root = this.currentRoot()
    if (!root) return
    this.targets = this.targets.filter(target => target.element && root.contains(target.element))
    const containers = Array.from(root.querySelectorAll<HTMLElement>(TOC_CONTAINER_SELECTOR))
    this.applyDisplay(containers)
    if (containers.length === 0 || !this.numberingEnabled) return
    const labelByElement = new Map<Element, string>()
    for (const target of this.targets) {
      if (target.element && target.label !== '') {
        labelByElement.set(target.element, target.gap === 'none' ? target.label : target.label + ' ')
      }
    }
    const byCid = new Map<string, Element | null>()
    for (const { element } of this.targets) {
      const cid = element?.getAttribute('cid')
      if (cid && element) byCid.set(cid, byCid.has(cid) ? null : element)
    }
    const signatureParts: string[] = []
    for (const container of containers) {
      const links = Array.from(container.querySelectorAll<HTMLAnchorElement>('a.md-toc-inner, a'))
      within: for (const link of links) {
        const heading = this.resolveHeading(link, byCid)
        const label = heading != null ? (labelByElement.get(heading) ?? '') : ''
        signatureParts.push(`${link.getAttribute('href') ?? ''}|${label}`)
        const existing = Array.from(link.querySelectorAll<HTMLElement>(`.${TOC_NUMBER_CLASS}`))
        if (label === '') {
          for (const span of existing) span.remove()
          continue within
        }
        if (existing.length > 1) existing.slice(1).forEach(span => span.remove())
        let span = existing[0]
        if (!span) {
          span = document.createElement('span')
          span.className = TOC_NUMBER_CLASS
          span.setAttribute('data-inkchapter-toc-number', 'true')
          link.insertBefore(span, link.firstChild)
        }
        if (span.textContent !== label) span.textContent = label
      }
    }
    this.lastAppliedSignature = signatureParts.join(';')
  }

  private removeNumberingSpans(): void {
    if (typeof document === 'undefined') return
    this.projectedRoot?.querySelectorAll<HTMLElement>(`.${TOC_NUMBER_CLASS}`).forEach(el => el.remove())
    this.lastAppliedSignature = ''
  }

  private applyDisplay(containers?: HTMLElement[]): void {
    if (typeof document === 'undefined') return
    const root = this.currentRoot()
    if (!root) return
    this.syncFocusableLinks(root)
    const nodes = containers ?? Array.from(root.querySelectorAll<HTMLElement>(TOC_CONTAINER_SELECTOR))
    if (!this.displayEnabled && nodes.length > 0 && !document.getElementById(TOC_VISIBILITY_STYLE_ID)) {
      const style = document.createElement('style')
      style.id = TOC_VISIBILITY_STYLE_ID
      style.textContent = `.${TOC_HIDDEN_CLASS}{visibility:hidden!important}`
      document.head?.appendChild(style)
    }
    for (const node of nodes) node.classList.toggle(TOC_HIDDEN_CLASS, !this.displayEnabled)
    if (this.displayEnabled || !nodes.length) document.getElementById(TOC_VISIBILITY_STYLE_ID)?.remove()
  }

  private resolveHeading(link: HTMLAnchorElement, byCid: ReadonlyMap<string, Element | null>): Element | null {
    const href = link.getAttribute('href') ?? ''
    if (href && !href.startsWith('#') && !link.classList.contains('md-toc-inner')) return null
    if (href.startsWith('#')) {
      let id = href.slice(1)
      try { id = decodeURIComponent(id) } catch { /* keep raw */ }
      if (id !== '') {
        try {
          const byId = document.getElementById(id)
          if (byId && this.projectedRoot?.contains(byId)) return byId
        } catch { /* fall through to text */ }
      }
    }
    // Native Typora anchors have no href. Their list item points to a heading
    // cid, which is authoritative even when two titles are identical.
    const item = link.parentElement
    if (!href && link.matches('a.md-toc-inner') && item?.matches('.md-toc-item[data-ref]')) {
      const heading = byCid.get(item.dataset.ref ?? '')
      return heading && matchesNativeHeading(heading, this.linkTextWithoutNumber(link), 'toc') ? heading : null
    }
    const linkText = this.linkTextWithoutNumber(link)
    if (linkText === '') return null
    const matches = this.targets.filter(target =>
      target.element != null
      && (target.element.textContent ?? '').trim() === linkText)
    return matches.length === 1 ? matches[0].element : null
  }

  private linkTextWithoutNumber(link: HTMLAnchorElement): string {
    const clone = link.cloneNode(true) as HTMLElement
    clone.querySelectorAll(`.${TOC_NUMBER_CLASS}`).forEach(el => el.remove())
    return (clone.textContent ?? '').trim()
  }

  private isOwnMutation(mutation: MutationRecord): boolean {
    const target = mutation.target
    if (target instanceof Element && target.closest(`.${TOC_NUMBER_CLASS}`)) return true
    const nodes = [...Array.from(mutation.addedNodes), ...Array.from(mutation.removedNodes)]
    if (nodes.length === 0) return false
    return nodes.every(node => {
      if (node instanceof Element) {
        return node.classList.contains(TOC_NUMBER_CLASS)
          || node.closest(`.${TOC_NUMBER_CLASS}`) != null
      }
      const parent = node.parentElement
      return parent != null && parent.closest(`.${TOC_NUMBER_CLASS}`) != null
    })
  }

  private isTocMutation(mutation: MutationRecord): boolean {
    const target = mutation.target
    if (target instanceof Element && target.closest(TOC_CONTAINER_SELECTOR)) return true
    const nodes = [...Array.from(mutation.addedNodes), ...Array.from(mutation.removedNodes)]
    return nodes.some(node => {
      if (!(node instanceof Element)) return false
      return node.matches(TOC_CONTAINER_SELECTOR)
        || node.querySelector(TOC_CONTAINER_SELECTOR) != null
    })
  }

  /** Test/diagnostic read-only snapshot. */
  getProbe(): { targetCount: number; renderedSpanCount: number; lastSignature: string } {
    const root = this.getRoot()
    const count = root ? root.querySelectorAll(`.${TOC_NUMBER_CLASS}`).length : 0
    return { targetCount: this.targets.length, renderedSpanCount: count, lastSignature: this.lastAppliedSignature }
  }
}
