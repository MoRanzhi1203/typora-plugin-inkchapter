import { documentStyles, type Typography, type ParagraphStyle } from '../heading-numbering/document-typography'

const w='http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const direct=(el:Element,key:string)=>Array.from(el.children).filter(c=>c.namespaceURI===w && c.localName===key)
function set(parent:Element,key:string, attrs:Record<string,string|number>={}) {
  let node=direct(parent,key)[0]
  if (!node) {
    node=parent.ownerDocument.createElementNS(w,'w:'+key)
    parent.appendChild(node)
  }
  for (const [name,value] of Object.entries(attrs)) node.setAttributeNS(w,'w:'+name,String(value))
  return node
}

export function wordStyles(doc:Document,t:Typography,title:boolean) {
  const styles=Array.from(doc.getElementsByTagNameNS(w,'style'))
  const s=documentStyles(t)
  const map:Record<string,ParagraphStyle>={
    Title:s.title,BodyText:s.body,FirstParagraph:s.body,BlockText:s.quote,
    ImageCaption:s.figure,TableCaption:s.table,CodeCaption:s.code,InkChapterPicture:s.picture,
    SourceCode:s.source,FootnoteText:s.note,Header:s.note,Footer:s.note,Bibliography:s.reference,
    InkChapterMath:s.math,InkChapterContents:s.toc,
    InkChapterCell:{...s.body,size:10.5,line:1.15,align:'left',indent:0},
  }
  for (let i=1;i<=6;i++) {
    map['Heading'+i]=title && i===1 ? s.title : s.headings[i-(title?2:1)]
    map['TOC'+i]={...s.toc,size:i>2?10.5:12,bold:i===1}
  }
  for (const name of ['Math','Contents','Cell']) {
    const id='InkChapter'+name
    if (styles.some(s=>s.getAttributeNS(w,'styleId')===id)) continue
    const style=doc.createElementNS(w,'w:style')
    style.setAttributeNS(w,'w:styleId',id)
    style.setAttributeNS(w,'w:type','paragraph')
    set(style,'name',{val:'InkChapter '+name})
    set(style,'basedOn',{val:'Normal'})
    doc.documentElement.appendChild(style)
    styles.push(style)
  }
  for (const style of styles) {
    const id=style.getAttributeNS(w,'styleId') ?? ''
    if (id==='Hyperlink' || id==='FollowedHyperlink') {
      const r=set(style,'rPr')
      direct(r,'color').forEach(n=>n.remove())
      set(r,'color',{val:t.color.slice(1)})
      continue
    }
    if (!Object.hasOwn(map,id)) continue
    const spec=map[id]
    const p=set(style,'pPr')
    const r=set(style,'rPr')
    if (p.compareDocumentPosition(r)&2) style.insertBefore(p,r)
    for (const key of ['rFonts','color','b','bCs','sz','szCs']) direct(r,key).forEach(n=>n.remove())
    set(r,'rFonts',{ascii:spec.latin,hAnsi:spec.latin,eastAsia:spec.east})
    if (id!=='InkChapterCell') {
      set(r,'b',{val:Number(spec.bold)})
      set(r,'bCs',{val:Number(spec.bold)})
    }
    set(r,'color',{val:t.color.slice(1)})
    set(r,'sz',{val:Math.round(spec.size*2)})
    set(r,'szCs',{val:Math.round(spec.size*2)})
    set(p,'spacing',{before:spec.before*20,after:spec.after*20,line:Math.round(240*spec.line),lineRule:'auto'})
    if (!/^(TOC|Bibliography|BlockText)/.test(id)) {
      direct(p,'ind').forEach(n=>n.remove())
      set(p,'ind',{left:0,right:0,firstLine:0,...spec.indent?{firstLineChars:Math.round(100*spec.indent)}:{}})
      if (id!=='InkChapterCell') set(p,'jc',{val:spec.align==='justify'?'both':spec.align})
    }
  }
  if (!styles.some(s=>s.getAttributeNS(w,'styleId')==='ICChapterNumber')) {
    const style=doc.createElementNS(w,'w:style')
    style.setAttributeNS(w,'w:styleId','ICChapterNumber')
    style.setAttributeNS(w,'w:type','character')
    set(style,'name',{val:'ICChapterNumber'})
    doc.documentElement.appendChild(style)
  }
}

export function wordPage(doc:Document) {
  const sections=doc.getElementsByTagNameNS(w,'sectPr')
  if (sections.length!==1 || sections[0].children.length) return
  const mm=(n:number)=>Math.round(n*1440/25.4)
  set(sections[0],'pgSz',{w:mm(210),h:mm(297)})
  set(sections[0],'pgMar',{top:mm(25),bottom:mm(25),left:mm(25),right:mm(25),header:mm(15),footer:mm(15),gutter:0})
}

function sectionWidth(table:Element) {
  const sections=Array.from(table.ownerDocument.getElementsByTagNameNS(w,'sectPr'))
  const section=sections.find(s=>!!(table.compareDocumentPosition(s)&4))
  if (!section) return
  const size=direct(section,'pgSz')[0], margin=direct(section,'pgMar')[0]
  if (!size || !margin) return
  const cols=direct(section,'cols')[0]
  const count=Number(cols?.getAttributeNS(w,'num') ?? 1)
  if (cols && direct(cols,'col').length) return
  const usable=Number(size.getAttributeNS(w,'w'))-['left','right','gutter'].reduce((a,k)=>a+Number(margin.getAttributeNS(w,k)),0)
  const width=Math.floor((usable-(count-1)*Number(cols?.getAttributeNS(w,'space') ?? 720))/count)
  return Number.isSafeInteger(width) && width>0 ? width : undefined
}

/** A fixed table has one grid. A merged cell consumes its columns exactly once. */
export function syncTableWidths(table:Element,props:Element) {
  const pref=direct(props,'tblW')[0]
  const type=pref?.getAttributeNS(w,'type')
  const value=Number(pref?.getAttributeNS(w,'w'))
  if (!['pct','dxa'].includes(type??'') || !(value>0)) return
  const available=sectionWidth(table)
  const grid=direct(table,'tblGrid')[0]
  if (!grid || !available || direct(props,'tblInd').some(n=>Number(n.getAttributeNS(w,'w'))>0)) return
  const cols=direct(grid,'gridCol')
  const weights=cols.map(col=>Number(col.getAttributeNS(w,'w')))
  if (!weights.length || weights.some(n=>!Number.isSafeInteger(n)||n<=0)) return
  const total=weights.reduce((a,b)=>a+b,0)
  const target=Math.round(type==='pct'?available*value/5000:value)
  if (!(target>0 && target<=available)) return
  let sum=0
  const boundaries=[0,...weights.map(n=>Math.round(target*(sum+=n)/total))]
  const widths=cols.map((_,i)=>boundaries[i+1]-boundaries[i])
  if (widths.some(n=>n<=0)) return
  const cells:{tc:Element;width:number}[]=[]
  for (const row of direct(table,'tr')) {
    let column=0
    for (const tc of direct(row,'tc')) {
      const pr=direct(tc,'tcPr')[0]
      const span=Number(pr && direct(pr,'gridSpan')[0]?.getAttributeNS(w,'val') || 1)
      if (!Number.isSafeInteger(span) || span<1 || column+span>cols.length) return
      cells.push({tc,width:boundaries[column+span]-boundaries[column]})
      column+=span
    }
    if (column!==cols.length) return
  }
  cols.forEach((el,i)=>el.setAttributeNS(w,'w:w',String(widths[i])))
  if (direct(props,'tblLayout')[0]?.getAttributeNS(w,'type')!=='fixed') return
  for (const {tc,width} of cells) {
    const pr=set(tc,'tcPr')
    tc.insertBefore(pr,tc.firstChild)
    const tw=set(pr,'tcW',{type:'dxa',w:width})
    pr.insertBefore(tw,Array.from(pr.children).find(el=>el.localName!=='cnfStyle') ?? null)
  }
}
