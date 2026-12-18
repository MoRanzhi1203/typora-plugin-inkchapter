import type { HeadingNumberPersistencePlan } from './heading-number-persistence'

/** Restore a collapsed caret only if the native transaction remounted the same
 * heading and the exact non-prefix suffix still matches. Never focus a new tab. */
export function captureHeadingCaret() {
  if (typeof document === 'undefined') return
  const selection = document.getSelection()
  const node = selection?.anchorNode
  const heading = node?.parentElement?.closest(selector)
  if (!selection?.isCollapsed || !node || !heading || node.nodeType !== 3) return
  const headings = Array.from(document.querySelectorAll(selector))
  const index = headings.indexOf(heading), count = headings.length
  const tag = heading.tagName, title = heading.textContent ?? ''
  const prefix = document.createRange()
  prefix.selectNodeContents(heading); prefix.setEnd(node, selection.anchorOffset)
  const offset = prefix.toString().length
  return () => {
    const selection = document.getSelection()
    if (!selection?.isCollapsed || !document.hasFocus() || document.body.classList.contains('typora-sourceview-on')) return
    if (selection.anchorNode?.isConnected && selection.anchorNode !== document.body && selection.anchorNode !== document.getElementById('write')) return
    if (document.activeElement?.closest('input, textarea, [role="dialog"]')) return
    const live = document.querySelectorAll(selector), el = live[index]
    if (live.length !== count || el?.tagName !== tag) return
    const next = el.textContent ?? ''
    let position = offset + next.length - title.length
    if (position < 0 || next.slice(position) !== title.slice(offset)) return
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const length = t.nodeValue?.length ?? 0
      if (position <= length) {
        const editor = el.closest<HTMLElement>('#write')
        if (!editor || (document.activeElement !== document.body && !editor.contains(document.activeElement))) return
        const editingHost = el.getAttribute('contenteditable') === 'true' ? el as HTMLElement : editor
        editingHost.focus({ preventScroll: true })
        selection.collapse(t, position)
        return
      }
      position -= length
    }
  }
}

// Highlight ranges never split contenteditable nodes or enter Markdown history.
const NAME = 'inkchapter-heading-prefix'
const selector = '#write > :is(h1,h2,h3,h4,h5,h6)'

export function sourceHeadingRanges(plan: HeadingNumberPersistencePlan, root: Document): Range[] {
  const headings = Array.from(root.querySelectorAll<HTMLElement>(selector))
  if (headings.length !== plan.headings.length) return []
  const ranges: Range[] = []
  const prefixes = new Map<string, string | null>()
  const add = (el: Element, prefix: string) => {
    const walker = root.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let node = walker.nextNode()
    while (node?.parentElement?.closest('.md-meta.md-before')) node = walker.nextNode()
    if (!node?.nodeValue?.startsWith(prefix)) return false
    const range = root.createRange()
    range.setStart(node, 0)
    range.setEnd(node, prefix.length)
    ranges.push(range)
    return true
  }
  for (const [i, h] of headings.entries()) {
    const item = plan.headings[i]
    const id = h.getAttribute('cid')
    if (h.tagName !== 'H' + item.level) return []
    const prefix = item.detected?.raw
    const matched = prefix && !item.extra.length && item.validation.recognition === 'RECOGNIZED'
      && item.before.replace(/^ {0,3}#{1,6}[ \t]+(?:\*{2,3}|_{2,3})?/, '').startsWith(prefix) && add(h, prefix)
    if (id) prefixes.set(id, !prefixes.has(id) && matched ? prefix : null)
  }
  for (const el of root.querySelectorAll('#outline-content .outline-label[data-ref], #write .md-toc-item[data-ref] > a.md-toc-inner')) {
    const id = el.closest('[data-ref]')?.getAttribute('data-ref')
    const prefix = id && prefixes.get(id)
    if (prefix) add(el, prefix)
  }
  return ranges
}

// Do not suppress icons, arbitrary CSS strings, list counters or private names.
const headingCounter = /\bcounters?\(\s*(?:h[1-6]|heading(?:-?[1-6])?|chapter|(?:sub)*section)(?:\s*[,)]|$)/i
export function isHeadingCounter(content: string): boolean {
  if (!headingCounter.test(content)) return false
  const tokens = content.match(/"[^"]*"|counters?\([^()]*\)|\S+/gi) ?? []
  return tokens.every(token => /^"[\s.、:：第章节篇部分（）()-]*"$/.test(token)
    || /^counters?\(\s*(?:h[1-6]|heading(?:-?[1-6])?|chapter|(?:sub)*section)\s*(?:,\s*"[.、-]*"\s*)?(?:,\s*[a-z-]+)?\)$/i.test(token))
}

function hasThemeCounter(): boolean {
  for (const sheet of Array.from(document.styleSheets)) {
    if (sheet.disabled) continue
    try {
      for (const rule of Array.from(sheet.cssRules)) {
        if (rule instanceof CSSStyleRule ? headingCounter.test(rule.style.content) : headingCounter.test(rule.cssText)) return true
      }
    } catch { /* A cross-origin sheet is not authority to alter the page. */ }
  }
  return false
}

export class SourceHeadingView {
  private theme?: MutationObserver
  private counters = false
  private hidden = false
  private marked: Array<[Element, string]> = []
  private unmark() {
    for (const [el, name] of this.marked) el.removeAttribute(name)
    this.marked = []
  }
  private themeChanged = () => {
    const active = hasThemeCounter()
    if (active || this.counters) {
      this.counters = active
      this.observeContent()
      this.schedule()
    }
  }
  private observer?: MutationObserver
  private frame?: number
  private read?: () => HeadingNumberPersistencePlan | null
  private paint = () => {
    this.frame = undefined
    this.unmark()
    const plan = (this.hidden || this.counters) && this.read?.()
    const ranges = plan && !document.body.classList.contains('typora-sourceview-on') ? sourceHeadingRanges(plan, document) : []
    if (this.counters) {
      for (const range of ranges) {
        const owner = range.startContainer.parentElement?.closest(selector + ', .outline-label, a.md-toc-inner')
        if (!owner) continue
        for (const side of ['before', 'after']) {
          if (isHeadingCounter(getComputedStyle(owner, '::' + side).content)) this.marked.push([owner, 'data-inkchapter-counter-' + side])
        }
      }
      for (const [el, name] of this.marked) el.setAttribute(name, '')
    }
    if (this.hidden && ranges.length) CSS.highlights.set(NAME, new Highlight(...ranges))
    else globalThis.CSS?.highlights?.delete(NAME)
  }
  sync(hidden: boolean, read: () => HeadingNumberPersistencePlan | null) {
    if (typeof document === 'undefined') return
    this.hidden = hidden && typeof Highlight !== 'undefined' && !!globalThis.CSS?.highlights
    this.read = read
    if (!this.theme) {
      this.theme = new MutationObserver(this.themeChanged)
      this.theme.observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ['href','disabled'] })
      document.head.addEventListener('load', this.themeChanged, true)
      this.counters = hasThemeCounter()
    }
    this.observeContent()
    if (this.hidden || this.counters || this.marked.length) this.schedule()
    else globalThis.CSS?.highlights?.delete(NAME)
  }
  private observeContent() {
    if (!this.hidden && !this.counters) {
      this.observer?.disconnect(); this.observer = undefined
    } else if (!this.observer) {
      this.observer = new MutationObserver(records => {
        if (records.some(r => (r.target instanceof Element ? r.target : r.target.parentElement)?.closest('#outline-content, .md-toc, #write > :is(h1,h2,h3,h4,h5,h6)'))) this.schedule()
      })
      this.observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    }
  }
  private schedule() {
    if (this.frame === undefined) this.frame = requestAnimationFrame(this.paint)
  }
  clear() {
    if (!this.theme) return
    document.head.removeEventListener('load', this.themeChanged, true)
    this.theme.disconnect(); this.theme = undefined
    this.observer?.disconnect(); this.observer = undefined
    if (this.frame !== undefined) cancelAnimationFrame(this.frame)
    this.frame = undefined; this.read = undefined
    this.unmark()
    globalThis.CSS?.highlights?.delete(NAME)
  }
}
