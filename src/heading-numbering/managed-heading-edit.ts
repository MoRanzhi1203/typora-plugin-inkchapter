import type { NumberingPersistenceService } from './numbering-persistence-service'
import { isManagedPrefix } from './heading-number-persistence'
import { alphabeticSourceToken, scanHeadingNumberPrefix } from './heading-number-source-scanner'

// Compare live Markdown, not rendered math glyphs or plugin-owned annotations.
function sourceText(heading: HTMLElement): string {
  if (!heading.querySelector('mjx-container, .MathJax')) return heading.textContent ?? ''
  const copy = heading.cloneNode(true) as HTMLElement
  copy.querySelectorAll('[md-inline="inline_math"] mjx-container, [md-inline="inline_math"] .MathJax').forEach(n => n.remove())
  return copy.textContent ?? ''
}

/** A proposal to adopt/write is not proof. Only the already committed ledger
 * for this exact document and occurrence can make a source prefix read-only. */
export function managedHeadingPrefix(heading: HTMLElement, persistence: NumberingPersistenceService): string | null {
  const key = persistence.getDocumentKey()
  if (!key || persistence.getSettings().protectManagedNumbers === false) return null
  const facts = persistence.getDiagnosticsFacts()
  if (!facts.enabled || facts.storageMode !== 'source' || facts.policy === 'detect-only') return null
  const all = Array.from(heading.parentElement!.querySelectorAll(':scope > :is(h1,h2,h3,h4,h5,h6)'))
  const index = all.indexOf(heading)
  const plan = persistence.planCurrent()
  if (!plan || plan.headings.length !== all.length || key !== persistence.getDocumentKey()) return null
  const item = plan.headings[index]
  if (!item?.detected || item.extra.length || heading.tagName !== 'H' + item.level
    || !isManagedPrefix(item.detected, facts.ownership[item.identity])) return null
  const source = item.before.replace(/^ {0,3}#{1,6}[ \t]+/, '')
  return source === sourceText(heading) && source.startsWith(item.detected.raw) ? item.detected.raw : null
}

/** No Markdown writes, cursor moves or save interception. Full-heading and
 * cross-block selections remain native operations (move/cut/delete headings). */
export function protectHeadingNumbers(readPrefix: (heading: HTMLElement) => string | null): () => void {
  function protect(e: KeyboardEvent | InputEvent): void {
    if (!e.cancelable || e.defaultPrevented || e.isComposing || document.body.classList.contains('typora-sourceview-on')) return
    let backward = false
    if ('key' in e) {
      if (e.keyCode === 229 || e.altKey || e.metaKey || e.ctrlKey || (e.key !== 'Backspace' && e.key !== 'Delete')) return
      backward = e.key === 'Backspace'
    } else {
      if (!/^(insertText|insertReplacementText|insertFromPaste|deleteContentBackward|deleteContentForward|deleteByCut)$/.test(e.inputType)) return
      backward = e.inputType === 'deleteContentBackward'
    }
    if (!(e.target instanceof Element) || !e.target.closest('#write') || e.target.closest('input, textarea, [contenteditable="false"]')) return
    const selection = document.getSelection()
    if (!selection || selection.rangeCount !== 1) return
    const range = selection.getRangeAt(0)
    const start = range.startContainer
    const h = (start instanceof Element ? start : start.parentElement)?.closest<HTMLElement>('#write > :is(h1,h2,h3,h4,h5,h6)')
    if (!h || !h.contains(range.endContainer) || !(h.contains(e.target) || e.target.contains(h))) return
    const text = h.textContent ?? ''
    const scan = scanHeadingNumberPrefix(text, { ownedLabel: alphabeticSourceToken(text)?.label })
    if (!scan) return
    const prefix = range.cloneRange()
    prefix.selectNodeContents(h)
    prefix.setEnd(start, range.startOffset)
    const offset = prefix.toString().length
    const limit = scan.raw.length
    if (offset > limit || (offset === limit && !(range.collapsed && backward))) return
    if (range.collapsed && backward && offset === 0) return
    if (!range.collapsed && offset + range.toString().length > limit) return
    if (readPrefix(h) !== scan.raw) return
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  document.addEventListener('keydown', protect, true)
  document.addEventListener('beforeinput', protect, true)
  return () => {
    document.removeEventListener('keydown', protect, true)
    document.removeEventListener('beforeinput', protect, true)
  }
}
