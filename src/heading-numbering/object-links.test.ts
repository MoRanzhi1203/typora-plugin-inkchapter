import { commitSource } from '../infrastructure/document-source-transaction'
import { matchesReviewedBody } from '../infrastructure/reviewed-object-body'
import { copyObjectMarkdown, planObjectChange } from './object-management'
import { planReferenceInsertion } from './object-reference-edit'
import { describe, expect, it } from 'vitest'
import { getPresetLevels } from './presets'
import { defaultObjectNumberingSettings } from './object-numbering-settings'
import { objectDefinition, objectReference } from './object-links'
import { analyzeObjectNumbers, scanMarkdownNumberedObjects, type ObjectNumberPersistenceFacts } from './object-number-persistence'
import { DocumentObjectRegistry } from './document-object-registry'

const configs = defaultObjectNumberingSettings().types
const facts: ObjectNumberPersistenceFacts = {
  enabled:true, storageMode:'source', policy:'preserve', dedupeProjectedNumbers:true,
  configs: { ...configs, formula:{ ...configs.formula, enabled:true, preset:'global' } },
  headingSettings: { enabled:true, numberingStart:'h2', preset:'decimal-hierarchical', maxDepth:6,
    levels:getPresetLevels('decimal-hierarchical') },
  overrideEntries:[], counterPolicy:'skip', ownership:{},
}
const table = '| A | B |\r\n|---|---|\r\n| 1 | 2 |'
const join = (...parts: string[]) => parts.join('\r\n\r\n')
const sync = (md: string) => analyzeObjectNumbers(md, { ...facts, mode:'source' })
const view = (markdown: string) => new DocumentObjectRegistry({ markdown, documentKey:'test', sourceRevision:1 }, facts)

describe('visible object link protocol', () => {
  it('keeps escaped text and whitespace byte-for-byte when a typed title has a stale number', () => {
    const caption = '[表 9   名称 &#91;甲&#93; 与 A&#42;B &amp; C&#60;D](#tab-alpha "ic:table")'
    const md = join(caption, table)
    const { scan, plan } = sync(md)
    expect(scan.objects[0].caption?.title).toBe('名称 [甲] 与 A*B & C<D')
    expect(plan.nextMarkdown).toBe(md.replace('表 9','表 1'))
    expect(sync(plan.nextMarkdown).plan.patches).toEqual([])
  })

  it('counts a fixed number once and an unnumbered title never', () => {
    const md = join('[表 17 保留](#tab-m "ic:table:manual")', table, '[无编号](# "ic:table:none")', table,
      '[表 8 结果](#tab-auto "ic:table")', table)
    const { plan } = sync(md)
    expect(plan.nextMarkdown).toBe(md.replace('表 8','表 2'))
    expect(plan.objects.map(x => x.expected?.numberText)).toEqual(['1',undefined,'2'])
  })

  it('does not accept unsafe IDs, nested formatting, ordinary links, literals or malformed definitions', () => {
    const ref = '[表 2](#tab-one "ic:ref")'
    const md = join('---\nname: '+ref+'\n---', '~~~md\n'+ref+'\n~~~', '$$\n'+ref+'\n$$',
      '$'+ref+'$', '\x60'+ref+'\x60', '[表 2](#tab-one)', '![图](#tab-one "ic:ref")',
      '[表 8](#tab-../bad "ic:table")', table, '[**样本**](#tab-one "ic:name")', '[表 8](#eq-one "ic:table")')
    const scan = scanMarkdownNumberedObjects(md)
    expect(scan.links.references).toEqual([])
    expect(scan.links.definitions.size).toBe(0)
    expect(scan.links.issues.map(i => i.code)).toEqual(['invalid','invalid','type'])
    expect(sync(md).plan.objects.find(x => x.kind === 'table')?.action).toBe('preserve')
    expect(() => objectReference('tab-x" onload="1','x','name')).toThrow()
    expect(() => objectDefinition('table','bad\ntext','tab-x')).toThrow()
    expect(objectDefinition('table','表 1 [x] <img>','tab-x')).toBe('[表 1 &#91;x&#93; &#60;img&#62;](#tab-x "ic:table")')
  })
})

describe('linked object transactions', () => {
  const caption = '[表 9 实验](#tab-one "ic:table")'
  const refs = '[表 9](#tab-one "ic:ref") 和 [9](#tab-one "ic:number") 与 [自写](#tab-one)'
  it('recalculates a visible title and multiple references in one original-coordinate patch set', () => {
    const md = join('[表 1 先行](# "ic:table")', table, caption, table, refs)
    const { plan } = sync(md)
    expect(plan.patches.map(p => [p.before, p.after])).toEqual([['9','2'],['表 9','表 2'],['9','2']])
    expect(plan.nextMarkdown).toBe(md.replaceAll('9','2'))
    const current = view(plan.nextMarkdown)
    const target = current.getById('tab-one')!
    expect(target.references.map(r => r.state)).toEqual(['current','current'])
    expect(target.binding).toBe('explicit')
    expect(current.at(md.indexOf('实验'))).toBe(target)
    expect(sync(plan.nextMarkdown).plan.changed).toBe(false)
    expect(analyzeObjectNumbers(md, { ...facts, mode:'render' }).plan.changed).toBe(false)
    expect(analyzeObjectNumbers(md, { ...facts, mode:'source', policy:'detect-only' }).plan.changed).toBe(false)
  })
  it('never guesses after a duplicate ID, deletion or separation from the original object', () => {
    const md = join(caption, table, caption, table, refs)
    const duplicate = view(md)
    expect(duplicate.getById('tab-one')).toBeUndefined()
    expect(duplicate.references.map(r => r.state)).toEqual(['ambiguous','ambiguous'])
    expect(sync(md).plan.patches).toEqual([])
    const deleted = join('[表 9 同号](#tab-two "ic:table:manual")', table, refs)
    expect(view(deleted).references.map(r => r.state)).toEqual(['missing','missing'])
    expect(sync(deleted).plan.nextMarkdown).toBe(deleted)
    const detached = view(join(caption, '正文', table, refs))
    expect(detached.issues.map(i => i.code)).toContain('orphan')
    expect(detached.getById('tab-one')).toBeUndefined()
  })
  it('preserves native alt, title, math, custom links and IDs while name and equation references change', () => {
    const image = '![新名称](b.png "作者标题")'
    const equation = '$$\r\nx = y + z\r\n$$'
    const md = join(image, '[图 1](#fig-one "ic:figure")', equation, '[定义](#eq-one "ic:equation")',
      '[旧名称](#fig-one "ic:name") [旧](#eq-one "ic:name") [(8)](#eq-one "ic:eqref") [自写](#eq-one)')
    const { plan } = sync(md)
    expect(plan.nextMarkdown).toBe(md.replace('旧名称','新名称').replace('旧','定义').replace('(8)','(1)'))
    const result = view(plan.nextMarkdown)
    expect(result.getById('eq-one')?.references.length).toBe(2)
    expect(result.getById('fig-one')?.name).toBe('新名称')
    expect(result.issues).toEqual([])
  })
})

describe('reference insertion', () => {
  it.each(['表 1 结果', '[表 1 结果](# "ic:table")','[表 1 结果](#tab-existing "ic:table")'])('binds %s only once, even with the reference before the object', caption => {
    const md = join('参见。', caption, table, '再见。')
    const first = view(md), firstObject = first.objects[0]
    const change = planReferenceInsertion(first, firstObject, md, facts, 2, 'ref')
    expect(change.id).toMatch(/^tab-(?:existing|[a-f0-9]{24})$/)
    expect(change.next).toBe(join('参见[表 1](#'+change.id+' "ic:ref")。', '[表 1 结果](#'+change.id+' "ic:table")', table, '再见。'))
    const next = view(change.next)
    const again = planReferenceInsertion(next,next.objects[0],change.next,facts,change.next.length - 1,'name')
    expect(again.id).toBe(change.id)
    expect(again.patches).toHaveLength(1)
    expect(again.next).toContain('再见[结果](#'+change.id+' "ic:name")。')
    expect(() => planReferenceInsertion(next,firstObject,change.next,facts,2,'name')).toThrow('STALE_OBJECT')
  })

  it('binds native math without a title, preserves CRLF, and rejects literal or ambiguous insertions', () => {
    const math = '$$\r\na = b\r\n$$'
    const md = join(math, '正文。','~~~md\n正文。\n~~~')
    const doc = view(md)
    const offset = md.indexOf('。')
    const plan = (at:number) => planReferenceInsertion(doc,doc.objects[0],md,facts,at,'eqref')
    expect(() => plan(md.lastIndexOf('。'))).toThrow('STALE_OBJECT')
    const { next, id, witness } = plan(offset)
    expect(matchesReviewedBody(md,next,witness!)).toBe(true)
    for (const corrupt of [next.replace('a = b','a = c'), next.replace('~~~md','~~~js'), next.replace('正文','其他正文'), next.replace(id,'eq-ic-000')]) {
      expect(matchesReviewedBody(md,corrupt,witness!)).toBe(false)
    }
    const labeled = '$$\r\na = b\r\n\\label{' + id + '}\r\n$$'
    expect(next).toBe(join(labeled,'正文[(1)](#'+id+' "ic:eqref")。','~~~md\n正文。\n~~~'))
    const bound = view(next), item = bound.getById(id)!
    expect(item.captionRange).toBeUndefined()
    expect(item.name).toBe('')
    expect(item.references[0].state).toBe('current')
    expect(view(join(labeled,next)).getById(id)).toBeUndefined()
    expect(copyObjectMarkdown(bound,next,item,'object')).not.toContain(id)
    expect(() => planReferenceInsertion(bound,item,next,facts,next.indexOf('正文'),'name')).toThrow('UNAVAILABLE_REFERENCE')
  })
})


describe('managed selection', () => {
  it('rejects a new manual collision and preserves both targets', () => {
    const md = join('[表 1 一](#tab-a "ic:table")',table,'[表 2 二](#tab-b "ic:table")',table)
    const v = view(md)
    expect(() => planObjectChange(v,md,facts,[v.objects[1]],{action:'edit',mode:'manual',name:'二',number:'1'})).toThrow('NUMBER_CONFLICT')
    expect(v.getById('tab-b')?.effectiveNumber).toBe('2')
  })
  it('previews adoption, skips already bound titles, and detaches without deleting content', () => {
    const md = join('表 1 甲',table,'表 2 乙',table)
    const apply = (src:string, action:'release'|'adopt') => {
      const v = view(src)
      return planObjectChange(v, src, facts, v.objects, {action})
    }
    const adopted = apply(md,'adopt')
    expect(adopted.patches).toHaveLength(2)
    expect(apply(adopted.next,'adopt').patches).toEqual([])
    expect(apply(adopted.next,'release').next).toBe(md)
    const rich = md.replace('乙','**乙**')
    expect(() => apply(rich,'adopt')).toThrow('RICH_CAPTION')
  })
  it('updates the fixed number and name on both sides of the selected object and preserves its ID', () => {
    const md = join('见 [表 1](#tab-a "ic:ref")','[表 1 甲](#tab-a "ic:table")', table,'[甲](#tab-a "ic:name")')
    const v = view(md)
    const plan = planObjectChange(v,md,facts,v.objects,{action:'edit', name:'新 [名]',mode:'manual',number:'17'})
    expect(plan.next).toBe(join('见 [表 17](#tab-a "ic:ref")','[表 17 新 &#91;名&#93;](#tab-a "ic:table:manual")',table,
      '[新 &#91;名&#93;](#tab-a "ic:name")'))
    expect(() => planObjectChange(v,md,facts,v.objects,{action:'release'})).toThrow('REFERENCED')
    expect(() => planObjectChange(v,md,facts,v.objects,{action:'edit',name:'甲',mode:'none',number:''})).toThrow('REFERENCED')
    expect(() => planObjectChange(v,md+' ',facts,v.objects,{action:'repair'})).toThrow('STALE_OBJECT')
  })
  it('creates explicit titles only on request, does not add IDs, and keeps formula source intact', () => {
    const math = '$$\r\nx=2\r\n$$'
    const md = join(table,math)
    const v = view(md)
    const edit = (i:number) => planObjectChange(v,md,facts,[v.objects[i]],{action:'edit',name:'测试',mode:'auto',number:''}).next
    expect(edit(0)).toBe(join('[表 1 测试](# "ic:table")',table,math))
    expect(() => edit(1)).toThrow('NOT_CAPTION_OBJECT')
  })
})


it('reflows only affected typed numbers and their references when toggling a counter slot', () => {
  const md = join('[表 2](#tab-b "ic:ref")','[表 1 一](# "ic:table")',table,
    '[表 2 二](#tab-b "ic:table")',table, '见 [2](#tab-b "ic:number")。')
  const toggle = (src:string, mode:'auto'|'none') => {
    const v = view(src)
    return planObjectChange(v,src,facts,[v.objects[0]],{action:'edit',mode,name:'一',number:''}).next
  }
  const removed = toggle(md,'none')
  expect(removed).toBe(join('[表 1](#tab-b "ic:ref")','[一](# "ic:table:none")',table,
    '[表 1 二](#tab-b "ic:table")',table, '见 [1](#tab-b "ic:number")。'))
  expect(toggle(removed,'auto')).toBe(md)
})

it('blocks competing and wrong-kind definitions without claiming valid opposite-side neighbours', () => {
  for (const [title, issue] of [['[代码 2 例子](#lst-wrong "ic:code")','type'],
    [join('[表 3 一](#tab-a "ic:table")','[表 4 二](#tab-b "ic:table")'),'competing']]) {
    const md = join(title,table)
    expect(view(md).objects[0].binding).toBe('ambiguous')
    expect(view(md).issues.map(i=>i.code)).toContain(issue)
    expect(sync(md).plan.patches).toEqual([])
  }
  const adjacent = view(join('![alt](a.png)','[图 1](#fig-m "ic:figure")',table))
  expect(adjacent.objects.map(o => o.binding)).toEqual(['explicit','unbound'])
})

it('copies only the selected object or section and remaps its internal links in either direction', () => {
  const body = join('## A','[表 1](#tab-a "ic:ref")、[手写](#tab-a)', '[表 1 甲](#tab-a "ic:table")',table,
    '### A1','[甲](#tab-a "ic:name")、[乙](#tab-b "ic:name")','~~~md\r\n[甲](#tab-a "ic:name")\r\n~~~')
  const md = join(body,'## B','[表 2 乙](#tab-b "ic:table")',table,'外部 [甲](#tab-a "ic:name")')
  const v = view(md), item = v.getById('tab-a')!
  const copy = copyObjectMarkdown(v,md,item,'section')
  const fresh = view(copy).objects[0].persistentId!
  expect(fresh).toMatch(/^tab-[a-f0-9]{24}$/)
  expect(copy).toBe(body.replace(/#tab-a "ic:(ref|table|name)"/g,(m,_,i) => i < body.indexOf('~~~') ? m.replace('tab-a',fresh) : m) + '\r\n\r\n')
  const combined = view(join(md,copy))
  expect(combined.getById('tab-a')?.references.length).toBe(3)
  expect(combined.getById(fresh)?.references.length).toBe(2)
  expect(combined.getById('tab-b')?.references.length).toBe(2)
  expect(copyObjectMarkdown(v,md,item,'object').replace(/tab-[a-f0-9]{24}/,'ID')).toBe(join('[表 1 甲](#ID "ic:table")',table))
  expect(copyObjectMarkdown(v,md,item,'reference')).toBe('[表 1](#tab-a "ic:ref")')
  expect(() => copyObjectMarkdown(v,md+' ',item,'object')).toThrow('STALE_OBJECT')
})

it('retains one copy of the alt when changing the figure number and restoring the original name', () => {
  const md = join('![说明](a.png "悬停")','[图 1](#fig-a "ic:figure")','[说明](#fig-a "ic:name")')
  const change = (src:string,name:string) => {
    const v = view(src)
    return planObjectChange(v,src,facts,v.objects,{action:'edit',mode:'manual',number:'7',name}).next
  }
  const numbered = md.replace('图 1','图 7').replace('ic:figure','ic:figure:manual')
  expect(change(md,'说明')).toBe(numbered)
  const renamed = change(numbered,'可见名称')
  expect(renamed).toBe(numbered.replace('图 7','图 7 可见名称').replace('[说明](#','[可见名称](#'))
  expect(change(renamed,'')).toBe(numbered)
})

it('changes only names, leaving stale numbers, unusual spacing, custom links and math intact', () => {
  const md = join('[表 9    甲](#tab-old "ic:table")',table,'[甲](#tab-old "ic:name") 和 [自写](#tab-old)',
    '$$\r\nx=1\r\n$$','[定义](#eq-one "ic:equation")','[定义](#eq-one "ic:name")')
  const initial = view(md)
  const tableEdit = planObjectChange(initial,md,facts,[initial.objects[0]],{action:'edit',name:'乙',mode:'auto',number:''})
  expect(tableEdit.next).toBe(md.replaceAll('甲','乙'))
  expect(tableEdit.patches.map(p=>[p.before,p.after])).toEqual([['甲','乙'],['甲','乙']])
  expect(() => planObjectChange(initial,md,facts,[initial.objects[1]],{action:'edit',name:'模型',mode:'auto',number:''})).toThrow('NOT_CAPTION_OBJECT')
  expect(initial.getById('eq-one')?.name).toBe('')
})

it('does not bind across ordinary text, headings, other containers, fences or math, even if numbers match', () => {
  const label = '[表 1 结果](#tab-results "ic:table")'
  for (const gap of ['说明','## 标题','~~~js\nx\n~~~','$$\nx=0\n$$','> 引用','- 列表']) {
    const source = join(label,gap,table,'[表 1](#tab-results "ic:ref")')
    const v = view(source)
    expect(v.getById('tab-results')).toBeUndefined()
    expect(v.references[0].state).toBe('missing')
    expect(v.issues.some(i=>i.code === 'orphan' || i.code === 'type')).toBe(true)
  }
  for (const prefix of ['> ','- ']) {
    const src = join(prefix+label,table)
    expect(view(src).getById('tab-results')).toBeUndefined()
  }
  const v = view(join(label,'',table,table))
  expect(v.getById('tab-results')).toBe(v.objects[0])
  expect(v.objects[1].persistentId).toBeUndefined()
})

it('limits fixed-number edits to the digit and does not repair unrelated stale references', () => {
  const md = join('[表 7    甲](#tab-a "ic:table:manual")',table,'[旧名](#tab-a "ic:name")、[表 7](#tab-a "ic:ref")')
  const v = view(md)
  const result = planObjectChange(v,md,facts,v.objects,{action:'edit',name:'甲',mode:'manual',number:'8'})
  expect(result.next).toBe(md.replaceAll('表 7','表 8'))
  expect(result.patches.map(p=>p.before)).toEqual(['7','表 7'])
  const bare = join('[说明](#tab-a "ic:table:none")',table,'[说明](#tab-a "ic:name")')
  const v2 = view(bare)
  expect(planObjectChange(v2,bare,facts,v2.objects,{action:'edit',name:'注记',mode:'none',number:''}).next).toBe(bare.replaceAll('说明','注记'))
})

describe('single-expression figures', () => {
  const change = (md:string, action:'adopt'|'release'|'remove'|'edit', name='', mode:'manual'|'auto'|'none'='auto') => {
    const v = view(md)
    return planObjectChange(v, md, facts, [v.objects[0]], action === 'edit'
      ? { action, name, mode, number:'7' } : {action})
  }
  const legacy = '[图 1 结果](#fig-a "ic:figure")'
  const ref = '[结果](#fig-a "ic:name")'
  it.each(['![结果](a(b).svg)', '<img style="width: 41%; border: 1px solid;" align="left" src="a.svg" alt="结果" />'])('binds and edits in place: %s', raw => {
    const md = join('参见。',raw), v = view(md)
    const bound = planReferenceInsertion(v,v.objects[0],md,facts,2,'name',()=> 'fig-a')
    const expected = raw.replace('结果','图 1 结果').replace(/(\)| \/>)$/,raw.startsWith('!') ? ' "ic:figure#fig-a"$1' : ' title="ic:figure#fig-a"$1')
    expect(bound.next).toBe(join('参见'+ref+'。',expected))
    const renamed = change(bound.next,'edit','甲 [乙] "名"').next
    expect(view(renamed).getById('fig-a')?.name).toBe('甲 [乙] "名"')
    expect(view(renamed).references[0].state).toBe('current')
    expect(change(renamed,'edit','结果').next).toBe(bound.next)
    const copy = view(bound.next)
    const duplicate = copyObjectMarkdown(copy,bound.next,copy.objects[0],'object')
    expect(duplicate.replace(/fig-[a-f0-9]{24}/,'fig-a')).toBe(expected)
    expect(duplicate).not.toBe(expected)
    expect(change(expected,'remove').next).toBe(raw)
    expect(change(expected,'release').next).toBe(raw.replace('结果','图 1 结果'))
    expect(view(change(expected,'edit','').next).getById('fig-a')?.name).toBe('')
  })
  it('merges only by explicit preview; keeps modes, references and literal source intact', () => {
    const raw = '![结果](chart.svg)', fence = '~~~md\r\n'+legacy+'\r\n~~~'
    const md = join(raw,legacy,ref,fence)
    expect(sync(join(raw,legacy,ref)).plan.nextMarkdown).toBe(join(raw,legacy,ref))
    const next = change(md,'adopt').next
    expect(next).toBe(join('![图 1 结果](chart.svg "ic:figure#fig-a")',ref,fence))
    expect(change(next,'adopt').patches).toEqual([])
    expect(change(next,'edit','结果','manual').next).toContain('![图 7 结果](chart.svg "ic:figure:manual#fig-a")')
    expect(change(next,'edit','结果','none').next).toContain('![结果](chart.svg "ic:figure:none#fig-a")')
    expect(()=>change(next,'remove')).toThrow('REFERENCED')
    expect(()=>change(next,'release')).toThrow('REFERENCED')
  })
  it('protects native titles and distinct accessible descriptions', () => {
    const native = '![结果](a.svg "用户说明")'
    expect(()=>change(join(native,legacy),'adopt')).toThrow('FIGURE_TITLE')
    expect(()=>change(join('![趋势图](a.svg)',legacy),'adopt')).toThrow('FIGURE_ALT')
    expect(change(native,'edit','新题名').next).toBe(native+'\n\n[图 1 新题名](# "ic:figure")')
    expect(sync(native).plan.nextMarkdown).toBe(native)
  })
  it('maintains stable targets after a move, refuses duplicate identities and reports deletions', () => {
    const a = '![图 1 结果](a.svg "ic:figure#fig-a")', b = '![图 2 数据](b.svg "ic:figure#fig-b")'
    const r = '[图 1](#fig-a "ic:ref")'
    expect(sync(join(b,a,r)).plan.nextMarkdown).toBe(join(b.replace('图 2','图 1'),a.replace('图 1','图 2'),r.replace('图 1','图 2')))
    expect(view(join(b,r)).references[0].state).toBe('missing')
    expect(view(join(a,a,r)).references[0].state).toBe('ambiguous')
  })
})

it('rebuilds the referring section and bounded context from source, excluding fenced examples and stale identities',()=>{
  const link = '[表 1](#tab-a "ic:ref")'
  const md = join('## 输入','[表 1 结果](#tab-a "ic:table")',table,'## 讨论','证据见'+link+'，已复验。','~~~md',link,'~~~')
  const first = view(md), ref = first.objects[0].references[0]
  expect(first.references).toHaveLength(1)
  expect(first.referenceContext(ref)).toEqual({heading:'讨论',line:11,excerpt:'证据见表 1，已复验。'})
  const second = view(md.replace('## 讨论','## 另一节'))
  expect(second.referenceContext(ref)).toBeUndefined()
  expect(second.referenceContext(second.references[0])?.heading).toBe('另一节')
  expect(view(join(md,'[表 2 其他](#tab-a "ic:table")',table)).duplicateIds.has('tab-a')).toBe(true)
})

describe('explicit object deletion',()=>{
  const first='[表 1 甲](#tab-first "ic:table")', second='[表 2 乙](#tab-second "ic:table")'
  const refs='见[表 1](#tab-first "ic:ref")和[甲](#tab-first "ic:name")；普通[表 1](#tab-first)。'
  const literal='~~~md\n[表 1](#tab-first "ic:ref")\n~~~'
  const md=join(refs,first,table,second,table,'引用[表 2](#tab-second "ic:ref")。',literal)
  it('previews all three dispositions without guessing plain mentions or touching unrelated code',()=>{
    const registry=view(md), [a,b]=registry.objects
    expect(a.references).toHaveLength(2)
    const remove=(references:'keep'|'unlink'|typeof b)=>planObjectChange(registry,md,facts,[a],{action:'delete',references}).next
    const keep=remove('keep')
    expect(keep).toContain(refs)
    expect(view(keep).references.map(r=>r.state)).toEqual(['missing','missing','current'])
    const text=remove('unlink')
    expect(text).toContain('见表 1和甲；普通[表 1](#tab-first)。')
    expect(text.endsWith(literal)).toBe(true)
    expect(text).toContain('[表 1 乙](#tab-second "ic:table")')
    const rebound=remove(b)
    expect(rebound).toContain('见[表 1](#tab-second "ic:ref")和[乙](#tab-second "ic:name")')
    expect(view(rebound).objects[0].references).toHaveLength(3)
    expect(()=>remove(a)).toThrow()
    expect(()=>remove(view(md).objects[1])).toThrow()
  })
  it('removes the single image expression only and keeps literal entity text inert',()=>{
    const source=join('![图 1 A](a.png "ic:figure#fig-a")','[&#60;tag&#62;](#fig-a "ic:name")','Other')
    const registry=view(source)
    const result=planObjectChange(registry,source,facts,registry.objects,{action:'delete',references:'unlink'})
    expect(result.next).toBe(join('','&#60;tag&#62;','Other'))
  })
  it.each([['[代码 1 A](#lst-a "ic:code")\r\n\r\n~~~js\r\nx()\r\n~~~','lst-a'],
    ['$$\r\nx^2\r\n\\label{eq-ic-a}\r\n$$','eq-ic-a']])('only authorizes the selected closed literal: %s',(object,id)=>{
    const source=join('# Title',object,'See [1](#'+id+' "ic:number")!',literal)
    const registry=view(source)
    const result=planObjectChange(registry,source,facts,[registry.objects[0]],{action:'delete',references:'unlink'})
    expect(result.next).toContain('See 1!')
    const lease={key:'a',renderer:'w',editor:{},generation:1,revision:1,markdown:source}
    let live={...lease}
    const port={read:()=>live,authorized:()=>true,write:(markdown:string)=>{live={...live,markdown}},reviewedBody:result.witness}
    expect(()=>commitSource(lease,'agent',result.next,{...port,authorizeAgent:()=>true})).toThrow('PROTECTED_SOURCE')
    expect(()=>commitSource(lease,'caption',result.next.replace(literal,''),port)).toThrow('PROTECTED_SOURCE')
    expect(commitSource(lease,'caption',result.next,port)).toBe('BUFFER_VERIFIED')
    expect(live.markdown.endsWith(literal)).toBe(true)
  })
})

describe('explicit identity conflict resolution',()=>{
  const a='[表 1 甲](#tab-one "ic:table:manual")',b='[表 2 乙](#tab-one "ic:table:manual")'
  const refs='[表 1](#tab-one "ic:ref")与[甲](#tab-one "ic:name")，普通[甲](#tab-one)。'
  it('keeps the chosen occurrence, never moves references implicitly, and lets the author rebind one later',()=>{
    const md=join(a,table,b,table,refs), registry=view(md)
    const plan=planObjectChange(registry,md,facts,[registry.objects[1]],{action:'retain'})
    expect(plan.next.endsWith(refs)).toBe(true)
    const next=view(plan.next), [first,second]=next.objects
    expect(second.persistentId).toBe('tab-one')
    expect(second.references).toHaveLength(2)
    expect(first.persistentId).toMatch(/^tab-[a-f0-9]{24}$/)
    const result=planObjectChange(next,plan.next,facts,[first],{action:'rebind',reference:second.references[1]})
    const checked=view(result.next)
    expect(checked.objects.map(o=>o.references.length)).toEqual([1,1])
    expect(result.next).toContain('普通[甲](#tab-one)')
    expect(()=>planObjectChange(next,plan.next,facts,[first],{action:'rebind',reference:registry.references[0]})).toThrow()
  })
  it('repairs only the chosen missing link, rejects cross-kind and unconfirmed targets',()=>{
    const md=join(a,table,'[表 9](#tab-gone "ic:ref") [图 9](#fig-gone "ic:ref")')
    const registry=view(md)
    const result=planObjectChange(registry,md,facts,registry.objects,{action:'rebind',reference:registry.references[0]})
    expect(result.next).toBe(md.replace('表 9](#tab-gone','表 1](#tab-one'))
    expect(()=>planObjectChange(registry,md,facts,registry.objects,{action:'rebind',reference:registry.references[1]})).toThrow()
  })
  it('preserves image title attributes while separating duplicate managed identities',()=>{
    const image='<img src="a.png" width="90" alt="图 1 样本" title="ic:figure#fig-one">'
    const md=join(image,image), registry=view(md)
    const result=planObjectChange(registry,md,facts,[registry.objects[0]],{action:'retain'})
    expect(result.next.replace(/fig-[a-f0-9]{24}/,'fig-one')).toBe(md)
  })
  it('verifies the retained equation and the complete set of generated labels at the final transaction',()=>{
    const eq='$$\r\nx^2\r\n\\label{eq-ic-a}\r\n$$'
    const md=join(eq,eq,eq,'[(1)](#eq-ic-a "ic:eqref")'), registry=view(md)
    const plan=planObjectChange(registry,md,facts,[registry.objects[1]],{action:'retain'})
    expect(plan.patches.length).toBe(2)
    expect(view(plan.next).objects[1].references).toHaveLength(1)
    expect(matchesReviewedBody(md,plan.next,plan.witness!)).toBe(true)
    expect(matchesReviewedBody(md,plan.next.replace('x^2','x^3'),plan.witness!)).toBe(false)
    expect(matchesReviewedBody(md,plan.next,{...plan.witness!,line:0})).toBe(false)
  })
})

it('keeps adjacent raw destinations out of each other’s context on a single line',()=>{
  const md='见[表 1](#tab-good "ic:ref")，另见[表 2](#tab-missing "ic:ref")。'
  const registry=view(md)
  expect(registry.references.map(r=>registry.referenceContext(r)?.excerpt)).toEqual(['见表 1，另见','，另见表 2。'])
})
