import { expect, it, vi } from 'vitest'
import { resolvePandocExecutable } from './pandoc-executable'
import { renderNumberedDocx } from './numbered-docx'
import { bookmark, destination } from './word-object-links'
import { formatWordObjects } from './word-object-fields'
import { academic } from '../heading-numbering/document-typography'
import { numberNativeBlocks } from '../heading-numbering/native-word-blocks'
import { scanMarkdownNumberedObjects } from '../heading-numbering/object-number-persistence'
import { exportObjectLinks } from '../heading-numbering/export-object-links'

const { JSDOM } = require('jsdom')
const pandoc = resolvePandocExecutable()
const table = '| A | B |\n|---|---|\n| 1 | 2 |'
const title = '[表 1-1 甲 &amp; 乙](#tab-result "ic:table")'
const ref = '[表 1-1](#tab-result "ic:ref")'
const source = ['# Book', '## 1. Chapter', ref + ' 和 [甲 &amp; 乙](#tab-result "ic:name") 及 ' + ref, title, table,
  '[表 17 固定](#tab-fixed "ic:table:manual")', table, '[无编号](# "ic:table:none")', table].join('\r\n\r\n')
const plan = (md: string) => exportObjectLinks(scanMarkdownNumberedObjects(md), [])!

it('recovers collapsed native destinations only for matching links, never inside code or ordinary links', () => {
  const md = [ref, title, table].join('\n\n')
  const link = 'Link ("", [], []) [Str "表", Space, Str "1-1"] ("#", "ic:ref")'
  const label = 'Link ("", [], []) [Str "表", Space, Str "1-1", Space, Str "甲", Space, Str "&", Space, Str "乙"] ("#", "ic:table")'
  const literal = 'CodeBlock ("",[],[]) ' + JSON.stringify(link)
  const ordinary = link.replace('ic:ref','')
  const native = 'Pandoc (Meta {})\n [Para [' + link + ', ' + ordinary + ']\n ,Para [' + label + ']\n ,Table [] []\n ,' + literal + ']'
  const options = { headings:[], fences:[], links:plan(md) }
  const result = numberNativeBlocks(native, options)
  expect(result).toContain(literal)
  expect(result).toContain(ordinary)
  expect(result).not.toContain('"ic:ref"')
  expect(result).not.toContain('"ic:table"')
  expect(() => numberNativeBlocks(native.replace('1-1','2-1'), options)).toThrow()
  expect(() => numberNativeBlocks(native.replace(label,ordinary), options)).toThrow()
})

it.runIf(pandoc)('writes linked fields into real Pandoc output, preserving fixed and unnumbered captions', () => {
  const view = new JSDOM().window
  let result: Document | undefined
  vi.stubGlobal('document',view.document)
  vi.stubGlobal('DOMParser',view.DOMParser)
  vi.stubGlobal('XMLSerializer',class extends view.XMLSerializer {
    serializeToString(doc:Document) {
      if (doc.documentElement.localName === 'document') result = doc
      return super.serializeToString(doc)
    }
  })
  try {
    function render(md:string) {
      const links = plan(md)
      renderNumberedDocx(pandoc!, process.cwd(), md, [], { typography:academic, title:true, links })
      const doc = result!
      const codes = Array.from(doc.getElementsByTagName('w:instrText'), e => e.textContent!.trim())
      const names = Array.from(doc.getElementsByTagName('w:bookmarkStart'), e => e.getAttribute('w:name')!)
      const targets = codes.filter(c => c.startsWith('REF ')).map(c => c.split(' ')[1])
      expect(codes.filter(c => c.startsWith('SEQ '))).toHaveLength(1)
      expect(targets).toHaveLength(3)
      expect(targets[0]).toBe(targets[2])
      expect(new Set(targets).size).toBe(2)
      for (const name of targets) {
        expect(name).toMatch(/^[A-Za-z][A-Za-z0-9_]{0,39}$/)
        expect(names.filter(n => n === name)).toHaveLength(1)
      }
      expect(doc.getElementsByTagName('w:hyperlink')).toHaveLength(0)
      expect(doc.documentElement.textContent).toContain('表 17 固定')
      expect(doc.documentElement.textContent).toContain('无编号')
      return targets
    }
    expect(render(source)).toEqual(render(source.replaceAll('甲','新名').replaceAll('1-1','1-2')))
  } finally { vi.unstubAllGlobals();view.close() }
})

it('rejects a colliding author bookmark and unexpected siblings instead of binding a different object', () => {
  const links = plan([ref,title,table].join('\n\n'))
  const item = links.definitions[0]
  const view = new JSDOM().window
  const xml = (other:string, next:string) => new view.DOMParser().parseFromString(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + other +
    '<w:p><w:hyperlink w:anchor="' + destination(links.references[0]) + '"><w:r><w:t>表 1-1</w:t></w:r></w:hyperlink></w:p>' +
    '<w:p><w:hyperlink w:anchor="' + destination(item) + '"><w:r><w:t>表 1-1 甲 &amp; 乙</w:t></w:r></w:hyperlink></w:p>' +
    next + '</w:body></w:document>', 'application/xml') as Document
  try {
    const prior = '<w:bookmarkStart w:id="3" w:name="' + bookmark(item,'number').toUpperCase() + '"/><w:bookmarkEnd w:id="3"/>'
    expect(() => formatWordObjects(xml(prior,'<w:tbl/>'),links)).toThrow()
    expect(() => formatWordObjects(xml('','<w:p/><w:tbl/>'),links)).toThrow()
    const ok = xml('','<w:tbl/>')
    formatWordObjects(ok,links)
    expect(ok.getElementsByTagName('w:hyperlink')).toHaveLength(0)
  } finally { view.close() }
})
