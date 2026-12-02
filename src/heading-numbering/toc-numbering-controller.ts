/**
 * R96 — TOC numbering consumer.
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
}

const TOC_CONTAINER_SELECTOR = '.md-toc, [mdtype="toc"], .table-of-contents'
const TOC_NUMBER_CLASS = 'inkchapter-toc-number'
const TOC_APPLY_DEBOUNCE_MS = 120

export class TocNumberingController {
  private targets: TocHeadingTarget[] = []
  private observer: MutationObserver | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private applying = false
  private started = false
  private lastAppliedSignature = ''

  constructor(private readonly getRoot: () => HTMLElement | null) {}

  start(): void {
    if (this.started) return
    this.started = true
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return
    this.observer = new MutationObserver(mutations => {
      if (this.applying) return
      for (const mutation of mutations) {
        if (this.isOwnMutation(mutation)) continue
        if (this.isTocMutation(mutation)) {
          this.scheduleApply()
          return
        }
      }
    })
    try {
      this.observer.observe(document.body, { childList: true, subtree: true })
    } catch { /* fail-open */ }
  }

  stop(): void {
    if (this.timer != null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.observer?.disconnect()
    this.observer = null
    this.started = false
    this.targets = []
    this.lastAppliedSignature = ''
    if (typeof document === 'undefined') return
    try {
      document.querySelectorAll<HTMLElement>(`.${TOC_NUMBER_CLASS}`).forEach(el => el.remove())
    } catch { /* fail-open */ }
  }

  /** Push the current authoritative labels; also re-applies after a late TOC render. */
  sync(targets: readonly TocHeadingTarget[]): void {
    this.targets = targets.filter(target => target.element != null)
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

  private apply(): void {
    const root = this.getRoot() ?? (typeof document !== 'undefined' ? document.body : null)
    if (!root) return
    const containers = Array.from(root.querySelectorAll<HTMLElement>(TOC_CONTAINER_SELECTOR))
    if (containers.length === 0) return
    const labelByElement = new Map<Element, string>()
    for (const target of this.targets) {
      if (target.element && target.label !== '') labelByElement.set(target.element, target.label)
    }
    const signatureParts: string[] = []
    this.applying = true
    try {
      for (const container of containers) {
        const links = Array.from(container.querySelectorAll<HTMLAnchorElement>('a.md-toc-inner, a'))
        within: for (const link of links) {
          const heading = this.resolveHeading(link)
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
          const text = `${label} `
          if (span.textContent !== text) span.textContent = text
        }
      }
    } finally {
      // MutationObserver callbacks run as a microtask AFTER this task; keep the
      // guard until then so our own span edits never schedule another pass.
      queueMicrotask(() => { this.applying = false })
    }
    this.lastAppliedSignature = signatureParts.join(';')
  }

  private resolveHeading(link: HTMLAnchorElement): Element | null {
    const href = link.getAttribute('href') ?? ''
    if (href.startsWith('#')) {
      let id = href.slice(1)
      try { id = decodeURIComponent(id) } catch { /* keep raw */ }
      if (id !== '') {
        try {
          const byId = document.getElementById(id)
          if (byId) return byId
        } catch { /* fall through to text */ }
      }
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
    const root = this.getRoot() ?? (typeof document !== 'undefined' ? document.body : null)
    const count = root ? root.querySelectorAll(`.${TOC_NUMBER_CLASS}`).length : 0
    return { targetCount: this.targets.length, renderedSpanCount: count, lastSignature: this.lastAppliedSignature }
  }
}
