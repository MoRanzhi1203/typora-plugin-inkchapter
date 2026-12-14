import type { ObjectNumberPersistenceService } from './object-number-persistence-service'

type Materialization = ReturnType<ObjectNumberPersistenceService['materializeNumberedMarkdown']>
export function exportNumbers(markdown: string, { headingPlan, objectPlan }: Materialization) {
  const lines = markdown.split(/\r?\n/)
  const headings = headingPlan.headings.map(item => {
    const marker = /^ {0,3}#{1,6}[ \t]+/.exec(item.before)?.[0] ?? ''
    const prefix = item.action === 'write' && item.after.endsWith(item.before.slice(marker.length))
      ? item.after.slice(marker.length, marker.length + item.after.length - item.before.length) : ''
    return { level: item.level, prefix }
  })
  const fences = objectPlan.objects.filter(o => o.kind === 'code').map(o => ({
    body: lines.slice(o.startLine, o.endLine - 1).join('\n'),
    caption: o.action === 'write' ? o.after : null,
    below: objectPlan.edits.some(e => e.kind === 'insert' && e.index === o.endLine && e.lines?.includes(o.after ?? '')),
  }))
  const formulas = objectPlan.objects.filter(o => o.kind === 'formula').map(o =>
    o.action === 'write' && o.expected?.numberText ? `(${o.expected.numberText})` : null)
  const captions = (kind: 'figure' | 'table') => objectPlan.objects.filter(o => o.kind === kind).map(o => ({
    caption: o.action === 'write' ? o.after : null,
    below: objectPlan.edits.some(e => e.kind === 'insert' && e.index === o.endLine && e.lines?.includes(o.after ?? '')),
  }))
  return { headings, fences, formulas, figures: captions('figure'), tables: captions('table') }
}
type Numbers = ReturnType<typeof exportNumbers>
export type ExportNumbers = Pick<Numbers, 'headings' | 'fences'> & Partial<Pick<Numbers, 'formulas' | 'figures' | 'tables'>>

interface Exporter {
  editor?: { nodeMap?: { blocks?: unknown } }
  exportCollection?(blocks: unknown, ...args: unknown[]): string
}

export function bindNumberedHtml(api: Exporter | undefined, resolve: () => ExportNumbers | null): () => void {
  const original = api?.exportCollection
  if (!api || !original) return () => {}
  const own = Object.getOwnPropertyDescriptor(api, 'exportCollection')
  function wrapped(this: Exporter, blocks: unknown, ...args: unknown[]) {
    const html = original!.call(this, blocks, ...args)
    if (!blocks || this.editor?.nodeMap?.blocks !== blocks) return html
    try {
      const plan = resolve()
      return plan ? numberHtmlFragment(document, html, plan) : html
    } catch { return html }
  }
  api.exportCollection = wrapped
  return () => {
    if (api.exportCollection !== wrapped) return
    if (own) Object.defineProperty(api, 'exportCollection', own)
    else delete api.exportCollection
  }
}

/** Only operate on the detached top-level export, never on #write or a clipboard fragment. */
export function numberHtmlFragment(doc: Document, html: string, plan: ExportNumbers): string {
  const template = doc.createElement('template')
  template.innerHTML = html
  const root = template.content
  const blocks = Array.from(root.children)
  function styleCaption(p: Element, below: boolean, code = false) {
    p.setAttribute('role', 'caption')
    const style = (p as HTMLElement).style
    style.textAlign = code ? 'left' : 'center'
    style.textIndent = '0'
    style.fontSize = '90%'
    style.margin = '6px 0'
    style[below ? 'breakBefore' : 'breakAfter'] = 'avoid'
  }
  const addCaptions = (targets: Element[], captions: ExportNumbers['tables']) => {
    if (!captions || targets.length !== captions.length) return
    targets.forEach((target, i) => {
      const { caption, below } = captions[i]
      if (!caption) return
      const neighbor = below ? target.nextElementSibling : target.previousElementSibling
      if (neighbor?.textContent?.trim() === caption) {
        if (neighbor.matches('p')) styleCaption(neighbor, below, target.matches('pre'))
        return
      }
      const p = doc.createElement('p')
      p.textContent = caption
      styleCaption(p, below, target.matches('pre'))
      if (below) target.after(p)
      else target.before(p)
    })
  }
  addCaptions(blocks.filter(el => el.matches('p,figure:not(.table-figure)') &&
    !el.textContent?.trim() && el.querySelectorAll('img').length === 1), plan.figures)
  addCaptions(blocks.filter(el => el.matches('table,figure.table-figure')), plan.tables)
  const math = Array.from(root.children).filter(el => el.matches('.md-math-block,[mdtype="math_block"]'))
  if (plan.formulas && math.length === plan.formulas.length) {
    math.forEach((block, index) => {
      const text = plan.formulas?.[index]
      block.querySelectorAll('.inkchapter-formula-number,[data-inkchapter-formula-number]').forEach(el => el.remove())
      // The image serializer has already laid out its own grid cell. Reuse it
      // instead of placing a second absolutely positioned label over it.
      const imageNumber = block.querySelector('[data-inkchapter-image-equation]')
      if (imageNumber) {
        if (text) imageNumber.textContent = text
        else imageNumber.remove()
        return
      }
      if (!text || block.querySelector('mjx-tag,.MathJax_tag')) return
      const number = doc.createElement('span')
      number.textContent = text
      number.style.cssText = 'position:absolute;right:0.5em;top:50%;transform:translateY(-50%);white-space:nowrap;line-height:1'
      ;(block as HTMLElement).style.position = 'relative'
      block.appendChild(number)
    })
  }
  const headings = Array.from(root.children).filter(el => /^H[1-6]$/.test(el.tagName))
  if (headings.length === plan.headings.length && headings.every((h, i) => h.tagName === `H${plan.headings[i].level}`)) {
    const targets = new Map<string, Element>()
    const normalize = (value: string) => value.trim().replace(/\s+/g, ' ')
    headings.forEach((el, i) => {
      const prefix = plan.headings[i].prefix
      if (prefix && !el.textContent?.startsWith(prefix)) el.prepend(prefix)
      if (el.id) targets.set(el.id, el)
      const anchor = el.querySelector('a.md-print-anchor[name]')?.getAttribute('name')
      if (anchor) targets.set(anchor, el)
    })
    root.querySelectorAll('.md-toc').forEach(toc => {
      const links = Array.from(toc.querySelectorAll('a.md-toc-inner, a[href^="#"]'))
      const aligned = links.length === headings.length && links.every((link, i) =>
        link.closest('.md-toc-item')?.classList.contains(`md-toc-h${plan.headings[i].level}`))
      links.forEach((link, i) => {
        const href = link.getAttribute('href') ?? ''
        let target: Element | undefined
        if (href.startsWith('#')) {
          try { target = targets.get(decodeURIComponent(href.slice(1))) } catch { return }
        }
        // Print exports can omit ids. Only use document order for a full,
        // level-aligned TOC with matching original title text.
        if (!target && aligned) target = headings[i]
        if (!target) return
        const prefix = plan.headings[headings.indexOf(target)].prefix
        const title = target.textContent?.trim()
        const text = link.textContent?.trim()
        if (prefix && title && text && normalize(title) !== normalize(text)
          && normalize(title) === normalize(prefix + text)) link.prepend(prefix)
      })
    })
  }
  const fences = Array.from(root.children).filter(el => el.matches('pre.md-fences,pre[lang]'))
  addCaptions(fences, plan.fences)
  if (fences.length === plan.fences.length) fences.forEach((pre, i) => {
    const { body } = plan.fences[i]
    const lines = Array.from(pre.querySelectorAll('.CodeMirror-line'), line => line.textContent ?? '')
    if (lines.length && lines.length < body.split('\n').length && !pre.querySelector('svg,canvas,img')) {
      const code = doc.createElement('code')
      code.textContent = body
      pre.replaceChildren(code)
    }
  })
  root.querySelectorAll('[data-inkchapter-toolbar],button[class*="inkchapter-"],.inkchapter-content-block-toolbar').forEach(el => el.remove())
  root.querySelectorAll('*').forEach(el => {
    for (const name of el.getAttributeNames()) if (name.startsWith('data-inkchapter-')) el.removeAttribute(name)
    for (const name of Array.from(el.classList)) if (name.startsWith('inkchapter-')) el.classList.remove(name)
  })
  return template.innerHTML
}

/** Typora separates top-level Pandoc blocks with a newline and comma. */
export function numberNativeBlocks(native: string, plan: ExportNumbers): string {
  if (!native.startsWith('Pandoc (Meta ')) return native
  // Pandoc's writer separates top-level blocks at column two. Keep nested
  // table cells and code strings opaque; do not guess when counts differ.
  const parts = native.split(/\n (?=[\[,])/)
  const insert = (pattern: RegExp, items: ExportNumbers['tables']) => {
    if (!items?.length) return
    const indices = parts.flatMap((s, i) => pattern.test(s) ? [i] : [])
    if (indices.length !== items.length) return
    indices.forEach((index, i) => {
      const { caption, below } = items[i]
      if (!caption) return
      const block = parts[index]
      const p = `Para [Str ${JSON.stringify(caption)}]`
      const end = index === parts.length - 1 ? block.lastIndexOf(']') : block.length
      if (end <= 0) return
      parts[index] = below ? `${block.slice(0, end)}\n ,${p}${block.slice(end)}`
        : `${block[0]}${p}\n ,${block.slice(1)}`
    })
  }
  insert(/^[\[,](?:(?:Para|Plain) \[Image |Figure )/, plan.figures)
  insert(/^[\[,]Table /, plan.tables)
  native = parts.join('\n ')
  const header = /^( [\[,])Header ([1-6]) \("(?:[^"\\]|\\.)*", \[\], \[\]\) \[/gm
  const code = /^( [\[,])(CodeBlock \(.*?\) ("(?:[^"\\]|\\.)*"))(?=\n ,|\]$)/gm
  const headings = Array.from(native.matchAll(header))
  const fences = Array.from(native.matchAll(code))
  if (headings.length === plan.headings.length && headings.every((m, i) => +m[2] === plan.headings[i].level)) {
    const byId = new Map<string, string>()
    for (const [i, match] of headings.entries()) {
      const id = /\("((?:[^"\\]|\\.)*)"/.exec(match[0])?.[1]
      if (id) byId.set(id, byId.has(id) ? '' : plan.headings[i].prefix)
    }
    // Typora emits a static TOC of internal Pandoc links, not a Word TOC
    // field. Ordinary paragraph links must retain their author's wording.
    native = native.replace(/^ [\[,]Div \("toc", \[\], \[\]\) \[Para \[.*$/gm, toc =>
      toc.replace(/(Link \("", \[\], \[\]\) \[)((?:[^\]"\\]|"(?:[^"\\]|\\.)*")*)(\] \("#((?:[^"\\]|\\.)*)",""\))/g,
        (whole, open, label, close, id) => {
          const prefix = byId.get(id)
          if (!prefix) return whole
          const marker = `Str ${JSON.stringify(prefix)}`
          return label.startsWith(marker) ? whole : `${open}${marker},${label}${close}`
        }))
    let index = 0
    native = native.replace(header, match => {
      const prefix = plan.headings[index++].prefix
      return prefix ? `${match}Str ${JSON.stringify(prefix)},` : match
    })
  }
  if (fences.length !== plan.fences.length) return native
  let index = 0
  return native.replace(code, (match, start, block, literal) => {
    const { caption, below, body } = plan.fences[index++]
    if (!caption || JSON.parse(literal).replace(/\r\n/g, '\n') !== body) return match
    const paragraph = `Para [Str ${JSON.stringify(caption)}]`
    return below ? `${match}\n ,${paragraph}` : `${start}${paragraph}\n ,${block}`
  })
}
