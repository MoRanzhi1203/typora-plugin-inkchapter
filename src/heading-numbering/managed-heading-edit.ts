import type { NumberingPersistenceService } from './numbering-persistence-service'
import { alphabeticSourceToken, scanHeadingNumberPrefix } from './heading-number-source-scanner'

// Compare live Markdown, not rendered math glyphs or plugin-owned annotations.
function sourceText(heading: HTMLElement): string {
  if (!heading.querySelector('mjx-container, .MathJax')) return heading.textContent ?? ''
  const copy = heading.cloneNode(true) as HTMLElement
  copy.querySelectorAll('[md-inline="inline_math"] mjx-container, [md-inline="inline_math"] .MathJax').forEach(n => n.remove())
  return copy.textContent ?? ''
}

/** An exact, valid prefix in the current document is managed regardless of author. */
export function managedHeadingPrefix(heading: HTMLElement, persistence: NumberingPersistenceService): string | null {
  const key = persistence.getDocumentKey()
  if (!key || !persistence.canProtectPrefix() || !heading.isConnected) return null
  const all = Array.from(heading.parentElement!.querySelectorAll(':scope > :is(h1,h2,h3,h4,h5,h6)'))
  const index = all.indexOf(heading)
  const plan = persistence.planCurrent()
  if (!plan || plan.headings.length !== all.length || key !== persistence.getDocumentKey()) return null
  const item = plan.headings[index]
  if (!item?.detected || item.extra.length || heading.tagName !== 'H' + item.level
    || item.validation.status !== 'VALID') return null
  const source = item.before.replace(/^ {0,3}#{1,6}[ \t]+/, '')
  const raw = item.detected.raw
  const rendered = sourceText(heading)
  if (!source.startsWith(raw) || !rendered.startsWith(raw)) return null
  return source === rendered || heading.querySelector('strong, em, code, a, [md-inline="inline_math"]') ? raw : null
}

interface Change {
  from: { line: number; ch: number }; to: { line: number; ch: number }
  origin?: string; cancel(): void
}
interface SourceEditor {
  getValue(): string
  getLine(line: number): string
  on(event: 'beforeChange', fn: (editor: SourceEditor, change: Change) => void): void
  off(event: 'beforeChange', fn: (editor: SourceEditor, change: Change) => void): void
}

/** Bind only to the active native source editor. Never handle undo, IME,
 * multi-line changes, fenced CodeMirror instances or programmatic reloads. */
export function protectSourceHeadings(service: NumberingPersistenceService, allowed: () => boolean) {
  let current: SourceEditor | undefined
  const guard = (cm: SourceEditor, change: Change) => {
    const { from, to, origin } = change
    if (cm !== current || from.line !== to.line || !origin || !['+input','+delete','paste','cut'].includes(origin)
      || !document.body.classList.contains('typora-sourceview-on') || !allowed() || !service.isCurrentEditor()) return
    const line = cm.getLine(from.line), marker = /^ {0,3}#{1,6}[ \t]+/.exec(line)?.[0]
    if (!marker || (from.ch === 0 && to.ch === line.length) || to.ch < marker.length) return
    if (!service.canProtectPrefix()) return
    const entry = service.planCurrent(cm.getValue())?.headings.find(h => h.line === from.line + 1)
    if (!entry?.detected || entry.before !== line || entry.validation.status !== 'VALID' || entry.extra.length) return
    if (from.ch < marker.length + entry.detected.raw.length && (to.ch > marker.length || from.ch === marker.length)) change.cancel()
  }
  const attach = () => {
    const element = document.querySelector<HTMLElement & { CodeMirror?: SourceEditor }>('#typora-source .CodeMirror')
    const next = element?.CodeMirror
    if (current === next) return
    current?.off('beforeChange', guard)
    current = typeof next?.on === 'function' && typeof next.off === 'function' ? next : undefined
    current?.on('beforeChange', guard)
  }
  let source = document.body.classList.contains('typora-sourceview-on')
  const mode = new MutationObserver(() => {
    const next = document.body.classList.contains('typora-sourceview-on')
    if (source === next) return
    source = next
    attach()
    service.sourceViewChanged(source)
  })
  mode.observe(document.body, { attributes: true, attributeFilter: ['class'] })
  document.addEventListener('focusin', attach, true)
  attach()
  return () => { mode.disconnect(); document.removeEventListener('focusin', attach, true); current?.off('beforeChange', guard); current = undefined }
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
    if (readPrefix(h) !== scan.raw) return
    if (!range.collapsed && offset + range.toString().length > limit) {
      if (offset === 0 && range.toString().length === text.length) return
      const node = document.createTreeWalker(h, NodeFilter.SHOW_TEXT).nextNode()
      if (node?.nodeValue?.startsWith(scan.raw)) {
        range.setStart(node, limit)
        selection.removeAllRanges(); selection.addRange(range)
        return
      }
    }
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
