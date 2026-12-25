import { expect, it } from 'vitest'
import { parseMarkdownImageReferences } from './image-asset-model'
import { figureBindings } from './managed-figure'
import { insertedLocalImages } from './image-inline'
import { editImage, pairedImageEdit } from './image-properties'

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
  expect(result.endsWith('\r\n\r\n图 1-2 a "b"')).toBe(true)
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
  expect(editImage(source, ref, {alt:'折线图'})).toBe('![折线图](a.png)\r\n\r\n图 1-1 折线图\r\n\r\n尾部')
  const prose = source.replace('图 1-1 ', '正文')
  expect(editImage(prose, ref, {alt:'图名'})).toBe(prose.replace('![图]', '![图名]'))
})
it('automatically embeds only complete, unambiguous new destinations', () => {
  const previous = '![a](same.png)\n\n'
  expect(insertedLocalImages(previous, previous+'text', file)).toEqual([])
  const appended = previous+'![b](same.png)\n![c](same.png)'
  expect(insertedLocalImages(previous, appended, file)).toEqual([])
  expect(insertedLocalImages(previous, previous+'<img src="./same.png">', file)).toEqual([])
  expect(insertedLocalImages(previous, appended+'\n![new](more.png)', file)).toHaveLength(1)
  expect(insertedLocalImages(previous, previous.replace('same','new'), file)).toEqual([])
  expect(insertedLocalImages(previous, previous+'![b](new.png)', file)).toHaveLength(1)
})

it('preserves shared links and empty numbered captions through explicit rename and clear', () => {
  const source = '![first][id]\n\n图 1 其他\n\n![second][id]\n\n[普通][id]\n\n[id]: path.png'
  const change = (s:string, alt:string) => editImage(s,parseMarkdownImageReferences(s,file)[0],{alt})
  const empty = change(source,'')
  expect(empty).toBe(source.replace('first','').replace(' 其他',''))
  const named = change(empty,'中[文] (a)')
  expect(parseMarkdownImageReferences(named,file).map(r=>r.altText)).toEqual(['中[文] (a)','second'])
  expect(named).toContain('图 1 中[文] (a)')
})
it('preserves the embedded payload on rename and does not resolve a conflict on resize', () => {
  const md = '<img src="data:image/png;base64,AAAA" alt="chart">\n\n图 1 Results'
  const ref = parseMarkdownImageReferences(md,file)[0]
  expect(editImage(md,ref,{width:'55%'})).toContain('图 1 Results')
  expect(editImage(md,ref,{alt:'A "B"'})).toBe(md.replace('chart','A &quot;B&quot;').replace('Results','A "B"'))
})

it('uses the direction of one edit and refuses historic ambiguity, unrelated changes and new resources',()=>{
  const md='![test](a.png)\n\n图 1 test\n\n尾部'
  const expected=md.replace(/test/g,'new')
  expect(pairedImageEdit(md,md.replace('test','new'),file)).toBe(expected)
  expect(pairedImageEdit(md,md.replace('1 test','1 new'),file)).toBe(expected)
  expect(pairedImageEdit(md,md.replace('test','new')+'!',file)).toBeUndefined()
  expect(pairedImageEdit(md,md.replace('test','new').replace('a.png','b.png'),file)).toBeUndefined()
  expect(pairedImageEdit(md.replace('test','old'),md.replace('test','new'),file)).toBeUndefined()
})

it('keeps a repeated inline asset and its historical caption untouched when a different occurrence changes',()=>{
  const uri='data:image/png;base64,AAAA'
  const earlier=`<img src="${uri}" alt="old">\n\n图 1 历史名称`
  const md=`${earlier}\n\n<img src="${uri}" alt="second">\n\n图 2 second`
  const next=pairedImageEdit(md,md.replace('图 2 second','图 2 中文 & "B"'),file)
  expect(next).toBe(`${earlier}\n\n<img src="${uri}" alt="中文 &amp; &quot;B&quot;">\n\n图 2 中文 & "B"`)
})
it('does not treat an image continuing a prose paragraph as the owner of the next line',()=>{
  const md='正文\n![alt](a.png)\n\n图 1 旁文'
  expect(editImage(md,parseMarkdownImageReferences(md,file)[0],{alt:'新'})).toBe(md.replace('alt','新'))
})

it('preserves an inline title and detaches only one reference when replacing a file', () => {
  const md = '![一](a.png "标题")\n\n![二][a]\n\n[a]: a.png "共用"'
  const [a,b]=parseMarkdownImageReferences(md,file)
  expect(editImage(md,a,{src:'b c.png'})).toBe(md.replace('a.png','<b c.png>'))
  expect(editImage(md,b,{src:'b.png'})).toBe(md.replace('![二][a]','![二](b.png "共用")'))
  expect(editImage(md,a,{width:'33.33%'})).toContain('title="标题" style="width:33.33%;height:auto;"')
})

it('never re-encodes inline bytes and refuses a fixed height that would distort the image', () => {
  const data='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB='
  const md='![一]('+data+')\n\n<img src="a.png" style="height:120px">'
  const [a,b]=parseMarkdownImageReferences(md,file)
  const changed=editImage(md,a,{width:'50%',border:true})
  expect(parseMarkdownImageReferences(changed,file)[0].rawDestination).toBe(data)
  expect(()=>editImage(md,b,{width:'90px'})).toThrow(/固定高度/)
})

it('composes a figure name and layout in one token while preserving the reference and ID', () => {
  const md = '![图 1 甲](a.png "ic:figure#fig-a")\n\n[甲](#fig-a "ic:name")'
  const [image] = parseMarkdownImageReferences(md,file)
  expect(()=>editImage(md,image,{alt:'覆盖'})).toThrow(/归属/)
  const next = editImage(md,image,{alt:'乙 "A"',align:'right',border:true,width:'33%'},figureBindings)
  expect(next).toContain('alt="图 1 乙 &#34;A&#34;" title="ic:figure#fig-a"')
  expect(next).toContain('margin-left:auto;margin-right:0;border:1px solid #888;')
  expect(next).toContain('[乙 "A"](#fig-a "ic:name")')
})

it('checks the full byte budget before detaching a shared inline definition for layout', () => {
  const uri = 'data:image/png;base64,' + 'AAAA'.repeat(16_000)
  const md = '![a][ref]\n\n![b][ref]\n\n[ref]: ' + uri + '\n\n' + ('文'.repeat(32_000)+'\n\n').repeat(20)
  const [ref] = parseMarkdownImageReferences(md,file)
  expect(Buffer.byteLength(md)).toBeLessThan(2_000_000)
  expect(() => editImage(md,ref,{width:'50%'})).toThrow(/2,000,000/)
  expect(editImage(md,ref,{alt:'A'})).toBe(md.replace('![a]', '![A]'))
  expect(editImage(md,ref,{src:'photo.png'})).toBe(md.replace('![a][ref]', '![a](photo.png)'))
})

it('limits the edited paragraph including its prose but still allows shrinking oversized images', () => {
  const uri = 'data:image/png;base64,' + 'AAAA'.repeat(24_980)
  const md = '周围文字'.repeat(10) + '![a](' + uri + ')'
  expect(md.length).toBeLessThan(100_000)
  expect(() => editImage(md,parseMarkdownImageReferences(md,file)[0],{border:true})).toThrow(/100,000/)
  const large = md.replace('![a]', '![' + 'a'.repeat(100) + ']')
  expect(editImage(large,parseMarkdownImageReferences(large,file)[0],{alt:'a'})).toBe(md)
})

it('checks the final composed figure name and style with the surrounding document', () => {
  const uri = 'data:image/png;base64,' + 'AAAA'.repeat(16_000)
  const md = '![图 1 甲](' + uri + ' "ic:figure#fig-a")\n\n[甲](#fig-a "ic:name")\n\n'
  const padded = md + 'x'.repeat(2_000_000 - Buffer.byteLength(md) - 2)
  const [ref] = parseMarkdownImageReferences(padded,file)
  expect(() => editImage(padded,ref,{alt:'乙',width:'50%'},figureBindings)).toThrow(/2,000,000/)
})
