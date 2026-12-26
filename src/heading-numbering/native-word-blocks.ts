import { professionalExport } from './document-typography'
import { nativeWordLinks } from '../infrastructure/word-object-links'
import type { ExportNumbers } from './export-numbers'
import { captionOpenXml, wordCaptionStyle, type CaptionKind } from '../infrastructure/word-captions'
import { restoreHtmlTables } from '../infrastructure/word-html-table'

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

// Typora serializes metadata as a Haskell list. Split only its outer pairs:
// commas and keys inside quoted text, arrays or nested MetaMaps are data.
function wordMetadata(source: string, first: string | undefined, professional: boolean) {
  const meta = /^(Pandoc \(Meta \{unMeta = fromList \[)(.*)(\]\}\))$/.exec(source)
  if (!meta || !meta[2]) return source
  const heading = professional && first && /^\[Header 1 \("(?:[^"\\]|\\.)*", \[\], \[\]\) (\[.*?\])\]?$/.exec(first)
  const entries: string[] = []
  const stack: string[] = []
  let quoted = false, start = 0
  for (let i = 0; i < meta[2].length; i++) {
    const c = meta[2][i]
    if (quoted && c === '\\') { i++; continue }
    if (c === '"') quoted = !quoted
    else if (!quoted) {
      if (c === '(') stack.push(')')
      else if (c === '[') stack.push(']')
      else if (c === '{') stack.push('}')
      else if (c === ')' || c === ']' || c === '}') {
        if (stack.pop() !== c) return source
      } else if (c === ',' && !stack.length) {
        entries.push(meta[2].slice(start,i))
        start = i + 1
      }
    }
  }
  if (quoted || stack.length) return source
  entries.push(meta[2].slice(start))
  // Keep the real heading (and its anchor). Unknown or rich titles stay intact.
  const kept = entries.filter(entry => {
    if (/^\s*\("inkchapter",/.test(entry)) return false
    if (!heading) return true
    const title = /^\s*\("title",\s*MetaInlines (\[.*\])\)\s*$/.exec(entry)
    return !title || !/^\[\s*Str "(?:[^"\\]|\\.)*"(?:,\s*(?:Space|Str "(?:[^"\\]|\\.)*"))*\]$/.test(title[1]) ||
      title[1].replace(/^\[\s*/, '[') !== heading[1].replace(/^\[\s*/, '[')
  })
  return meta[1] + kept.join(',') + meta[3]
}

/** Typora separates top-level Pandoc blocks with a newline and comma. */
export function numberNativeBlocks(native: string, plan: ExportNumbers, doc = globalThis.document): string {
  if (!native.startsWith('Pandoc (Meta ')) return native
  // Pandoc's writer separates top-level blocks at column two. Keep nested
  // table cells and code strings opaque; do not guess when counts differ.
  const parts = native.split(/\n (?=[\[,])/)
  parts[0] = wordMetadata(parts[0], parts[1], professionalExport(plan.typography))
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
  return plan.links ? nativeWordLinks(native, plan.links) : native
}
