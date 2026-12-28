import { ObjectExportError } from './export-object-links'
import { bindWebObjects } from './web-object-links'
import type { ExportNumbers } from './export-numbers'
import { documentCss, professionalExport, tableCss } from './document-typography'
import { ExportImageError } from '../infrastructure/export-local-image'
import { validateImageData } from '../image-management/image-validation'

// Typora may include assistive MathML only in the heading, while both
// surfaces retain the original TeX. Compare copies; keep the output intact.
function exportHeadingText(el: Element): string {
  const selector = 'mjx-container.MathJax + script[type="math/tex"]'
  if (!el.querySelector(selector)) return el.textContent?.trim() ?? ''
  const copy = el.cloneNode(true) as Element
  for (const tex of copy.querySelectorAll(selector)) {
    if (tex.textContent?.trim()) tex.previousElementSibling?.remove()
  }
  return copy.textContent?.trim() ?? ''
}

interface Exporter {
  exportToHTML?(...args: unknown[]): Promise<string>
  editor?: { nodeMap?: { blocks?: unknown } }
  exportCollection?(blocks: unknown, ...args: unknown[]): string
}

// Strip only editor projection, including the actual language bar (whose
// text would otherwise become code). This does not need a numbering plan.
function removeEditorProjection(root: DocumentFragment): void {
  // Only Typora's leading metadata block is non-body. Fenced examples stay visible.
  root.querySelectorAll('.inkchapter-meta-bar[data-inkchapter-ui-root]').forEach(el=>el.remove())
  const first = root.firstElementChild
  if (first?.matches('pre.md-meta-block, [mdtype="meta_block"].md-meta-block')) first.remove()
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
  root.querySelectorAll('span[data-inkchapter-hidden-heading-prefix]').forEach(el => el.replaceWith(...el.childNodes))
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
  if (!/inkchapter-(?:meta-bar|content-toolbar|code-folded|fold-|langbar|toc-number|toc-hidden|hidden-heading-prefix)|in-text-selection|md-focus|md-meta-block/.test(html)) return html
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
      if (error instanceof ExportImageError || error instanceof ObjectExportError) {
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
  const full=professionalExport(plan.typography)
  removeEditorProjection(root)
  const blocks = Array.from(root.children)
  function styleCaption(p: Element, below: boolean, target: Element) {
    const code = target.matches('pre')
    if (full || plan.typography && target.matches('table,figure.table-figure')) p.setAttribute('data-caption-kind',code ? 'code' : target.matches('.md-math-block,[mdtype=math_block]') ? 'formula' : target.querySelector('img') ? 'figure' : 'table')
    p.setAttribute('role', 'caption')
    const style = (p as HTMLElement).style
    const follows = !style.textAlign && !p.hasAttribute('align')
    if (follows) style.textAlign = code ? 'left' : 'center'
    style.textIndent = '0'
    style.fontSize = '90%'
    style.margin = below ? '6px 0 20px' : '20px 0 6px'
    const picture = target.querySelector<HTMLImageElement>('img:only-of-type')
    if (!full && follows && picture && target.querySelectorAll('img').length === 1 &&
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
    if (!full && label && p.childNodes.length === 1 && p.firstChild?.nodeType === 3) {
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
  if (full) pictures.forEach(p=>p.setAttribute('data-document-picture',''))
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
        const title = exportHeadingText(target)
        const text = exportHeadingText(link)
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
  if (plan.links) bindWebObjects(root, plan.links, { figure:pictures, table:normalTables, code:fences, formula:math }, styleCaption)
  root.querySelectorAll('pre.md-fences .CodeMirror textarea').forEach(el => el.remove())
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
      const table = target.closest('table') ?? target.querySelector('table')
      // Chromium otherwise wraps a long caption at the intrinsic width of
      // two tiny cells, sometimes putting only a few characters on each line.
      if (table && plan.typography.tableMode === 'auto' && plan.typography.tableStyle !== 'native' &&
          !table.hasAttribute('width') && !table.style.width && !table.style.minWidth && !table.style.minInlineSize) {
        const length = table.caption?.querySelector('p[role=caption]')?.textContent?.trim().length ?? 0
        // The PNG viewport resets minimum widths. This bounded minimum is safe even there.
        if (length > 18) table.style.setProperty('min-inline-size', 'min(100%, ' + Math.min(length, 34) + 'em)', 'important')
      }
      const label=target.previousElementSibling
      if (!table || table.querySelector('caption') || !label?.matches('p[data-caption-kind=table]')) continue
      const caption=doc.createElement('caption')
      caption.append(label)
      table.prepend(caption)
    }
    if (full) {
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
    }
    const css = doc.createElement('style')
    css.setAttribute('data-document-typography','')
    css.textContent = full ? documentCss(plan.typography,'body #write',!!plan.title) : tableCss(plan.typography,'body #write',false)
    root.prepend(css)
    root.querySelectorAll<HTMLElement>('[role=caption][data-caption-kind]').forEach(el=>{
      for (const prop of ['margin','font-size','line-height','font-weight']) el.style.removeProperty(prop)
    })
  }
  return template.innerHTML
}
