import type { DocumentPropertiesSession } from '../modules/document-properties-session'
import { documentPresets } from './document-presets'
import { canOpenDialog } from '../utils/ui-interaction'
import { academic, chineseSizes, documentCss, professionalExport, tableCss, tableStyle, tableStyles, typography, type Typography } from './document-typography'

import { base, templatesKey, savedTypography, targetKey, capture, equal, exclusiveTypography, TypographyPreferences } from './typography-preferences'
export { savedTypography } from './typography-preferences'
export function isDocumentTitle(): boolean {
  const first = document.querySelector<HTMLElement>('#write > h1')
  return !!first && !first.dataset.inkchapterHeadingNumber && !/^\s*(?:\d+[.、 ]|第\S+章)/.test(first.textContent ?? '') &&
    document.querySelectorAll('#write > h1').length === 1
}

export function templates(): Map<string,Typography> {
  const items = new Map<string,Typography>()
  const data = read(templatesKey)
  for (const [name,value] of Object.entries(data)) {
    if (name.trim() && typeof value==='object' && value) items.set(name,typography(value))
  }
  return items
}
function read(key:string):Partial<Typography> {
  try { return JSON.parse(localStorage.getItem(key) || '{}') ?? {} } catch { return {} }
}

function layers(path:string, doc?:Partial<Typography>) {
  return [read(base),path ? read(targetKey(path,'folder')) : {},path ? read(targetKey(path,'doc')) : {},doc ?? {}]
}
export function documentTypography(path: string, doc?:Partial<Typography>) {
  return typography(...layers(path,doc))
}

export function exportTypography(t: Typography, explicitTable=false) {
  return professionalExport(t) || explicitTable && t.tableStyle!=='native' ? t : undefined
}

/**
 * Keep editor presentation out of Typora's detached export document.
 *
 * Typora can serialize stylesheet rules from the live page into its HTML
 * export. `@media screen` does not isolate those rules because exported HTML
 * is also viewed in a screen browser. Typora marks exported documents with
 * `body.typora-export`, so scope editor-only typography to the live editor
 * document on screen. Printing the live page must also ignore editor styles.
 */
export function typographyControlCss(t: Typography, title: boolean): string {
  const root='body:not(.typora-export) #write'
  const live=t.editorMode==='professional' ? documentCss(t,root,title,true) : tableCss(t,root,true)
  const print=professionalExport(t) ? documentCss(t,'body #write',title) : ''
  return (live ? `@media screen{${live}}` : '') + (print ? `@media print{${print}}` : '')
}

type DisplayMode = 'collapsed' | 'expanded' | 'hidden'
const displayKey = base + '.frontMatterDisplay'
const metaSelector = 'pre.md-meta-block[mdtype="meta_block"]'
function defaultDisplay():DisplayMode {
  const saved = localStorage.getItem(displayKey)
  return saved==='expanded' || saved==='hidden' ? saved : 'collapsed'
}

export class TypographyControl {
  private bar?: HTMLDivElement
  private display?: { key:string; mode:DisplayMode }
  private setDisplay(mode:DisplayMode) {
    const bar = this.bar, block = bar?.nextElementSibling
    if (!bar?.isConnected || !this.display || !block?.matches(metaSelector) || this.display.key!==this.key() ||
        this.properties?.composing || document.body.classList.contains('typora-sourceview-on')) return
    const selection = window.getSelection()
    if (mode!=='expanded' && selection && (block.contains(selection.anchorNode) || block.contains(selection.focusNode))) {
      // A native edit may still own the caret. Never collapse it into invisible text.
      const next = block.nextElementSibling
      if (!next?.hasAttribute('cid') || !selection.isCollapsed) return
      selection.collapse(next,0)
    }
    this.display.mode = mode
    bar.dataset.mode = mode
    const toggle = bar.firstElementChild as HTMLButtonElement
    toggle.title = mode==='expanded' ? '折叠文档属性' : '展开文档属性'
    toggle.setAttribute('aria-expanded',String(mode==='expanded'))
  }
  showProperties() {
    if (this.display?.mode==='hidden') this.setDisplay('collapsed')
  }
  syncMetadata(block:Element|null) {
    const key = this.key()
    const source = document.body.classList.contains('typora-sourceview-on')
    if (this.display?.key!==key) this.display = undefined
    if (this.disposed || source || !key || !this.properties?.managed ||
        !block?.matches(metaSelector) || block.parentElement?.id!=='write') {
      this.bar?.remove()
      if (!source) this.display = undefined
      return
    }
    if (!this.bar) {
      const bar = this.bar = document.createElement('div')
      bar.className = 'inkchapter-meta-bar'
      bar.dataset.inkchapterUiRoot = 'true'
      bar.contentEditable = 'false'
      const toggle = document.createElement('button'), hide = document.createElement('button')
      toggle.type = hide.type = 'button'
      toggle.textContent = '文档属性'
      hide.title = '隐藏文档属性'
      hide.setAttribute('aria-label',hide.title)
      bar.append(toggle,hide)
      bar.onmousedown = e => e.preventDefault()
      toggle.onclick = () => this.setDisplay(this.display?.mode==='expanded'?'collapsed':'expanded')
      hide.onclick = () => this.setDisplay('hidden')
    }
    if (block.previousElementSibling===this.bar && this.display) return
    block.before(this.bar)
    const mode = this.display?.mode ?? defaultDisplay()
    this.display = { key, mode:'expanded' }
    this.bar.dataset.mode = 'expanded'
    this.setDisplay(mode)
  }

  private disposed = false
  preferences() {
    return new TypographyPreferences(() => this.disposed ? '' : this.key(),() => this.refresh(),() => this.disposed || !!this.dialog?.open,this.properties)
  }
  exportStyle() { return { typography:this.forExport(),title:this.title(),page:this.properties?.current().export } }
  private node = document.createElement('style')
  private dialog?: HTMLDialogElement
  private readonly updated = (event:StorageEvent) => {
    if (event.key===displayKey) { this.setDisplay(defaultDisplay()); return }
    if (!event.key || event.key===base || event.key.startsWith(base+':')) this.refresh()
  }
  constructor(private key:()=>string, private title:()=>boolean, private properties?:DocumentPropertiesSession) {
    window.addEventListener('storage',this.updated)
  }
  previousDocument() {
    const raw = localStorage.getItem(targetKey(this.key(),'doc'))
    if (!raw) return {}
    try { return JSON.parse(raw) } catch { throw Error('旧排版设置无效，已保留原记录') }
  }
  current() {
    return documentTypography(this.key(),this.properties?.current().typography)
  }
  forExport() {
    const values=layers(this.key(),this.properties?.current().typography)
    return exportTypography(typography(...values),values.some(v=>tableStyle(v.tableStyle)))
  }
  refresh() {
    const t = this.current()
    const title = this.title()
    const css = typographyControlCss(t, title)
    if (this.node.textContent!==css) this.node.textContent=css
    if (!this.node.isConnected) document.head.append(this.node)
  }
  dispose() {
    this.disposed = true
    this.bar?.remove()
    this.bar = this.display = undefined
    window.removeEventListener('storage',this.updated)
    this.dialog?.remove()
    this.node.remove()
  }
  show() {
    if (this.dialog?.open) { this.dialog.focus(); return }
    if (!canOpenDialog()) return
    this.dialog?.remove()
    const key = this.key()
    const documentEdit = key ? this.properties?.capture() : undefined
    const dialog = this.dialog = document.createElement('dialog')
    dialog.className = 'inkchapter-layout-dialog'
    dialog.dataset.inkchapterUiRoot = 'true'
    dialog.innerHTML=`<form><h3>文档排版</h3>
      <label>Markdown 编辑样式<select name="editorMode"><option value="native">Typora 原生样式</option><option value="professional">墨章专业排版</option></select></label>
      <label>正式导出样式<select name="exportMode"><option value="inherit">跟随 Markdown 编辑样式</option><option value="native">Typora 原生样式</option><option value="professional">墨章专业排版</option></select></label>
      <label>表格样式<select name="tableStyle"></select></label>
      <label>文档属性显示（全局）<select name="frontMatterDisplay"><option value="collapsed">默认折叠</option><option value="expanded">完整显示</option><option value="hidden">完全隐藏</option></select></label>
      <details class="professional"><summary>专业排版设置</summary>
      <fieldset><legend>模板</legend>
      <label>排版模板<select name="preset"><option value="">当前配置</option></select></label>
      <label>模板名称<input name="templateName" maxlength="48"></label>
      <button name="savePreset" type="button">另存模板</button>
      <button name="deletePreset" type="button" disabled>删除模板</button></fieldset>
      <fieldset><legend>基础排版</legend>
      <label>中文字体<input name="eastAsia" required></label><label>西文字体<input name="latin" required></label>
      <label>标题字体<input name="heading" required></label>
      <label>正文字号<input name="size" list="ic-type-sizes" required></label>
      <datalist id="ic-type-sizes">${Object.keys(chineseSizes).map(k=>`<option value="${k}">`).join('')}</datalist>
      <label>正文行距（倍）<input type="number" min="1" max="3" step=".05" name="line"></label></fieldset>
      <details><summary>正式文档导出</summary><fieldset>
      <label>正文首行（字符）<input type="number" min="0" max="8" step=".5" name="indent"></label>
      <label>文字颜色<input type="color" name="color"></label></fieldset></details>
      <details><summary>表格与目录</summary><fieldset>
      <label>宽度<select name="tableMode"><option value="auto">适应内容</option><option value="full">适应版心</option><option value="percent">百分比</option><option value="fixed">固定宽度</option></select></label>
      <label>百分比<input type="number" min="1" max="100" name="tablePercent"></label>
      <label>固定宽度（磅）<input type="number" min="24" max="1200" name="tablePoints"></label>
      <label>表内字号<input name="cellSize" list="ic-type-sizes" required></label>
      <label>行距<input type="number" step=".05" name="cellLine"></label>
      <label>左右内边距（磅）<input type="number" step=".5" name="cellX"></label>
      <label>上下内边距（磅）<input type="number" step=".5" name="cellY"></label>
      <label>重复表头<input type="checkbox" name="repeatHeader"></label>
      <label>目录深度<input type="number" min="1" max="6" name="tocDepth"></label>
      <label>主标题进入目录<input type="checkbox" name="tocTitle"></label></fieldset></details>
      </details><label>应用到<select name="scope"><option value="doc">当前文档</option><option value="folder">当前文件夹</option><option value="global">全局默认</option></select></label>
      <div class="ic-type-preview" style="padding:10px;overflow:auto;max-height:25vh"><h1>城市交通预测</h1><h2>1. 数据分析</h2><p>混排示例 Example 2026，<b>重点</b>与<i>变量</i>。</p><p role="caption">表 1-1 观测结果</p><table><tr><td>时间</td><td>10.00</td></tr></table><pre>print(42)</pre></div>
      <output></output><footer><button type="button">取消</button><button type="button">恢复继承</button><button type="submit">应用</button></footer></form>`
    const form=dialog.querySelector('form')!
    const input=(k:string)=>form.elements.namedItem(k) as HTMLInputElement
    const table=form.querySelector<HTMLSelectElement>('select[name=tableStyle]')!
    for (const [id,label] of Object.entries(tableStyles)) table.add(new Option(label,id))
    const display = input('frontMatterDisplay')
    const priorDisplay = display.value = defaultDisplay()
    let original = capture(key)
    const sources=layers(key,documentEdit?.data.values.typography)
    const initial=typography(...sources)
    const source=sources.map(v=>tableStyle(v.tableStyle)).lastIndexOf(initial.tableStyle as ReturnType<typeof tableStyle>)
    table.before(document.createTextNode(' · '+(['全局','文件夹','旧设置','文档'][source] ?? '跟随编辑模式')))
    function fill(values:Typography) {
      for (const [name,value] of Object.entries(values)) {
        if (name==='striped') continue
        if (typeof value==='boolean') input(name).checked=value
        else input(name).value=name==='size'||name==='cellSize' ? Object.entries(chineseSizes).find(([,n])=>n===value)?.[0] ?? String(value) : String(value)
      }
    }
    fill(initial)
    if (!key) input('scope').value='global'
    const preview=document.createElement('style')
    dialog.append(preview)
    const error=form.querySelector('output')!
    let chosen=false
    function changes() {
      const next:Partial<Typography>={}
      for (const name of Object.keys(academic) as (keyof Typography)[]) {
        if (name==='striped') continue
        const el=input(name)
        const value=typeof academic[name]==='boolean' ? el.checked : name==='size'||name==='cellSize'
          ? chineseSizes[el.value as keyof typeof chineseSizes] ?? Number(el.value)
          : typeof academic[name]==='number' ? Number(el.value) : el.value
        if (name==='tableStyle' ? chosen : value!==initial[name]) Object.assign(next,{[name]:value})
      }
      const valid=typography(initial,next)
      if (Object.entries(next).some(([k,v])=>valid[k as keyof Typography]!==v)) throw Error('请检查字体名称、字号及间距')
      return next
    }
    form.oninput=event=>{
      try {
        if (event.target===table) chosen=true
        input('tablePercent').disabled=input('tableMode').value!=='percent'
        input('tablePoints').disabled=input('tableMode').value!=='fixed'
        if (!chosen && source<0) table.value=input('editorMode').value==='professional'?'grid':'native'
        const style=typography(initial,changes(),{tableStyle:table.value})
        const native=style.editorMode==='native' && style.exportMode!=='professional'
        form.querySelector<HTMLElement>('.professional')!.hidden=native
        preview.textContent = native ? tableCss(style,'.ic-type-preview',true) : documentCss(style,'.ic-type-preview',true)
        error.textContent=''
      } catch(e) { error.textContent=(e as Error).message }
    }
    const write = (work:()=>void) => {
      const submit = () => {
        if (this.disposed || this.dialog !== dialog || !dialog.open) return
        if (key !== this.key() || !equal(original,capture(key))) throw Error('文稿或排版已变动，请重新打开设置')
        work()
        original = capture(key)
      }
      const failed = (e:unknown) => { error.textContent = (e as Error).message }
      if (navigator.locks) void exclusiveTypography(submit).catch(failed)
      else try { submit() } catch(e) { failed(e) }
    }
    const apply=(reset:boolean)=>write(()=>{
      try {
        const scope=input('scope').value
        if (key!==this.key() || (!key && scope!=='global')) throw Error('请先保存当前文档并重新打开设置')
        const target=targetKey(key,scope as 'global'|'folder'|'doc')
        const next = reset ? null : changes()
        const displayChanged = !reset && display.value!==priorDisplay
        if (!displayChanged || !next || Object.keys(next).length) {
          if (scope==='doc' && documentEdit) documentEdit.apply({typography:next})
          else if (!next) localStorage.removeItem(target)
          else localStorage.setItem(target,JSON.stringify(savedTypography(read(target),next)))
          this.refresh()
        }
        if (displayChanged) {
          localStorage.setItem(displayKey,display.value)
          this.setDisplay(defaultDisplay())
        }
        dialog.close()
      } catch(e) { error.textContent=(e as Error).message }
    })
    form.onsubmit=e=>{e.preventDefault();apply(false)}
    const preset=form.querySelector<HTMLSelectElement>('select[name=preset]')!
    for (const {id,label} of documentPresets) preset.add(new Option(label,id))
    for (const name of templates().keys()) preset.add(new Option(name,'user:'+name))
    preset.onchange=()=>{
      const name=preset.value.startsWith('user:') ? preset.value.slice(5) : ''
      input('templateName').value=name
      input('deletePreset').disabled=!name
      const item=documentPresets.find(p=>p.id===preset.value)
      chosen=!!preset.value
      fill(name ? templates().get(name) ?? initial : item ? typography(academic,item.type) : initial)
      form.dispatchEvent(new Event('input'))
    }
    input('savePreset').onclick=()=>write(()=>{
      try {
        const name=input('templateName').value.trim()
        const items=templates()
        if (!name || items.has(name)) throw Error('请输入新的模板名称')
        items.set(name,typography(initial,changes()))
        localStorage.setItem(templatesKey,JSON.stringify(Object.fromEntries(items)))
        preset.add(new Option(name,'user:'+name))
        preset.value='user:'+name
        input('deletePreset').disabled=false
        error.textContent=''
      } catch(e) { error.textContent=(e as Error).message }
    })
    input('deletePreset').onclick=()=>write(()=>{
      if (!preset.value.startsWith('user:')) return
      const items=templates()
      items.delete(preset.value.slice(5))
      localStorage.setItem(templatesKey,JSON.stringify(Object.fromEntries(items)))
      preset.remove(preset.selectedIndex)
      preset.value=''
      preset.dispatchEvent(new Event('change'))
    })
    const buttons=form.querySelectorAll<HTMLButtonElement>('footer button')
    buttons[0].onclick=()=>dialog.close()
    buttons[1].onclick=()=>apply(true)
    dialog.onclose = () => { dialog.remove(); if (this.dialog === dialog) this.dialog = undefined }
    form.querySelector('table')!.innerHTML='<thead><tr><th>时间</th><th>数据</th></tr></thead><tbody><tr><td>周一</td><td>10.00</td></tr><tr><td>周二</td><td>12.50</td></tr></tbody>'
    document.body.append(dialog)
    form.dispatchEvent(new Event('input'))
    dialog.showModal()
  }
}
