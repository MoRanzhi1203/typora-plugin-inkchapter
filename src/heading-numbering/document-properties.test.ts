import { describe, expect, it } from 'vitest'
import { editProperties, readProperties, portableFields, migrationPlan } from './document-properties'

describe('portable document properties', () => {
  it.each(['\n','\r\n'])('retains the BOM, other namespaces, unknown keys, comments and body (%j)', eol => {
    const outer = '\uFEFF---\ntitle:  "中文" # keep\n'.replaceAll('\n',eol)
    const body = 'custom: [a,b]\n---\n\n# 文档\n~~~yaml\ninkchapter: {}\n~~~\n$$\nx\n$$\n'.replaceAll('\n',eol)
    const md = outer + 'inkchapter:\n  version: 1\n  future: 7 # retain\n  typography:\n    indent: 2 # unit\n'.replaceAll('\n',eol) + body
    const next = editProperties(md,{typography:{indent:0},checks:{requireTitle:false},figure:{prefix:''}})
    expect(next.startsWith(outer)).toBe(true)
    expect(next.endsWith(body)).toBe(true)
    expect(next).toContain('future: 7 # retain')
    expect(next).toContain('indent: 0 # unit')
    expect(next.replaceAll(eol,'')).not.toContain('\n')
    expect(readProperties(next).values).toEqual({typography:{indent:0},checks:{requireTitle:false},figure:{prefix:''}})
    expect(editProperties(next,{checks:{requireTitle:false}})).toBe(next)
    const inherited = editProperties(next,{typography:null,checks:{requireTitle:null}})
    expect(readProperties(inherited).values).toEqual({figure:{prefix:''}})
    expect(inherited).toContain('future: 7')
  })
  it.each(['','\uFEFF# X','---\n正文\n---\n','~~~yaml\n---\ninkchapter: {version: 1}\n---\n~~~','![x](data:image/png;base64,'+'a'.repeat(180000)+')'])('only creates a header on a real change %#',md => {
    expect(readProperties(md).values).toEqual({})
    expect(editProperties(md,{heading:null})).toBe(md)
    const next = editProperties(md,{heading:{enabled:false}})
    expect(next.endsWith(md.replace(/^\uFEFF/,''))).toBe(true)
    expect(readProperties(next).values.heading).toEqual({enabled:false})
  })
  it.each(['version: 8','version: 1, version: 1','version: 1, checks: {enabled: 1}',
    'version: 1, export: {width: 0}','version: 1, typography: {latin: "C:/local"}',
    'version: 1, formula: {enabled: !test x}', 'version: 1, a: &a [*a]', 'version: 1, __proto__: {}','version: ['])('refuses unsafe or unsupported data %#',payload=>{
    const md = '---\ninkchapter: {'+payload+'}\n---\nbody'
    expect(readProperties(md).problem).toBeTruthy()
    expect(()=>editProperties(md,{heading:{enabled:true}})).toThrow()
  })
  it('reads and updates flow maps without exposing unrelated properties',()=>{
    const md = '---\nother: 3\ninkchapter: {version: 1, agent: true} # keep\n...\nbody'
    const next = editProperties(md,{formula:{enabled:false}})
    expect(next).toContain(' # keep\n...\nbody')
    expect(readProperties(next).values).toEqual({formula:{enabled:false}})
    expect(()=>editProperties(md,{typography:{token:'X'}})).toThrow()
    expect(()=>editProperties(md,{agent:{enabled:true}} as never)).toThrow()
  })
})

it('never freezes ownership, access tokens or paths and keeps conflicting document settings',()=>{
  const old = portableFields({ heading:{enabled:true,token:'private',ownership:{},numberingStart:'h1'},
    typography:{indent:0,path:'local'}, formula:{enabled:false, name:'ignored'} })
  const {patch,conflicts}=migrationPlan({heading:{enabled:false}},old)
  expect(conflicts).toEqual(['heading.enabled'])
  expect(patch).toEqual({heading:{numberingStart:'h1'},typography:{indent:0},formula:{enabled:false}})
  const md=editProperties('---\ntitle: test\ninkchapter:\n  version: 1\n  heading: {enabled: false}\n---\n# X',patch)
  expect(readProperties(md).values.heading).toEqual({enabled:false,numberingStart:'h1'})
  expect(md).not.toMatch(/token|ownership|path|private/)
})
