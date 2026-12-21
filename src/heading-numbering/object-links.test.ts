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

  it('creates a visible name outside math only on request; refuses literal or ambiguous insertions', () => {
    const math = '$$\r\na = b\r\n$$'
    const md = join(math, '正文。','~~~md\n正文。\n~~~')
    const doc = view(md)
    const offset = md.indexOf('。')
    const plan = (at:number, name?:string) => planReferenceInsertion(doc,doc.objects[0],md,facts,at,'eqref',name)
    expect(() => plan(offset)).toThrow('FORMULA_NAME_REQUIRED')
    expect(() => plan(md.lastIndexOf('。'),'实验')).toThrow('STALE_OBJECT')
    const { next, id } = plan(offset,'实验')
    expect(next).toBe(join(math,'[实验](#'+id+' "ic:equation")','正文[(1)](#'+id+' "ic:eqref")。','~~~md\n正文。\n~~~'))
  })
})


describe('managed selection', () => {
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
    expect(edit(1)).toBe(join(table,math,'[测试](# "ic:equation")'))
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
  const mathEdit = planObjectChange(initial,md,facts,[initial.objects[1]],{action:'edit',name:'模型',mode:'auto',number:''})
  expect(mathEdit.next).toBe(md.replaceAll('定义','模型'))
  expect(mathEdit.patches.map(p=>p.before)).toEqual(['定义','定义'])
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
