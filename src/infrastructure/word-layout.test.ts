import { it, expect } from 'vitest'
import { formatWordDocument, formatWordPackage } from './word-layout'
const { JSDOM } = require('jsdom')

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
  expect(output).toContain('w:left="4500"')
  expect(output).toContain('w:val="right"')
  expect(output).toContain('w:val="ImageCaption"')
})

it('binds only standalone pictures to captions, keeps explicit alignment and removes file metadata', () => {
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
  expect(output.match(/<w:jc /g)).toHaveLength(2)
  expect(output).toContain('w:val="center"')
  expect(output).toContain('w:val="right"')
  expect(output.match(/<w:keepNext /g)).toHaveLength(1)
  expect(() => formatWordPackage(Buffer.from('not a ZIP'),new view.DOMParser(),new view.XMLSerializer())).toThrow()
})
