import type { ObjectNumberPersistenceService } from './object-number-persistence-service'
import { captionOpenXml, wordCaptionStyle, type CaptionKind } from '../infrastructure/word-captions'
import { documentCss, type Typography } from './document-typography'
import { htmlTableBindings, restoreHtmlTables } from '../infrastructure/word-html-table'
import { ExportImageError } from '../infrastructure/export-local-image'
import { validateImageData } from '../image-management/image-inline'

type Materialization = ReturnType<ObjectNumberPersistenceService['materializeNumberedMarkdown']>
export function markdownColumns(markdown:string, plan:Materialization['objectPlan']) {
  const lines=markdown.split(/\r\n?|\n/)
  return plan.objects.filter(o=>o.kind==='table').map(o=>{
    const row=lines[o.startLine]?.trim().replace(/^\||\|$/g,'') ?? ''
    return row.split('|').map(part=>{
      const cell=part.trim()
      if (!/^:?-+:?$/.test(cell)) return ''
      return cell.endsWith(':') ? cell.startsWith(':')?'center':'right' : cell.startsWith(':')?'left':''
    })
  })
}
export function exportNumbers(markdown: string, { headingPlan, objectPlan }: Materialization) {
  const lines = markdown.split(/\r\n?|\n/)
  const headings = headingPlan.headings.map(item => {
    const marker = /^ {0,3}#{1,6}[ \t]+/.exec(item.before)?.[0] ?? ''
    const prefix = item.action === 'write' && item.after.endsWith(item.before.slice(marker.length))
      ? item.after.slice(marker.length, marker.length + item.after.length - item.before.length) : ''
    return { level: item.level, prefix }
  })
  const binding = (o: Materialization['objectPlan']['objects'][number]) => ({
    caption: o.duplicateCaptionLines.length ? null : o.action === 'write' ? o.after : o.before,
    existing: o.captionLine != null,
    below: o.captionLine != null ? o.captionPlacement === 'below'
      : objectPlan.edits.some(e => e.kind === 'insert' && e.index === o.endLine && e.lines?.includes(o.after ?? '')),
  })
  const fences = objectPlan.objects.filter(o => o.kind === 'code').map(o => ({
    body: lines.slice(o.startLine, o.endLine - 1).join('\n'),
    ...binding(o),
  }))
  const formulas = objectPlan.objects.filter(o => o.kind === 'formula').map(o =>
    o.action === 'write' && o.expected?.numberText ? `(${o.expected.numberText})` : null)
  const captions = (kind: 'figure' | 'table') => objectPlan.objects.filter(o => o.kind === kind).map(binding)
  const htmlTables = typeof document !== 'undefined' && /<table\b/i.test(markdown)
    ? htmlTableBindings(markdown,document) : []
  const imageParagraphs = markdown.match(/^ {0,3}<p(?:[ \t][^>]*)?>[^\r\n]*<img\b[^\r\n]*<\/p>[ \t]*$/gim) ?? []
  return { imageParagraphs, headings, fences, formulas, figures: captions('figure'), tables: captions('table'), htmlTables, columns:markdownColumns(markdown,objectPlan), styled: true }
}
type Numbers = ReturnType<typeof exportNumbers>
type Binding = { caption: string | null; below: boolean; existing?: boolean }
export type ExportNumbers = Pick<Numbers, 'headings'> & Partial<Pick<Numbers, 'formulas' | 'styled'>> & {
  figures?: Binding[]; tables?: Binding[]; fences: (Binding & { body: string })[]
  typography?: Typography; title?: boolean
  htmlTables?: ReturnType<typeof htmlTableBindings>
  imageParagraphs?: string[]
  imageData?: (src:string)=>string | undefined
  columns?:string[][]
}

interface Exporter {
  exportToHTML?(...args: unknown[]): Promise<string>
  editor?: { nodeMap?: { blocks?: unknown } }
  exportCollection?(blocks: unknown, ...args: unknown[]): string
}

// Strip only editor projection, including the actual language bar (whose
// text would otherwise become code). This does not need a numbering plan.
function removeEditorProjection(root: DocumentFragment): void {
  // The HTML/PDF path clones the equation host. PNG can return only the
  // MathJax container, with Typora's selection still painted on its SVG.
  for (const host of root.querySelectorAll('.md-math-block[mdtype="math_block"], .md-math-block.mathjax-block')) {
    host.classList.remove('md-focus')
  }
  for (const svg of root.querySelectorAll('mjx-container > svg.in-text-selection, mjx-container > svg[class=""]')) {
    svg.classList.remove('in-text-selection')
    if (!svg.getAttribute('class')) svg.removeAttribute('class')
  }
  // Rebuild labels from the export plan, never from a possibly stale live TOC.
  // A user-authored span or a source number is not an editor projection.
  root.querySelectorAll('span.inkchapter-toc-number[data-inkchapter-toc-number="true"]').forEach(el => el.remove())
  root.querySelectorAll('.inkchapter-toc-hidden').forEach(el => el.classList.remove('inkchapter-toc-hidden'))
  root.querySelectorAll('[data-inkchapter-content-toolbar],.inkchapter-content-toolbar,button.inkchapter-content-toolbar__btn--fold-bottom')
    .forEach(el => el.remove())
  for (const el of root.querySelectorAll<HTMLElement>('pre.md-fences,pre[data-inkchapter-code-folded]')) {
    el.classList.remove('inkchapter-code-folded')
    el.style.removeProperty('--ink-fold-preview-height')
    for (const name of el.getAttributeNames()) {
      if (/^data-inkchapter-(?:langbar$|code-folded$|fold-(?:control|diag|preview|summary)$)/.test(name)) el.removeAttribute(name)
    }
  }
}

function withoutEditorProjection(html: string): string {
  if (!/inkchapter-(?:content-toolbar|code-folded|fold-|langbar|toc-number|toc-hidden)|in-text-selection|md-focus/.test(html)) return html
  const template = document.createElement('template')
  template.innerHTML = html
  removeEditorProjection(template.content)
  return template.innerHTML
}

export function bindNumberedHtml(api: Exporter | undefined, resolve: () => ExportNumbers | null,
  report?: (message: string) => void, begin?: () => { close(): void }): () => void {
  const original = api?.exportCollection
  if (!api || !original) return () => {}
  const own = Object.getOwnPropertyDescriptor(api, 'exportCollection')
  function wrapped(this: Exporter, blocks: unknown, ...args: unknown[]) {
    const html = original!.call(this, blocks, ...args)
    if (!blocks || this.editor?.nodeMap?.blocks !== blocks) return html
    try {
      const plan = resolve()
      if (plan) return numberHtmlFragment(document, html, plan)
    } catch (error) {
      if (error instanceof ExportImageError) {
        report?.(error.message)
        throw error
      }
    }
    return withoutEditorProjection(html)
  }
  api.exportCollection = wrapped
  const exportHtml=api.exportToHTML
  const htmlDescriptor=Object.getOwnPropertyDescriptor(api,'exportToHTML')
  const clean=(html:string)=>typeof html==='string' && html.includes('data-document-picture') ?
    html.replace(/<link\b[^>]*\bhref=["']https:\/\/fonts\.googleapis\.com\/css\?family=Open\+Sans:[^"']*["'][^>]*>/gi,'') : html
  const complete=exportHtml && function(this:Exporter,...args:unknown[]) {
    const pending = exportHtml.apply(this,args)
    const task = begin?.()
    return pending.then(async html => {
      if (typeof html === 'string' && /<img\b/i.test(html)) {
        const template = document.createElement('template')
        template.innerHTML = html
        const seen = new Set<string>()
        let index = 0
        for (const img of Array.from(template.content.querySelectorAll('img'))) {
          index++
          const src = img.getAttribute('src') ?? ''
          if (!/^data:image\//i.test(src) || seen.has(src)) continue
          seen.add(src)
          try { await validateImageData(src) }
          catch {
            const message = `第 ${index} 张图片解码失败或尺寸过大，请检查原图`
            report?.(message)
            throw new ExportImageError(message)
          }
        }
      }
      return clean(html)
    }).finally(() => task?.close())
  }
  if (complete) api.exportToHTML=complete
  return () => {
    if (complete && api.exportToHTML===complete) {
      if (htmlDescriptor) Object.defineProperty(api,'exportToHTML',htmlDescriptor)
      else delete api.exportToHTML
    }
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
  removeEditorProjection(root)
  const blocks = Array.from(root.children)
  function styleCaption(p: Element, below: boolean, target: Element) {
    const code = target.matches('pre')
    if (plan.typography) p.setAttribute('data-caption-kind',code ? 'code' : target.querySelector('img') ? 'figure' : 'table')
    p.setAttribute('role', 'caption')
    const style = (p as HTMLElement).style
    const follows = !style.textAlign && !p.hasAttribute('align')
    if (follows) style.textAlign = code ? 'left' : 'center'
    style.textIndent = '0'
    style.fontSize = '90%'
    style.margin = below ? '6px 0 20px' : '20px 0 6px'
    const picture = target.querySelector<HTMLImageElement>('img:only-of-type')
    if (!plan.typography && follows && picture && target.querySelectorAll('img').length === 1 &&
      /^\d+(?:\.\d+)?(?:%|px)$/.test(picture.style.width)) {
      style.width = picture.style.width
      style.maxWidth = '100%'
      style.marginLeft = picture.style.marginLeft || 'auto'
      style.marginRight = picture.style.marginRight || 'auto'
    }
    style.fontWeight = '400'
    style.lineHeight = '1.4'
    style.breakInside = 'avoid'
    style[below ? 'breakBefore' : 'breakAfter'] = 'avoid'
    const objectStyle = (target as HTMLElement).style
    const edge = below ? 'marginBottom' : 'marginTop'
    if (objectStyle[edge] !== '0px') objectStyle[edge] = '0'
    objectStyle[below ? 'breakAfter' : 'breakBefore'] = 'avoid'
    if (target.matches('p,figure') && target.querySelector('img') && !objectStyle.textAlign) {
      objectStyle.textAlign = 'center'
      objectStyle.lineHeight = '0'
    }
    target.querySelectorAll<HTMLElement>('img,table').forEach(el => {
      el.style.marginTop = el.style.marginBottom = '0'
    })
    const label = /^((?:图|表|代码|Figure|Table|Code)\s*[\dA-Z]+(?:[.-]\d+)*)(?=\s+\S)/i.exec(p.textContent ?? '')
    if (!plan.typography && label && p.childNodes.length === 1 && p.firstChild?.nodeType === 3) {
      const span = doc.createElement('span')
      span.style.fontWeight = '500'
      span.textContent = label[1]
      p.replaceChildren(span, p.textContent!.slice(label[1].length))
    }
  }
  const addCaptions = (targets: Element[], captions: ExportNumbers['tables']) => {
    if (!captions || targets.length !== captions.length) return
    targets.forEach((target, i) => {
      const { caption, below } = captions[i]
      if (!caption) return
      const neighbor = below ? target.nextElementSibling : target.previousElementSibling
      if (neighbor?.textContent?.trim() === caption.trim()) {
        if (neighbor.matches('p')) styleCaption(neighbor, below, target)
        return
      }
      if (captions[i].existing) return
      const p = doc.createElement('p')
      p.textContent = caption
      styleCaption(p, below, target)
      if (below) target.after(p)
      else target.before(p)
    })
  }
  const pictures=blocks.filter(el => el.matches('p,figure:not(.table-figure)') &&
    !el.textContent?.trim() && el.querySelectorAll('img').length === 1)
  if (plan.typography) pictures.forEach(p=>p.setAttribute('data-document-picture',''))
  if (plan.imageData) root.querySelectorAll('img[src]').forEach(img=>{
    const data=plan.imageData!(img.getAttribute('src')!)
    if (data) img.setAttribute('src',data)
  })
  addCaptions(pictures, plan.figures)
  const tables = blocks.filter(el => el.matches('table,figure.table-figure'))
  const htmlTables = new Set<Element>()
  for (const item of plan.htmlTables ?? []) {
    const matches = tables.filter(el=>el.textContent?.trim()===item.text &&
      el.previousElementSibling?.matches('p') && el.previousElementSibling.textContent?.trim()===item.caption)
    if (matches.length!==1) continue
    htmlTables.add(matches[0])
    styleCaption(matches[0].previousElementSibling!,false,matches[0])
  }
  const normalTables=tables.filter(el=>!htmlTables.has(el))
  addCaptions(normalTables, plan.tables)
  if (normalTables.length===plan.columns?.length) normalTables.forEach((table,i)=>{
    const columns=plan.columns![i]
    table.querySelectorAll('tr').forEach(row=>{
      if (row.children.length!==columns.length) return
      Array.from(row.children).forEach((cell,j)=>{
        if(columns[j] && !cell.hasAttribute('align') && !(cell as HTMLElement).style.textAlign)
          (cell as HTMLElement).style.textAlign=columns[j]
      })
    })
  })
  const math = Array.from(root.children).filter(el => el.matches('.md-math-block,[mdtype="math_block"]'))
  if (plan.formulas && math.length === plan.formulas.length) {
    math.forEach((block, index) => {
      const text = plan.formulas?.[index]
      block.querySelectorAll('.inkchapter-formula-number,[data-inkchapter-formula-number]').forEach(el => el.remove())
      // The image serializer has already laid out its own grid cell. Reuse it
      // instead of placing a second absolutely positioned label over it.
      const imageNumber = block.querySelector('[data-inkchapter-image-equation]')
      if (imageNumber) {
        imageNumber.setAttribute('data-equation-number','')
        if (text) imageNumber.textContent = text
        else imageNumber.remove()
        return
      }
      if (!text || block.querySelector('mjx-tag,.MathJax_tag')) return
      const number = doc.createElement('span')
      number.setAttribute('data-equation-number','')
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
    root.querySelectorAll('.md-toc, [mdtype="toc"], .table-of-contents').forEach(toc => {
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
    if (el.hasAttribute('style')) (el as HTMLElement).style?.removeProperty('--ic-table-gap')
    for (const name of el.getAttributeNames()) if (name.startsWith('data-inkchapter-')) el.removeAttribute(name)
    for (const name of Array.from(el.classList)) if (name.startsWith('inkchapter-')) el.classList.remove(name)
  })
  if (plan.typography) {
    // Keep each leading label inside its printable object. A native caption
    // can move with the first table row without making a long table unbreakable.
    for (const target of tables) {
      const table=target.matches('table')?target:target.querySelector('table')
      const label=target.previousElementSibling
      if (!table || table.querySelector('caption') || !label?.matches('p[data-caption-kind=table]')) continue
      const caption=doc.createElement('caption')
      caption.append(label)
      table.prepend(caption)
    }
    for (const pre of fences) {
      const label=pre.previousElementSibling
      if (!label?.matches('p[data-caption-kind=code]')) continue
      const group=doc.createElement('div')
      group.setAttribute('data-code-group','')
      label.before(group)
      group.append(label,pre)
      if ((pre.textContent?.length ?? 0)<320 && pre.querySelectorAll('.CodeMirror-line').length<6)
        group.style.breakInside='avoid'
    }
    let references=false
    for (const el of blocks) {
      const text=el.textContent?.trim() ?? ''
      if (/^H[1-6]$/.test(el.tagName)) references=false
      if (el.matches('p,h1,h2,h3,h4,h5,h6') && /^(参考文献|References)$/i.test(text)) references=true
      else if (references && el.matches('p') && /^\[\d+\]\s+\S/.test(text)) el.setAttribute('data-document-role','references')
      else if (el.matches('h1,h2,h3,h4,h5,h6') && /^(摘要|Abstract)$/i.test(text)) el.setAttribute('data-document-role','abstract-heading')
      else if (el.matches('p') && /^(关键词|Keywords)[:：]?$/i.test(el.querySelector('strong,b')?.textContent?.trim() ?? '') &&
        /^(关键词|Keywords)(?:[:：]|\s)/i.test(text)) el.setAttribute('data-document-role','keywords')
    }
    const css = doc.createElement('style')
    css.setAttribute('data-document-typography','')
    css.textContent = documentCss(plan.typography,'body #write',!!plan.title)
    root.prepend(css)
    root.querySelectorAll<HTMLElement>('[role=caption][data-caption-kind]').forEach(el=>{
      for (const prop of ['margin','font-size','line-height','font-weight']) el.style.removeProperty(prop)
    })
  }
  return template.innerHTML
}

// Typora flattens raw HTML paragraphs to a single Str and drops their images.
// Only restore a unique, unchanged text projection with validated resources.
function restoreImageParagraphs(parts:string[], plan:ExportNumbers, doc?:Document) {
  if (!plan.imageParagraphs?.length || !plan.imageData || !doc) return
  const candidates = new Map<string,Element | null>()
  for (const raw of plan.imageParagraphs) {
    const template=doc.createElement('template')
    template.innerHTML=raw.trim()
    const p=template.content.firstElementChild
    if (template.content.childElementCount!==1 || p?.tagName!=='P' || !p.querySelector('img')) continue
    const key=p.textContent ?? ''
    candidates.set(key,candidates.has(key) ? null : p)
  }
  for (const [text,p] of candidates) {
    if (!p || !text.trim()) continue
    const original=`Para [Str ${JSON.stringify(text)}]`
    const matches=parts.flatMap((s,i)=>s.slice(1)===(original+(i===parts.length-1?']':''))?[i]:[])
    if (matches.length!==1) continue
    const inlines:string[]=[]
    for (const node of Array.from(p.childNodes)) {
      if (node.nodeType===3) { inlines.push(`Str ${JSON.stringify(node.textContent)}`); continue }
      if (node.nodeName!=='IMG') break
      const image=node as HTMLImageElement
      const src=image.getAttribute('src') ?? ''
      if (!src || /^(?:[a-z]+:|[/\\])/i.test(src) || !plan.imageData(src)) break
      const width=image.getAttribute('width') ?? ''
      const attrs=/^[1-9]\d{0,3}$/.test(width) ? `[("width","${width}px")]` : '[]'
      inlines.push(`Image ("",[],${attrs}) [Str ${JSON.stringify(image.alt)}] (${JSON.stringify(src)},"")`)
    }
    if (inlines.length===p.childNodes.length) {
      const index=matches[0]
      parts[index]=parts[index][0]+`Para [${inlines.join(', ')}]`+(index===parts.length-1?']':'')
    }
  }
}

/** Typora separates top-level Pandoc blocks with a newline and comma. */
export function numberNativeBlocks(native: string, plan: ExportNumbers, doc = globalThis.document): string {
  if (!native.startsWith('Pandoc (Meta ')) return native
  // Pandoc's writer separates top-level blocks at column two. Keep nested
  // table cells and code strings opaque; do not guess when counts differ.
  const parts = native.split(/\n (?=[\[,])/)
  const paragraph = (kind: CaptionKind, value: string, text: string, below: boolean) => {
    if (!plan.styled) return value
    if (kind !== 'code' && /^Para \[(?:Str "(?:[^"\\]|\\.)*"|Space|,\s*)+\]$/.test(value))
      return `RawBlock (Format "openxml") ${JSON.stringify(captionOpenXml(kind, text, below))}`
    return `Div ("", [], [("custom-style","${wordCaptionStyle[kind]}")]) [${value}]`
  }
  const insert = (pattern: RegExp, items: ExportNumbers['tables'], kind: CaptionKind) => {
    if (!items?.length) return
    const indices = parts.flatMap((s, i) => pattern.test(s) ? [i] : [])
    if (indices.length !== items.length) return
    indices.forEach((index, i) => {
      const { caption, below } = items[i]
      if (!caption) return
      const block = parts[index]
      if (kind === 'code') {
        const literal = /("(?:[^"\\]|\\.)*")\]?$/.exec(block)
        if (!literal || JSON.parse(literal[1]).replace(/\r\n/g, '\n') !== plan.fences[i].body) return
      }
      if (items[i].existing) {
        const j = index + (below ? 1 : -1)
        const neighbor = parts[j]
        if (!neighbor || !/^[\[,]Para \[/.test(neighbor)) return
        const end = j === parts.length - 1 ? neighbor.lastIndexOf(']') : neighbor.length
        const original = neighbor.slice(1, end)
        const text = Array.from(original.matchAll(/Str ("(?:[^"\\]|\\.)*")|Space/g),
          m => m[1] ? JSON.parse(m[1]) : ' ').join('')
        if (text.trim() === caption.trim()) parts[j] = neighbor[0] + paragraph(kind, original, text, below) + neighbor.slice(end)
        return
      }
      const p = paragraph(kind, `Para [Str ${JSON.stringify(caption)}]`, caption, below)
      const end = index === parts.length - 1 ? block.lastIndexOf(']') : block.length
      if (end <= 0) return
      parts[index] = below ? `${block.slice(0, end)}\n ,${p}${block.slice(end)}`
        : `${block[0]}${p}\n ,${block.slice(1)}`
    })
  }
  insert(/^[\[,](?:(?:Para|Plain) \[Image |Figure )/, plan.figures, 'figure')
  insert(/^[\[,]Table /, plan.tables, 'table')
  insert(/^[\[,]CodeBlock /, plan.fences, 'code')
  restoreImageParagraphs(parts, plan, doc)
  if (plan.htmlTables?.length) restoreHtmlTables(parts,plan.htmlTables)
  native = parts.join('\n ')
  const header = /^( [\[,])Header ([1-6]) \("(?:[^"\\]|\\.)*", \[\], \[\]\) \[/gm
  const headings = Array.from(native.matchAll(header))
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
  return native
}
