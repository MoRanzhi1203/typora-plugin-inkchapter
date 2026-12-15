import { expect, it } from 'vitest'
import { parseMarkdownImageReferences } from './image-asset-model'
import { insertedLocalImages } from './image-inline'
import { editImage } from './image-properties'

const file = 'D:/test/example.md'
it('keeps the label when editing implicit references and detaches only the resized image', () => {
  const md = '![pic][]\n![pic]\n[普通链接][pic]\n\n[pic]: <a b.png> "标题"'
  const [a,b] = parseMarkdownImageReferences(md,file)
  expect(editImage(md,a,{alt:'新图'})).toBe(md.replace('![pic][]','![新图][pic]'))
  expect(editImage(md,b,{width:'55%'})).toBe(md.replace('\n![pic]\n','\n<img src="a b.png" alt="pic" title="标题" style="width:55%;height:auto;">\n'))
})
it('edits only the second reference, keeping the caption and escaped alt', () => {
  const source = '![a](same.png)\r\n\r\n![b](same.png)\r\n\r\n图 1-2 原图'
  const refs = parseMarkdownImageReferences(source, file)
  const result = editImage(source, refs[1], {width:'50%',alt:'a "b"',align:'right'})
  expect(result).toContain('![a](same.png)\r\n\r\n<img src="same.png" alt="a &quot;b&quot;"')
  expect(result).toContain('width:50%;height:auto;display:block;margin-left:auto;margin-right:0')
  expect(result.endsWith('\r\n\r\n图 1-2 原图')).toBe(true)
  expect(parseMarkdownImageReferences(result, file)).toHaveLength(2)
})
it('preserves unrelated attributes and rejects unsupported width and active URLs', () => {
  const source = `<img data-id='7' src="a.png" style="opacity:.8;width:40%" alt="a">`
  const [ref] = parseMarkdownImageReferences(source, file)
  const result = editImage(source, ref, {width:'640px'})
  expect(result).toContain(`data-id='7' src="a.png" style="opacity:.8;width:640px;height:auto;"`)
  expect(() => editImage(source, ref, {width:'0px'})).toThrow()
  expect(() => editImage(source, ref, {src:'javascript:alert(1)'})).toThrow()
})
it('changes a plain caption with the image and refuses to rewrite an adjacent prose paragraph', () => {
  const source = '![图](a.png)\r\n\r\n图 1-1 原图\r\n\r\n尾部'
  const [ref] = parseMarkdownImageReferences(source, file)
  expect(editImage(source, ref, {caption:'折线图',alt:'示例'})).toBe('![示例](a.png)\r\n\r\n图 1-1 折线图\r\n\r\n尾部')
  expect(() => editImage(source.replace('图 1-1 ', '正文'), ref, {caption:'图名'})).toThrow()
})
it('only embeds complete inserted tokens even for repeated destinations', () => {
  const previous = '![a](same.png)\n\n'
  expect(insertedLocalImages(previous, previous+'text', file)).toEqual([])
  const appended = previous+'![b](same.png)\n![c](same.png)'
  expect(insertedLocalImages(previous, appended, file)).toEqual(parseMarkdownImageReferences(appended,file).slice(1).map(r=>r.referenceId))
  expect(insertedLocalImages(previous, previous.replace('same','new'), file)).toEqual([])
  expect(insertedLocalImages(previous, previous+'![b](new.png)', file)).toHaveLength(1)
})
