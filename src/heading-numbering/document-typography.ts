export const chineseSizes = {
  初号:42, 小初:36, 一号:26, 小一:24, 二号:22, 小二:18, 三号:16, 小三:15,
  四号:14, 小四:12, 五号:10.5, 小五:9, 六号:7.5, 小六:6.5, 七号:5.5, 八号:5,
}

export const tableStyles = {native:'Typora 原生表格', grid:'全线网格表', 'three-line':'学术三线表'}
export type TableStyle = keyof typeof tableStyles
// Legacy names are read-only aliases. Never rewrite YAML on open.
export function tableStyle(value:unknown):TableStyle | undefined {
  if (value==='inherit') return 'native'
  if (value==='academic' || value==='simple') return 'three-line'
  return typeof value==='string' && Object.hasOwn(tableStyles,value) ? value as TableStyle : undefined
}

export const academic = {
  editorMode:'native', exportMode:'professional',
  eastAsia:'仿宋', latin:'Times New Roman', heading:'黑体', size:chineseSizes.小四,
  line:1.5, indent:2, color:'#000000',
  tableStyle:'grid', tableMode:'auto', tablePercent:75, tablePoints:300,
  cellSize:10.5, cellLine:1.15, cellX:6, cellY:3, striped:false, repeatHeader:true,
  tocDepth:6, tocTitle:false,
}
export type Typography = typeof academic
export function typography(...layers: Partial<Typography>[]) {
  const out = { ...academic }
  let selected:TableStyle | undefined
  for (const layer of layers) {
    if (!layer) continue
    if (layer.editorMode === 'native' || layer.editorMode === 'professional') out.editorMode = layer.editorMode
    if (layer.exportMode === 'native' || layer.exportMode === 'professional' || layer.exportMode === 'inherit') out.exportMode = layer.exportMode
    for (const field of ['latin','eastAsia','heading'] as const) {
      const name = layer[field]
      if (typeof name === 'string' && /^[\p{L}\p{N} ._-]{1,80}$/u.test(name) && name.trim()) out[field] = name.trim()
    }
    for (const key of ['striped','repeatHeader','tocTitle'] as const) {
      const flag=layer[key]
      if (typeof flag==='boolean') out[key]=flag
    }
    selected=tableStyle(layer.tableStyle) ?? selected
    if (typeof layer.tableMode==='string' && ['auto','full','percent','fixed'].includes(layer.tableMode))
      out.tableMode=layer.tableMode
    if (typeof layer.color === 'string' && /^#[0-9a-f]{6}$/i.test(layer.color)) out.color = layer.color
    const bounds={size:[5,72],line:[1,3],indent:[0,8],cellSize:[5,36],cellLine:[1,3],cellX:[0,36],
      cellY:[0,36],tablePoints:[24,1200],tablePercent:[1,100],tocDepth:[1,6]}
    for (const field of Object.keys(bounds) as (keyof typeof bounds)[]) {
      const n = layer[field]
      const [lo,hi] = bounds[field]
      if (typeof n === 'number' && n >= lo && n <= hi) out[field] = n
    }
  }
  out.tableStyle=selected ?? (out.editorMode==='professional'?'grid':'native')
  return out
}

export function professionalExport(t?:Typography) {
  return !!t && (t.exportMode==='inherit'?t.editorMode:t.exportMode)==='professional'
}

export function documentStyles(t: Typography) {
  const style = (size:number,before:number,after:number,line:number,align='left',bold=false,
    east=t.eastAsia,latin=t.latin,indent=0) => ({size,before,after,line,align,bold,east,latin,indent})
  return {
    title:style(18,0,18,1.5,'center',true,t.heading),
    headings:[style(16,18,12,1.25,'left',true,t.heading),style(15,12,6,1.25,'left',false,t.heading),
      style(14,12,6,1.25,'left',false,t.heading),style(12,9,6,1.25,'left',true),
      style(12,6,3,1.25),style(12,6,3,1.25)],
    body:style(t.size,0,0,t.line,'justify',false,t.eastAsia,t.latin,t.indent),
    list:style(t.size,0,3,t.line), quote:style(t.size,6,6,t.line),
    picture:style(t.size,12,0,1,'center'), figure:style(10.5,4.5,12,1,'center'),
    table:style(10.5,12,4.5,1,'center'), code:style(10.5,12,4.5,1),
    source:style(10.5,0,12,1.15,'left',false,'等线','Consolas'),
    math:style(12,9,9,1,'center',false,t.eastAsia,'Cambria Math'),
    note:style(9,0,0,1), toc:style(12,0,3,1.25), reference:style(10.5,0,3,1.25),
    cell:style(t.cellSize,0,0,t.cellLine), header:style(t.cellSize,0,0,t.cellLine,'left',true),
    abstract:style(14,12,6,1.25,'center',true,t.heading), keywords:style(t.size,6,12,t.line),
  }
}
export type ParagraphStyle = ReturnType<typeof documentStyles>['body']

function textCss(s: ParagraphStyle) {
  return `font-family:"${s.latin}","${s.east}",serif;font-size:${s.size}pt;` +
    `font-weight:${s.bold ? 700 : 400};text-align:${s.align};text-indent:${s.indent}em;`
}

export function paragraphCss(s: ParagraphStyle, color?:string) {
  return textCss(s) +
    `line-height:${s.line};margin-top:${s.before}pt;margin-bottom:${s.after}pt;` +
    (color ? `color:${color};` : '')
}

export function documentCss(t: Typography, root:string, title:boolean, editing=false) {
  const s = documentStyles(t)
  const color = editing ? undefined : t.color
  const rule = (selector:string,style:ParagraphStyle) =>
    `${root} ${selector}{${editing ? textCss(style) : paragraphCss(style,color)}}`
  return `${root}{font-family:"${t.latin}","${t.eastAsia}",serif;font-size:${t.size}pt;line-height:${t.line};
    ${color ? `background:white;color:${color};caret-color:${color}` : ''}}` +
    [1,2,3,4,5,6].map(n=>rule(`> h${n}`,title && n===1 ? s.title : s.headings[n-(title?2:1)])).join('') +
    `${root} > :is(h1,h2,h3,h4,h5,h6) :is(strong,b),${root} .md-toc-inner :is(strong,b){font-weight:inherit!important}` +
    (editing ? `${root} > :is(p,ul,ol,blockquote){line-height:${t.line}}
      ${root} > p:not(.inkchapter-source-caption,.inkchapter-caption,[role=caption],[data-document-picture]){text-align:${s.body.align}}
      ${root} > :is(h1,h2,h3,h4,h5,h6){font-style:normal}
      ${root} > :is(h1,h2,h3,h4,h5,h6)::before{font-size:inherit;font-weight:inherit}
      ${root} > :is(.inkchapter-source-caption,.inkchapter-caption,[role=caption]){text-indent:0;font-size:${s.figure.size}pt!important;font-weight:400}
      ${root} > :is(.inkchapter-caption-figure,.inkchapter-caption-table){text-align:center}
      ${root} > .inkchapter-caption-code{text-align:left}
      ${root} > .md-math-block :is(.md-rawblock-before,.md-rawblock-after){text-align:left}
      ${root} .inkchapter-formula-number{font-family:"${t.latin}",serif;font-size:${s.math.size}pt;font-weight:400;text-align:right}
      ${root} img{max-width:100%}` :
      rule('> p',s.body) + rule('li',s.list) + rule('blockquote',s.quote)) +
    rule('> pre',s.source) + rule('[data-code-group] pre',s.source) +
    rule('[data-code-group] [role=caption]',s.code) + rule('> .md-math-block',s.math) +
    (editing ? '' : rule('> figure > .md-math-block',s.math) + rule('> figure > [data-document-picture]',s.picture) +
      rule('> figure > figcaption:is([data-caption-kind=figure],[data-caption-kind=formula])',s.figure)) +
    rule('> p[role=caption]',s.table) + rule('> p[data-caption-kind=code]',s.code) +
    rule('> p[data-caption-kind=figure]',s.figure) +
    rule('> [data-document-picture]',s.picture) +
    rule('> .inkchapter-source-caption.inkchapter-source-caption-figure',s.figure) +
    rule('> .inkchapter-source-caption.inkchapter-source-caption-table',s.table) +
    rule('> .inkchapter-source-caption.inkchapter-source-caption-code',s.code) +
    (title ? `${root} > h1.inkchapter-heading-align-left{text-align:center!important}` : '') +
    tableCss(t,root,editing) +
    (editing ? '' : `${root} > :is(.inkchapter-source-caption,.inkchapter-caption){font-size:10.5pt!important;line-height:1!important}
     ${root} > :is(.inkchapter-source-caption-figure,.inkchapter-caption-figure){margin-block:4.5pt 12pt!important}
     ${root} > :is(.inkchapter-source-caption-table,.inkchapter-source-caption-code,.inkchapter-caption-table,.inkchapter-caption-code){margin-block:12pt 4.5pt!important}` +
    // At a page edge Chromium can paint the ascenders of a single-spaced CJK
    // caption on the preceding sheet. Keep part of its existing gap inside
    // the caption box; the code itself must remain free to span pages.
    `@media print{${root} [data-code-group] > [role=caption]{padding-top:1.5pt;margin-top:${s.code.before-1.5}pt}}` +
    rule('.md-toc-item',s.toc) + rule('.footnotes',s.note) +
    rule('[data-document-role=abstract-heading]',s.abstract) +
    rule('[data-document-role=keywords]',s.keywords) +
    rule('[data-document-role=references]',s.reference) +
    `${root} [data-document-role=references]{padding-inline-start:2em;text-indent:-2em}
     ${root} > :is(h1,h2,h3,h4,h5,h6){font-style:normal;letter-spacing:normal;text-shadow:none}
     ${root} :is(.footnotes,.footnotes-area,.footnote-line,.footnotes li,.footnotes li p,.footnote-line span,.footnote-line a){
       font-family:"${t.latin}","${t.eastAsia}",serif;font-size:9pt;line-height:1;${editing?'':`font-style:normal;opacity:1;${color?`color:${color};`:''}`}text-indent:0;${editing?'':'margin-block:0'}}
     ${root} .md-toc{${editing?'':`opacity:1;${color?`color:${color};`:''}`}}
     ${root} .md-toc .md-toc-item{padding:0;${editing?'':`margin:0 0 3pt;`}text-indent:0;font-weight:400;line-height:1.25}
     ${root} .md-toc a.md-toc-inner{font:inherit;text-decoration:none;padding:0;margin:0;color:inherit}
     ${[1,2,3,4,5,6].map(n=>{
       const depth=n-(title && !t.tocTitle ? 1:0)
       return `${root} .md-toc .md-toc-h${n}{${depth<1 || depth>t.tocDepth?'display:none;':''}
       padding-inline-start:${Math.min(6,Math.max(0,depth-1)*1.5)}em;font-size:${depth>2?10.5:12}pt;font-weight:${depth===1?700:400}}`
     }).join('')}
     ${root} :is(h1,h2,h3,h4,h5,h6)::before{color:inherit}
     ${root} :is(p,li) code{font-family:Consolas,monospace;font-size:1em}
     ${root} .md-math-block{${editing?'':'break-inside:avoid;line-height:normal'}}
     ${root} :is(.inkchapter-formula-number,[data-equation-number]){font:normal 12pt/1 "${t.latin}",serif;text-align:right;${color?`color:${color};`:''}}
     ${root} [data-inkchapter-caption]{text-indent:0;font-size:10.5pt;font-family:"${t.latin}","${t.eastAsia}",serif}
     ${editing?'':`${root} :is(h1,h2,h3,h4,h5,h6){break-after:avoid;border-bottom:none}
       ${root} a:not([style*="color"]){color:inherit;text-decoration:underline}`}`)
}

export function tableCss(t:Typography, root:string, editing:boolean) {
  const width=t.tableMode==='auto'?'auto':t.tableMode==='full'?'100%':
    t.tableMode==='fixed'?`${t.tablePoints}pt`:`${t.tablePercent}%`
  const geometry=editing ? '' : `${root} table caption{caption-side:top;text-align:center;break-after:avoid}
    ${root} table caption p[role=caption]{${paragraphCss(documentStyles(t).table,t.color)}}
    ${t.tableMode==='auto' && t.tableStyle==='native'?'':`${root} table:not([width]):not([style*="width"]){width:${width}}`}`
  if (t.tableStyle==='native') return geometry
  const grid=t.tableStyle==='grid', ink=editing?'currentColor':'#000'
  const edge=grid?`.5pt solid ${ink}`:'none'
  return geometry + `${root} table{margin-inline:auto;max-width:100%;border-collapse:collapse!important;table-layout:auto;line-height:${t.cellLine};
      font-family:"${t.latin}","${t.eastAsia}",serif;font-size:${t.cellSize}pt;
      border:${edge}!important;${grid?'':`border-block:1.5pt solid ${ink}!important;`}}
    ${root} table,${root} table :is(thead,tbody,tfoot,tr,th,td){background:transparent!important}
    ${root} table :is(thead,tbody,tfoot,tr){border:none!important}
    ${root} table :is(th,td){font:inherit;font-weight:400;vertical-align:middle;
      padding:${t.cellY}pt ${t.cellX}pt;text-indent:0;overflow-wrap:break-word;
      ${editing?'':`color:${t.color};`}border:${edge}!important}
    ${root} table th{font-weight:700}
    ${grid?'':`${root} table thead > tr:last-child > :is(th,td){border-bottom:.75pt solid ${ink}!important}`}
    ${root} table :is(td,th) :is(p,li){font:inherit;color:inherit;line-height:inherit;text-indent:0;margin-block:0}
    ${editing ? '' : `${root} table thead{display:${t.repeatHeader?'table-header-group':'table-row-group'};break-after:avoid}
    ${root} table tr{break-inside:avoid}`}`
}
