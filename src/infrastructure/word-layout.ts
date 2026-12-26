import { deflateRawSync, inflateRawSync } from 'zlib'
import * as fs from 'fs'
import * as path from 'path'
import { parseMarkdownImageReferences } from '../image-management/image-asset-model'
import { adjacentImageCaption } from '../image-management/image-caption'
import { figureBindings } from '../image-management/managed-figure'
import { wordCaptionStyle } from './word-captions'
import { formatWordObjects } from './word-object-fields'
import type { ExportObjectLinks } from '../heading-numbering/export-object-links'
import { ensureChapterStyle, formatTable, syncTableWidths, wordPage, wordStyles } from './word-typography'
import { academic, professionalExport, type Typography } from '../heading-numbering/document-typography'

export function wordImagePlan(source: string, file: string) {
  const refs = parseMarkdownImageReferences(source, file)
  const lookup = figureBindings(source)
  const images = typeof document==='undefined' ? [] : Array.from(document.querySelectorAll<HTMLImageElement>('#write .md-image img,#write .md-htmlblock img'))
  return refs.map((ref,index): {
    name:string; border?:string; htmlSource?:string; markdownSource?:string; embedded?:string; ratio?:number; description?:string; asset?:string; caption:string | undefined; alt?:string; align?:string | null; width:string
  } | null => {
    const image = images.length === refs.length ? images[index] : undefined
    const src = image?.closest('.md-image')?.getAttribute('data-src') || image?.getAttribute('src')
    const ratio = image?.naturalHeight && image.naturalWidth && (src === ref.rawDestination || src === ref.resolved.decoded)
      ? image.naturalHeight / image.naturalWidth : undefined
    const bound = lookup(ref)
    const adjacent = adjacentImageCaption(source, ref)
    const caption = bound && !bound.blocked ? bound.label : adjacent && adjacent.label + adjacent.before
    const asset = ref.resolved.fsPath || ref.resolved.raw
    const name = /^(data:image\/|https?:)/i.test(ref.resolved.raw) ? 'Image'
      : path.basename(ref.resolved.fsPath || ref.rawDestination)
    // Typora can omit Markdown alt text when exporting mixed HTML and Markdown figures.
    if (ref.syntax !== 'html-img') {
      return { name, asset, ratio, markdownSource:ref.resolved.raw, description:ref.altText, caption, width: '' }
    }
    const token = source.slice(ref.tokenStart, ref.tokenEnd)
    // Read inert attributes, never load the referenced resource.
    const template = document.createElement('template')
    template.innerHTML = token
    const img = template.content.querySelector('img')
    if (!img || template.content.childElementCount !== 1) return null
    const style = img.style
    const left = style.marginLeft, right = style.marginRight
    const align = left === 'auto' && right === 'auto' ? 'center'
      : left === 'auto' && right === '0px' ? 'right'
      : left === '0px' && right === 'auto' ? 'left' : img.getAttribute('align')?.trim().toLowerCase()
    return {
      alt: img.alt, htmlSource: img.getAttribute('src') ?? undefined, name, ratio, description:ref.altText, asset, caption,
      align, border: style.borderStyle === 'solid' ? style.borderColor : undefined, width: style.width || img.getAttribute('width') || '',
    }
  })
}
type Plan = ReturnType<typeof wordImagePlan>

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0)
  return value
})

function crc32(bytes: Buffer) {
  let value = 0xffffffff
  for (const byte of bytes) value = crcTable[(value ^ byte) & 255] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

// Pandoc can give WebP a placeholder 3:2 extent. Read the actual packaged
// media, not the active editor or a second copy of the original file.
function webpRatio(bytes: Buffer) {
  if (bytes.length < 25 || bytes.toString('latin1',0,4) !== 'RIFF' || bytes.readUInt32LE(4)+8 !== bytes.length ||
      bytes.toString('latin1',8,12) !== 'WEBP') return
  const type = bytes.toString('latin1',12,16), size = bytes.readUInt32LE(16)
  if (size+20 > bytes.length) return
  if (type === 'VP8L' && size >= 5 && bytes[20] === 0x2f) {
    const bits = bytes.readUInt32LE(21)
    return ((bits >>> 14 & 0x3fff)+1) / ((bits & 0x3fff)+1)
  }
  if (type === 'VP8X' && size === 10) return (bytes.readUIntLE(27,3)+1) / (bytes.readUIntLE(24,3)+1)
  if (type === 'VP8 ' && size >= 10 && bytes.readUIntBE(23,3) === 0x9d012a) {
    const width = bytes.readUInt16LE(26) & 0x3fff, height = bytes.readUInt16LE(28) & 0x3fff
    if (width && height) return height / width
  }
}

type PackageEntry = { name: string; entry: Buffer; local: Buffer; content: Buffer }
function unpack({entry, content}: PackageEntry, limit: number) {
  const method = entry.readUInt16LE(10)
  if (method !== 0 && method !== 8) throw Error('DOCX_COMPRESSION')
  const size = entry.readUInt32LE(24)
  if (size > limit) throw Error('DOCX_SIZE')
  const raw = method ? inflateRawSync(new Uint8Array(content), {maxOutputLength: limit}) : content
  if (raw.length !== size || crc32(raw) !== entry.readUInt32LE(16)) throw Error('DOCX_CRC')
  return raw
}

function webpRelationships(entries: PackageEntry[], parser: DOMParser) {
  const ratios = new Map<string,number>()
  const media = entries.filter(item => /^word\/media\/[^/]+\.webp$/i.test(item.name))
  const rels = entries.find(item => item.name === 'word/_rels/document.xml.rels')
  if (!media.length || !rels) return ratios
  const xml = parser.parseFromString(unpack(rels, 4*1024*1024).toString('utf8'), 'application/xml')
  const targets = new Map<string,string[]>()
  for (const rel of Array.from(xml.getElementsByTagNameNS('*','Relationship'))) {
    const id = rel.getAttribute('Id'), target = rel.getAttribute('Target')
    if (!id || !target || rel.getAttribute('TargetMode') === 'External' || !rel.getAttribute('Type')?.endsWith('/image')) continue
    const key = target.startsWith('/') ? target.slice(1) : 'word/' + target
    if (!targets.has(key)) targets.set(key,[])
    targets.get(key)!.push(id)
  }
  let remaining = 128*1024*1024
  for (const item of media) {
    const ids = targets.get(item.name)
    if (!ids) continue
    const bytes = unpack(item, Math.min(remaining,32*1024*1024))
    remaining -= bytes.length
    const ratio = webpRatio(bytes)
    if (ratio) for (const id of ids) ratios.set(id,ratio)
  }
  return ratios
}

/** Only handle classic single-disk Pandoc packages. Never unpack paths to disk. */
export type WordTheme = { page?: import('../heading-numbering/layout-options').PageLayout; typography: Typography | undefined; title: boolean; columns?:string[][]; links?:ExportObjectLinks }
export function formatWordPackage(input: Buffer, parser = new DOMParser(), serializer = new XMLSerializer(), plan: Plan = [],
  theme: WordTheme = {typography:academic,title:false}) {
  const end = input.length - 22
  if (end < 0 || input.readUInt32LE(end) !== 0x06054b50 || input.readUInt32LE(end+4)) throw Error('DOCX_DIRECTORY')
  const count = input.readUInt16LE(end+10)
  let offset = input.readUInt32LE(end+16)
  const central: Buffer[] = [], files: Buffer[] = []
  const entries: PackageEntry[] = []
  let position = 0, found = false
  for (let i=0; i<count; i++) {
    if (input.readUInt32LE(offset) !== 0x02014b50) throw Error('DOCX_ENTRY')
    const nameLength = input.readUInt16LE(offset+28)
    const size = 46 + nameLength + input.readUInt16LE(offset+30) + input.readUInt16LE(offset+32)
    const entry = Buffer.from(new Uint8Array(input.subarray(offset, offset+size)))
    const name = entry.toString('utf8',46,46+nameLength)
    offset += size
    const start = entry.readUInt32LE(42)
    if (input.readUInt32LE(start) !== 0x04034b50 || (entry.readUInt16LE(8) & 1)) throw Error('DOCX_HEADER')
    const body = start + 30 + input.readUInt16LE(start+26) + input.readUInt16LE(start+28)
    const local = Buffer.from(new Uint8Array(input.subarray(start,body)))
    const content = input.subarray(body,body+entry.readUInt32LE(20))
    if (content.length !== entry.readUInt32LE(20)) throw Error('DOCX_TRUNCATED')
    entries.push({name,entry,local,content})
  }
  if (offset !== end) throw Error('DOCX_STRUCTURE')
  const ratios = webpRelationships(entries, parser)
  for (const item of entries) {
    const {name,entry,local} = item
    let {content} = item
    if (name === 'word/document.xml' || name === 'word/styles.xml') {
      const method = entry.readUInt16LE(10)
      const raw = unpack(item,64*1024*1024)
      const doc = parser.parseFromString(raw.toString('utf8'), 'application/xml')
      if (doc.querySelector('parsererror')) throw Error('DOCX_XML')
      if (name === 'word/document.xml') {
        found = true
        if (professionalExport(theme.typography)) wordPage(doc,theme.page)
        formatWordDocument(doc, plan, theme, ratios)
      } else {
        formatCaptionStyles(doc)
        ensureChapterStyle(doc)
        if (theme.typography) wordStyles(doc,theme.typography,theme.title)
      }
      const bytes = Buffer.from(serializer.serializeToString(doc))
      content = method ? deflateRawSync(new Uint8Array(bytes)) : bytes
      entry.writeUInt32LE(crc32(bytes),16)
      entry.writeUInt32LE(content.length,20)
      entry.writeUInt32LE(bytes.length,24)
    }
    // Central directory sizes replace any optional ZIP data descriptor.
    entry.writeUInt16LE(entry.readUInt16LE(8) & ~8,8)
    local.writeUInt16LE(entry.readUInt16LE(8),6)
    local.set(entry.subarray(16,28),14)
    entry.writeUInt32LE(position,42)
    files.push(local,content)
    central.push(entry)
    position += local.length + content.length
  }
  if (!found) throw Error('DOCX_STRUCTURE')
  const footer = Buffer.from(new Uint8Array(input.subarray(end)))
  footer.writeUInt32LE(position,16)
  return Buffer.concat([...files,...central,footer].map(bytes => new Uint8Array(bytes)))
}

function child(parent: Element, name: string, first = false) {
  const old = Array.from(parent.children).find(x => x.namespaceURI === w && x.localName === name)
  if (old) return old
  const element = parent.ownerDocument.createElementNS(w, 'w:' + name)
  parent.insertBefore(element, first ? parent.firstChild : null)
  return element
}
function value(parent: Element, name: string, val: string) {
  child(parent,name).setAttributeNS(w,'w:val',val)
}
function removeProperties(parent: Element, names: string[]) {
  for (const el of Array.from(parent.children)) {
    if (el.namespaceURI === w && names.includes(el.localName)) el.remove()
  }
}
export function formatCaptionStyles(doc: Document) {
  const styles = Array.from(doc.getElementsByTagNameNS(w,'style'))
  const normal = styles.find(s => s.getAttributeNS(w,'styleId') === 'Normal')
  const size = Number(normal?.getElementsByTagNameNS(w,'sz')[0]?.getAttributeNS(w,'val') || 22)
  for (const name of ['InkChapter Picture', ...Object.values(wordCaptionStyle)]) {
    const id = name.replace(/ /g,'')
    let style = styles.find(s => s.getAttributeNS(w,'styleId') === id)
    if (!style) {
      style = doc.createElementNS(w,'w:style')
      style.setAttributeNS(w,'w:type','paragraph')
      style.setAttributeNS(w,'w:styleId',id)
      value(style,'name',name)
      doc.documentElement.appendChild(style)
    }
    // Pandoc's Caption base toggles italics. Keep the four styles independent of it.
    value(style,'basedOn','Normal')
    const picture = id === 'InkChapterPicture'
    const below = id === 'ImageCaption'
    const p = child(style,'pPr')
    removeProperties(p,['keepNext','keepLines','numPr','spacing','ind','jc'])
    value(p,'keepNext',picture || below ? '0' : '1')
    value(p,'keepLines','1')
    value(child(p,'numPr'),'numId','0')
    const gap = child(p,'spacing')
    gap.setAttributeNS(w,'w:before',below ? '90' : '300')
    gap.setAttributeNS(w,'w:after',picture ? '0' : below ? '300' : '90')
    const indent = child(p,'ind')
    for (const key of ['left','right','firstLine']) indent.setAttributeNS(w,'w:'+key,'0')
    value(p,'jc',id === 'CodeCaption' ? 'left' : 'center')
    if (picture) continue
    const r = child(style,'rPr')
    value(r,'i','0')
    value(r,'iCs','0')
    value(r,'sz',String(Math.round(size * .9)))
  }
}
function applyPictureSize(doc: Document, drawing: Element, width: string, ratio?:number, embeddedRatio?: number) {
  const size = /^(\d+(?:\.\d+)?)(px|%)?$/.exec(width)
  const section = doc.getElementsByTagNameNS(w,'sectPr')
  if ((!size && (!embeddedRatio || width)) || section.length > 1) return
  const page = section[0]?.getElementsByTagNameNS(w,'pgSz')[0]
  const margin = section[0]?.getElementsByTagNameNS(w,'pgMar')[0]
  // The default Pandoc package has an empty sectPr (Letter, 1.25 inch margins).
  const twips = Number(page?.getAttributeNS(w,'w') ?? 12240) -
    Number(margin?.getAttributeNS(w,'left') ?? 1800) - Number(margin?.getAttributeNS(w,'right') ?? 1800) -
    Number(margin?.getAttributeNS(w,'gutter') ?? 0)
  const body = twips * 635
  const extent = drawing.getElementsByTagNameNS('*','extent')[0]
  const cx = size ? Math.round(Math.min(body, Number(size[1]) * (size[2] === '%' ? body / 100 : 9525)))
    : Number(extent?.getAttribute('cx'))
  if (!extent || !(cx > 0)) return
  const cy = Math.round(cx * (embeddedRatio ?? ratio ?? Number(extent.getAttribute('cy')) / Number(extent.getAttribute('cx'))))
  if (!Number.isSafeInteger(cy) || cy <= 0 || cy > 2147483647) return
  const transform = drawing.getElementsByTagNameNS('*','xfrm')[0]
  for (const el of [extent, transform?.getElementsByTagNameNS('*','ext')[0]]) {
    el?.setAttribute('cx', String(cx))
    el?.setAttribute('cy', String(cy))
  }
}

function pictureBorder(drawing: Element, color:string) {
  const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(color)
  const props = drawing.getElementsByTagNameNS('*','spPr')[0]
  if (!props || !rgb) return
  const a = 'http://schemas.openxmlformats.org/drawingml/2006/main'
  const make = (name:string) => drawing.ownerDocument.createElementNS(a,'a:' + name)
  const line = props.getElementsByTagNameNS(a,'ln')[0] ?? make('ln')
  line.setAttribute('w','9525') // 1 CSS px, the editor's border option
  const fill = make('solidFill'), value = make('srgbClr')
  value.setAttribute('val',rgb.slice(1).map(n => Number(n).toString(16).padStart(2,'0')).join('').toUpperCase())
  fill.append(value)
  line.replaceChildren(fill)
  if (!line.parentNode) props.append(line)
}

function centerDataTables(doc: Document) {
  const body = doc.getElementsByTagNameNS(w,'body')[0]
  if (!body) return
  for (const table of Array.from(body.children)) {
    if (table.namespaceURI !== w || table.localName !== 'tbl') continue
    const props = child(table,'tblPr',true)
    if (props.getElementsByTagNameNS(w,'tblpPr').length) continue
    syncTableWidths(table,props)
    // CT_TblPr order: width, justification, cell spacing, indentation, borders.
    removeProperties(props,['jc','tblInd'])
    const following = Array.from(props.children).find(el => el.namespaceURI === w &&
      ['tblBorders','shd','tblLayout','tblCellMar','tblLook','tblCaption','tblDescription','tblPrChange'].includes(el.localName))
    const indent = child(props,'tblInd')
    indent.setAttributeNS(w,'w:w','0')
    indent.setAttributeNS(w,'w:type','dxa')
    props.insertBefore(indent,following ?? null)
    value(props,'jc','center')
    props.insertBefore(child(props,'jc'),props.getElementsByTagNameNS(w,'tblCellSpacing')[0] ?? indent)
  }
}

/** Compare within one resource, never let an unrelated drawing shift later bindings.
 * Markdown alt text is optional in Pandoc. Repeated names need an intact occurrence
 * sequence or a unique explicit alt on both sides. */
function bindPictures(pictures: Element[], plan: Plan) {
  const matches = new Map<Element, NonNullable<Plan[number]>>()
  const groups = new Map<string, { items: NonNullable<Plan[number]>[]; drawings: Element[] }>()
  for (const item of plan) {
    if (!item) continue
    const key = item.embedded ?? item.name
    if (!groups.has(key)) groups.set(key, {items: [], drawings: []})
    groups.get(key)!.items.push(item)
  }
  for (const drawing of pictures) {
    const name = drawing.getElementsByTagNameNS('*','cNvPr')[0]?.getAttribute('descr')
    if (!name) continue
    const fallback = /^(?:https?:|data:)/i.test(name) ? 'Image' : name.split(/[\\/]/).pop()!
    ;(groups.get(name) ?? groups.get(fallback))?.drawings.push(drawing)
  }
  for (const [name, {items, drawings}] of groups) {
    const alts = drawings.map(d => d.getElementsByTagNameNS('*','docPr')[0]?.getAttribute('descr') || '')
    // Sanitizing Word metadata discards directory names. Never assume equal basenames
    // imply equal assets, or that different media relationships are interchangeable.
    const assets = new Set(items.map(item => item.asset))
    const media = new Set(drawings.map(d => d.getElementsByTagNameNS('*','blip')[0]
      ?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','embed')))
    if (assets.size === 1 && media.size === 1 && items.length === drawings.length &&
        items.every((item,i) => item.alt === undefined || item.alt === alts[i])) {
      drawings.forEach((d,i) => matches.set(d, items[i]))
      continue
    }
    // Identical local references may be emitted under different relationships
    // (absolute HTML paths vs relative Markdown). Restore descriptions only;
    // never transfer size or alignment across ambiguous media identities.
    if (assets.size===1 && items[0]?.asset && items.length===drawings.length &&
        items.every((item,i)=>item.alt===undefined ? !alts[i] : item.alt===alts[i])) {
      drawings.forEach((drawing,i)=>{
        const alt=items[i].description
        if (alt && !alts[i]) drawing.getElementsByTagNameNS('*','docPr')[0]?.setAttribute('descr',alt)
      })
    }
    let bound = 0
    if (items.every(item => item.alt !== undefined)) {
      alts.forEach((alt, i) => {
        if (!alt || alts.indexOf(alt) !== alts.lastIndexOf(alt)) return
        const candidates = items.filter(item => item.alt === alt)
        if (candidates.length === 1) { matches.set(drawings[i], candidates[0]); bound++ }
      })
    }
    if (bound !== items.length) console.warn('墨章：图片属性未能唯一匹配', /^data:/i.test(name) ? 'Image' : name, items.length, drawings.length, bound)
  }
  return matches
}

export function formatWordDocument(doc: Document, plan: Plan = [], theme?:WordTheme,
  ratios: ReadonlyMap<string,number> = new Map()) {
  if (theme?.typography || theme?.columns?.length) {
    const body=doc.getElementsByTagNameNS(w,'body')[0]
    const tables=Array.from(body?.children ?? []).filter(el=>el.localName==='tbl' && !el.getElementsByTagNameNS(w,'tblpPr').length)
    const sourceTables=tables.filter(t=>t.getElementsByTagNameNS(w,'tblHeader').length)
    for (const table of tables) {
      if (!table.getElementsByTagNameNS(w,'tblPr').length) continue
      const cols=theme.columns?.length===sourceTables.length ? theme.columns[sourceTables.indexOf(table)] : undefined
      formatTable(table,theme.typography,cols)
    }
  }
  centerDataTables(doc)
  formatWordObjects(doc, theme?.links)
  const pictures = Array.from(doc.getElementsByTagNameNS(w,'drawing'))
  const byDrawing = bindPictures(pictures, plan)
  for (const el of Array.from(doc.getElementsByTagName('*'))) {
    if (!['docPr','cNvPr'].includes(el.localName)) continue
    for (const attr of ['name','descr','title']) {
      const raw = el.getAttribute(attr)
      if (raw && /^(?:[a-z]:[\\/]|[\\/]|file:|https?:|data:image)/i.test(raw))
        el.setAttribute(attr, /^(?:https?:|data:)/i.test(raw) ? 'Image' : raw.split(/[\\/]/).pop() || 'Image')
    }
  }
  // Apply size to validated detached images and packaged WebP even in a
  // mixed run. Paragraph styles and alignment remain standalone-only.
  const sized = new Set<Element>()
  for (const drawing of pictures) {
    const item = byDrawing.get(drawing)
    const media = drawing.getElementsByTagNameNS('*','blip')[0]
      ?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','embed')
    const ratio = media ? ratios.get(media) : undefined
    if (ratio || item?.embedded) {
      applyPictureSize(doc, drawing, item?.width ?? '', item?.ratio, ratio)
      sized.add(drawing)
    }
    if (item?.border) pictureBorder(drawing,item.border)
    if (item?.description) drawing.getElementsByTagNameNS('*','docPr')[0]?.setAttribute('descr',item.description)
  }
  for (const p of Array.from(doc.getElementsByTagNameNS(w,'p'))) {
    const original = Array.from(p.children).find(el => el.namespaceURI === w && el.localName === 'pPr')
    const style = original?.getElementsByTagNameNS(w,'pStyle')[0]
    const existing = style?.getAttributeNS(w,'val')
    if (!theme && p.parentElement?.localName==='tc' && existing==='Compact' &&
      !original?.getElementsByTagNameNS(w,'numPr').length) {
      original!.getElementsByTagNameNS(w,'pStyle')[0].setAttributeNS(w,'w:val','InkChapterCell')
    }
    // The static Typora contents block is a sequence of local links with
    // manual breaks. Body justification expands every line except the last.
    if (professionalExport(theme?.typography) && original && (existing==='FirstParagraph' || existing==='BodyText') &&
        p.getElementsByTagNameNS(w,'br').length && p.getElementsByTagNameNS(w,'hyperlink').length>1 &&
        Array.from(p.children).every(el=>el===original || (el.localName==='hyperlink' && el.hasAttributeNS(w,'anchor')) ||
          (el.localName==='r' && !el.textContent?.trim()))) {
      style?.setAttributeNS(w,'w:val','InkChapterContents')
    }
    if (professionalExport(theme?.typography) && /^(?:Title|Heading[1-6]|InkChapterContents)$/.test(style?.getAttributeNS(w,'val') ?? '')) {
      // Inherit the title or contents paragraph's weight; preserve all other run formatting.
      for (const run of Array.from(p.getElementsByTagNameNS(w, 'r'))) {
        const properties = Array.from(run.children).find(el => el.namespaceURI === w && el.localName === 'rPr')
        if (properties) removeProperties(properties, ['b', 'bCs'])
      }
    }
    if (original && existing && ['ImageCaption','TableCaption','CodeCaption'].includes(existing)) {
      removeProperties(original,['jc','ind','numPr'])
      continue
    }
    const drawings = p.getElementsByTagNameNS(w,'drawing')
    if (!['body','document'].includes(p.parentElement?.localName ?? '') || drawings.length !== 1 || p.getElementsByTagNameNS('*','oMath').length ||
      Array.from(p.getElementsByTagNameNS(w,'t')).some(el => el.textContent?.trim()) ||
      p.getElementsByTagNameNS(w,'br').length || p.getElementsByTagNameNS(w,'tab').length) continue
    if (existing && !['BodyText','FirstParagraph','Normal','InkChapterPicture'].includes(existing)) continue
    if (original?.getElementsByTagNameNS(w,'numPr').length || p.getElementsByTagNameNS(w,'fldChar').length) continue
    const properties = child(p,'pPr',true)
    removeProperties(properties,['ind','jc','spacing'])
    child(properties,'pStyle',true).setAttributeNS(w,'w:val','InkChapterPicture')
    const nextParagraph = p.nextElementSibling
    const next = nextParagraph?.getElementsByTagNameNS(w,'pStyle')[0]
    const item = byDrawing.get(drawings[0])
    if (item) {
      if (!sized.has(drawings[0])) applyPictureSize(doc,drawings[0],item.width,item.ratio)
      if (item.caption && nextParagraph?.localName === 'p' && nextParagraph.textContent?.trim() === item.caption.trim() &&
          next && ['BodyText','FirstParagraph','Normal'].includes(next.getAttributeNS(w,'val') || '')) {
        next.setAttributeNS(w,'w:val','ImageCaption')
      }
    }
    if (next?.getAttributeNS(w,'val') === 'ImageCaption') value(properties,'keepNext','1')
    if (item && (item.align === 'left' || item.align === 'right')) value(properties,'jc',item.align)
  }
}

interface WordHost {
  recordLastExport(options: Record<string, unknown>, file: string): unknown
  onExportSuccess(type: string, file: string, ...rest: unknown[]): unknown
}

export function bindWordLayout(api: WordHost | undefined, warn: (message: string) => void, snapshot?: () => Plan,
  appearance?: () => WordTheme) {
  if (!api?.recordLastExport || !api.onExportSuccess) return () => {}
  const record = api.recordLastExport, success = api.onExportSuccess
  const recordDescriptor = Object.getOwnPropertyDescriptor(api,'recordLastExport')
  const successDescriptor = Object.getOwnPropertyDescriptor(api,'onExportSuccess')
  // Host callbacks identify the output by filename only. Do not let an
  // unrelated export clear a pending DOCX, or guess between same-path jobs.
  type Job = { plan: Plan; theme: WordTheme | undefined }
  const pending = new Map<string, { job?: Job; timer: ReturnType<typeof setTimeout> }>()
  const keyOf = (file: string) => process.platform === 'win32' ? path.normalize(file).toLowerCase() : file
  const forget = (key: string) => {
    const entry = pending.get(key)
    if (entry) clearTimeout(entry.timer)
    pending.delete(key)
    return entry?.job
  }
  let disposed = false
  const begin: WordHost['recordLastExport'] = function(options, file) {
    if (disposed || !file || !path.isAbsolute(file) || !file.toLowerCase().endsWith('.docx')) {
      return record.call(api, options, file)
    }
    const key = keyOf(file)
    const previous = pending.get(key)
    if (previous) {
      previous.job = undefined
      return record.call(api, options, file)
    }
    if (options?.type !== 'docx' || options['reference-doc'] || fs.existsSync(file)) {
      return record.call(api, options, file)
    }
    let job: Job
    try {
      job = {theme: appearance?.(), plan: snapshot?.() ?? []}
    } catch {
      warn('无法确认 Word 导出版式，将保留原生导出结果')
      return record.call(api, options, file)
    }
    const timer = setTimeout(() => forget(key), 5 * 60_000)
    pending.set(key, {job, timer})
    const cancel = () => { if (pending.get(key)?.job === job) forget(key) }
    try {
      const result = record.call(api, options, file)
      if (result instanceof Promise) void result.catch(cancel)
      return result
    } catch (error) { cancel(); throw error }
  }
  const finish: WordHost['onExportSuccess'] = function(type, file, ...rest) {
    const job = type === 'pandoc' && file ? forget(keyOf(file)) : undefined
    if (job) {
      const { plan, theme } = job
      try {
        const stat = fs.lstatSync(file)
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 * 1024 * 1024) throw Error('DOCX_FILE')
        const original = fs.readFileSync(file)
        const formatted = formatWordPackage(original, undefined, undefined, plan, theme)
        const dir = fs.mkdtempSync(path.join(path.dirname(file), '.inkchapter-word-'))
        const temp = path.join(dir,'document.docx')
        try {
          fs.writeFileSync(temp, new Uint8Array(formatted), {flag:'wx'})
          const current = fs.lstatSync(file)
          if (current.ino !== stat.ino || current.dev !== stat.dev || current.nlink !== 1 ||
            !fs.readFileSync(file).equals(new Uint8Array(original))) throw Error('DOCX_CHANGED')
          fs.renameSync(temp,file)
        } finally {
          fs.rmSync(temp,{force:true})
          fs.rmdirSync(dir)
        }
      } catch { warn(job.theme?.links ? 'Word 题注与交叉引用未完成，请检查导出文件' : 'Word 图片排版未完成，请检查导出文件') }
    }
    return success.call(api, type, file, ...rest)
  }
  api.recordLastExport = begin
  api.onExportSuccess = finish
  return () => {
    disposed = true
    for (const key of pending.keys()) forget(key)
    if (api.recordLastExport === begin) {
      if (recordDescriptor) Object.defineProperty(api,'recordLastExport',recordDescriptor)
      else Reflect.deleteProperty(api,'recordLastExport')
    }
    if (api.onExportSuccess === finish) {
      if (successDescriptor) Object.defineProperty(api,'onExportSuccess',successDescriptor)
      else Reflect.deleteProperty(api,'onExportSuccess')
    }
  }
}
