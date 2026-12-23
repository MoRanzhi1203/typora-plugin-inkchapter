import { canOpenDialog } from '../utils/ui-interaction'
import type { DocumentObject, DocumentObjectRegistry } from './document-object-registry'
import type { ObjectChange, ObjectCopy } from './object-management'
import { objectPrefixes, type ObjectMode } from './object-links'
import { objectKinds } from './object-reference-dialog'
import type { ReviewedBody } from '../infrastructure/reviewed-object-body'
import type { SourcePatch } from '../infrastructure/source-patches'

interface ManagerActions {
  copy(item:DocumentObject, scope:ObjectCopy):Promise<boolean>
  locate(item:DocumentObject, reference?:number):boolean
  locateHeading?(index:number):boolean
  insert?(item:DocumentObject):void
  preview(items:DocumentObject[], change:ObjectChange):{ next:string; patches:SourcePatch[]; witness?:ReviewedBody }
  apply(next:string,witness?:ReviewedBody):void
}
const status = { explicit:'已绑定', candidate:'历史题名', unbound:'未绑定', managed:'已接管', ambiguous:'绑定冲突', 'author-tag':'作者编号' }
const errors: Record<string,string> = {
  STALE_OBJECT:'文档或索引已变，请重新打开文档对象。', INVALID_SELECTION:'请核对所选对象和引用。',
  OBJECT_CHANGE_MISMATCH:'变更后无法确认每个对象和引用的归属，未应用。',
  FIGURE_ALT:'替代文字与图名不同，已保留原图及历史题注。', FIGURE_TITLE:'图片已有原生 title，已保留原图及历史题注。',
  FIGURE_ATTRIBUTES:'无法无损修改图片属性，请核对图片原文。',
  REFERENCED:'该操作会使现有引用失效，请先处理引用。', RICH_CAPTION:'题名含其他格式，请先核对原文。',
  UNSAFE_CAPTION:'仅能接管相邻的纯文本题名，请检查所选对象。', NUMBER_REQUIRED:'请输入有效编号，如 2-1。',
  NAME_REQUIRED:'无编号时需要填写名称。',
}

export interface ObjectSelection {
  item: DocumentObject
  focus: 'name' | 'refs' | 'copy'
  legacyName?: string
}

export function openObjectManager(view:DocumentObjectRegistry, actions:ManagerActions, initial?:ObjectSelection,
  embedded?: { container: HTMLElement; close(): void }) {
  if (initial && !view.objects.includes(initial.item)) throw Error('STALE_OBJECT')
  if (!embedded && !canOpenDialog()) return
  const dialog = document.createElement('dialog')
  dialog.className = 'inkchapter-layout-dialog inkchapter-reference-dialog inkchapter-object-manager'
  dialog.dataset.inkchapterUiRoot = 'true'
  dialog.setAttribute('aria-label','文档对象')
  dialog.innerHTML = '<form><h3>文档对象</h3><div class="ic-obj-filter">' +
    '<input type="search" aria-label="搜索对象" placeholder="搜索名称或编号" autofocus>' +
    '<select name="kind" aria-label="类型"><option value="">全部类型</option></select>' +
    '<select name="heading" aria-label="章节"><option value="">全部章节</option></select>' +
    '<select name="relation" aria-label="引用状态"><option value="">全部状态</option><option value="unused">未引用</option>' +
    '<option value="used">已引用</option><option value="duplicate">标识重复</option><option value="stale">引用待更新</option></select></div>' +
    '<select name="items" multiple size="7" aria-label="对象列表，可按 Ctrl 或 Shift 多选"></select>' +
    '<div class="ic-obj-links"><button type="button" name="locate">定位</button>' +
    '<button type="button" name="insert">插入引用</button><select name="refs" aria-label="引用位置"></select>' +
    '<select name="copy" aria-label="复制 Markdown"><option value="">复制…</option><option value="reference">复制引用</option>' +
    '<option value="object">复制对象</option><option value="section">复制所在章节</option></select></div>' +
    '<fieldset><legend></legend><label>可见题名<input name="title" maxlength="256"></label>' +
    '<label>编号模式<select name="mode"><option value="auto">自动编号</option><option value="manual">固定编号</option>' +
    '<option value="none">无编号</option></select></label><label>固定编号<input name="number" maxlength="40"></label></fieldset>' +
    '<div class="ic-obj-tools"><button type="button" name="edit">修改题名和编号</button><button type="button" name="repair">修复编号与引用</button>' +
    '<button type="button" name="adopt">接管历史题名</button><button type="button" name="remove">移除图注</button><button type="button" name="release">解除绑定</button></div>' +
    '<button type="button" name="retain" hidden>由此对象保留原标识…</button>' +
    '<details class="ic-obj-rebind"><summary>将其他引用改绑到此对象…</summary><select name="incoming" aria-label="选择待改绑的引用"></select>' +
    '<button type="button" name="rebind">预览改绑</button></details>' +
    '<details class="ic-obj-delete"><summary>删除对象…</summary><p></p><select name="disposition" aria-label="删除后如何处理引用"></select>' +
    '<button type="button" name="delete">预览删除</button></details>' +
    '<pre hidden></pre><output role="status"></output><footer><button type="button" name="cancel">关闭</button>' +
    '<button type="submit" disabled>应用预览</button></footer></form>'
  const form = dialog.querySelector('form')!
  const finish = () => embedded ? embedded.close() : dialog.close()
  const select = (key:string) => form.elements.namedItem(key) as HTMLSelectElement
  const button = (key:string) => form.elements.namedItem(key) as HTMLButtonElement
  const input = (key:string) => form.elements.namedItem(key) as HTMLInputElement
  const list = select('items'), kind = select('kind'), heading = select('heading'), refs = select('refs'), mode = select('mode')
  const search = form.querySelector('input')!, name = input('title'), number = input('number')
  const preview = form.querySelector('pre')!, output = form.querySelector('output')!
  const rebinding=form.querySelector<HTMLDetailsElement>('.ic-obj-rebind')!, incoming=select('incoming')
  const removal = form.querySelector<HTMLDetailsElement>('.ic-obj-delete')!, disposition=select('disposition')
  const apply = form.querySelector<HTMLButtonElement>('[type=submit]')!
  const selected = () => kind.value === 'heading' ? [] : Array.from(list.options).filter(o => o.selected).map(o => view.objects[Number(o.value)])
  let draft:ReturnType<ManagerActions['preview']> | undefined
  let composing = false
  const reset = () => {
    draft = undefined; apply.disabled = true; apply.textContent = '应用预览'; output.textContent = ''; preview.hidden = true; preview.textContent = ''
    number.parentElement!.hidden = mode.value !== 'manual'
  }
  const update = () => {
    const items = selected(), one = items.length === 1 ? items[0] : undefined
    const protectedItem = items.some(item => item.binding === 'ambiguous' || item.binding === 'author-tag')
    const math = items.some(item => item.kind === 'formula')
    form.querySelector('fieldset')!.hidden = !one || protectedItem || math
    for (const action of ['edit','adopt','release']) button(action).hidden = math
    button('remove').hidden = !one || one.kind !== 'figure' || !one.metadataRange
    button('remove').disabled = protectedItem
    name.value = one?.name ?? ''
    if (one) {
      const position = one.numbering.captionPlacement ?? (one.kind === 'figure' || one.kind === 'formula' ? 'below' : 'above')
      const numberLabel = one.effectiveNumber ? ' · 当前编号 ' + one.effectiveNumber : ' · 无编号'
      form.querySelector('legend')!.textContent = objectKinds[one.kind] + numberLabel + (position === 'above' ? ' · 题名在上方' : ' · 题名在下方')
    }
    name.placeholder = one?.captionRange && one.figureAlt ? '留空沿用：' + one.figureAlt : ''
    mode.value = one?.mode ?? 'auto'
    number.value = one?.effectiveNumber ?? ''
    refs.replaceChildren(new Option('引用位置（' + (one?.references.length ?? 0) + '）',''))
    one?.references.forEach((ref,i) => {
      const context = view.referenceContext(ref)!
      const text = ['第 '+context.line+' 行',context.heading,context.excerpt].filter(Boolean).join(' · ')
      const option = new Option(text,String(i)); option.title = text; refs.add(option)
    })
    refs.disabled = !one?.references.length
    const copy = select('copy')
    copy.disabled = !one || one.binding === 'ambiguous'
    copy.options[1].disabled = !one?.persistentId
    copy.options[3].disabled = !one?.headingLine
    const browseHeadings = kind.value === 'heading'
    button('locate').disabled = browseHeadings ? list.selectedIndex < 0 : !one
    for (const control of [refs, copy, button('insert'), form.querySelector<HTMLElement>('.ic-obj-tools')!]) control.hidden = browseHeadings
    select('relation').disabled = heading.disabled = browseHeadings
    button('insert').disabled = !one || !actions.insert || protectedItem
    button('insert').title = actions.insert ? '' : '先将光标放在可唯一定位的普通正文段落中'
    button('edit').disabled = !one || protectedItem || math
    button('repair').disabled = protectedItem || !items.some(i => i.proposedCaption || i.references.some(ref => ref.state === 'stale'))
    button('adopt').disabled = !items.length || protectedItem || !items.every(i => i.captionRange && (!i.metadataRange || (i.kind === 'figure' && !i.imageTitle)) && i.kind !== 'formula')
    button('release').disabled = !items.length || protectedItem || !items.every(i => i.metadataRange)
    button('retain').hidden=!one?.persistentId || !view.duplicateIds.has(one.persistentId)
    rebinding.open=false
    rebinding.hidden=!one?.persistentId || one.binding!=='explicit' || !view.references.length
    incoming.replaceChildren()
    button('rebind').disabled=true
    removal.open=false
    removal.hidden=!one?.persistentId || protectedItem || one.binding!=='explicit'
    disposition.replaceChildren(new Option('请选择引用处理方式',''))
    if (one && !removal.hidden) {
      const count=one.references.length
      removal.querySelector('p')!.textContent='删除所选对象及其绑定题名，影响 '+count+' 处引用。保留资源文件。'
      disposition.hidden=!count
      disposition.add(new Option('保留失效引用','keep'))
      disposition.add(new Option('解除绑定，保留文字','unlink'))
      button('delete').disabled=!!count
    }
    reset()
  }
  rebinding.ontoggle=()=>{
    const [item]=selected()
    if (!rebinding.open || !item || rebinding.hidden) return
    incoming.replaceChildren(new Option('请选择具体引用',''))
    button('rebind').disabled=true
    for (const [i,ref] of view.references.entries()) {
      if (ref.id===item.persistentId || !ref.id.startsWith(objectPrefixes[item.numbering.kind])) continue
      const ctx=view.referenceContext(ref)!
      const label=ref.state==='missing'?'失效':ref.state==='ambiguous'?'冲突':'已绑定'
      const option=new Option(label+' · 第 '+ctx.line+' 行 · '+ref.text.slice(0,40)+' · '+ref.id+' · '+ctx.excerpt,String(i))
      option.title=option.text
      incoming.add(option)
    }
    if (incoming.options.length===1) incoming.options[0].text='没有其他同类引用'
  }
  incoming.onchange=()=>{ reset();button('rebind').disabled=!incoming.value }
  disposition.onchange=()=>{ reset();button('delete').disabled=!disposition.value }
  removal.ontoggle=()=>{
    if (!removal.open) {
      if (draft && apply.textContent?.startsWith('确认删除')) reset()
      return
    }
    if (removal.hidden || disposition.hidden || disposition.options.length > 3) return
    const [one] = selected()
    if (!one) return
    for (const [i,o] of view.objects.entries()) {
      if (o!==one && o.persistentId && o.binding==='explicit' && o.numbering.kind===one.numbering.kind) {
        disposition.add(new Option('改绑至第 '+o.numbering.startLine+' 行 · '+[o.prefix,o.effectiveNumber,o.name].join(' '),String(i)))
      }
    }
  }
  for (const [id,label] of Object.entries(objectKinds)) kind.add(new Option(label,id))
  if (actions.locateHeading) kind.add(new Option('标题','heading'))
  const chapters = new Map(view.objects.map(o => [String(o.headingLine ?? 0),o.headingTitle || '无标题']))
  for (const [line,label] of chapters) heading.add(new Option(label,line))
  const filter = () => {
    const query = search.value.trim().toLowerCase()
    const relation = select('relation').value
    const choices = document.createDocumentFragment()
    if (kind.value === 'heading') view.headings.forEach((h,i) => {
      const label = 'H' + h.level + ' · ' + h.text + ' · 第 ' + h.line + ' 行'
      if (!query || label.toLowerCase().includes(query)) choices.append(new Option(label,String(i)))
    })
    else view.objects.forEach((o,i) => {
      if (kind.value && kind.value !== o.kind || heading.value && heading.value !== String(o.headingLine ?? 0)) return
      const duplicate = !!o.persistentId && view.duplicateIds.has(o.persistentId)
      if (relation === 'unused' && (duplicate || o.references.length || o.binding === 'ambiguous') ||
          relation === 'used' && !o.references.length || relation === 'duplicate' && !duplicate ||
          relation === 'stale' && !o.references.some(ref=>ref.state==='stale')) return
      const label = [objectKinds[o.kind],o.effectiveNumber,o.name,o.headingTitle,status[o.binding],
        o.proposedCaption ? '编号待修复' : '',o.references.length + ' 处引用','第 ' + o.numbering.startLine + ' 行'].filter(Boolean).join(' · ')
      if (!query || label.toLowerCase().includes(query)) choices.append(new Option(label,String(i)))
    })
    list.replaceChildren(choices)
    list.size = Math.min(7,Math.max(2,list.options.length))
    list.selectedIndex = list.options.length ? 0 : -1
    update()
    if (!list.options.length) output.textContent = '没有匹配的对象。'
  }
  function locate(index?:number) {
    const [item] = selected()
    if (kind.value === 'heading' ? list.selectedIndex >= 0 && actions.locateHeading?.(Number(list.value)) : item && actions.locate(item,index)) finish()
    else output.textContent = '目标已变化、未展开或无法唯一定位。'
    refs.value = ''
  }
  search.oninput = kind.onchange = heading.onchange = select('relation').onchange = filter
  list.onchange = update
  name.oninput = number.oninput = mode.onchange = reset
  button('locate').onclick = () => locate()
  refs.onchange = () => { if (refs.value) locate(Number(refs.value)) }
  select('copy').onchange = async () => {
    const menu = select('copy'), scope = menu.value as ObjectCopy, [item] = selected()
    menu.value = ''
    if (!item || !scope || composing) return
    try {
      const verified = await actions.copy(item,scope)
      output.textContent = verified ? '已复制并核对 Markdown。' : '已写入剪贴板，当前环境不支持回读。'
    } catch { output.textContent = '无法核实复制范围、对象归属或剪贴板内容。' }
  }
  button('insert').onclick = () => {
    const [item] = selected()
    if (item && actions.insert) { finish(); actions.insert(item) }
  }
  for (const action of ['edit','repair','adopt','remove','release','delete','retain','rebind'] as const) {
    button(action).onclick = () => {
      reset()
      if (composing) return
      try {
        const items=selected()
        let change:ObjectChange
        if (action==='rebind') {
          if (!rebinding.open || rebinding.hidden || !incoming.value) return
          change={action,reference:view.references[Number(incoming.value)]}
        } else if (action==='delete') {
          if (!removal.open || removal.hidden || items.length!==1) return
          const choice=items[0].references.length ? disposition.value : 'keep'
          if (!choice) return
          change={action,references:choice==='keep'||choice==='unlink' ? choice : view.objects[Number(choice)]}
        } else change = action === 'edit' ? {action,name:name.value,mode:mode.value as ObjectMode,number:number.value} : {action}
        const result = actions.preview(items,change)
        if (!result.patches.length) { output.textContent = '无需修改。'; return }
        draft = result
        const excerpt=(s:string)=>s.length>360 ? s.slice(0,210)+'…（共 '+s.length+' 字符）…'+s.slice(-100) : s
        const impact=action==='delete' ? items[0].references.map(ref=>{
          const ctx=view.referenceContext(ref)!
          return '第 '+ctx.line+' 行 · '+ctx.excerpt
        }) : []
        if (change.action==='retain') {
          const owner=items[0], refs=view.references.filter(ref=>ref.id===owner.persistentId)
          impact.push('保留第 '+owner.numbering.startLine+' 行的标识，其他副本改用新标识。原有 '+refs.length+' 处引用将指向此对象。')
          for (const ref of refs) {
            const ctx=view.referenceContext(ref)!
            impact.push('第 '+ctx.line+' 行 · '+ctx.excerpt)
          }
        } else if (change.action==='rebind') {
          const ctx=view.referenceContext(change.reference)!
          impact.push('将第 '+ctx.line+' 行的“'+change.reference.text+'”改绑至第 '+items[0].numbering.startLine+' 行 · '+ctx.excerpt)
        }
        preview.textContent = [...impact,...result.patches.map(p => excerpt(p.before || '新增') + ' → ' + excerpt(p.after || '删除'))].join('\n')
        preview.hidden = false; apply.disabled = false
        apply.textContent = (action==='delete'?'确认删除并应用 ':'应用 ') + result.patches.length + ' 处修改'
        apply.scrollIntoView({ block:'nearest' })
      } catch (error) { output.textContent = errors[(error as Error).message] ?? '无法验证题名或位置，请核对原文。' }
    }
  }
  // Some IMEs emit no composition or input events until the candidate is committed.
  form.addEventListener('focusin', event => {
    if (draft && event.target instanceof HTMLInputElement) reset()
  })
  form.oninput = () => { if (draft) reset() }
  form.addEventListener('compositionstart', () => { composing = true; reset() })
  form.addEventListener('compositionend', () => { composing = false })
  form.onsubmit = event => {
    event.preventDefault()
    if (!draft || composing || apply.disabled) return
    try { actions.apply(draft.next,draft.witness); finish() }
    catch { reset(); output.textContent = '文档、设置或编辑权已变，请重新打开。' }
  }
  button('cancel').onclick = () => finish()
  dialog.onclose = () => dialog.remove()
  if (!view.objects.length && actions.locateHeading) kind.value = 'heading'
  filter()
  if (initial) {
    list.selectedIndex = view.objects.indexOf(initial.item)
    if (selected()[0] !== initial.item) throw Error('STALE_OBJECT')
    update()
    if (!name.value && initial.legacyName) name.value = initial.legacyName
  }
  if (embedded) {
    form.querySelector('h3')?.remove()
    button('cancel').hidden = true
    embedded.container.classList.add('inkchapter-object-manager')
    embedded.container.append(form)
    return
  }
  document.body.append(dialog)
  dialog.showModal()
  if (initial) {
    list.options[list.selectedIndex]?.scrollIntoView?.({block:'nearest'})
    if (initial.focus === 'refs') refs.focus()
    else if (initial.focus === 'name') { name.focus(); name.select() }
  }
  return dialog
}
