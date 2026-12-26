const heading = '.inkchapter-numbered-heading[data-inkchapter-heading-number]'
const selected = 'data-inkchapter-number-selected'

function editorRange(doc: Document): Range | null {
  const selection = doc.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null
  const range = selection.getRangeAt(0)
  const root = doc.getElementById('write')
  if (!root?.contains(range.commonAncestorContainer)) return null
  if (doc.activeElement?.closest('input,textarea,.CodeMirror,[role="textbox"]:not(#write)')) return null
  return range
}

/** A boundary ending just before the first character does not select a prefix. */
export function selectedPrefixes(range: Range): HTMLElement[] {
  const doc = range.startContainer.ownerDocument!
  const common = range.commonAncestorContainer
  const scope = common.nodeType === 1 ? common as Element : common.parentElement!
  const single = scope.closest<HTMLElement>(heading)
  const nodes = single ? [single] : Array.from(scope.querySelectorAll<HTMLElement>(heading))
  return nodes.filter(node => {
    if (!range.intersectsNode(node)) return false
    const walker = doc.createTreeWalker(node, 4)
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (text.parentElement?.closest('[contenteditable="false"],.md-meta')) continue
      const offset = text.nodeValue?.search(/[^\u200b\ufeff]/) ?? -1
      if (offset >= 0) return range.comparePoint(text, offset) === 0 && range.comparePoint(text, offset + 1) === 0
    }
    return false
  })
}

function prefix(node: HTMLElement): string {
  return node.dataset.inkchapterHeadingNumber + (node.dataset.inkchapterHeadingGap === 'space' ? ' ' : '')
}

/** Work only on a detached selection; never add text nodes to Typora's editor. */
export function numberedFragment(range: Range, readCode: (node: HTMLElement) => string | null, markdown = false) {
  const doc = range.startContainer.ownerDocument!
  const root = doc.getElementById('write')!
  const titles = selectedPrefixes(range)
  const holder = doc.createElement('div')
  holder.append(range.cloneContents())
  const copies = Array.from(holder.querySelectorAll<HTMLElement>(heading))
  // cloneContents omits the common ancestor for an entirely inline selection.
  if (titles.length === 1 && titles[0].contains(range.commonAncestorContainer)) holder.prepend(prefix(titles[0]))
  else for (const title of titles) {
    const copy = copies.find(el => el.getAttribute('cid') === title.getAttribute('cid'))
    if (copy) copy.prepend(prefix(title))
  }
  let changed = titles.length > 0
  const fences = Array.from(holder.querySelectorAll<HTMLElement>('pre.md-fences[cid]'))
  if (fences.length) {
    const originals = new Map(Array.from(root.querySelectorAll<HTMLElement>('pre.md-fences[cid]'), el => [el.getAttribute('cid'), el]))
    for (const copy of fences) {
      const original = originals.get(copy.getAttribute('cid'))
      if (!original || original.contains(range.startContainer) || original.contains(range.endContainer)) continue
      const code = readCode(original)
      if (code == null) continue
      const caption = original.dataset.inkchapterCaptionLabel
      if (caption) {
        const p = doc.createElement('p')
        p.textContent = caption
        if (original.dataset.inkchapterCaptionPosition === 'below') copy.after(p)
        else copy.before(p)
      }
      if (!markdown) copy.textContent = code
      changed = true
    }
  }
  // Keep the selected label as text, without its overlay position or controls.
  if (!markdown) {
    // Typora keeps URLs and quoted titles in sibling spans. Flatten only verified
    // object markup in the detached rich copy; leave its Markdown MIME untouched.
    for (const row of Array.from(holder.querySelectorAll<HTMLElement>('[data-inkchapter-object-link="caption"]'))) {
      const link = row.querySelector<HTMLElement>('a.md-inner-link')
      if (!link) continue
      const fallback = link.dataset.inkchapterFigureFallback
      const label = link.dataset.inkchapterNameOnly ?? (link.textContent ?? '') + (fallback ? ' ' + fallback : '')
      row.textContent = label
      row.removeAttribute('tabindex')
      changed = true
    }
    for (const ref of Array.from(holder.querySelectorAll<HTMLElement>('a[data-inkchapter-object-link="ref"]'))) {
      const node = ref.closest('.md-link') ?? ref
      node.replaceWith(doc.createTextNode(ref.textContent ?? ''))
      changed = true
    }
    holder.querySelectorAll('.md-math-block[data-math-labels]').forEach(el => el.removeAttribute('data-math-labels'))
    holder.querySelectorAll('.md-math-block .inkchapter-formula-number').forEach(label => {
      const text = label.textContent?.trim()
      if (!text || label.closest('[hidden]')) return
      label.replaceWith(` ${text}`)
      changed = true
    })
    if (holder.querySelector('div.inkchapter-caption[data-inkchapter-caption]')) changed = true
  }
  if (!changed && !markdown) return null
  if (markdown) return { html: holder.innerHTML, text: '' }
  holder.querySelectorAll('button,textarea,.md-meta,.md-fences-adv-panel,.md-rawblock-tooltip,.md-rawblock-control,[class*="inkchapter-"][contenteditable="false"]:not(pre):not([mdtype]):not([data-inkchapter-caption])').forEach(n => n.remove())
  // Capture block boundaries before stripping plugin classes from the HTML.
  const captions = holder.querySelectorAll('div.inkchapter-caption')
  holder.querySelectorAll('img[data-local-refresh]').forEach(img => {
    const src = img.getAttribute('src') ?? ''
    if (!/^file:\/\/[A-Za-z]:[\\/]/.test(src)) return
    const local = src.slice(7).replace(/\\/g, '/').replace(/\?lastModify=\d+$/, '')
    img.setAttribute('src', `file:///${local}`)
    img.removeAttribute('data-local-refresh')
  })
  holder.querySelectorAll('*').forEach(el => {
    for (const attr of el.getAttributeNames()) {
      if (/^(?:data-inkchapter-|on)|^(?:cid|contenteditable|id|mdtype|md-inline)$/.test(attr)) el.removeAttribute(attr)
    }
    for (const name of Array.from(el.classList)) if (name.startsWith('inkchapter-')) el.classList.remove(name)
  })
  const html = holder.innerHTML
  captions.forEach(el => el.after('\n'))
  holder.querySelectorAll('br').forEach(br => br.replaceWith('\n'))
  holder.querySelectorAll('p,li,tr,h1,h2,h3,h4,h5,h6,pre,blockquote,div.md-math-block,.md-toc-item').forEach(el => el.after('\n'))
  holder.querySelectorAll('td:not(:last-child),th:not(:last-child)').forEach(el => el.after('\t'))
  return { html, text: (holder.textContent ?? '').replace(/\n$/, '') }
}

export function copyNumberedMarkdown(doc: Document, full: () => string,
  readCode: (node: HTMLElement) => string | null, serialize: (html: string) => string): string | null {
  const selection = doc.getSelection()
  if (!selection || selection.isCollapsed) return full()
  const range = editorRange(doc)
  if (!range) return null
  const root = doc.getElementById('write')!
  const before = doc.createRange()
  before.selectNodeContents(root)
  before.setEnd(range.startContainer, range.startOffset)
  const after = doc.createRange()
  after.selectNodeContents(root)
  after.setStart(range.endContainer, range.endOffset)
  const empty = (r: Range) => !r.toString() && !r.cloneContents().querySelector('img,pre,table,hr,.md-math-block')
  if (empty(before) && empty(after)) return full()
  const fragment = numberedFragment(range, readCode, true)
  return fragment ? serialize(fragment.html) : null
}

export function bindNumberedSelection(doc: Document, readCode: (node: HTMLElement) => string | null,
  copyMode: () => unknown): () => void {
  const win = doc.defaultView!
  let marked = new Set<HTMLElement>()
  let frame = 0
  const update = () => {
    if (frame) return
    frame = win.requestAnimationFrame(() => {
      frame = 0
      const range = editorRange(doc)
      const next = new Set(range ? selectedPrefixes(range) : [])
      for (const node of marked) if (!next.has(node)) node.removeAttribute(selected)
      for (const node of next) if (!marked.has(node)) node.setAttribute(selected, '')
      marked = next
    })
  }
  const payloads = new WeakMap<ClipboardEvent, { text: string; html: string }>()
  const finish = (event: ClipboardEvent) => {
    const result = payloads.get(event)
    if (!result || !event.clipboardData) return
    // Typora may supply a second, native plain-text payload after capture.
    // Keep the host's private paste format and any third-party MIME entries.
    event.clipboardData.setData('text/plain', result.text)
    event.clipboardData.setData('text/html', result.html)
    event.preventDefault()
  }
  const copy = (event: ClipboardEvent) => {
    const mode = copyMode()
    if (typeof mode === 'string' || !event.clipboardData || event.defaultPrevented) return
    const range = editorRange(doc)
    if (!range) return
    const result = numberedFragment(range, readCode)
    if (!result) return
    payloads.set(event, result)
    finish(event)
  }
  doc.addEventListener('selectionchange', update)
  doc.addEventListener('copy', copy, true)
  doc.addEventListener('copy', finish)
  return () => {
    doc.removeEventListener('selectionchange', update)
    doc.removeEventListener('copy', copy, true)
    doc.removeEventListener('copy', finish)
    if (frame) win.cancelAnimationFrame(frame)
    for (const node of marked) node.removeAttribute(selected)
  }
}
