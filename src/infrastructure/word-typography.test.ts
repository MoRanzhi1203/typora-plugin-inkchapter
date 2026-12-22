import { it, expect } from 'vitest'
import { academic, typography, documentStyles, chineseSizes } from '../heading-numbering/document-typography'
import { formatWordDocument } from './word-layout'
import { htmlTableBindings, restoreHtmlTables } from './word-html-table'
import { wordPage, wordStyles } from './word-typography'
import { captionOpenXml } from './word-captions'
import { numberHtmlFragment } from '../heading-numbering/numbered-native-export'
const { JSDOM } = require('jsdom')
const w='http://schemas.openxmlformats.org/wordprocessingml/2006/main'

it('uses portable paper and margins only for a blank single section',()=>{
  const parser = new (new JSDOM().window.DOMParser)()
  const page = {paper:'Letter',landscape:true,margin:20}
  const doc = parser.parseFromString(`<w:document xmlns:w="${w}"><w:body><w:sectPr/></w:body></w:document>`,'application/xml')
  wordPage(doc,page)
  const size = doc.getElementsByTagNameNS(w,'pgSz')[0]
  expect(['w','h','orient'].map(k=>size.getAttributeNS(w,k))).toEqual(['15840','12240','landscape'])
  const margin = doc.getElementsByTagNameNS(w,'pgMar')[0]
  for (const edge of ['top','left','right','bottom']) expect(margin.getAttributeNS(w,edge)).toBe('1134')
  const saved = doc.documentElement.outerHTML
  wordPage(doc,{paper:'A3',margin:5})
  expect(doc.documentElement.outerHTML).toBe(saved)
  const sections = parser.parseFromString(`<w:body xmlns:w="${w}"><w:sectPr/><w:sectPr/></w:body>`,'application/xml')
  wordPage(sections,page)
  expect(sections.getElementsByTagNameNS(w,'pgSz')).toHaveLength(0)
})

it('cancels template italics and leaves explicit emphasis runs alone',()=>{
  const parser=new (new JSDOM().window.DOMParser)()
  const styles=parser.parseFromString(`<w:styles xmlns:w="${w}"><w:style w:styleId="Heading4"><w:rPr><w:i/><w:iCs/><w:rFonts w:asciiTheme="majorAscii"/></w:rPr></w:style></w:styles>`,'application/xml')
  wordStyles(styles,academic,true)
  const heading=styles.getElementsByTagNameNS(w,'style')[0]
  for(const k of ['i','iCs']) expect(heading.getElementsByTagNameNS(w,k)[0].getAttributeNS(w,'val')).toBe('0')
  expect(heading.outerHTML).not.toContain('asciiTheme')
  for(const [kind,label] of [['figure','图'],['table','表'],['code','代码']] as const) {
    const xml=captionOpenXml(kind,label+' 2-1 结果',kind==='figure')
    expect(xml).not.toContain('<w:b')
    expect(xml).toContain(label+' 2-1 结果')
  }
})

it.each(['grid','academic','simple'])('applies %s table geometry without forcing all columns left',tableStyle=>{
  const parser=new (new JSDOM().window.DOMParser)()
  const row='<w:tc><w:tcPr/><w:p><w:pPr><w:pStyle w:val="Compact"/><w:jc w:val="left"/></w:pPr><w:r><w:t>3.14</w:t></w:r></w:p></w:tc>'.repeat(3)
  const doc=parser.parseFromString(`<w:document xmlns:w="${w}"><w:body><w:tbl><w:tblPr><w:tblW w:type="auto" w:w="0"/></w:tblPr>
    <w:tblGrid>${'<w:gridCol w:w="3000"/>'.repeat(3)}</w:tblGrid>
    <w:tr><w:trPr><w:tblHeader/></w:trPr>${row}</w:tr><w:tr>${row}</w:tr></w:tbl>
    <w:sectPr><w:pgSz w:w="12000"/><w:pgMar w:left="1200" w:right="1200"/></w:sectPr></w:body></w:document>`,'application/xml')
  const t=typography({tableStyle,tableMode:'percent',tablePercent:50},{cellX:7})
  formatWordDocument(doc,[],{typography:t,title:false,columns:[['left','center','right']]})
  const props=doc.getElementsByTagNameNS(w,'tblCellMar')[0]
  expect(props.getElementsByTagNameNS(w,'left')[0].getAttributeNS(w,'w')).toBe('140')
  expect(props.getElementsByTagNameNS(w,'top')[0].getAttributeNS(w,'w')).toBe('60')
  expect(doc.getElementsByTagNameNS(w,'tblW')[0].getAttributeNS(w,'w')).toBe('2500')
  expect(Array.from(doc.getElementsByTagNameNS(w,'jc'),(n:any)=>n.getAttributeNS(w,'val')).slice(-3)).toEqual(['left','center','right'])
  expect(doc.getElementsByTagNameNS(w,'insideV')[0].getAttributeNS(w,'val')).toBe(tableStyle==='grid'?'single':'nil')
  expect(doc.getElementsByTagNameNS(w,'tcBorders').length).toBe(tableStyle==='academic'?3:0)
})

it('keeps table and code captions attached and marks the surviving exported equation number',()=>{
  const doc=new JSDOM().window.document
  const html=numberHtmlFragment(doc,'<p>表 1-1 数据</p><table><tr><td>4</td></tr></table><p>代码 1-1 示例</p><pre lang="js">a()</pre><div class="md-math-block"></div>',{
    headings:[],typography:academic,formulas:['(1-1)'],tables:[{below:false,caption:'表 1-1 数据',existing:true}],
    fences:[{body:'a()',caption:'代码 1-1 示例',below:false,existing:true}],
  })
  doc.body.innerHTML=html
  expect(doc.querySelector('table caption')?.textContent).toBe('表 1-1 数据')
  expect(doc.querySelector('[data-code-group] [role=caption] + pre')?.textContent).toBe('a()')
  expect(doc.querySelector('[data-equation-number]')?.textContent).toBe('(1-1)')
})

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
  const equation=(i:number|string)=>`<w:p>${run('<w:ptab w:alignment="center"/>')}<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>`+
    run('<w:ptab w:alignment="right"/>')+run(`<w:t>(${i}-</w:t>`)+run('<w:fldChar w:fldCharType="begin"/>')+
    run('<w:instrText> SEQ eq \\r 1 \\* ARABIC </w:instrText>')+run('<w:fldChar w:fldCharType="separate"/>')+
    run('<w:t>1</w:t>')+run('<w:fldChar w:fldCharType="end"/>')+run('<w:t>)</w:t>')+'</w:p>'
  const parse=(chapter:number, nested = false, labels?: string[]) => {
    const parser=new (new JSDOM().window.DOMParser)()
    const doc=parser.parseFromString(`<w:document xmlns:w="${w}" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body>
      ${labels ? labels.map((id,i) => heading(i+1).replace((i+1)+'. 章',id+' 章') + equation(id.replace('附录',''))).join('') : nested ? heading(1).replace('Heading'+level, 'Heading'+(level-1)) +
        heading(1).replace('1. 章','1.1 章')+equation('1.1')+
        heading(2).replace('2. 章','1.'+chapter+' 章')+equation('1.'+chapter) :
        heading(1)+equation(1)+heading(2)+heading(3)+equation(chapter)}</w:body></w:document>`,'application/xml')
    formatWordDocument(doc)
    return doc.documentElement.outerHTML
  }
  for (const labels of [['I','II','III'], ['A','B','C'], ['附录A','附录B']]) {
    const value = parse(0, false, labels)
    expect(value.match(/STYLEREF ICChapterNumber/g)).toHaveLength(labels.length)
    expect(value).toContain('SEQ eq \\s ' + level)
    if (labels[0] === '附录A') expect(value).toContain('>附录</w:t>')
  }
  for (const labels of [['A','C'], ['I','B'], ['I','III'], ['A']]) {
    expect(parse(0, false, labels)).not.toContain('ICChapterNumber')
  }
  const xml=parse(3)
  expect(xml.match(/STYLEREF ICChapterNumber/g)).toHaveLength(2)
  expect(xml).toContain(`SEQ eq \\s ${level}`)
  expect(xml).not.toContain('\\r 1')
  expect(parse(2)).not.toContain('ICChapterNumber')
  if (level>1) {
    expect(parse(2,true).match(/STYLEREF ICChapterNumber/g)).toHaveLength(2)
    expect(parse(3,true)).not.toContain('ICChapterNumber')
  }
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
