import { academic } from './document-typography'
import { describe, expect, it } from 'vitest'
import { numberHtmlFragment, numberNativeBlocks } from './numbered-native-export'

const { JSDOM }: { JSDOM: new () => { window: Window } } = require('jsdom')
const plan = {
  headings: [{ level: 2 as const, prefix: '1. ' }],
  fences: [{ body: 'one\ntwo', caption: '代码 1-1', below: false }],
}

describe('numbered native export', () => {
  it('removes host selection paint from exported equations without touching source classes', () => {
    const doc = new JSDOM().window.document
    const source = '<div class="mathjax-block md-math-block md-focus" mdtype="math_block"><mjx-container><svg class="in-text-selection"><path d="M0 0"/></svg></mjx-container></div>'
      + '<mjx-container><svg class="math-art in-text-selection"></svg></mjx-container>'
      + '<p class="in-text-selection">user class</p>'
    const html = numberHtmlFragment(doc, source, { headings: [], fences: [] })
    const output = doc.createElement('div')
    output.innerHTML = html
    expect(output.querySelectorAll('.md-focus, mjx-container .in-text-selection').length).toBe(0)
    expect(output.querySelectorAll('svg.math-art').length).toBe(1)
    expect(output.querySelector('mjx-container path')?.getAttribute('d')).toBe('M0 0')
    expect(output.querySelector('p.in-text-selection')?.textContent).toBe('user class')
  })

  it('styles an already saved caption only next to its proven owner', () => {
    const doc = new JSDOM().window.document
    const options = { headings: [], fences: [], styled: true, figures: [
      { caption: '图 1-1 实验', below: true, existing: true },
    ] }
    const image = '<p><img src="x.png"></p>'
    const html = image + '<p>图 1-1 实验</p><p>图 1-1 展示了实验结果。</p>'
    const div = doc.createElement('div')
    div.innerHTML = numberHtmlFragment(doc, html, options)
    expect(div.querySelectorAll('[role=caption]')).toHaveLength(1)
    expect(div.querySelector<HTMLElement>('[role=caption]')!.style.marginBottom).toBe('20px')
    expect(numberHtmlFragment(doc, image + '<p>其他正文</p>', options)).toBe(image + '<p>其他正文</p>')
    const native = 'Pandoc (Meta {})\n [Para [Image ("",[],[]) [] ("x.png","")]\n ,Para [Str "图",Space,Str "1-1",Space,Str "实验"]]'
    const out = numberNativeBlocks(native, options)
    expect(out).toContain('w:pStyle w:val=\\"ImageCaption\\"')
    expect(out).not.toMatch(/<w:(?:jc|ind|sz|i)\b/)
    expect(out.match(/实验/g)).toHaveLength(1)
  })
  it('aligns print anchors and Word TOC links without changing body references', () => {
    const doc = new JSDOM().window.document
    const html = '<div class="md-toc"><a href="#header-n3">Alpha</a></div><h2><a name="header-n3" class="md-print-anchor"> </a>Alpha</h2>'
    expect(numberHtmlFragment(doc, html, plan)).toContain('href="#header-n3">1. Alpha</a>')
    const link = 'Link ("", [], []) [Str "Alpha"] ("#alpha","")'
    const input = `Pandoc (Meta {})\n [Div ("toc", [], []) [Para [${link}]]\n ,Header 2 ("alpha", [], []) [Str "Alpha"]\n ,Para [${link}]]`
    const result = numberNativeBlocks(input, plan)
    expect(result).toContain('[Str "1. ",Str "Alpha"] ("#alpha","")')
    expect(result).toContain(`,Para [${link}]]`)
  })
  it('compares native math TOC and heading by their adjacent TeX without dropping accessibility markup', () => {
    const doc = new JSDOM().window.document
    const math = '<mjx-container class="MathJax"><svg></svg></mjx-container><script type="math/tex">mu</script>'
    const mml = '<mjx-assistive-mml>μ</mjx-assistive-mml>'
    const heading = '<h2 id="h">均值 ' + math.replace('</svg>', '</svg>' + mml) + '</h2>'
    const toc = '<div class="md-toc"><a href="#h">均值 ' + math + '</a></div>'
    const output = numberHtmlFragment(doc, toc + heading, plan)
    expect(output).toContain('href="#h">1. 均值 ')
    expect(output).toContain(mml)
    expect(numberHtmlFragment(doc, output, plan)).toBe(output)
    expect(numberHtmlFragment(doc, toc.replace('>mu<', '>sigma<') + heading, plan)).toContain('href="#h">均值 ')
  })
  it('does not duplicate a projected prefix and aligns an idless print TOC', () => {
    const doc = new JSDOM().window.document
    const fragment = '<div class="md-toc"><span class="md-toc-item md-toc-h2"><a class="md-toc-inner" href="#alpha">Alpha</a></span></div><h2>Alpha</h2>'
    const result = numberHtmlFragment(doc, fragment, plan)
    expect(result.match(/1\. Alpha/g)).toHaveLength(2)
    expect(numberHtmlFragment(doc, result, plan)).toBe(result)
    const projected = fragment.replace('>Alpha</a>', '><span>1. </span>Alpha</a>').replace('<h2>', '<h2 id="alpha">')
    expect(numberHtmlFragment(doc, projected, plan)).toContain('href="#alpha"><span>1. </span>Alpha')
  })
  it('keeps missing figure and table captions on the correct side of exported blocks', () => {
    const objects = { headings: [], fences: [], figures: [{ caption: '图 1-1', below: true }], tables: [{ caption: '表 1-1', below: false }] }
    const doc = new JSDOM().window.document
    const html = '<p><img src="sample.png"></p><figure class="table-figure"><table></table></figure>'
    const result = numberHtmlFragment(doc, html, objects)
    const fragment = doc.createElement('div')
    fragment.innerHTML = result
    expect(Array.from(fragment.children, el => el.textContent)).toEqual(['', '图 1-1', '表 1-1', ''])
    expect(Array.from(fragment.querySelectorAll<HTMLElement>('[role=caption]'), el => el.style.textAlign)).toEqual(['center','center'])
    expect(numberHtmlFragment(doc, result, objects)).toBe(result)
    const native = 'Pandoc (Meta {})\n [Para [Image ("",[],[]) [] ("a.png","")]\n ,Table [] []]'
    expect(numberNativeBlocks(native, objects)).toContain('\n ,Para [Str "图 1-1"]\n ,Para [Str "表 1-1"]\n ,Table [] []]')
  })
  it('keeps one equation number when the image and HTML exporters both run', () => {
    const doc = new JSDOM().window.document
    const html = '<div class="md-math-block"><mjx-container>x</mjx-container><span data-inkchapter-image-equation="true">(4-1)</span></div>'
    const result = numberHtmlFragment(doc, html, { ...plan, formulas: ['(4-1)'] })
    expect(result.match(/\(4-1\)/g)).toHaveLength(1)
    expect(result).not.toContain('data-inkchapter')
  })
  it('recreates missing numbers and replaces stale editor coordinates on a detached clone', () => {
    const doc = new JSDOM().window.document
    const html = '<div class="md-math-block">x</div><div class="md-math-block">y<span class="inkchapter-formula-number" style="top:78px">(9)</span></div>'
    const result = numberHtmlFragment(doc, html, { ...plan, formulas: ['(1)', '(2)'] })
    expect(result.match(/\(\d\)/g)).toEqual(['(1)', '(2)'])
    expect(result).not.toContain('78px')
  })
  it('materializes heading, TOC and complete folded code on an export clone', () => {
    const doc = new JSDOM().window.document
    const html = '<div class="md-toc"><a href="#a">Intro</a></div><h2 id="a">Intro</h2>'
      + '<pre class="md-fences" data-inkchapter-caption="true"><span class="CodeMirror-line">one</span></pre>'
    const result = numberHtmlFragment(doc, html, plan)
    expect(result).toContain('1. Intro</a>')
    expect(result).toMatch(/1\. Intro<\/h2><p role="caption" style="text-align: left;[^"]*">代码 1-1<\/p>/)
    expect(numberHtmlFragment(doc, result, plan).match(/代码 1-1/g)).toHaveLength(1)
    expect(result).toContain('<code>one\ntwo</code>')
    expect(result).not.toContain('inkchapter')
    expect(doc.body.innerHTML).toBe('')
  })
  it('leaves mismatched host blocks intact and keeps code literals out of the numbering pass', () => {
    const input = 'Pandoc (Meta {unMeta = fromList []})\n [Header 2 ("intro", [], []) [Str "Intro"]\n ,CodeBlock ("",["js"],[]) "one\\ntwo"]'
    expect(numberNativeBlocks(input, plan)).toBe(input.replace('Str "Intro"', 'Str "1. ",Str "Intro"')
      .replace('CodeBlock', 'Para [Str "代码 1-1"]\n ,CodeBlock'))
    const stale = input.replace('Header 2', 'Header 3').replace('one', 'other')
    expect(numberNativeBlocks(stale, plan)).toBe(stale)
  })
})

it('restores only an unambiguous, validated HTML image paragraph, retaining text order',()=>{
  const input='Pandoc (Meta {})\n [Para [Str " (a)  (b)"]]'
  const plan={headings:[],fences:[],imageData:()=> 'data:image/png;base64,AAAA',
    imageParagraphs:['<p><img src="a.png" alt="A"> (a) <img src="b.jpg" alt="B"> (b)</p>']}
  const doc = new JSDOM().window.document
  expect(numberNativeBlocks(input,plan,doc)).toMatch(/Image .*a\.png.*\(a\).*Image .*b\.jpg.*\(b\)/)
  expect(numberNativeBlocks(input,{...plan,imageData:()=>undefined},doc)).toBe(input)
  expect(numberNativeBlocks(input,{...plan,imageParagraphs:plan.imageParagraphs.concat(plan.imageParagraphs)},doc)).toBe(input)
})

it.each(['md-toc', 'table-of-contents'])('replaces only stale editor labels in an exported %s', className => {
  const doc = new JSDOM().window.document
  const label = '<span class="inkchapter-toc-number" data-inkchapter-toc-number="true">9. </span>'
  const source = '<div class="' + className + ' inkchapter-toc-hidden"><a href="#a">' + label +
    '<em>Intro</em></a></div><h2 id="a">Intro</h2>'
  const result = doc.createElement('div')
  result.innerHTML = numberHtmlFragment(doc, source, plan)
  expect(result.querySelector('a')?.innerHTML).toBe('1. <em>Intro</em>')
  expect(result.querySelector('a')?.getAttribute('href')).toBe('#a')
  expect(result.querySelector('.inkchapter-toc-hidden')).toBeNull()
  const saved = source.replaceAll('Intro', '4. Intro')
  result.innerHTML = numberHtmlFragment(doc, saved, { ...plan, headings: [{level:2, prefix:''}] })
  expect(result.querySelector('a')?.innerHTML).toBe('<em>4. Intro</em>')
})

it('excludes host metadata from detached exports but preserves literal YAML and ordinary classes',()=>{
  const doc=new JSDOM().window.document
  const example='<pre class="md-fences"><code>inkchapter: example</code></pre><p class="md-meta-block">ordinary</p>'
  const html=numberHtmlFragment(doc,'<pre class="md-meta-block">inkchapter: private</pre>'+example,{headings:[],fences:[]})
  expect(html).not.toContain('private')
  expect(html).toContain('inkchapter: example')
  expect(html).toContain('ordinary')
})

it('keeps a single first H1 and only removes top-level private metadata from native Word', () => {
  const nested = ' ("other",MetaMap ( fromList [("title",MetaInlines [ Str "Title"]),("inkchapter",MetaString "a, )]")]))'
  const title = '("title",MetaInlines [ Str "Title"])'
  const config = '("inkchapter",MetaMap ( fromList [("version",MetaInlines [ Str "1"])]))'
  const body = '[Header 1 ("title", [], []) [Str "Title"]]'
  const native = (meta: string, blocks = body) => 'Pandoc (Meta {unMeta = fromList ['+meta+']})\n '+blocks
  const snapshot = { headings: [], fences: [], typography: academic }
  const input = native([title,config,nested].join(','))
  expect(numberNativeBlocks(input,snapshot)).toBe(native(nested))
  expect(numberNativeBlocks(input,{...snapshot,typography:undefined})).toBe(native(title+','+nested))
  for (const first of [body.replace('1','2'),body.replace('Title','Other'),'[Para [Str "before"]\n ,'+body.slice(1)])
    expect(numberNativeBlocks(native(title,first),snapshot)).toBe(native(title,first))
  const rich = native(title.replace('Str "Title"','Emph [Str "Title"]'))
  expect(numberNativeBlocks(rich,snapshot)).toBe(rich)
})

it.each(['collapsed','expanded','hidden'])('drops editor property chrome and the leading native block in %s',mode=>{
  const doc=new JSDOM().window.document
  const bar='<div class="inkchapter-meta-bar" data-inkchapter-ui-root="true" data-mode="'+mode+'"><button>文档属性</button></div>'
  const body='<p>Title</p><pre class="md-fences">inkchapter: example</pre>'
  const html=numberHtmlFragment(doc,bar+'<pre class="md-meta-block">inkchapter: private</pre>'+body,{headings:[],fences:[]})
  expect(html).toBe(body)
})


it('unwraps editor-only hidden heading prefixes without removing source numbers', () => {
  const doc = new JSDOM().window.document
  const source = '<h2><span data-inkchapter-hidden-heading-prefix>1. </span>Heading</h2>'
  expect(numberHtmlFragment(doc, source, { headings: [{ level:2, prefix:'' }], fences:[] }))
    .toBe('<h2>1. Heading</h2>')
})
