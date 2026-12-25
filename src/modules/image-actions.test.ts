// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { figureBindings } from '../image-management/managed-figure'
import { imageEditAction } from './image-actions'
import { applySourcePatches, type SourcePatch } from '../infrastructure/source-patches'
import { parseMarkdownImageReferences } from '../image-management/image-asset-model'
import { editImage } from '../image-management/image-properties'

const change = (markdown: string, input: Record<string,unknown>, index = 0, line = 1) => {
  const action = imageEditAction('name' in input ? 'figure.caption' : 'image.style',figureBindings)
  const result = action.execute({ index,line,...input },{ markdown, sections: [] })
  return applySourcePatches(markdown,result.patches as SourcePatch[])
}
it('honours an explicit alignment on a floating image without changing layout during resource edits', () => {
  const md = '<img alt="说明" width="88" height="60" style="border:1px solid;float:right" title="原生标题" src="library/local.png">\n\n[图 1 图名](#fig-target "ic:figure")\n\n参见[图名](#fig-target "ic:name")。'
  const [ref] = parseMarkdownImageReferences(md, 'D:/test/doc.md')
  expect(editImage(md, ref, { src: 'project.png' })).toBe(md.replace('library/local.png', 'project.png'))
  const centered = change(md, { align: 'center' })
  expect(centered).toBe(md.replace('float:right', 'display:block;margin-left:auto;margin-right:auto;'))
  const legacy = md.replace('width="88" height="60"', 'align="right"').replace('float:right', 'opacity:.9')
  const resized = change(legacy, { align: 'center', width: '78%' })
  expect(resized).not.toContain('align="right"')
  expect(resized).toContain('border:1px solid;opacity:.9;width:78%;height:auto;display:block;margin-left:auto;margin-right:auto;')
})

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

it('renames only a bound figure and its name links, never its alt, title or another use of the same file', () => {
  const md = ['见 [旧名](#fig-two "ic:name") 和 [手写](#fig-two)',
    '![首图描述](same.png "悬停一")','[图 1 首图](#fig-one "ic:figure")',
    '![无障碍描述](same.png "悬停二")','[图 17   旧名](#fig-two "ic:figure:manual")',
    '[旧名](#fig-two "ic:name") 与 [图 17](#fig-two "ic:ref")','~~~md\r\n[旧名](#fig-two "ic:name")\r\n~~~'].join('\r\n\r\n')
  const expected = md.replaceAll('旧名','折线图').replace('~~~md\r\n[折线图]', '~~~md\r\n[旧名]')
  const ref = parseMarkdownImageReferences(md,'d.md')[1]
  expect(editImage(md,ref,{alt:'折线图'},figureBindings)).toBe(expected)
  expect(change(md,{name:'折线图'},1,7)).toBe(expected)
  const styled = change(expected,{width:'91%',align:'right',border:true},1,7)
  expect(styled).toContain('alt="无障碍描述" title="悬停二"')
  expect(change(styled,{name:'换名'},1,7)).toBe(styled.replaceAll('折线图','换名'))
})

it('refuses to guess a duplicate identity, a missing name target or a competing caption', () => {
  const img = '![alt](a.png)', cap = '[图 1 甲](#fig-x "ic:figure")'
  for (const md of [[img,cap,img,cap],[img,cap,'[图 2 乙](#fig-y "ic:figure")']].map(parts=>parts.join('\n\n'))) {
    expect(() => change(md,{name:'新图'})).toThrow('PROTECTED_SOURCE')
  }
  const named = '![](a.png)\n\n' + cap + '\n\n[甲](#fig-x "ic:name")'
  expect(() => change(named,{name:''})).toThrow('PROTECTED_SOURCE')
})

it('keeps a single-quoted HTML figure bound even if no other protocol occurs', () => {
  const md = "<img src='photo.svg' alt='图 7 旧名' title='ic:figure:manual#fig-x' width='80'>"
  const next = change(md,{name:'修改'})
  expect(next).toContain("alt='图 7 修改'")
  expect(next).toContain('ic:figure:manual#fig-x')
  expect(next).toContain("width='80'")
})

it('preserves a title without a number and safely encodes literal punctuation', () => {
  const md = '![说明](a.png)\n\n[旧名](#fig-a "ic:figure:none")\n\n[旧名](#fig-a "ic:name")'
  const ref = parseMarkdownImageReferences(md,'d.md')[0]
  expect(editImage(md,ref,{alt:'A [B] & <C>'},figureBindings)).toBe(md.replaceAll('旧名','A &#91;B&#93; &#38; &#60;C&#62;'))
  expect(() => editImage(md,ref,{alt:''},figureBindings)).toThrow(/无编号/)
  expect(() => editImage(md,ref,{alt:'恶意\n插入'},figureBindings)).toThrow()
})

it('does not silently truncate a linked rename beyond the proposal budget', () => {
  const md = '![说明](a.png)\n\n[图 1 原名](#fig-a "ic:figure")\n\n' + '[原名](#fig-a "ic:name") '.repeat(24)
  expect(() => change(md,{name:'新名'})).toThrow('LIMIT_EXCEEDED')
})

it('keeps standalone scaling available but refuses to rewrite a managed name as alt text', () => {
  const text = '![说明](a.png)\n\n[图 1 标题](#fig-a "ic:figure")'
  const ref = parseMarkdownImageReferences(text,'d.md')[0]
  expect(() => editImage(text,ref,{alt:'替换'})).toThrow(/归属/)
  const scaled = editImage(text,ref,{width:'91%'})
  expect(scaled).toContain('width:91%')
  expect(scaled).toContain('alt="说明"')
  expect(scaled).toContain('[图 1 标题](#fig-a "ic:figure")')
})
