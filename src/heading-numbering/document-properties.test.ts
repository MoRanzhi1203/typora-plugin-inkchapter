import { documentPresets, presetProperties } from './document-presets'
import { academic } from './document-typography'
import { describe, expect, it } from 'vitest'
import { frozenProperties, groups, propertyDefaults, editProperties, readProperties, portableFields, migrationPlan } from './document-properties'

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

it('freezes effective defaults, not just explicit or previously saved fields',()=>{
  const body = '# Report\n\n~~~yaml\ninkchapter: 42\n~~~'
  const changes = frozenProperties({ checks:{enabled:false}, typography:{indent:0,token:'private'},
    figure:{prefix:'',preset:'chapter-dot'}, formula:{enabled:true} },{formula:{enabled:false}})
  const md = editProperties(body,changes)
  const read = readProperties(md)
  expect(read.problem).toBeUndefined()
  for (const group of groups) expect(Object.keys(read.values[group]!).sort()).toEqual(Object.keys(propertyDefaults[group]).sort())
  expect(read.values).toMatchObject({checks:{enabled:false},typography:{indent:0},formula:{enabled:false},
    export:{paper:'A4',scale:2},figure:{prefix:'',preset:'chapter-dot',showNumbering:true}})
  expect(md).not.toContain('private')
  expect(editProperties(md,changes)).toBe(md)
  const reset = editProperties(md,Object.fromEntries(groups.map(group=>[group,null])))
  expect(reset.endsWith(body)).toBe(true)
  expect(readProperties(reset).values).toEqual({})
  expect(()=>editProperties(body,{formula:{preset:'other'}})).toThrow()
})

it('carries an explicit physical H2 scope without degrading it to semantic chapter numbering',()=>{
  const scope = {resetLevel:2,prefixLevel:2,style:'dash',missingLevelPolicy:'nearest-ancestor'}
  const md = editProperties('# Document',frozenProperties({figure:{preset:'chapter-dash',scope},formula:{scope}},{}))
  const read = readProperties(md)
  expect(read.problem).toBeUndefined()
  expect(read.values.figure?.scope).toEqual(scope)
  expect(read.values.formula?.scope).toEqual(scope)
  expect(editProperties(md,{figure:{scope}})).toBe(md)
  const next = editProperties(md.replace('resetLevel: 2','resetLevel: 2 # anchor'),{figure:{scope:{...scope,resetLevel:3}}})
  expect(next).toContain('resetLevel: 3 # anchor')
  const preset = editProperties(next,{figure:{preset:'global',scope:null},formula:null})
  expect(readProperties(preset).values.figure?.scope).toBeUndefined()
  expect(readProperties(preset).values.formula).toBeUndefined()
  for(const invalid of [{...scope,resetLevel:8},{...scope,unknown:'x'},{prefixLevel:2},['bad']]) {
    expect(()=>editProperties(md,{table:{scope:invalid}})).toThrow()
  }
})

it.each(documentPresets)('embeds $label without a template dependency or changes to maintenance switches',item=>{
  const body = '# Title\n\n[Table 4](#tab-a "ic:ref")'
  const scope = {resetLevel:2,prefixLevel:2,style:'dash',missingLevelPolicy:'document'}
  const before = editProperties('---\ntitle: Project # mine\n---\n'+body,{
    figure:{scope,enabled:false}, checks:{requireTitle:true},formula:{enabled:true,scope},heading:{enabled:false},
  })
  const patch=presetProperties(item)
  const result=editProperties(before,patch)
  const read=readProperties(result)
  expect(read.problem).toBeUndefined()
  expect(read.values).toMatchObject({figure:{enabled:false},checks:{requireTitle:true},formula:{enabled:true},heading:{enabled:false},
    typography:{...academic,...item.type},export:{width:1200,scale:2,...item.page}})
  for(const kind of ['figure','table','code','formula'] as const) {
    expect(read.values[kind]?.scope).toBeUndefined()
    expect(read.values[kind]?.preset).toBe(item.numbering)
  }
  expect(result).toContain('title: Project # mine')
  expect(result.endsWith(body)).toBe(true)
  expect(editProperties(result,patch)).toBe(result)
  expect(result).not.toContain(item.label)
})

it.each(['native','grid','three-line'])('round trips only the selected table appearance: %s',tableStyle=>{
  const body='| A | B |\n| :--- | ---: |\n| | 3 |\n'
  const source='---\ntitle: Note # keep\ninkchapter:\n  version: 1\n  typography:\n    cellSize: 11 # unit\n    future: keep\n---\n'+body
  const md=editProperties(source,{typography:{tableStyle}})
  expect(readProperties(md).values.typography).toEqual({tableStyle,cellSize:11})
  expect(md.endsWith(body)).toBe(true)
  expect(frozenProperties({typography:{tableStyle:'grid'}},readProperties(md).values).typography?.tableStyle).toBe(tableStyle)
  expect(editProperties(md,{typography:{tableStyle:null}})).toBe(source)
})
it('reads old table aliases without rewriting, rejects a fourth visual style',()=>{
  for(const [old,value] of [['academic','three-line'],['simple','three-line'],['inherit','native']]) {
    const md='---\ninkchapter: {version: 1, typography: {tableStyle: '+old+'}}\n---\n# Title'
    expect(readProperties(md).values.typography?.tableStyle).toBe(value)
    expect(editProperties(md,{})).toBe(md)
  }
  expect(()=>editProperties('# Title',{typography:{tableStyle:'custom'}})).toThrow()
})

it('projects only a valid managed namespace, never examples, raw metadata or broken YAML',()=>{
  for (const newline of ['\n','\r\n']) {
    const source='\uFEFF---\ntitle: A # keep\nreview: synthetic\ninkchapter: {version: 1}\n---\n# A'.replaceAll('\n',newline)
    const first=readProperties(source)
    expect(first.managed).toBe(true)
    expect(readProperties(source+'!',first)).toBe(first)
  }
  for (const header of ['', 'title: inkchapter', 'other: {inkchapter: {version: 1}}', 'inkchapter: [',
    'inkchapter: {version: 2}', 'inkchapter: {version: 1}\ninkchapter: {}', '# inkchapter: {version: 1}']) {
    expect(readProperties('---\n'+header+'\n---\n# A').managed).toBeFalsy()
  }
  for (const md of ['# A\n---\ninkchapter: {version: 1}', '~~~yaml\ninkchapter: {version: 1}\n~~~','> ---\n> inkchapter: {version: 1}\n> ---']) {
    expect(readProperties(md).managed).toBeFalsy()
  }
})

it('round-trips a sparse v1 image policy without publishing device or authorization fields',()=>{
  const images={saveLocations:['gallery','cloud'],referenceMode:'gallery',shareMode:'mixed'}
  const md='---\r\ntitle:  手稿 # 私人备注\r\ninkchapter:\r\n  version: 1\r\n  images:\r\n    future: yes # 保留\r\n    saveLocations: [project] # 位置\r\n---\r\n![图](a.png)'
  const patch=portableFields({images:{...images,token:'never',root:'C:/private',autoUpload:true}})
  expect(patch).toEqual({images})
  const result=editProperties(md,patch)
  expect(readProperties(result).values).toEqual({images})
  expect(editProperties(result,patch)).toBe(result)
  expect(result).toContain('title:  手稿 # 私人备注\r\n')
  expect(result).toContain('future: yes # 保留')
  expect(result).toContain('# 位置')
  expect(result.endsWith('---\r\n![图](a.png)')).toBe(true)
  const only=editProperties(result,{images:{saveLocations:[],referenceMode:'inline'}})
  expect(readProperties(only).values.images).toEqual({...images,referenceMode:'inline',saveLocations:[]})
  expect(readProperties(editProperties(only,{images:null})).values.images).toBeUndefined()
  for (const invalid of [{saveLocations:['cloud','cloud']},{saveLocations:'cloud'},{saveLocations:['other']},{shareMode:'file'},{referenceMode:'private'},{autoUpload:true}])
    expect(()=>editProperties(md,{images:invalid})).toThrow()
})
