import { parseCaptionLine } from '../heading-numbering/caption-line'
import { captionOpenXml } from './word-captions'

// Typora flattens HTML tables into one Para before invoking the DOCX writer.
// Restore only simple text cells when both the caption and the flattened
// paragraph are an exact, unique match. Leave rich HTML to the host.
export function wordHtmlBlocks(markdown:string) {
  const htmlTables = typeof document !== 'undefined' && /<table\b/i.test(markdown)
    ? htmlTableBindings(markdown,document) : []
  const imageParagraphs = markdown.match(/^ {0,3}<p(?:[ \t][^>]*)?>[^\r\n]*<img\b[^\r\n]*<\/p>[ \t]*$/gim) ?? []
  return { htmlTables, imageParagraphs }
}

export function htmlTableBindings(source: string, doc: Document) {
  const results: { caption: string; text: string; xml: string }[] = []
  const template = doc.createElement('template')
  for (const block of source.matchAll(/^([^\r\n]+)\r?\n(?:[ \t]*\r?\n)+(<table\b[^>]*>[\s\S]*?<\/table>)[ \t]*\r?$/gim)) {
    const caption = block[1].trim()
    if (!parseCaptionLine('table', caption) || !/^<table\b/i.test(block[2])) continue
    template.innerHTML = block[2]
    const table = template.content.firstElementChild as HTMLTableElement
    if (template.content.childElementCount !== 1 || table?.tagName !== 'TABLE' ||
        table.querySelector(':not(tbody,thead,tfoot,tr,td,th)')) continue
    const xml = simpleTable(table)
    const text = table.textContent?.trim()
    if (xml && text) results.push({caption, text, xml})
  }
  return results
}

function simpleTable(table: HTMLTableElement) {
  const raw = table.style.width || table.getAttribute('width') || ''
  const width = /^(\d+(?:\.\d+)?)(%|px|pt|cm|mm)?$/.exec(raw)
  if (raw && !width) return
  const unit = width?.[2] || 'px'
  const scale: Record<string, number> = { '%':50, px:15, pt:20, cm:1440/2.54, mm:1440/25.4 }
  const size = width ? Math.round(Number(width[1])*scale[unit]) : 0
  if (width && (size < 1 || size > (unit === '%' ? 5000 : 31680))) return
  const rows = Array.from(table.rows)
  if (!rows.length || rows.length > 10000) return
  const columns = Array.from(rows[0].cells).reduce((n,c)=>n+c.colSpan,0)
  if (!columns || columns > 63) return
  const active = new Map<number,{span:number; end:number}>()
  const output: string[] = []
  const escape = (s:string) => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
  for (const [index,row] of rows.entries()) {
    let i=0, col=0
    const cells: string[] = []
    while (col < columns) {
      const merged = active.get(col)
      const cell = merged ? undefined : row.cells[i++]
      if (!merged && !cell) return
      const span = merged?.span ?? cell!.colSpan
      if (col+span > columns) return
      for (let j=1;j<span;j++) if (active.has(col+j)) return
      let props = span>1 ? `<w:gridSpan w:val="${span}"/>` : ''
      if (merged) {
        props += '<w:vMerge/>'
        if (merged.end===index) active.delete(col)
      } else if (cell!.rowSpan!==1) {
        if (!cell!.rowSpan || index+cell!.rowSpan>rows.length) return
        active.set(col,{span,end:index+cell!.rowSpan-1})
        props += '<w:vMerge w:val="restart"/>'
      }
      const align=cell?.style.textAlign || cell?.getAttribute('align')
      const jc=align && /^(left|center|right)$/.test(align) ? `<w:pPr><w:jc w:val="${align}"/></w:pPr>` : ''
      const text=escape(cell?.textContent ?? '')
      cells.push(`<w:tc><w:tcPr>${props}</w:tcPr><w:p>${jc}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p></w:tc>`)
      col+=span
    }
    if (i!==row.cells.length) return
    output.push(`<w:tr>${cells.join('')}</w:tr>`)
  }
  const type = !size ? 'auto' : unit==='%' ? 'pct' : 'dxa'
  const layout = size ? '<w:tblLayout w:type="fixed"/>' : ''
  const grid = '<w:gridCol w:w="1440"/>'.repeat(columns)
  return `<w:tbl><w:tblPr><w:tblStyle w:val="Table"/><w:tblW w:type="${type}" w:w="${size}"/>${layout}</w:tblPr>` +
    `<w:tblGrid>${grid}</w:tblGrid>${output.join('')}</w:tbl>`
}

export function restoreHtmlTables(parts:string[], tables:ReturnType<typeof htmlTableBindings>) {
  const paragraph = (s:string) => {
    const match = /^[\[,]Para \[((?:Str "(?:[^"\\]|\\.)*"|Space|,\s*)+)\]\]?$/.exec(s)
    return match && Array.from(match[1].matchAll(/Str ("(?:[^"\\]|\\.)*")|Space/g),
      m => m[1] ? JSON.parse(m[1]) : ' ').join('')
  }
  const text = parts.map(paragraph)
  for (const t of tables) {
    const i = text.indexOf(t.caption)
    if (i<0 || text.lastIndexOf(t.caption)!==i || text[i+1]!==t.text ||
      tables.filter(item=>item.caption===t.caption).length!==1) continue
    const raw = (xml:string)=>`RawBlock (Format "openxml") ${JSON.stringify(xml)}`
    parts[i]=parts[i][0]+raw(captionOpenXml('table',t.caption,false))
    parts[i+1]=','+raw(t.xml)+(i+1===parts.length-1?']':'')
  }
}
