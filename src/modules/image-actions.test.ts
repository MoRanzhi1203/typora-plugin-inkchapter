// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { imageEditAction } from './image-actions'
import { applySourcePatches, type SourcePatch } from '../infrastructure/source-patches'
import { parseMarkdownImageReferences } from '../image-management/image-asset-model'
import { editImage } from '../image-management/image-properties'

const change = (markdown: string, input: Record<string,unknown>, index = 0, line = 1) => {
  const action = imageEditAction('name' in input ? 'figure.caption' : 'image.style')
  const result = action.execute({ index,line,...input },{ markdown, sections: [] })
  return applySourcePatches(markdown,result.patches as SourcePatch[])
}
it('matches the editor on repeated references, preserving definitions, titles, examples and captions', () => {
  const text = '~~~md\r\n![pic]\r\n~~~\r\n\r\n![pic] ![pic][]\r\n\r\n[pic]: <a b.png> "标题"'
  const style = { width: '52.5%', align: 'center', border: true }
  const next = change(text,style,1,5)
  expect(next).toBe(editImage(text,parseMarkdownImageReferences(text,'demo.md')[1],style))
  expect(next).toContain('![pic] <img src="a b.png" alt="pic" title="标题"')
  expect(change(next,style,1,5)).toBe(next)
  expect(change(next,{ width: '',align: '',border: false },1,5)).not.toContain('style=')
  expect(change(text,{ border: false },1,5)).toBe(text)
})
it('preserves a shared reference when editing a caption, including empty names and CRLF', () => {
  const text = '![pic][]\r\n\r\n图 1-2 原图\r\n\r\n![pic]\r\n\r\n[pic]: sample.png'
  const next = change(text,{ name: '新图（甲）' })
  expect(next).toBe(text.replace('![pic][]','![新图（甲）][pic]').replace('原图','新图（甲）'))
  expect(change(next,{ name: '' })).toBe(text.replace('![pic][]','![][pic]').replace(' 原图',''))
})
it('checks HTML destinations after decoding and keeps unrelated authored attributes', () => {
  const text = '<img alt="photo" data-id="9" src="https://example.invalid/example?a=b&amp;c=d" style="opacity:.5;">'
  expect(change(text,{ width:'400px' })).toBe(text.replace('opacity:.5;','opacity:.5;width:400px;height:auto;'))
  expect(() => change(text.replace('data-id','height'),{ width:'40px' })).toThrow('PROTECTED_SOURCE')
})
it('rejects mismatched references, invalid styles, markup and line breaks', () => {
  const md = '![x](a.png)'
  expect(() => change(md,{ width: '20%' },0,2)).toThrow('STALE_PLAN')
  for (const input of [{},{ width: '0%' },{ width: '100.1%' },{ width: '1px;top:3' },{ name: 'x\n# header' },{ name: '![a](b)' },{ name: 'a|b' }])
    expect(() => change(md,input)).toThrow('INVALID_REQUEST')
})
