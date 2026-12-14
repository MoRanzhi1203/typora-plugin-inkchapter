import { expect, it } from 'vitest'
import { applyEquationFields } from './numbered-docx'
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
