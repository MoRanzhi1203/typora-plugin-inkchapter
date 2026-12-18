import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { academic } from '../heading-numbering/document-typography'
import { it, expect, vi } from 'vitest'
import { bindWordLayout, formatCaptionStyles, formatWordDocument, formatWordPackage, wordImagePlan } from './word-layout'
const { JSDOM } = require('jsdom')

it('inherits heading weight across nested runs but leaves prose and italics intact', () => {
  const view = new JSDOM().window
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const para = (style: string) => '<w:p><w:pPr><w:pStyle w:val="' + style + '"/></w:pPr>' +
    '<w:hyperlink><w:r><w:rPr><w:b/><w:bCs/><w:i/></w:rPr><w:t>保留</w:t></w:r></w:hyperlink></w:p>'
  const doc = new view.DOMParser().parseFromString('<w:document xmlns:w="' + ns + '"><w:body>' +
    para('Heading3') + para('BodyText') + '</w:body></w:document>', 'application/xml')
  formatWordDocument(doc, [], { typography: academic, title: true })
  const [heading, body] = doc.getElementsByTagNameNS(ns, 'rPr')
  expect(Array.from(heading.children, (el: any) => el.localName)).toEqual(['i'])
  expect(Array.from(body.children, (el: any) => el.localName)).toEqual(['b', 'bCs', 'i'])
  view.close()
})

it('inherits the generated Word contents weight without stripping ordinary linked prose', () => {
  const view = new JSDOM().window
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const link = (id: string) => '<w:hyperlink w:anchor="' + id + '"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/>' +
    '<w:b/><w:bCs/><w:i/></w:rPr><w:t>安装依赖</w:t></w:r></w:hyperlink>'
  const para = (middle: string) => '<w:p><w:pPr><w:pStyle w:val="BodyText"/></w:pPr>' + link('a') +
    '<w:r><w:br/>' + middle + '</w:r>' + link('b') + '</w:p>'
  const doc = new view.DOMParser().parseFromString('<w:document xmlns:w="' + ns + '"><w:body>' +
    para('') + para('<w:t>正文</w:t>') + '</w:body></w:document>', 'application/xml')
  formatWordDocument(doc, [], { typography: academic, title: true })
  const [toc, body] = doc.getElementsByTagNameNS(ns, 'p')
  expect(toc.getElementsByTagNameNS(ns, 'pStyle')[0].getAttributeNS(ns, 'val')).toBe('InkChapterContents')
  for (const name of ['b', 'bCs']) {
    expect(toc.getElementsByTagNameNS(ns, name)).toHaveLength(0)
    expect(body.getElementsByTagNameNS(ns, name)).toHaveLength(2)
  }
  for (const name of ['hyperlink', 'rStyle', 'i']) expect(toc.getElementsByTagNameNS(ns, name)).toHaveLength(2)
  view.close()
})

it('restores HTML dimensions only on a matching image, preserving the ratio and exact caption', () => {
  const view = new JSDOM().window
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const doc = new view.DOMParser().parseFromString(`<w:document xmlns:w="${ns}"><w:body>
    <w:p><w:r><w:drawing><w:extent cx="400" cy="180"/><w:docPr descr="示例"/><w:cNvPr descr="a.png"/>
    <w:xfrm><w:ext cx="400" cy="180"/></w:xfrm></w:drawing></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="BodyText"/></w:pPr><w:r><w:t>图 1-1 样本</w:t></w:r></w:p>
    <w:sectPr><w:pgSz w:w="12000"/><w:pgMar w:left="1000" w:right="1000"/></w:sectPr>
  </w:body></w:document>`, 'application/xml')
  const item = { alt:'示例', name:'a.png', align:'right', width:'55%', caption:'图 1-1 样本' }
  formatWordDocument(doc, [{...item, name:'other.png'}])
  expect(doc.getElementsByTagNameNS(ns,'extent')[0].getAttribute('cx')).toBe('400')
  formatWordDocument(doc, [item])
  const output = new view.XMLSerializer().serializeToString(doc)
  expect(output.match(/cx="3492500" cy="1571625"/g)).toHaveLength(2)
  expect(output).toContain('w:val="InkChapterPicture"')
  expect(doc.getElementsByTagNameNS(ns,'ind')).toHaveLength(0)
  expect(output).toContain('w:val="right"')
  expect(output).toContain('w:val="ImageCaption"')
})

it('binds only standalone pictures, drops converter alignment and removes file metadata', () => {
  const view = new JSDOM().window
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const doc = new view.DOMParser().parseFromString(`<w:document xmlns:w="${ns}">
    <w:p><w:r><w:drawing><w:docPr name="D:\\private\\image.png" descr="示例"/></w:drawing></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="ImageCaption"/></w:pPr></w:p>
    <w:p><w:r><w:t>正文</w:t><w:drawing/></w:r></w:p>
    <w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:drawing/></w:r></w:p>
  </w:document>`, 'application/xml')
  formatWordDocument(doc)
  formatWordDocument(doc)
  const output = new view.XMLSerializer().serializeToString(doc)
  expect(output).not.toContain('private')
  expect(output).toContain('descr="示例"')
  expect(output).not.toContain('<w:jc ')
  expect(output.match(/w:val="InkChapterPicture"/g)).toHaveLength(2)
  expect(output.match(/<w:keepNext /g)).toHaveLength(1)
  expect(() => formatWordPackage(Buffer.from('not a ZIP'),new view.DOMParser(),new view.XMLSerializer())).toThrow()
})

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
it('keeps native contexts and does not guess between same-named files in different directories', () => {
  const view = new JSDOM().window
  const img = '<w:r><w:drawing><w:extent cx="400" cy="180"/><w:cNvPr descr="plot.png"/></w:drawing></w:r>'
  const doc = new view.DOMParser().parseFromString(`<w:document xmlns:w="${word}"><w:body>
    <w:p>${img}</w:p><w:p>${img}</w:p><w:p>${img}${img}</w:p><w:p><w:r><w:t>(a)</w:t></w:r>${img}</w:p>
    <w:p><w:pPr><w:numPr/></w:pPr>${img}</w:p><w:tbl><w:tr><w:tc><w:p>${img}</w:p></w:tc></w:tr></w:tbl>
    <w:p><w:pPr><w:pStyle w:val="BlockText"/></w:pPr>${img}</w:p></w:body></w:document>`,'application/xml') as Document
  formatWordDocument(doc,Array.from({length:8},(_,i)=>({name:'plot.png',asset:`${i}/plot.png`,width:'55%',align:'right',caption:undefined})))
  expect(Array.from(doc.getElementsByTagNameNS(word,'extent'),e=>e.getAttribute('cx'))).toEqual(Array(8).fill('400'))
  expect(Array.from(doc.getElementsByTagNameNS(word,'pStyle'),e=>e.getAttributeNS(word,'val')))
    .toEqual(['InkChapterPicture','InkChapterPicture','BlockText'])
})
it('keeps unrelated widths when a drawing is added and an ambiguous repeated image is missing', () => {
  const view = new JSDOM().window
  const image = (name:string) => `<w:p><w:r><w:drawing><w:extent cx="400" cy="180"/>
    <w:cNvPr descr="${name}"/></w:drawing></w:r></w:p>`
  const doc = new view.DOMParser().parseFromString(`<w:document xmlns:w="${word}"><w:body>
    ${image('extra')}${image('same')}${image('end')}${image('other')}</w:body></w:document>`,'application/xml') as Document
  const item = {name:'same',alt:'',align:'right',width:'55%',caption:undefined}
  formatWordDocument(doc,[item,{...item,width:'25%'},{...item,name:'end',width:'240px'}])
  expect(Array.from(doc.getElementsByTagNameNS(word,'extent'),e=>e.getAttribute('cx')))
    .toEqual(['400','400','2286000','400'])
  expect(doc.getElementsByTagNameNS(word,'jc')).toHaveLength(1)
})
it('centers only body tables without altering widths, merged cells, nested tables or table styles', () => {
  const view = new JSDOM().window
  const doc = new view.DOMParser().parseFromString(`<w:document xmlns:w="${word}"><w:body>
    <w:tbl><w:tblPr><w:tblStyle w:val="Custom"/><w:tblW w:type="pct" w:w="2500"/>
    <w:jc w:val="right"/><w:tblInd w:w="240"/><w:tblBorders/></w:tblPr>
    <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:vMerge w:val="restart"/></w:tcPr>
    <w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t>123</w:t></w:r></w:p><w:tbl/></w:tc></w:tr></w:tbl>
    <w:tbl><w:tblPr><w:tblpPr w:tblpX="120"/></w:tblPr></w:tbl>
  </w:body></w:document>`,'application/xml') as Document
  const row = doc.getElementsByTagNameNS(word,'tr')[0]
  const before = row.outerHTML
  formatWordDocument(doc)
  formatWordDocument(doc)
  expect(row.outerHTML).toBe(before)
  const [props,floating] = Array.from(doc.getElementsByTagNameNS(word,'tblPr'))
  expect(Array.from(props.children,el => el.localName)).toEqual(['tblStyle','tblW','jc','tblInd','tblBorders'])
  expect(props.children[1].getAttributeNS(word,'w')).toBe('2500')
  expect(props.children[2].getAttributeNS(word,'val')).toBe('center')
  expect(props.children[3].getAttributeNS(word,'w')).toBe('0')
  expect(floating.childElementCount).toBe(1)
})
it('matches Markdown and embedded captions in a mixed export without reclassifying unrelated text', () => {
  const source = ['![local](local.png)','图 1-1 本地图','![inline](data:image/png;base64,QUJD)','图 1-2 内嵌图',
    '![other](other.png)','图 1-3 样本'].join('\n\n')
  const plan = wordImagePlan(source, '/tmp/example.md')
  const doc = new (new JSDOM().window.DOMParser)().parseFromString(`<w:document xmlns:w="${word}"><w:body>${
    ['local.png','data:image/png;base64,QUJD','other.png'].map((name,i) =>
      `<w:p><w:r><w:drawing><w:cNvPr descr="${name}"/></w:drawing></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="BodyText"/></w:pPr><w:r><w:t>${
        ['图 1-1 本地图','图 1-2 内嵌图','图 1-3 样本以外的正文'][i]
      }</w:t></w:r></w:p>`).join('')
  }</w:body></w:document>`,'application/xml') as Document
  formatWordDocument(doc,plan)
  expect(Array.from(doc.getElementsByTagNameNS(word,'pStyle'),el => el.getAttributeNS(word,'val')))
    .toEqual(['InkChapterPicture','ImageCaption','InkChapterPicture','ImageCaption','InkChapterPicture','BodyText'])
  expect(doc.getElementsByTagNameNS(word,'keepNext')).toHaveLength(2)
})
it('defines editable native styles independently of Caption, leaving body styles intact', () => {
  const view = new JSDOM().window
  const doc = new view.DOMParser().parseFromString(`<w:styles xmlns:w="${word}">
    <w:style w:styleId="Normal"><w:pPr><w:ind w:firstLine="420"/></w:pPr></w:style>
    <w:style w:styleId="Caption"><w:rPr><w:i/></w:rPr></w:style>
    <w:style w:styleId="ImageCaption"><w:basedOn w:val="Caption"/><w:pPr>
      <w:ind w:start="3888" w:hanging="40" w:leftChars="120"/><w:jc w:val="right"/>
    </w:pPr></w:style></w:styles>`, 'application/xml') as Document
  const styles = doc.getElementsByTagNameNS(word,'style')
  const before = [styles[0].outerHTML,styles[1].outerHTML]
  formatCaptionStyles(doc)
  formatCaptionStyles(doc)
  expect([styles[0].outerHTML,styles[1].outerHTML]).toEqual(before)
  expect(styles).toHaveLength(6)
  for (const id of ['InkChapterPicture','ImageCaption','TableCaption','CodeCaption']) {
    const style = Array.from(styles).find(s => s.getAttributeNS(word,'styleId') === id)!
    const val = (name: string) => style.getElementsByTagNameNS(word,name)[0].getAttributeNS(word,'val')
    expect(val('basedOn')).toBe('Normal')
    expect(val('jc')).toBe(id === 'CodeCaption' ? 'left' : 'center')
    expect(val('keepLines')).toBe('1')
    expect(val('numId')).toBe('0')
    const indent = style.getElementsByTagNameNS(word,'ind')[0]
    expect(Object.fromEntries(Array.from(indent.attributes,a => [a.localName,a.value])))
      .toEqual({left:'0',right:'0',firstLine:'0'})
    if (id !== 'InkChapterPicture') expect(val('i')).toBe('0')
  }
})

it.each([
  ['25%','',1371600,null],['50%','margin-left:auto',2743200,null],
  ['55%','margin:0 auto',3017520,null],['75%','',4114800,null],['100%','',5486400,null],
  ['240px','margin-left:0;margin-right:auto',2286000,'left'],
  ['55%','margin-left:auto;margin-right:0',3017520,'right'],['','',400,null],
] as const)('keeps %s %s sizing independent of paragraph offsets', (width,css,cx,align) => {
  const view = new JSDOM().window
  vi.stubGlobal('document',view.document)
  try {
    const plan = wordImagePlan(`<img src="a.png" style="width:${width};${css}">`, '/tmp/example.md')
    const doc = new view.DOMParser().parseFromString(`<w:document xmlns:w="${word}"><w:body>
      <w:p><w:pPr><w:jc w:val="right"/><w:ind w:hanging="20"/></w:pPr><w:r><w:drawing>
      <w:extent cx="400" cy="180"/><w:cNvPr descr="a.png"/></w:drawing></w:r></w:p>
      <w:p><w:pPr><w:pStyle w:val="ImageCaption"/><w:ind w:left="3888"/></w:pPr></w:p>
      <w:p><w:pPr><w:ind w:firstLine="420"/></w:pPr><w:r><w:t>正文</w:t></w:r></w:p>
      <w:sectPr/></w:body></w:document>`, 'application/xml') as Document
    formatWordDocument(doc,plan)
    const [pic,caption,body] = Array.from(doc.getElementsByTagNameNS(word,'p'))
    expect(pic.getElementsByTagNameNS(word,'extent')[0].getAttribute('cx')).toBe(String(cx))
    expect(pic.getElementsByTagNameNS(word,'jc')[0]?.getAttributeNS(word,'val') ?? null).toBe(align)
    expect(pic.getElementsByTagNameNS(word,'ind')).toHaveLength(0)
    expect(caption.getElementsByTagNameNS(word,'ind')).toHaveLength(0)
    expect(caption.getElementsByTagNameNS(word,'jc')).toHaveLength(0)
    expect(body.outerHTML).toContain('w:firstLine="420"')
  } finally { vi.unstubAllGlobals() }
})

it('keeps pending Word layouts isolated across other exports and abandons ambiguous or failed jobs', async () => {
  const archive = require('archiver')('zip', { store: true })
  const chunks: Uint8Array[] = []
  archive.on('data', (chunk: Buffer) => chunks.push(new Uint8Array(chunk)))
  archive.append(`<w:document xmlns:w="${word}"><w:body><w:sectPr/></w:body></w:document>`, { name: 'word/document.xml' })
  archive.append(`<w:styles xmlns:w="${word}"/>`, { name: 'word/styles.xml' })
  await archive.finalize()
  const data = Buffer.concat(chunks)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkchapter-word-test-'))
  const view = new JSDOM().window
  vi.stubGlobal('DOMParser',view.DOMParser)
  vi.stubGlobal('XMLSerializer',view.XMLSerializer)
  const file = (name: string) => path.join(dir, name+'.docx')
  const host = {
    recordLastExport: (_options: Record<string, unknown>, dest: string) => { if (dest===file('failed')) throw Error('host') },
    onExportSuccess: (_type: string, _dest: string) => 'ok',
  }
  let professional = true
  const warn = vi.fn()
  const stop = bindWordLayout(host, warn, () => [], () => ({typography: professional ? academic : undefined, title:false}))
  const begin = (name: string) => host.recordLastExport({type:'docx'},file(name))
  const finish = (name: string) => {
    fs.writeFileSync(file(name), new Uint8Array(data), {flag:'wx'})
    expect(host.onExportSuccess('pandoc',file(name))).toBe('ok')
    return fs.readFileSync(file(name)).toString('utf8')
  }
  try {
    begin('professional')
    professional = false
    begin('native')
    host.recordLastExport({type:'pdf'},path.join(dir, 'other.pdf'))
    const native = finish('native')
    expect(native).toContain('InkChapterPicture')
    expect(native).toContain('ICChapterNumber')
    expect(native).not.toContain('InkChapterCell')
    expect(finish('professional')).toContain('InkChapterCell')
    begin('duplicate'); begin('duplicate')
    expect(finish('duplicate')).not.toContain('InkChapterPicture')
    expect(() => begin('failed')).toThrow('host')
    expect(finish('failed')).not.toContain('InkChapterPicture')
    begin('disposed')
    const late = host.onExportSuccess
    stop()
    fs.writeFileSync(file('disposed'), new Uint8Array(data))
    late('pandoc',file('disposed'))
    expect(fs.readFileSync(file('disposed')).equals(new Uint8Array(data))).toBe(true)
  } finally {
    stop(); vi.unstubAllGlobals(); view.close()
    fs.rmSync(dir,{recursive:true,force:true})
  }
})

it('uses the related WebP bytes instead of a stale editor ratio or Pandoc placeholder', async () => {
  const zip = require('archiver')('zip', { store:true })
  const chunks: Buffer[] = []
  zip.on('data', (chunk: Buffer) => chunks.push(chunk))
  const done = new Promise<void>((resolve,reject) => zip.on('end',resolve).on('error',reject))
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const ids = ['lossy','external','lossless','extended','unknown']
  const image = (id:string) =>
    `<w:p><w:r><w:drawing><w:extent cx="600" cy="400"/><w:cNvPr descr="${id}.webp"/>
      <w:blip r:embed="${id}"/><w:xfrm><w:ext cx="600" cy="400"/></w:xfrm></w:drawing></w:r></w:p>`
  zip.append(`<w:document xmlns:w="${word}" xmlns:r="${rel}"><w:body>${ids.map(image).join('')}</w:body></w:document>`,
    {name:'word/document.xml'})
  const headers = ['565038200a0000000000009d012ab4004800','5650384c060000002fbfc0110000','565038580a00000010000000bf00005f0000']
  for (const [i,hex] of headers.entries()) {
    const bytes = Buffer.from('524946460000000057454250'+hex,'hex')
    bytes.writeUInt32LE(bytes.length-8,4)
    zip.append(bytes,{name:'word/media/p'+i+'.webp'})
  }
  zip.append(`<Relationships>${[0,0,1,2,3].map((n,i)=>
    `<Relationship Id="${ids[i]}" Type="${rel}/image" Target="media/p${n}.webp" ${i===1?'TargetMode="External"':''}/>`).join('')}</Relationships>`,
    {name:'word/_rels/document.xml.rels'})
  await zip.finalize()
  await done
  const view = new JSDOM().window
  const plan = ids.map(id => ({ name:id+'.webp', width:id==='lossy'?'240px':'', ratio:1, caption:undefined }))
  const output = formatWordPackage(Buffer.concat(chunks.map(c=>new Uint8Array(c))),new view.DOMParser(),new view.XMLSerializer(),plan)
  const sizes = Array.from(output.toString().matchAll(/<(?:w:extent|w:ext) cx="(\d+)" cy="(\d+)"/g), m=>[Number(m[1]),Number(m[2])])
  expect(sizes).toEqual([[2286000,914400],[600,400],[600,225],[600,300],[600,400]].flatMap(size=>[size,size]))
  view.close()
})
