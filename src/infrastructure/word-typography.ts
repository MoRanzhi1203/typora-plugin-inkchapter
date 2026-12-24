import { documentStyles, professionalExport, type Typography, type ParagraphStyle } from '../heading-numbering/document-typography'
import { checkedLayout, layoutDefaults, paperSizes, type PageLayout } from '../heading-numbering/layout-options'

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
  const s=documentStyles(t), full=professionalExport(t)
  const map:Record<string,ParagraphStyle>={
    Title:s.title,BodyText:s.body,FirstParagraph:s.body,BlockText:s.quote,
    ImageCaption:s.figure,TableCaption:s.table,CodeCaption:s.code,InkChapterPicture:s.picture,
    SourceCode:s.source,FootnoteText:s.note,Header:s.note,Footer:s.note,Bibliography:s.reference,
    InkChapterMath:s.math,InkChapterContents:s.toc,
    InkChapterCell:s.cell,InkChapterHeader:s.header,InkChapterKeywords:s.keywords,
    InkChapterAbstract:s.abstract,InkChapterReference:s.reference,
  }
  for (let i=1;i<=6;i++) {
    map['Heading'+i]=title && i===1 ? s.title : s.headings[i-(title?2:1)]
    map['TOC'+i]={...s.toc,size:i>2?10.5:12,bold:i===1}
  }
  for (const name of ['Math','Contents','Cell','Header','Keywords','Abstract','Reference']) {
    if (!full && name!=='Cell' && name!=='Header') continue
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
    if (!full && id!=='InkChapterCell' && id!=='InkChapterHeader' && id!=='TableCaption') continue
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
    for (const key of ['rFonts','color','b','bCs','sz','szCs','i','iCs','spacing','kern']) direct(r,key).forEach(n=>n.remove())
    set(r,'rFonts',{ascii:spec.latin,hAnsi:spec.latin,eastAsia:spec.east})
    set(r,'b',{val:Number(spec.bold)})
    set(r,'bCs',{val:Number(spec.bold)})
    if (id!=='InkChapterMath') {
      set(r,'i',{val:0})
      set(r,'iCs',{val:0})
      set(r,'spacing',{val:0})
    }
    set(r,'color',{val:t.color.slice(1)})
    set(r,'sz',{val:Math.round(spec.size*2)})
    set(r,'szCs',{val:Math.round(spec.size*2)})
    set(p,'spacing',{before:spec.before*20,after:spec.after*20,line:Math.round(240*spec.line),lineRule:'auto'})
    if (!/^(TOC|Bibliography|BlockText)/.test(id)) {
      direct(p,'ind').forEach(n=>n.remove())
      set(p,'ind',{left:0,right:0,firstLine:0,...spec.indent?{firstLineChars:Math.round(100*spec.indent)}:{}})
      if (!['InkChapterCell','InkChapterHeader'].includes(id)) set(p,'jc',{val:spec.align==='justify'?'both':spec.align})
    }
  }
}

// STYLEREF needs the character style in both native and professional packages.
export function ensureChapterStyle(doc: Document) {
  const styles = Array.from(doc.getElementsByTagNameNS(w,'style'))
  if (!styles.some(s=>s.getAttributeNS(w,'styleId')==='ICChapterNumber')) {
    const style=doc.createElementNS(w,'w:style')
    style.setAttributeNS(w,'w:styleId','ICChapterNumber')
    style.setAttributeNS(w,'w:type','character')
    set(style,'name',{val:'ICChapterNumber'})
    doc.documentElement.appendChild(style)
  }
}

export function formatTable(table:Element,t:Typography | undefined,alignments?:string[]) {
  // A native export can still carry Markdown column alignment without a typography override.
  const native=!t || t.tableStyle==='native'
  const layout=t && (!native || professionalExport(t))
  if (!layout && !alignments?.some(Boolean)) return
  const props=direct(table,'tblPr')[0]
  if (layout) {
    const pref=direct(props,'tblW')[0]
    const avail=sectionWidth(table)
    if (avail && pref?.getAttributeNS(w,'type')==='auto' && t.tableMode!=='auto') {
      const fixed=t.tableMode==='fixed'
      const width=fixed?Math.min(avail,Math.round(t.tablePoints*20)):t.tableMode==='full'?5000:Math.round(t.tablePercent*50)
      set(props,'tblW',{type:fixed?'dxa':'pct',w:width})
      set(props,'tblLayout',{type:'fixed'})
    }
    const margins=set(props,'tblCellMar')
    for (const side of ['top','left','bottom','right'])
      set(margins,side,{type:'dxa',w:Math.round((side==='top'||side==='bottom'?t.cellY:t.cellX)*20)})
  }
  // The template and cell overrides outrank table borders. Detach only this
  // table from its visual style; never edit the shared template definition.
  const clear=(node:Element,...names:string[])=>{
    for (const name of names) direct(node,name).forEach(el=>el.remove())
  }
  const grid=t?.tableStyle==='grid'
  if (!native) {
    clear(props,'tblStyle','tblLook','tblBorders','shd','tblCellSpacing')
    const borders=set(props,'tblBorders')
    for (const side of ['top','left','bottom','right','insideH','insideV']) {
      const visible=grid || side==='top' || side==='bottom'
      set(borders,side,visible ? {val:'single',sz:grid?4:12,color:'000000'} : {val:'nil'})
    }
  }
  const rows=direct(table,'tr')
  const isHeader=(row:Element)=>direct(row,'trPr').some(pr=>direct(pr,'tblHeader').length>0)
  for (const [index,row] of rows.entries()) {
    const tr=set(row,'trPr')
    const exceptions=direct(row,'tblPrEx')[0]
    if (!native && exceptions) clear(exceptions,'tblBorders','shd','tblCellSpacing')
    row.insertBefore(tr,exceptions ? exceptions.nextSibling : row.firstChild)
    const header=direct(tr,'tblHeader')[0]
    const separator=!native && !grid && header && index+1<rows.length && !isHeader(rows[index+1])
    if (layout && header) set(tr,'tblHeader',{val:Number(t.repeatHeader)})
    if (layout && !direct(tr,'cantSplit').length && (row.textContent?.length ?? 0)<500) set(tr,'cantSplit')
    let col=0
    for(const cell of direct(row,'tc')) {
      const pr=set(cell,'tcPr')
      cell.insertBefore(pr,cell.firstChild)
      const span=Number(direct(pr,'gridSpan')[0]?.getAttributeNS(w,'val') ?? 1)
      if (!native) clear(pr,'tcBorders','shd','tcMar')
      if (separator) {
        const edges=set(pr,'tcBorders')
        pr.insertBefore(edges,Array.from(pr.children).find(el=>['textDirection','tcFitText','vAlign','hideMark','tcPrChange'].includes(el.localName)) ?? null)
        set(edges,'bottom',{val:'single',sz:6,color:'000000'})
      }
      if (layout && !direct(pr,'vAlign').length) set(pr,'vAlign',{val:'center'})
      for (const p of direct(cell,'p')) {
        const pp=set(p,'pPr')
        p.insertBefore(pp,p.firstChild)
        const style=direct(pp,'pStyle')[0]?.getAttributeNS(w,'val')
        if (style && style!=='Compact' || direct(pp,'numPr').length || p.getElementsByTagNameNS(w,'drawing').length) continue
        if (layout) {
          const s=set(pp,'pStyle',{val:header?'InkChapterHeader':'InkChapterCell'})
          pp.insertBefore(s,pp.firstChild)
          if (header) set(pp,'keepNext')
        }
        if (span===1 && alignments?.[col]) set(pp,'jc',{val:alignments[col]})
      }
      col+=span
    }
  }
  const order=['tblStyle','tblpPr','tblOverlap','bidiVisual','tblStyleRowBandSize','tblStyleColBandSize','tblW',
    'jc','tblCellSpacing','tblInd','tblBorders','shd','tblLayout','tblCellMar','tblLook','tblCaption','tblDescription','tblPrChange']
  const rank=(el:Element)=>order.indexOf(el.localName)
  for (const el of Array.from(props.children).sort((a,b)=>rank(a)-rank(b))) props.appendChild(el)
}

export function wordPage(doc:Document, page:PageLayout = {}) {
  const sections=doc.getElementsByTagNameNS(w,'sectPr')
  if (sections.length!==1 || sections[0].children.length) return
  const mm=(n:number)=>Math.round(n*1440/25.4)
  const { paper,landscape,margin } = checkedLayout({...layoutDefaults,...page})
  const [width,height] = paperSizes[paper]
  const edge = mm(margin), inset = mm(Math.min(15,margin))
  set(sections[0],'pgSz',landscape ? {w:mm(height),h:mm(width),orient:'landscape'} : {w:mm(width),h:mm(height)})
  set(sections[0],'pgMar',{top:edge,bottom:edge,left:edge,right:edge,header:inset,footer:inset,gutter:0})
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
