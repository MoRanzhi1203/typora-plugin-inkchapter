// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { figureBindings } from '../image-management/managed-figure'
import { imageListActions } from './image-list-actions'
import { parseMarkdownImageReferences } from '../image-management/image-asset-model'

const [search,locate] = imageListActions(figureBindings)
function source(markdown: string, size = 12) {
  const imageFacts = () => parseMarkdownImageReferences(markdown,'demo.md').map(({ startLine, syntax, resolved },i) =>
    ({ line: startLine, syntax, kind: resolved.kind, status: i ? 'present' : 'missing', bytes: i ? size + i : undefined }))
  return { markdown, sections: [], imageFacts }
}
it('filters filenames and numbered captions, preserving global positions and authored layout', () => {
  const doc = source('![a](photos/Alpha.jpg)\n\n图 1 草稿\n\n<img src="beta.jpg" style="width:60%;" alt="B">')
  expect(search.execute({ query: 'ALPHA', source: 'issue',format:'jpeg' },doc)).toMatchObject({ total:1, items:[{ title:'图 1 草稿', index:0, line:1 }] })
  expect(search.execute({ query: '草稿' },doc)).toMatchObject({ total:1 })
  expect(search.execute({ sort: 'bytes' },doc)).toMatchObject({ items:[{ width:'60%',index:1,bytes:13,line:5 },{ index:0,bytes:-1 }] })
  expect(() => search.execute({}, { ...doc, imageFacts: () => [] })).toThrow('STALE_PLAN')
})
it('invalidates continuation after a file size change even on the same source revision', () => {
  const md = '![sample](a.png)\n'.repeat(101)
  const { snapshot, next } = search.execute({},source(md))
  expect(next).toBe(100)
  expect(search.execute({ offset: next,snapshot },source(md))).toMatchObject({ more:false,items:[{ index:100 }] })
  expect(() => search.execute({ offset: next,snapshot },source(md,50))).toThrow('STALE_PLAN')
})
it('requires exact DOM correspondence and visible readback without focusing the editor', () => {
  document.body.innerHTML = '<input><div id="write"><span class="md-image" data-src="x.png"><img></span></div>'
  const img = document.querySelector('img')!, input = document.querySelector('input')!
  input.focus()
  const doc = source('![a](x.png)'), target = { index:0,line:1 }
  img.scrollIntoView = vi.fn()
  Object.defineProperty(img,'getClientRects',{value: () => [{}]})
  expect(() => locate.execute(target,doc)).toThrow('READBACK_FAILED')
  img.getBoundingClientRect = () => new DOMRect(20,30,80,90)
  expect(locate.execute(target,doc)).toMatchObject({ ...target,visible:true })
  expect(document.activeElement).toBe(input)
  img.parentElement!.dataset.src = 'other.png'
  expect(() => locate.execute(target,doc)).toThrow('CAPABILITY_UNAVAILABLE')
  expect(img.scrollIntoView).toHaveBeenCalledTimes(2)
})

it('distinguishes managed names for repeated assets and projects the legacy alt exactly once', () => {
  const doc = source(['![第一张](a.png)','[图 1](#fig-one "ic:figure")',
    '![替代](a.png)','[图 2 独立名称](#fig-two "ic:figure")'].join('\n\n'))
  expect(search.execute({},doc)).toMatchObject({total:2, items:[{title:'图 1 第一张'},{title:'图 2 独立名称'}]})
  expect(search.execute({query:'独立名称'},doc)).toMatchObject({total:1,items:[{index:1,line:5}]})
})
