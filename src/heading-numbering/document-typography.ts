export const chineseSizes = {
  初号:42, 小初:36, 一号:26, 小一:24, 二号:22, 小二:18, 三号:16, 小三:15,
  四号:14, 小四:12, 五号:10.5, 小五:9, 六号:7.5, 小六:6.5, 七号:5.5, 八号:5,
}

export const academic = {
  eastAsia:'仿宋', latin:'Times New Roman', heading:'黑体', size:chineseSizes.小四,
  line:1.5, indent:2, theme:false, color:'#000000',
}
export type Typography = typeof academic
export function typography(...layers: Partial<Typography>[]) {
  const out = { ...academic }
  for (const layer of layers) {
    if (!layer) continue
    for (const field of ['latin','eastAsia','heading'] as const) {
      const name = layer[field]
      if (typeof name === 'string' && /^[\p{L}\p{N} ._-]{1,80}$/u.test(name) && name.trim()) out[field] = name.trim()
    }
    if (typeof layer.theme === 'boolean') out.theme = layer.theme
    if (typeof layer.color === 'string' && /^#[0-9a-f]{6}$/i.test(layer.color)) out.color = layer.color
    for (const field of ['size','line','indent'] as const) {
      const n = layer[field]
      const [lo,hi] = {size:[5,72],line:[1,3],indent:[0,8]}[field]
      if (typeof n === 'number' && n >= lo && n <= hi) out[field] = n
    }
  }
  return out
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
  }
}
export type ParagraphStyle = ReturnType<typeof documentStyles>['body']

export function paragraphCss(s: ParagraphStyle, color?:string) {
  return `font-family:"${s.latin}","${s.east}",serif;font-size:${s.size}pt;` +
    `font-weight:${s.bold ? 700 : 400};text-align:${s.align};text-indent:${s.indent}em;` +
    `line-height:${s.line};margin-top:${s.before}pt;margin-bottom:${s.after}pt;` +
    (color ? `color:${color};` : '')
}

export function documentCss(t: Typography, root:string, title:boolean, editing=false) {
  const s = documentStyles(t)
  const color = editing && t.theme ? undefined : t.color
  const rule = (selector:string,style:ParagraphStyle) =>
    `${root} ${selector}{${paragraphCss(style,color)}}`
  return `${root}{font-family:"${t.latin}","${t.eastAsia}",serif;font-size:${t.size}pt;line-height:${t.line};
    ${color ? `background:white;color:${color};caret-color:${color}` : ''}}` +
    [1,2,3,4,5,6].map(n=>rule(`> h${n}`,title && n===1 ? s.title : s.headings[n-(title?2:1)])).join('') +
    rule('> p',s.body) + rule('li',s.list) + rule('blockquote',s.quote) +
    rule('> pre',s.source) + rule('> .md-math-block',s.math) +
    rule('> p[role=caption]',s.table) + rule('> p[data-caption-kind=code]',s.code) +
    rule('> p[data-caption-kind=figure]',s.figure) +
    rule('> [data-document-picture]',s.picture) +
    rule('> .inkchapter-source-caption.inkchapter-source-caption-figure',s.figure) +
    rule('> .inkchapter-source-caption.inkchapter-source-caption-table',s.table) +
    rule('> .inkchapter-source-caption.inkchapter-source-caption-code',s.code) +
    (title ? `${root} > h1.inkchapter-heading-align-left{text-align:center!important}` : '') +
    `${root} > :is(.inkchapter-source-caption,.inkchapter-caption){font-size:10.5pt!important;line-height:1!important}
     ${root} > :is(.inkchapter-source-caption-figure,.inkchapter-caption-figure){margin-block:4.5pt 12pt!important}
     ${root} > :is(.inkchapter-source-caption-table,.inkchapter-source-caption-code,.inkchapter-caption-table,.inkchapter-caption-code){margin-block:12pt 4.5pt!important}` +
    rule('.md-toc-item',s.toc) + rule('.footnotes',s.note) +
    `${root} table{margin-inline:auto;max-width:100%}
     ${root} :is(h1,h2,h3,h4,h5,h6){break-after:avoid;border-bottom:none}
     ${root} :is(h1,h2,h3,h4,h5,h6)::before{color:inherit}
     ${root} a:not([style*="color"]){color:inherit;text-decoration:underline}
     ${root} :is(p,li) code{font-family:Consolas,monospace;font-size:1em}
     ${root} .md-math-block{break-inside:avoid;line-height:normal}
     ${root} .inkchapter-formula-number{font:12pt "${t.latin}",serif}
     ${root} [data-inkchapter-caption]{text-indent:0;font:10.5pt "${t.latin}","${t.eastAsia}",serif}`
}
