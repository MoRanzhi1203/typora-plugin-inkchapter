// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { CaptionPopover } from './caption-popover'
import { bindReferenceNavigation, objectContextTarget } from './object-reference-dialog'
import { openObjectManager } from './object-manager-dialog'
import { DocumentObjectRegistry } from './document-object-registry'
import { getPresetLevels } from './presets'
import { defaultObjectNumberingSettings } from './object-numbering-settings'

const table = '| A | B |\n|---|---|\n| 1 | 2 |'
const native = '<figure class="md-table-fig"><table class="md-table"><tr><td>1</td></tr></table></figure>'
const title = (text:string,id:string,key:string) => '<p class="md-p"><span class="md-link"><a class="md-inner-link" href="#' + id + '" title="ic:' + key + '"><span>' + text + '</span></a></span></p>'
function context(md:string, html:string) {
  const view = new DocumentObjectRegistry({markdown:md,documentKey:'fixture'}, {
    enabled:true, storageMode:'source', policy:'preserve', dedupeProjectedNumbers:true,
    configs:defaultObjectNumberingSettings().types,
    headingSettings:{enabled:true,numberingStart:'h2',preset:'decimal-hierarchical',maxDepth:6,levels:getPresetLevels('decimal-hierarchical')},
    overrideEntries:[], counterPolicy:'skip', ownership:{},
  })
  document.body.innerHTML = '<div id="write">' + html + '</div>'
  return {view, get:(selector:string,index=0) => objectContextTarget(view,document.querySelectorAll(selector)[index])}
}
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks() })

function withDialog(run:() => void) {
  const proto = HTMLDialogElement.prototype
  const saved = Object.getOwnPropertyDescriptor(proto,'showModal')
  Object.defineProperty(proto,'showModal',{value:function(this:HTMLDialogElement){this.open = true}, configurable:true})
  try {
    run()
  } finally {
    if (saved) Object.defineProperty(proto,'showModal',saved)
    else Reflect.deleteProperty(proto,'showModal')
  }
}

it('discards a pending preview on text focus even when the IME sends nothing until commit', () => {
  const {view} = context('[表 8 甲](#tab-a "ic:table")\n\n' + table, '')
  withDialog(() => {
    const apply = vi.fn(), preview = vi.fn(() => ({next:'updated', patches:[{start:0,before:'8',after:'1'}]}))
    const dialog = openObjectManager(view,{apply,preview,copy:vi.fn(),locate:vi.fn()})!
    const form = dialog.querySelector('form')!, submit = form.querySelector<HTMLButtonElement>('[type=submit]')!
    const repair = form.querySelector<HTMLButtonElement>('[name=repair]')!
    submit.scrollIntoView = vi.fn()
    repair.focus(); repair.click()
    expect(submit.disabled).toBe(false)
    form.querySelector<HTMLInputElement>('[name=title]')!.focus()
    expect(submit.disabled).toBe(true)
    form.dispatchEvent(new Event('submit',{cancelable:true}))
    expect(apply).not.toHaveBeenCalled()
    form.dispatchEvent(new CompositionEvent('compositionstart'))
    repair.click()
    expect(preview).toHaveBeenCalledTimes(1)
    form.dispatchEvent(new CompositionEvent('compositionend'))
    repair.focus(); repair.click()
    expect(submit.disabled).toBe(false)
  })
})

it('selects the clicked occurrence even when two tables share content and a stale number', () => {
  const md = ['[表 8 甲](#tab-a "ic:table")',table,'[表 8 乙](#tab-b "ic:table")',table,'[乙](#tab-b "ic:name")'].join('\n\n')
  const {view,get} = context(md,title('表 8 甲','tab-a','table') + native + title('表 8 乙','tab-b','table') + '<p class="md-p"></p>' + native + title('乙','tab-b','name'))
  const second = view.getById('tab-b')!
  expect(get('td',1)).toBe(second)
  expect(get('a span',1)).toBe(second)
  expect(get('a span',2)).toBeUndefined()
  withDialog(() => {
    const actions = {apply:vi.fn(), copy:vi.fn(), locate:vi.fn(), preview:vi.fn()}
    const dialog = openObjectManager(view,actions,{item:second,focus:'name'})!
    expect(dialog.querySelector<HTMLInputElement>('[name=title]')!.value).toBe('乙')
    expect(dialog.querySelector<HTMLSelectElement>('[name=items]')!.selectedIndex).toBe(1)
    expect(dialog.querySelector('legend')!.textContent).toContain('当前编号 8')
    expect(actions.apply).not.toHaveBeenCalled()
  })
  document.querySelectorAll('a')[1].href = '#tab-a'
  expect(get('td',1)).toBeUndefined()
  document.querySelectorAll('figure')[0].remove()
  expect(get('td')).toBeUndefined()
})

it('recognizes only the correct side of a named equation and a folded code block, not editor internals', () => {
  const md = ['$$\nx=1\n$$','[模型](#eq-a "ic:equation")','[代码 2 计算](#lst-a "ic:code:manual")','~~~js\nx=1\n~~~'].join('\n\n')
  const {view,get} = context(md,'<div class="md-math-block"><mjx-container></mjx-container><div class="CodeMirror"></div></div>' +
    title('模型','eq-a','equation') + title('代码 2 计算','lst-a','code:manual') + '<pre class="md-fences" data-inkchapter-code-folded="true"><span>code</span></pre>')
  expect(get('mjx-container')).toBe(view.getById('eq-a'))
  expect(get('a span')).toBe(view.getById('eq-a'))
  expect(get('.CodeMirror')).toBeUndefined()
  expect(get('pre span')).toBe(view.getById('lst-a'))
  expect(get('a span',1)).toBe(view.getById('lst-a'))
  document.querySelector('pre')!.insertAdjacentHTML('beforebegin','<p>正文</p>')
  expect(get('a span',1)).toBeUndefined()
  expect(get('pre')).toBeUndefined()
})

it('protects only a uniquely bound caption and restores the original editable state on teardown', () => {
  const { view } = context('[表 1 甲](#tab-a "ic:table")\n\n'+table+'\n\n[表 1](#tab-a "ic:ref")',
    title('表 1 甲','tab-a','table') + native + title('表 1','tab-a','ref') + '<p><a href="#tab-a">自写</a></p>')
  const row = document.querySelector('p')!
  row.classList.add('inkchapter-source-caption-table'); row.setAttribute('contenteditable','true')
  const original = row.outerHTML
  const navigation = bindReferenceNavigation(() => view)
  try {
    navigation.refresh(); navigation.refresh()
    expect(row.dataset.inkchapterObjectLink).toBe('caption')
    expect(document.querySelectorAll('a[data-inkchapter-object-link]')).toHaveLength(1)
    expect(document.querySelector('a:not([title])')?.outerHTML).toBe('<a href="#tab-a">自写</a>')
    row.querySelector('a')!.setAttribute('href','#tab-b')
    navigation.refresh()
    expect(row.dataset.inkchapterObjectLink).toBeUndefined()
    row.querySelector('a')!.setAttribute('href','#tab-a')
    navigation.refresh()
  } finally { navigation.dispose() }
  expect(row.outerHTML).toBe(original)
})

it('uses one anchored editor, ignores unfinished IME and cancels on an outside press', () => {
  const anchor = document.createElement('p'); document.body.append(anchor)
  const popover = new CaptionPopover(), apply = vi.fn()
  const open = () => popover.open({anchor,kind:'table',mode:'auto',name:'样本',number:'1',current:()=>true,apply})
  open(); open()
  expect(document.querySelectorAll('[data-inkchapter-caption-dialog]')).toHaveLength(1)
  const field = document.querySelector('input')!
  expect(document.activeElement).toBe(field)
  const enter = () => field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
  field.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})); enter()
  expect(apply).not.toHaveBeenCalled()
  field.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true})); field.value = '结果'; enter(); enter()
  expect(apply).toHaveBeenCalledTimes(1)
  expect(apply).toHaveBeenCalledWith({action:'edit',name:'结果',mode:'auto',number:'1'})
  open(); anchor.dispatchEvent(new Event('pointerdown',{bubbles:true}))
  expect(document.querySelector('[data-inkchapter-caption-dialog]')).toBeNull()
  expect(apply).toHaveBeenCalledTimes(1)
})

it('suppresses only the verified image protocol on hover, restoring titles on dispose', () => {
  const {view,get} = context('![图 1 甲](a.png "ic:figure#fig-a")\n\n![乙](b.png "作者说明")',
    '<p><span class="md-image"><img title="ic:figure#fig-a"></span></p><p><span class="md-image"><img title="作者说明"></span></p>')
  const nav = bindReferenceNavigation(()=>view)
  const [a,b] = Array.from(document.querySelectorAll('img'))
  b.dispatchEvent(new Event('pointerover'))
  expect(b.title).toBe('作者说明')
  a.dispatchEvent(new Event('pointerover'))
  expect(a.hasAttribute('title')).toBe(false)
  expect(get('img')?.persistentId).toBe('fig-a')
  nav.dispose()
  expect(a.title).toBe('ic:figure#fig-a')
})

it('requires a reference decision and invalidates the deletion preview when the choice changes',()=>{
  const {view}=context(['[表 1 甲](#tab-a "ic:table")',table,'正文[表 1](#tab-a "ic:ref")。',
    '[表 2 乙](#tab-b "ic:table")',table].join('\n\n'),'')
  withDialog(()=>{
    const apply=vi.fn(), preview=vi.fn(()=>({next:'new',patches:[{start:0,before:'table',after:''}]}))
    const dialog=openObjectManager(view,{apply,preview,copy:vi.fn(),locate:vi.fn()})!
    const removal=dialog.querySelector<HTMLDetailsElement>('.ic-obj-delete')!
    const button=dialog.querySelector<HTMLButtonElement>('[name=delete]')!
    const select=dialog.querySelector<HTMLSelectElement>('[name=disposition]')!
    const submit=dialog.querySelector<HTMLButtonElement>('[type=submit]')!
    submit.scrollIntoView=vi.fn()
    expect(select.querySelector('[value="1"]')).toBeNull()
    removal.open=true;removal.dispatchEvent(new Event('toggle'));button.click()
    expect(preview).not.toHaveBeenCalled()
    expect(removal.textContent).toContain('影响 1 处引用')
    select.value='1';select.dispatchEvent(new Event('change'));button.click()
    expect(preview).toHaveBeenCalledWith([view.objects[0]],{action:'delete',references:view.objects[1]})
    expect(dialog.querySelector('pre')?.textContent).toContain('正文表 1。')
    expect(submit.disabled).toBe(false)
    select.value='keep';select.dispatchEvent(new Event('change'))
    expect(submit.disabled).toBe(true)
    expect(apply).not.toHaveBeenCalled()
  })
})

it('uses the same registry in the object tab and locates a filtered heading without enabling object edits', () => {
  const {view} = context('# 甲\n\n## 乙\n\n' + table, '')
  const container = document.createElement('section'), close = vi.fn(), locateHeading = vi.fn(() => true)
  document.body.append(container)
  const actions = { apply:vi.fn(), preview:vi.fn(), copy:vi.fn(), locate:vi.fn(), locateHeading }
  openObjectManager(view,actions,undefined,{container,close})
  expect(document.querySelector('dialog')).toBeNull()
  const kind = container.querySelector<HTMLSelectElement>('[name=kind]')!
  kind.value = 'heading'; kind.dispatchEvent(new Event('change'))
  const search = container.querySelector('input')!
  search.value = '乙'; search.dispatchEvent(new Event('input'))
  const list = container.querySelector<HTMLSelectElement>('[name=items]')!
  expect(list.options).toHaveLength(1)
  expect(list.options[0].text).toContain('乙')
  expect(container.querySelector('.ic-obj-row')).toBeNull()
  kind.value = 'table'; kind.dispatchEvent(new Event('change'))
  expect(list.options).toHaveLength(0)
  kind.value = 'heading'; kind.dispatchEvent(new Event('change'))
  expect(list.options).toHaveLength(1)
  expect(container.querySelector<HTMLFieldSetElement>('fieldset')!.hidden).toBe(true)
  container.querySelector<HTMLButtonElement>('[name=locate]')!.click()
  expect(locateHeading).toHaveBeenCalledWith(1)
  expect(close).toHaveBeenCalledOnce()
  expect(actions.apply).not.toHaveBeenCalled()
})

it('presents the actual number and inbound count, with repairs and references only on demand', () => {
  const {view} = context('## 章\n\n[表 8 数据](#tab-a "ic:table")\n\n' + table + '\n\n见[表 8](#tab-a "ic:ref")。\n\n$$\nx+y\n$$\n\n![样本](a.png)', '')
  const container = document.createElement('section'), close = vi.fn(), locate = vi.fn(() => true)
  const actions = { apply:vi.fn(), preview:vi.fn(), copy:vi.fn(), locate, insert:vi.fn() }
  document.body.append(container)
  openObjectManager(view,actions,undefined,{container,close})
  const rows = () => [...container.querySelectorAll<HTMLElement>('.ic-obj-row')]
  const links = container.querySelector<HTMLElement>('.ic-obj-links')!
  expect(links.hidden).toBe(true)
  expect(rows()).toHaveLength(3)
  const first = rows()[0], query = container.querySelector<HTMLInputElement>('input[type=search]')!
  query.value = '数据'; query.dispatchEvent(new Event('input'))
  expect(rows()).toHaveLength(1)
  expect(rows()[0]).toBe(first)
  query.value = ''; query.dispatchEvent(new Event('input'))
  expect(rows()[0]).toBe(first)
  expect(rows()).toHaveLength(3)
  expect(rows()[0].textContent).toContain('表 8 数据')
  expect(rows()[0].querySelector('.ic-obj-warning')?.getAttribute('aria-label')).toContain('编号待修复')
  expect(rows()[0].querySelector('.ic-obj-warning')?.getAttribute('title')).not.toMatch(/#|ic:|\[/)
  expect(rows()[1].textContent).toMatch(/^公式/)
  expect(rows()[1].querySelector('.ic-obj-warning,.ic-obj-count')).toBeNull()
  expect(rows()[2].textContent).not.toMatch(/未绑定|0 处引用|第 .* 行/)
  rows()[2].click()
  expect(container.querySelector<HTMLButtonElement>('[name=repair]')!.hidden).toBe(true)
  expect(container.querySelector<HTMLButtonElement>('[name=insert]')!.disabled).toBe(false)
  rows()[0].dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey:true}))
  expect(container.querySelectorAll('[aria-selected=true]')).toHaveLength(2)
  container.querySelector<HTMLButtonElement>('.ic-list-count button')!.click()
  expect(rows()).toHaveLength(1)
  rows()[0].querySelector<HTMLButtonElement>('.ic-obj-count')!.click()
  expect(links.hidden).toBe(false)
  expect(links.querySelector('details')!.open).toBe(true)
  const refs = container.querySelector<HTMLSelectElement>('[name=refs]')!
  expect(refs.size).toBe(2)
  expect(refs.options[1].text).toContain('见表 8')
  refs.value='0'; refs.dispatchEvent(new Event('change'))
  expect(locate).toHaveBeenCalledWith(view.objects[0],0)
  expect(close).toHaveBeenCalledOnce()
  expect(actions.apply).not.toHaveBeenCalled()
})
