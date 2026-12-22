import { ObjectExportError, type ExportDefinition, type ExportObjectLinks } from '../heading-numbering/export-object-links'
import { wordCaptionStyle } from './word-captions'
import { formatEquationLayout } from './word-equation-layout'
import { bookmark, destination } from './word-object-links'

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const m = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
const serial = /^(?:([A-Z]+|\d+(?:\.\d+)*|[A-Z]+(?:\.\d+)+)([.－—–-]))?(0{0,5}[1-9]\d*)$/
const elements = (node: Element | Document, tag: string) => Array.from(node.getElementsByTagNameNS(w,tag))
const attr = (el: Element, name: string) => el.getAttributeNS(w,name) ?? ''
const style = (p: Element) => elements(p,'pStyle')[0]?.getAttributeNS(w,'val')
const equal = (a:string, b:string) => a.replace(/\s+/g,' ').trim() === b.replace(/\s+/g,' ').trim()

function element(parent: Node, tag: string, attrs: Record<string,string> = {}) {
  const el = parent.ownerDocument!.createElementNS(w,'w:' + tag)
  for (const [key,value] of Object.entries(attrs)) el.setAttributeNS(w,'w:' + key,value)
  parent.appendChild(el)
  return el
}
function text(parent: Node, value: string) {
  if (!value) return
  const t = element(element(parent,'r'),'t')
  t.setAttributeNS('http://www.w3.org/XML/1998/namespace','xml:space','preserve')
  t.textContent = value
}
function field(parent: Node, instruction: string, cached: string) {
  const mark = (fldCharType:string) => element(element(parent,'r'),'fldChar',{ fldCharType })
  mark('begin')
  const code = element(element(parent,'r'),'instrText')
  code.setAttributeNS('http://www.w3.org/XML/1998/namespace','xml:space','preserve')
  code.textContent = ' ' + instruction + ' '
  mark('separate'); text(parent,cached); mark('end')
}

/** Reject partial or conflicting projections before replacing anything in the detached package. */
function collect(doc: Document, links: ExportObjectLinks) {
  const all = new Map<string,Element[]>()
  for (const el of elements(doc,'hyperlink')) {
    const key = attr(el,'anchor')
    if (!key.startsWith('IC_')) continue
    const group = all.get(key) ?? []
    group.push(el); all.set(key,group)
  }
  const take = (key:string, expected:string) => {
    const el = all.get(key)?.pop()
    if (!el || !equal(el.textContent ?? '',expected) || elements(el,'drawing').length || elements(el,'fldChar').length)
      throw new ObjectExportError()
    return el
  }
  const prefixes = new Map<Element,string>()
  const pictures = Array.from(elements(doc,'body')[0].children).filter(p =>
    p.localName === 'p' && elements(p,'drawing').length === 1 && !elements(p,'t').some(t=>t.textContent?.trim()))
  const definitions = links.definitions.map(item => {
    if (item.imageTitle) {
      const target = pictures[item.ordinal]
      if (item.kind !== 'figure' || !target) throw new ObjectExportError()
      for (const prop of Array.from(target.getElementsByTagNameNS('*','docPr'))) {
        // Typora's native Pandoc route puts image title in descr; JSON uses the alt.
        const alt = prop.getAttribute('descr')
        if (alt && alt !== item.imageTitle && alt !== item.text) throw new ObjectExportError()
        prop.setAttribute('descr',item.text)
        if (prop.getAttribute('title') === item.imageTitle || prop.getAttribute('title') === 'fig:') prop.removeAttribute('title')
      }
      const p = doc.createElementNS(w,'w:p')
      target.after(p)
      const chapter = serial.exec(item.number)?.[1]
      if (chapter && item.mode === 'auto') prefixes.set(p,chapter)
      return {item,p,target}
    }
    const node = take(destination(item), item.text), p = node.parentElement!
    const { kind } = item
    const target = kind === 'figure' || kind === 'formula' ? p.previousElementSibling : p.nextElementSibling
    if (p.localName !== 'p' || p.parentElement?.localName !== 'body' || !target ||
        Array.from(p.children).some(child => child !== node && child.localName !== 'pPr') ||
        (kind === 'figure' && elements(target,'drawing').length !== 1) ||
        (kind === 'table' && target.localName !== 'tbl') ||
        (kind === 'code' && style(target) !== 'SourceCode') ||
        (kind === 'formula' && !target.getElementsByTagNameNS(m,'oMath').length)) throw new ObjectExportError()
    const chapter = serial.exec(item.number)?.[1]
    if (chapter && item.mode === 'auto' && kind !== 'formula') prefixes.set(p,chapter)
    return { item, p, target }
  })
  const references = [...links.references].reverse().map(ref => ({ ref, node:take(destination(ref),ref.text) }))
  for (const item of [...links.definitions,...links.references]) if (all.get(destination(item))?.length) throw new ObjectExportError()
  return { definitions, references, prefixes }
}

function bookmarks(doc: Document) {
  const names = new Set<string>()
  let next = 0
  for (const start of elements(doc,'bookmarkStart')) {
    names.add(attr(start,'name').toLowerCase())
    next = Math.max(next, Number(attr(start,'id')) + 1)
  }
  return (name: string, parent: Node, write: () => void) => {
    if (names.has(name.toLowerCase()) || !Number.isSafeInteger(next) || next >= 2147483647) throw new ObjectExportError()
    names.add(name.toLowerCase())
    const id = String(next++)
    element(parent,'bookmarkStart',{id,name}); write(); element(parent,'bookmarkEnd',{id})
  }
}

// A REF to the entire OMML delimiter copies a second equation into the prose and
// changes '-' to a minus sign in Word. Reference its numeric fields separately.
function equation(target: Element, item: { id:string; number:string }, mark: ReturnType<typeof bookmarks>) {
  const label = serial.exec(item.number)
  if (!label) throw new ObjectExportError()
  const [, chapter, separator, value] = label
  const row = target.getElementsByTagNameNS(m,'eqArr')[0]?.lastElementChild
  const result = row?.lastElementChild?.lastElementChild
  if (result?.localName !== 'e' || result.parentElement?.localName !== 'd') throw new ObjectExportError()
  const runs = Array.from(result.children)
  const sequence = runs.slice(-5)
  if (!sequence[1]?.textContent?.trim().startsWith('SEQ eq ') || sequence[3]?.textContent !== value ||
      runs.slice(0,-5).filter(r => !/^(SEQ |STYLEREF )/.test(r.textContent?.trim() ?? '')).map(r => r.textContent).join('') !==
        (chapter ? chapter + separator : '')) throw new ObjectExportError()
  const dynamic = !!chapter && /^\d+$/.test(chapter) && runs.length === 11
  if (dynamic) mark(bookmark(item,'chapter'),result,() => runs.slice(0,5).forEach(r => result.appendChild(r)))
  if (dynamic) result.appendChild(runs[5])
  mark(bookmark(item,'number'),result,() => sequence.forEach(r => result.appendChild(r)))
  return { chapter, separator, value, dynamic }
}

export function formatWordObjects(doc: Document, links?: ExportObjectLinks) {
  if (!links) { formatEquationLayout(doc); return }
  const { definitions, references, prefixes } = collect(doc, links)
  const scope = formatEquationLayout(doc,prefixes)
  const mark = bookmarks(doc)
  const chapters = new Map<Element,string>()
  let active = ''
  if (scope) for (const p of Array.from(elements(doc,'body')[0].children)) {
    if (scope.headings.has(p)) active = scope.headings.get(p)!
    else if (prefixes.has(p) && active === prefixes.get(p)) chapters.set(p,active)
  }
  const targets = new Map<string, { id:string; number:string; name:string }>()
  const equations = new Map<string,ReturnType<typeof equation>>()
  if (links.equations?.length) {
    const paragraphs = Array.from(elements(doc,'body')[0].children).filter(p => style(p) === 'InkChapterMath')
    for (const item of links.equations) {
      if (!item.number) continue
      const math = paragraphs[item.sequence]
      if (!math) throw new ObjectExportError()
      targets.set(item.id,item)
      equations.set(item.id,equation(math,item,mark))
    }
  }
  const previous = new Map<string,{ prefix:string; value:number }>()
  for (const { item, p, target } of definitions) {
    const { kind, mode, id, name, number } = item
    if (id) targets.set(id,item)
    if (kind === 'formula') {
      if (id && number) equations.set(id,equation(target,item,mark))
      // Old documents can contain a named link. Preserve its prose and any legacy REF.
      p.replaceChildren()
      if (name && id) mark(bookmark(item,'name'),p,() => text(p,name))
      else text(p,item.text)
      continue
    }
    p.replaceChildren()
    const props = element(p,'pPr')
    const label = wordCaptionStyle[kind].replace(/ /g,'')
    element(props,'pStyle',{val:label})
    if (number) {
      const start = item.caption.indexOf(number,item.prefix.length)
      if (start < 0) throw new ObjectExportError()
      text(p,item.caption.slice(0,start))
      const writeNumber = () => {
        const parts = serial.exec(number)
        if (mode !== 'auto' || !parts || !Number.isSafeInteger(+parts[3]) || +parts[3] > 2147483647) {
          text(p,number); return
        }
        const [, chapter = '', separator = '', value] = parts
        const prior = previous.get(kind)
        const reset = prior?.prefix === chapter ? prior.value + 1 !== +value : +value !== 1 || !!chapter && !chapters.has(p)
        previous.set(kind,{ prefix:chapter, value:+value })
        const dynamic = scope && chapters.has(p)
        if (dynamic) field(p,scope.chinese ? 'SEQ ICChapter \\c \\* ARABIC' : 'STYLEREF ICChapterNumber',chapter)
        else text(p,chapter)
        text(p,separator)
        const restart = reset ? ' \\r ' + Number(value) : dynamic ? ' \\s ' + scope.level : ''
        const format = value.startsWith('0') ? ' \\# "' + '0'.repeat(value.length) + '"' : ' \\* ARABIC'
        field(p,'SEQ ' + (kind === 'figure' ? 'Figure' : kind === 'table' ? 'Table' : 'Code') + restart + format,value)
      }
      if (id) mark(bookmark(item,'number'),p,writeNumber)
      else writeNumber()
      const tail = item.caption.slice(start + number.length)
      text(p,name && tail.endsWith(name) ? tail.slice(0,-name.length) : tail)
    }
    if (name && id) mark(bookmark(item,'name'),p,() => text(p,name))
    else if (name) text(p,name)
  }

  for (const { ref, node } of references) {
    const item = targets.get(ref.id)
    if (!item || !ref.expectedText) throw new ObjectExportError()
    const content = doc.createDocumentFragment()
    const insert = (part:string, cached:string, numeric = false) => {
      const format = numeric ? ' \\# "' + '0'.repeat(cached.startsWith('0') ? cached.length : 1) + '"' : ''
      field(content,'REF ' + bookmark(item,part) + ' \\h' + format,cached)
    }
    if (ref.display === 'name') insert('name',item.name)
    else {
      const { number } = item
      const at = ref.expectedText.lastIndexOf(number)
      if (at < 0 || !number) throw new ObjectExportError()
      text(content,ref.expectedText.slice(0,at))
      const eq = equations.get(item.id)
      if (eq) {
        if (eq.dynamic) insert('chapter',eq.chapter,true)
        else if (eq.chapter) text(content,eq.chapter)
        if (eq.separator) text(content,eq.separator)
        insert('number',eq.value,true)
      } else insert('number',number)
      text(content,ref.expectedText.slice(at + number.length))
    }
    node.replaceWith(content)
  }
}
