import { it, expect } from 'vitest'
import { academic, typography, documentStyles, chineseSizes } from '../heading-numbering/document-typography'
import { formatWordDocument } from './word-layout'
import { htmlTableBindings, restoreHtmlTables } from './word-html-table'
const { JSDOM } = require('jsdom')
const w='http://schemas.openxmlformats.org/wordprocessingml/2006/main'

it('restores the exact flattened Typora table once and never consumes ambiguous or rich content',()=>{
  const doc=new JSDOM().window.document
  const html='表 2-5 结果。\n\n<table style="width:50%"><tr><th colspan="2">A</th></tr><tr><td rowspan="2">B</td><td>C</td></tr><tr><td>D</td></tr></table>'
  const tables=htmlTableBindings(html,doc)
  const parts=['[Para [Str "表 2-5 结果。"]',',Para [Str "ABCD"]]']
  const ambiguous=[parts[0],...parts]
  restoreHtmlTables(ambiguous,tables)
  expect(ambiguous).toEqual([parts[0],...parts])
  restoreHtmlTables(parts,tables)
  expect(parts[0]).toContain('TableCaption')
  const xml=JSON.parse(parts[1].slice(parts[1].indexOf(') ')+2,-1))
  expect(xml).toContain('w:w="2500"')
  expect(xml).toContain('<w:gridSpan w:val="2"/>')
  expect(xml).toContain('<w:vMerge w:val="restart"/>')
  expect(xml).toContain('<w:vMerge/>')
  expect(htmlTableBindings(html.replace('>A<','><em>A</em><'),doc)).toEqual([])
})

it.each([1,2,3])('uses actual Heading%i and resets without relying on the first equation',level=>{
  const heading=(i:number)=>`<w:p><w:pPr><w:pStyle w:val="Heading${level}"/></w:pPr><w:r><w:t>${i}. 章</w:t></w:r></w:p>`
  const run=(content:string)=>`<w:r>${content}</w:r>`
  const equation=(i:number)=>`<w:p>${run('<w:ptab w:alignment="center"/>')}<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>`+
    run('<w:ptab w:alignment="right"/>')+run(`<w:t>(${i}-</w:t>`)+run('<w:fldChar w:fldCharType="begin"/>')+
    run('<w:instrText> SEQ eq \\r 1 \\* ARABIC </w:instrText>')+run('<w:fldChar w:fldCharType="separate"/>')+
    run('<w:t>1</w:t>')+run('<w:fldChar w:fldCharType="end"/>')+run('<w:t>)</w:t>')+'</w:p>'
  const parse=(chapter:number) => {
    const parser=new (new JSDOM().window.DOMParser)()
    const doc=parser.parseFromString(`<w:document xmlns:w="${w}" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body>
      ${heading(1)+equation(1)+heading(2)+heading(3)+equation(chapter)}</w:body></w:document>`,'application/xml')
    formatWordDocument(doc)
    return doc.documentElement.outerHTML
  }
  const xml=parse(3)
  expect(xml.match(/STYLEREF ICChapterNumber/g)).toHaveLength(2)
  expect(xml).toContain(`SEQ eq \\s ${level}`)
  expect(xml).not.toContain('\\r 1')
  expect(parse(2)).not.toContain('ICChapterNumber')
})

it('inherits individual text properties and rejects CSS injected through imported font names',()=>{
  const t=typography({size:13,latin:'Georgia'},{line:2},{eastAsia:'a";color:red'})
  expect(t).toMatchObject({size:13,latin:'Georgia',line:2,eastAsia:academic.eastAsia})
  expect(documentStyles(t).figure.size).toBe(chineseSizes.五号)
  expect(documentStyles(t).body.size).toBe(13)
})

it.each([1250,2500,3750,5000])('preserves merged cells and reconciles %i fiftieths of a percent',pct=>{
  const view=new JSDOM().window
  const doc=new view.DOMParser().parseFromString(`<w:document xmlns:w="${w}"><w:body>
    <w:tbl><w:tblPr><w:tblW w:type="pct" w:w="${pct}"/><w:tblLayout w:type="fixed"/></w:tblPr>
    <w:tblGrid><w:gridCol w:w="1"/><w:gridCol w:w="2"/><w:gridCol w:w="1"/></w:tblGrid>
    <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr></w:tbl>
    <w:sectPr><w:pgSz w:w="12000"/><w:pgMar w:left="1200" w:right="1200"/></w:sectPr></w:body></w:document>`,'application/xml') as Document
  formatWordDocument(doc)
  const values=(k:string)=>Array.from(doc.getElementsByTagNameNS(w,k),el=>Number(el.getAttributeNS(w,'w')))
  const unit=2400*pct/5000
  expect(values('gridCol')).toEqual([unit,2*unit,unit])
  expect(values('tcW')).toEqual([3*unit,unit])
  expect(doc.getElementsByTagNameNS(w,'vMerge')[0].getAttributeNS(w,'val')).toBe('restart')
})
