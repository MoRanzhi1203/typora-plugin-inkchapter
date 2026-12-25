import { tableStyles } from '../heading-numbering/document-typography'
import { documentPresets, presetProperties } from '../heading-numbering/document-presets'
import { base, targetKey } from '../heading-numbering/typography-preferences'
import { layoutKey } from '../heading-numbering/export-layout'
import { templates } from '../heading-numbering/typography-control'
import type { ObjectNumberingScopeConfig } from '../heading-numbering/object-scope-config'
import { getPublicPresetOptions } from '../heading-numbering/object-numbering-presets'
import { frozenProperties, groups, migrationPlan, portableFields, propertyDefaults, propertyHeader } from '../heading-numbering/document-properties'
import type { PropertyChanges, PropertyGroup } from '../heading-numbering/document-properties'
import type { DocumentPropertiesSession } from './document-properties-session'
import { locationNames, referenceNames, shareModes } from '../image-management/image-settings'
import { canOpenDialog, checkboxGroup } from '../utils/ui-interaction'

const labels = { images:'图片资源', heading:'标题编号', checks:'文档检测', figure:'图片', table:'表格', code:'代码块', formula:'独立公式', typography:'文档排版', export:'导出版式' }
const names:Record<string,string> = {
  saveLocations:'保存位置',referenceMode:'引用方式',shareMode:'分享方式',
  preset:'编号预设',enabled:'启用',headingNumberingVisible:'显示编号',numberingStart:'起始层级',requireTitle:'检查题目',elevateHeadingIssues:'提高警告级别',
  maintainNumbering:'维护编号',showNumbering:'显示编号',checkNumbering:'检测编号',prefix:'前缀',startAt:'起始值',minDigits:'最少位数',
  numberStyle:'数字样式',numberingMode:'计数方式',editorMode:'编辑模式',exportMode:'导出模式',eastAsia:'中文字体',latin:'西文字体',
  heading:'标题字体',size:'字号',line:'行距',indent:'首行缩进',color:'颜色',tableStyle:'表格样式',tableMode:'表宽方式',tablePercent:'表宽百分比',
  tablePoints:'表宽磅值',cellSize:'单元格字号',cellLine:'单元格行距',cellX:'水平内边距',cellY:'垂直内边距',repeatHeader:'重复表头',
  tocDepth:'目录深度',tocTitle:'题目进入目录',width:'布局宽度',scale:'输出倍率',horizontal:'左右边距',vertical:'上下边距',paper:'纸张',
  landscape:'横向',margin:'页边距',background:'背景',caption:'题注字号比例',gap:'对象间距',group:'组间距',bodyWidth:'正文宽度',bodyFont:'正文字号',
}
/** Only retire whole, exactly represented records; mixed or unknown stores remain authoritative. */
export function duplicateLayout(group:'typography'|'export', raw:string|null, fields:Record<string,unknown> | undefined) {
  if (!raw || !fields || raw.length>8192) return false
  try {
    const old = JSON.parse(raw)
    if (!old || Array.isArray(old) || typeof old!=='object' || JSON.stringify(old)!==raw) return false
    // A legacy export record masks global values even for absent fields.
    if (group==='export' && !Object.keys(propertyDefaults.export).every(k=>Object.hasOwn(fields,k))) return false
    const keys = Object.keys(old).filter(k=>!(group==='typography' && k==='version' && old.version===2))
    return keys.length>0 && keys.every(k=>Object.hasOwn(propertyDefaults[group],k) && Object.hasOwn(fields,k) && old[k]===fields[k])
  } catch { return false }
}

type Layers = Partial<Record<PropertyGroup,unknown>>
export function documentPropertiesDialog(session:DocumentPropertiesSession, layers:()=>{effective:Layers;legacy:()=>Layers}) {
  let dialog:HTMLDialogElement | undefined
  const dispose = () => { dialog?.remove(); dialog = undefined }
  const open = () => {
    if (dialog?.open) return dialog.focus()
    if (!canOpenDialog()) return
    const edit = session.capture(), {data} = edit
    const el = document.createElement('dialog')
    el.className = 'inkchapter-layout-dialog ic-document-properties'
    el.dataset.inkchapterUiRoot = 'true'
    el.innerHTML = '<form><h3>文档属性</h3><p>查看当前值与来源。应用后可撤销，保存后随文档携带。</p>' +
      '<section></section><footer><button type="button">取消</button><button type="submit">应用到文档</button></footer></form>'
    const form=el.querySelector('form')!, section=el.querySelector('section')!
    const submit=form.querySelector<HTMLButtonElement>('[type=submit]')!
    const preview=document.createElement('pre'), message=document.createElement('output')
    const actions=document.createElement('div')
    let pending:PropertyChanges = {}
    const sync:((patch:PropertyChanges)=>void)[]=[]
    const button=(title:string,run:()=>void) => {
      const btn=document.createElement('button'); btn.type='button'; btn.textContent=title; btn.onclick=run; return btn
    }
    const render=(patch:PropertyChanges,note='')=>{
      submit.disabled=true
      try {
        const next=edit.preview(patch)
        const text=propertyHeader(next)?.source ?? ''
        preview.textContent=text || '当前文档没有 YAML 文档头'
        message.textContent=note
        pending=patch
        for (const update of sync) update(patch)
        submit.disabled=text===data.source
      } catch(e) {preview.textContent=data.source;message.textContent=(e as Error).message}
    }
    const {effective,legacy}=layers()
    let cached:PropertyChanges = {}, migrationError = ''
    try { cached = portableFields(legacy()) } catch { migrationError='旧设置无效，无法迁移。已保留原记录。' }
    const freeze = () => {
      try {
        const values=portableFields(effective)
        render(frozenProperties(values,data.values))
      } catch(e) { render({},(e as Error).message) }
    }
    const plan=migrationPlan(data.values,cached)
    const picker=document.createElement('select'), row=document.createElement('label')
    row.textContent='文档预设'; row.append(picker); section.append(row)
    picker.add(new Option('当前文档',''))
    for (const {id,label} of documentPresets) picker.add(new Option(label,id))
    const custom=templates()
    for (const name of custom.keys()) picker.add(new Option('排版 · '+name,'user:'+name))
    picker.onchange=()=>{
      const item=documentPresets.find(p=>p.id===picker.value)
      const user=picker.value.startsWith('user:') && custom.get(picker.value.slice(5))
      if (item) render(presetProperties(item),'预览排版、导出版式及编号格式。保留编号开关、检测设置和对象级属性。')
      else if (user) render({typography:user},'仅替换排版，保留编号及导出版式。')
      else render({})
    }
    for (const group of groups) {
      const details=document.createElement('details'), summary=document.createElement('summary')
      summary.textContent=labels[group]; details.append(summary)
      const doc:Record<string,unknown>=data.values[group] ?? {}
      for (const [field,fallback] of Object.entries(propertyDefaults[group])) {
        if (field==='striped') continue
        const layer=effective[group] as Record<string,unknown> | undefined
        const scope = field==='preset' ? layer?.scope as ObjectNumberingScopeConfig | undefined : undefined
        const override=Object.hasOwn(doc,field) || field==='preset' && Object.hasOwn(doc,'scope')
        const value=doc[field] ?? layer?.[field] ?? fallback
        const line=document.createElement(field==='saveLocations'?'div':'label'), name=document.createElement('span')
        name.textContent=(group==='heading' && field==='enabled'?'维护编号':names[field])+' · '+(override?'文档':cached[group]?.[field]!==undefined?'旧设置':'继承')
        const control=document.createElement(group==='images' || typeof fallback==='boolean' || field==='preset' || field==='tableStyle'?'select':'input')
        if (control instanceof HTMLSelectElement) {
          if (group==='images') {
            const choices=field==='referenceMode'?referenceNames:shareModes
            if (field!=='saveLocations') for (const [id,label] of Object.entries(choices)) control.add(new Option(label,id))
          } else if (field==='tableStyle') {
            for (const [id,label] of Object.entries(tableStyles)) control.add(new Option(label,id))
          } else if (field==='preset') {
            if (scope) {
              const reset = scope.resetLevel==='document' ? '全文' : 'H'+scope.resetLevel
              const prefix = scope.prefixLevel==='none' ? '无前缀' : 'H'+scope.prefixLevel+' 前缀'
              control.add(new Option(reset+'重置，'+prefix+'，'+(scope.style==='dash'?'短横线':'点号'),'scope'))
            }
            for (const {label,value:id} of getPublicPresetOptions()) control.add(new Option(label,id))
            if (value==='legacy-custom') control.add(new Option('沿用自定义规则','legacy-custom'))
          } else { control.add(new Option('开启','true'));control.add(new Option('关闭','false')) }
        }
        else if (typeof fallback==='number') { control.type='number'; control.step='any' }
        control.value=scope ? 'scope' : String(value)
        const change=(v:unknown)=>{
          const before=pending[group]===null ? Object.fromEntries(Object.keys(doc).map(k=>[k,null])) : pending[group]
          const fields={...before,[field]:v}
          if (field==='preset') {
            fields.scope=null
            if (v==='scope' || v==='legacy-custom') {
              fields.preset=doc.preset ?? null
              fields.scope=doc.scope ?? null
            }
          }
          render({...pending,[group]:fields})
        }
        control.onchange=()=>change(typeof fallback==='boolean'?control.value==='true':typeof fallback==='number'?Number(control.value):control.value)
        const choices = field==='saveLocations' ? checkboxGroup(locationNames,change) : undefined
        if (choices) line.className='ic-image-choices'
        const reset=button('继承',()=>change(null));reset.disabled=!override
        const original=control.value, source=name.textContent
        sync.push(patch=>{
          const changes=patch[group]
          const cleared=changes===null || changes?.[field]===null
          const next=changes?.[field]
          if (choices) choices.set(cleared ? [] : next ?? value)
          else control.value=cleared ? '' : next===undefined ? original : String(next)
          name.textContent=cleared ? source.split(' · ')[0]+' · 恢复继承' : next!==undefined ? source.split(' · ')[0]+' · 待应用' : source
          reset.disabled=cleared || !override && next===undefined
        })
        line.append(name,choices?.group ?? control,reset);details.append(line)
      }
      section.append(details)
    }
    actions.append(button('查看原始 YAML',()=>render({})),button('固化当前文档设置',freeze),
      button('恢复全部继承',()=>render(Object.fromEntries(groups.map(g=>[g,null])))),
      button('预览旧设置迁移',()=>migrationError ? render({},migrationError) : render(plan.patch,plan.conflicts.length ? '保留文档中的冲突项：'+plan.conflicts.join('、') : '只补充缺失项，保留原记录。')))
    if (!data.problem && !migrationError && navigator.locks) {
      for (const group of ['typography','export'] as const) {
        const lock=group==='typography' ? base : layoutKey
        const key=group==='typography' ? targetKey(edit.key,'doc') : layoutKey+':'+edit.key
        let raw:string|null
        try { raw=localStorage.getItem(key) } catch { continue }
        if (!duplicateLayout(group,raw,data.values[group])) continue
        const retire=button('清理已迁移的旧'+labels[group],()=>{
          retire.disabled=true
          void navigator.locks.request(lock,()=>{
            if (!el.open || !edit.verifiedOpening() || localStorage.getItem(key)!==raw) {
              message.textContent='请保存并重新打开原稿，核对旧设置后重试。'; return
            }
            localStorage.removeItem(key)
            if (localStorage.getItem(key)!==null) throw Error('STALE_SETTINGS')
            el.close()
          }).catch(()=>{message.textContent='无法确认清理结果，请重新打开文档属性核对。'})
        })
        actions.append(retire)
      }
    }
    actions.addEventListener('click',()=>{picker.value=''})
    section.append(actions,message,preview)
    form.querySelector<HTMLButtonElement>('footer button')!.onclick=()=>el.close()
    form.onsubmit=e=>{
      e.preventDefault()
      if (submit.disabled) return
      try { edit.apply(pending); el.close() } catch(err) { message.textContent=(err as Error).message }
    }
    dialog=el;el.onclose=()=>{el.remove();if(dialog===el)dialog=undefined}
    document.body.append(el);el.showModal();render({},migrationError)
  }
  return { open,dispose }
}
