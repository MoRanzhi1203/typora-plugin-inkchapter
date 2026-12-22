import * as path from 'path'
import { spawnSync } from 'child_process'
import { resolvePandocExecutable } from './pandoc-executable'
import { academic } from '../heading-numbering/document-typography'
import { expect, it, vi } from 'vitest'
import { applyEquationFields, renderNumberedDocx } from './numbered-docx'
import { formatEquationLayout } from './word-equation-layout'
const { JSDOM } = require('jsdom')

it('puts a continuous SEQ inside Word professional math without touching other inline math', () => {
  const view = new JSDOM().window
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const m = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
  const math = {t:'Para',c:[{t:'Math',c:[{t:'DisplayMath'},'a/b']}]}
  const blocks = applyEquationFields(['(1)','(2)','(3)'].flatMap(c => [math,{t:'Para',c:[{t:'Str',c}]}]))
  const xml = blocks.map(block => '<w:p>' + block.c.map(i => i.t === 'Math'
    ? '<m:oMath><m:f/></m:oMath>' : i.t === 'Str' ? `<w:r><w:t>${i.c}</w:t></w:r>` : (i.c as string[])[1]
  ).join('') + '</w:p>').join('')
  const doc = new view.DOMParser().parseFromString(`<w:document xmlns:w="${w}" xmlns:m="${m}"><w:body>
    ${xml}<w:p><m:oMath><m:r><m:t>x</m:t></m:r></m:oMath></w:p></w:body></w:document>`,'application/xml') as Document
  formatEquationLayout(doc)
  expect(doc.getElementsByTagNameNS(w,'ptab')).toHaveLength(0)
  expect(doc.getElementsByTagNameNS(m,'oMath')).toHaveLength(4)
  expect(doc.getElementsByTagNameNS(m,'maxDist')).toHaveLength(3)
  expect(doc.getElementsByTagNameNS(m,'f')).toHaveLength(3)
  expect(Array.from(doc.getElementsByTagNameNS(m,'d'),d => d.textContent))
    .toEqual(['1','2','3'].map(n => ' SEQ eq \\* ARABIC '+n))
  expect(doc.getElementsByTagNameNS(w,'fldChar')).toHaveLength(9)
})

it('resets only the first SEQ of chapters with formulas, including after edits', () => {
  const fields = (chapters: number[]) => {
    const blocks = chapters.flatMap((count, chapter) => Array.from({length:count}, (_, i) => [
      {t:'Para',c:[{t:'Math',c:[{t:'DisplayMath'},`x_${chapter}_${i}`]}]},
      {t:'Para',c:[{t:'Str',c:`(${chapter + 1}-${i+1})`}]},
    ]).flat())
    return applyEquationFields(blocks).map(block => {
      const field = String((block.c[4].c as string[])[1])
      return `${block.c[3].c}${field.match(/<w:t>(\d+)</)?.[1]})${field.includes('\\r 1') ? '*' : ''}`
    })
  }
  expect(fields([3,2,0,2])).toEqual(['(1-1)*','(1-2)','(1-3)','(2-1)*','(2-2)','(4-1)*','(4-2)'])
  expect(fields([1,0,3,1])).toEqual(['(1-1)*','(3-1)*','(3-2)','(3-3)','(4-1)*'])
})

it('pairs only adjacent display math, writes cached SEQ fields and resets per scope', () => {
  const math = {t:'Para',c:[{t:'Math',c:[{t:'DisplayMath'},'x^2']}]}
  const text = (c:string) => ({t:'Para',c:[{t:'Str',c}]})
  const inline = {t:'Para',c:[{t:'Math',c:[{t:'InlineMath'},'a']}]}
  const out = applyEquationFields([math,text('（1-1）'),math,text('（1-2）'),math,text('（2-1）'),inline,text('(5)'),math,text('prose')])
  expect(out.slice(3)).toEqual([inline,text('(5)'),math,text('prose')])
  const fields = out.slice(0,3).map(b=>String((b.c[4].c as string[])[1]))
  expect(fields.map(v=>v.includes('\\r 1'))).toEqual([true,false,true])
  expect(fields.map(v=>v.match(/<w:t>(\d+)</)?.[1])).toEqual(['1','2','1'])
  expect(fields.every(v=>v.includes('SEQ eq') && v.includes('fldCharType="end"'))).toBe(true)
  expect(out[0].c[1].c).toEqual([{t:'InlineMath'},'x^2'])
})

const pandoc = resolvePandocExecutable()
it.runIf(pandoc)('round-trips a standalone HTML data image through real Pandoc without exporting code examples', () => {
  const view = new JSDOM().window
  vi.stubGlobal('DOMParser',view.DOMParser)
  vi.stubGlobal('XMLSerializer',view.XMLSerializer)
  vi.stubGlobal('document',view.document)
  try {
    const src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const md = '<img src="'+src+'" alt="chart" style="width:55%">\n\nFigure 1\n\n~~~html\n<img src="ignore.png">\n~~~'
    const docx = renderNumberedDocx(pandoc!,process.cwd(),md,[{
      kind:'figure',before:'Figure 1',captionPlacement:'below',duplicateCaptionLines:[],
    }],{typography:academic,title:false})
    const result = spawnSync(pandoc!,['-f','docx','-t','json'],{input:new Uint8Array(docx),windowsHide:true,timeout:15000})
    expect(result.status).toBe(0)
    const ast = JSON.parse(result.stdout.toString())
    expect(ast.blocks[0].c[0].t).toBe('Image')
    const width = ast.blocks[0].c[0].c[0][2].find(([key]:string[]) => key==='width')[1]
    expect(parseFloat(width)).toBeCloseTo(3.465,2)
    expect(ast.blocks.at(-1).t).toBe('CodeBlock')
    expect(ast.blocks.at(-1).c[1]).toContain('ignore.png')
  } finally { vi.unstubAllGlobals();view.close() }
})

it('requires a matching active chapter before merging a multi-letter equation label', () => {
  const math = {t:'Para',c:[{t:'Math',c:[{t:'DisplayMath'},'x^2']}]}
  const label = {t:'Para',c:[{t:'Str',c:'(II-1)'}]}
  const header = (level:number, text:string) => ({ t:'Header', c:[level, [], [{t:'Str',c:text}]] })
  const blocks = [header(2,'II'),header(3,'Method'),math,label,header(2,'III'),math,label]
  const result = applyEquationFields(blocks as unknown as Parameters<typeof applyEquationFields>[0])
  expect(result[2].c[3].c).toBe('(II-')
  expect(result.slice(-2)).toEqual([math, label])
})

it.runIf(pandoc)('keeps inline HTML images, a hand-written pair, quotes and cells while leaving examples inert', () => {
  const view = new JSDOM().window
  vi.stubGlobal('DOMParser',view.DOMParser)
  vi.stubGlobal('XMLSerializer',view.XMLSerializer)
  vi.stubGlobal('document',view.document)
  try {
    const src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const img = (name:string) => '<img src="'+src+'" alt="'+name+'" width="24">'
    const md = ['Before '+img('inline')+' after','<p>'+img('left')+' <strong>vs</strong> '+img('right')+'</p>',
      '> Quoted '+img('quote'),'| value |\n| --- |\n| '+img('cell')+' |','~~~html\n<img src="ignore.png">\n~~~'].join('\n\n')
    const render = (text:string) => renderNumberedDocx(pandoc!,process.cwd(),text,[],{typography:academic,title:false})
    const result = spawnSync(pandoc!,['-f','docx','-t','json'],{input:new Uint8Array(render(md)),windowsHide:true,timeout:15000})
    expect(result.status).toBe(0)
    const json = result.stdout.toString()
    expect(json.match(/"t":"Image"/g)).toHaveLength(5)
    expect(json).toContain('ignore.png')
    expect(json).toContain('"t":"Strong"')
    expect(JSON.parse(json).blocks[1].c.filter((i:{t:string})=>i.t==='Image')).toHaveLength(2)
    expect(()=>render('Before <img src="https://example.invalid/blocked.png"> after')).toThrow(/下载到本地/)
  } finally { vi.unstubAllGlobals(); view.close() }
})

it('keeps padded sequences editable and derives numeric chapter fields only from matching complete headings', () => {
  const view = new JSDOM().window
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const m = 'http://schemas.openxmlformats.org/officeDocument/2006/math'
  const math = { t: 'Para', c: [{ t: 'Math', c: [{ t: 'DisplayMath' }, 'x'] }] }
  const text = (c: string) => ({ t: 'Para', c: [{ t: 'Str', c }] })
  const render = (headings: string[], extra = '') => {
    const body = headings.map((heading, i) => {
      const p = '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>' + heading + ' Title</w:t></w:r></w:p>'
      if (i === 1) return p // the empty chapter still counts
      const [b] = applyEquationFields([math, text('(' + (i + 1) + '-01)')])
      return p + '<w:p>' + b.c.map(el => el.t === 'Math' ? '<m:oMath><m:f/></m:oMath>' : el.t === 'Str'
        ? '<w:r><w:t>' + el.c + '</w:t></w:r>' : (el.c as string[])[1]).join('') + '</w:p>'
    }).join('')
    const doc = new view.DOMParser().parseFromString('<w:document xmlns:w="' + w + '" xmlns:m="' + m + '"><w:body>' +
      extra + body + '</w:body></w:document>', 'application/xml') as Document
    formatEquationLayout(doc)
    return doc.documentElement.outerHTML
  }
  const chapters = ['第一章', '第二章', '第三章']
  const xml = render(chapters)
  expect(xml.split('SEQ ICChapter \\h')).toHaveLength(4)
  expect(xml).toContain('SEQ ICChapter \\c')
  expect(xml).toContain('SEQ eq \\s 2 \\# 00')
  expect(xml).toContain('第三章 Title')
  for (const headings of [['1', '2', '3'], ['第1章', '第2章', '第3章']]) {
    expect(render(headings)).toContain('STYLEREF ICChapterNumber')
  }
  for (const headings of [['第一章','第四章','第三章'], ['1','2.','3'], ['1','2','4']]) {
    expect(render(headings)).not.toContain('SEQ eq \\s')
  }
  expect(render(chapters, '<w:p><w:fldSimple w:instr=" SEQ ICChapter "/></w:p>')).not.toContain('SEQ ICChapter \\c')
  for (const value of ['(00)', '(1-0000001)', '(一-1)', '(99999999999999999999)']) {
    expect(applyEquationFields([math,text(value)])).toEqual([math,text(value)])
  }
})

it.runIf(pandoc)('applies the same gallery approval to Markdown, shared links and HTML before Word conversion', () => {
  const view = new JSDOM().window
  vi.stubGlobal('DOMParser',view.DOMParser)
  vi.stubGlobal('XMLSerializer',view.XMLSerializer)
  vi.stubGlobal('document',view.document)
  try {
    const cwd = path.resolve('src'), gallery = path.resolve('test/fixtures')
    const src = '../test/fixtures/academic-chart.png'
    const md = '![a][x]\n\n[ordinary][x]\n\n[x]: '+src+' "title"\n\n<img src="'+src+'" alt="b" width="55%">'
    const render = (source: string, roots: string[] = [], approve?: (file: string) => boolean) =>
      renderNumberedDocx(pandoc!,cwd,source,[],{typography:academic,title:false},{roots,approve})
    expect(() => render('![a]('+src+')')).toThrow(/未授权/)
    expect(() => render(md)).toThrow(/未授权/)
    const approve = vi.fn((file: string) => file === path.join(gallery,'academic-chart.png'))
    for (const output of [render(md,[gallery]),render(md,[],approve)]) {
      const result = spawnSync(pandoc!,['-f','docx','-t','json'],{input:new Uint8Array(output),windowsHide:true,timeout:15000})
      expect(result.status).toBe(0)
      const json = result.stdout.toString()
      expect(json.match(/"t":"Image"/g)).toHaveLength(2)
      expect(json).toContain('ordinary')
      expect(json).toContain('3.465')
    }
    expect(approve).toHaveBeenCalledOnce()
  } finally { vi.unstubAllGlobals(); view.close() }
})

it.runIf(pandoc)('keeps real H1 anchors and distinct title/author metadata through the DOCX writer', () => {
  const view = new JSDOM().window
  vi.stubGlobal('DOMParser',view.DOMParser)
  vi.stubGlobal('XMLSerializer',view.XMLSerializer)
  vi.stubGlobal('document',view.document)
  try {
    const roundTrip = (title:string) => {
      const source = '---\ntitle: '+title+'\nauthor: Editor\ninkchapter:\n  version: 1\n---\n\n# An example\n\nText'
      const data = renderNumberedDocx(pandoc!,process.cwd(),source,[],{typography:academic,title:true})
      const json = spawnSync(pandoc!,['-f','docx','-t','json'],{input:new Uint8Array(data),windowsHide:true,timeout:15000})
      expect(json.status).toBe(0)
      return JSON.parse(json.stdout.toString())
    }
    const single = roundTrip('An example')
    expect(single.meta.title).toBeUndefined()
    expect(JSON.stringify(single.meta.author)).toContain('Editor')
    expect(single.blocks[0]).toMatchObject({t:'Header',c:[1,['an-example',[],[]],[{t:'Str',c:'An'},{t:'Space'},{t:'Str',c:'example'}]]})
    expect(JSON.stringify(roundTrip('Preface').meta.title)).toContain('Preface')
  } finally { vi.unstubAllGlobals(); view.close() }
})
