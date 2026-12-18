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
  const index = headings.indexOf(heading)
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
    if (live.length !== headings.length || el?.tagName !== tag) return
    const next = el.textContent ?? ''
    let position = offset + next.length - title.length
    if (position < 0 || next.slice(position) !== title.slice(offset)) return
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const length = t.nodeValue?.length ?? 0
      if (position <= length) {
        const editor = el.closest<HTMLElement>('#write')
        if (!editor || (document.activeElement !== document.body && !editor.contains(document.activeElement))) return
        editor.focus({ preventScroll: true })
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
    const node = root.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()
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
      && item.before.replace(/^ {0,3}#{1,6}[ \t]+/, '').startsWith(prefix) && add(h, prefix)
    if (id) prefixes.set(id, !prefixes.has(id) && matched ? prefix : null)
  }
  for (const el of root.querySelectorAll('#outline-content .outline-label[data-ref], #write .md-toc-item[data-ref] > a.md-toc-inner')) {
    const id = el.closest('[data-ref]')?.getAttribute('data-ref')
    const prefix = id && prefixes.get(id)
    if (prefix) add(el, prefix)
  }
  return ranges
}

export class SourceHeadingView {
  private observer?: MutationObserver
  private frame?: number
  private read?: () => HeadingNumberPersistencePlan | null
  private style?: HTMLStyleElement
  private paint = () => {
    this.frame = undefined
    const plan = this.read?.()
    const ranges = plan && !document.body.classList.contains('typora-sourceview-on') ? sourceHeadingRanges(plan, document) : []
    if (ranges.length) CSS.highlights.set(NAME, new Highlight(...ranges))
    else CSS.highlights.delete(NAME)
  }
  sync(hidden: boolean, read: () => HeadingNumberPersistencePlan | null) {
    if (!hidden) { this.clear(); return }
    if (typeof Highlight === 'undefined' || !globalThis.CSS?.highlights) return
    this.read = read
    if (!this.observer) {
      this.style = document.createElement('style')
      this.style.textContent = '::highlight(' + NAME + ') { color: transparent; text-shadow: none; }'
      document.head.append(this.style)
      this.observer = new MutationObserver(records => {
        if (records.some(r => (r.target instanceof Element ? r.target : r.target.parentElement)?.closest('#outline-content, .md-toc, #write > :is(h1,h2,h3,h4,h5,h6)'))) this.schedule()
      })
      this.observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    }
    this.schedule()
  }
  private schedule() {
    if (this.frame === undefined) this.frame = requestAnimationFrame(this.paint)
  }
  clear() {
    if (!this.observer) return
    this.observer.disconnect(); this.observer = undefined
    if (this.frame !== undefined) cancelAnimationFrame(this.frame)
    this.frame = undefined; this.read = undefined
    this.style?.remove(); this.style = undefined
    CSS.highlights.delete(NAME)
  }
}
