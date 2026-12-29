import { HIDE_SOURCE_HEADING_PREFIXES_ATTRIBUTE } from '../infrastructure/native-heading-text'
import type { HeadingNumberPersistencePlan } from './heading-number-persistence'

/** Restore a collapsed caret only if the native transaction remounted the same
 * heading and the exact non-prefix suffix still matches. Never focus a new tab. */
export function captureHeadingCaret(includeParagraph = false) {
  if (typeof document === 'undefined') return
  const targets = includeParagraph ? selector + ', #write > p' : selector
  const selection = document.getSelection()
  const node = selection?.anchorNode
  const heading = node?.parentElement?.closest(targets)
  if (!selection?.isCollapsed || !node || !heading || node.nodeType !== 3) return
  const headings = Array.from(document.querySelectorAll(targets))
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
    const live = document.querySelectorAll(targets), el = live[index]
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

const HIDDEN_PREFIX = 'data-inkchapter-hidden-heading-prefix'
const selector = '#write > :is(h1,h2,h3,h4,h5,h6)'

export function sourceHeadingRanges(plan: HeadingNumberPersistencePlan, root: Document): Range[] {
  const headings = Array.from(root.querySelectorAll<HTMLElement>(selector))
  if (headings.length !== plan.headings.length) return []
  const ranges: Range[] = []
  const prefixes = new Map<string, string | null>()
  const firstText = (el: Element) => {
    // Typora defines its own global Node. Use the DOM NodeFilter constant.
    const walker = root.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let node = walker.nextNode()
    while (node && (!node.nodeValue || node.parentElement?.closest('.md-meta'))) node = walker.nextNode()
    return { node, walker }
  }
  const append = (node: Node, length: number) => {
    const range = root.createRange()
    range.setStart(node, 0)
    range.setEnd(node, length)
    ranges.push(range)
  }
  const addReference = (el: Element, prefix: string) => {
    const { node } = firstText(el)
    if (node?.nodeValue?.startsWith(prefix)) append(node, prefix.length)
  }
  for (const [i, h] of headings.entries()) {
    const item = plan.headings[i]
    const id = h.getAttribute('cid')
    if (h.tagName !== 'H' + item.level) return []
    const prefix = item.detected?.raw
    const inline = item.before.replace(/^ {0,3}#{1,6}[ \t]+/, '')
    const wrapper = /^[*_]+/.exec(inline)?.[0] ?? ''
    const bodyText = inline.slice(wrapper.length)
    let referencePrefix: string | null = null
    if (prefix && !item.extra.length && item.validation.recognition === 'RECOGNIZED' && bodyText.startsWith(prefix)) {
      const { node, walker } = firstText(h)
      if (node?.nodeValue?.startsWith(prefix)) {
        append(node,prefix.length)
        referencePrefix = prefix
        // Bold/italic markup may put the label and the proven source gap in
        // different text leaves. Collapse only the exact gap after that wrapper.
        const close = [...wrapper].reverse().join('')
        const after = bodyText.slice(prefix.length)
        if (close && after.startsWith(close) && node.nodeValue.length === prefix.length) {
          const gap = /^[ \t]+/.exec(after.slice(close.length))?.[0]
          if (gap) {
            let tail = walker.nextNode()
            while (tail && (!tail.nodeValue || tail.parentElement?.closest('.md-meta'))) tail = walker.nextNode()
            if (tail?.nodeValue?.startsWith(gap)) append(tail,gap.length)
            referencePrefix += gap
          }
        }
      }
    }
    if (id) prefixes.set(id, !prefixes.has(id) ? referencePrefix : null)
  }
  for (const el of root.querySelectorAll('#outline-content .outline-label[data-ref], #write .md-toc-item[data-ref] > a.md-toc-inner')) {
    const id = el.closest('[data-ref]')?.getAttribute('data-ref')
    const prefix = id && prefixes.get(id)
    if (prefix) addReference(el,prefix)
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

/** Retain every source character in its native inline owner. Only a verified
 * prefix in one text leaf can be removed from layout. Never replace the
 * heading, its normal inline wrapper, or its source-model identity. */
function hidePrefix(range: Range): PrefixDecoration | undefined {
  const leaf = range.startContainer as Text
  const parent = leaf.parentNode
  if (range.startOffset !== 0 || leaf !== range.endContainer || leaf.nodeType !== 3 ||
      !parent || leaf.parentElement?.closest('[' + HIDDEN_PREFIX + ']') || range.endOffset === 0) return
  const selection = leaf.ownerDocument.getSelection()
  const saved = selection && [selection.anchorNode, selection.focusNode].includes(leaf)
    ? { anchor: selection.anchorNode, anchorOffset: selection.anchorOffset, focus: selection.focusNode, focusOffset: selection.focusOffset }
    : undefined
  const count = range.endOffset
  const suffix = leaf.splitText(count)
  const box = leaf.ownerDocument.createElement('span')
  box.setAttribute(HIDDEN_PREFIX, '')
  parent.insertBefore(box, leaf)
  box.append(leaf)
  if (saved?.anchor && saved.focus && selection) {
    selection.setBaseAndExtent(
      saved.anchor === leaf ? suffix : saved.anchor, saved.anchor === leaf ? Math.max(0,saved.anchorOffset-count) : saved.anchorOffset,
      saved.focus === leaf ? suffix : saved.focus, saved.focus === leaf ? Math.max(0,saved.focusOffset-count) : saved.focusOffset,
    )
  }
  return { box, leaf, suffix }
}

interface PrefixDecoration { box: HTMLElement; leaf: Text; suffix: Text }

function restorePrefix({ box, leaf, suffix }: PrefixDecoration) {
  if (!box.parentNode) return
  const selection = box.ownerDocument.getSelection()
  if (box.childNodes.length !== 1 || box.firstChild !== leaf || box.nextSibling !== suffix) {
    if (box.isConnected) box.replaceWith(...box.childNodes)
    return
  }
  const count = leaf.length
  const saved = selection && [selection.anchorNode, selection.focusNode].some(node => node === leaf || node === suffix)
    ? { anchor: selection.anchorNode, anchorOffset: selection.anchorOffset, focus: selection.focusNode, focusOffset: selection.focusOffset }
    : undefined
  box.replaceWith(leaf)
  leaf.appendData(suffix.data)
  suffix.remove()
  if (saved?.anchor && saved.focus && selection && leaf.isConnected) {
    selection.setBaseAndExtent(
      saved.anchor === suffix ? leaf : saved.anchor, saved.anchorOffset + (saved.anchor === suffix ? count : 0),
      saved.focus === suffix ? leaf : saved.focus, saved.focusOffset + (saved.focus === suffix ? count : 0),
    )
  }
}

export class SourceHeadingView {
  private theme?: MutationObserver
  private counters = false
  private hidden = false
  private decorations: PrefixDecoration[] = []
  private restorePrefixes() {
    for (const decoration of this.decorations) restorePrefix(decoration)
    this.decorations = []
  }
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
    let ranges = plan && !document.body.classList.contains('typora-sourceview-on') ? sourceHeadingRanges(plan, document) : []
    if (this.hidden) {
      const lengths = new Map(ranges.map(range => [range.startContainer, range.endOffset]))
      const current = this.decorations.filter(({ box, leaf }) => box.isConnected && box.firstChild === leaf && lengths.get(leaf) === leaf.length)
      if (current.length !== this.decorations.length) {
        const keep = new Set(current)
        for (const decoration of this.decorations) if (!keep.has(decoration)) restorePrefix(decoration)
        this.decorations = current
        ranges = plan && !document.body.classList.contains('typora-sourceview-on') ? sourceHeadingRanges(plan, document) : []
      }
    }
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
    const hiddenLeaves = new Set<Node>(this.decorations.map(({ leaf }) => leaf))
    if (this.hidden) for (const range of ranges) {
      if (hiddenLeaves.has(range.startContainer)) continue
      const decoration = hidePrefix(range)
      if (decoration) this.decorations.push(decoration)
    }
    document.body.toggleAttribute(HIDE_SOURCE_HEADING_PREFIXES_ATTRIBUTE, this.hidden && this.decorations.length > 0)
    this.observer?.takeRecords()
  }
  sync(hidden: boolean, read: () => HeadingNumberPersistencePlan | null) {
    if (typeof document === 'undefined') return
    this.hidden = hidden
    this.read = read
    if (!this.theme) {
      this.theme = new MutationObserver(this.themeChanged)
      this.theme.observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ['href','disabled'] })
      document.head.addEventListener('load', this.themeChanged, true)
      this.counters = hasThemeCounter()
    }
    this.observeContent()
    // Keep source-bound inline leaves stable across display-only changes.
    // The document/module cleanup path removes every decoration.
    if (!hidden) document.body.removeAttribute(HIDE_SOURCE_HEADING_PREFIXES_ATTRIBUTE)
    if (this.hidden || this.counters || this.marked.length) this.schedule()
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
    document.body.removeAttribute(HIDE_SOURCE_HEADING_PREFIXES_ATTRIBUTE)
    this.restorePrefixes()
  }
}
