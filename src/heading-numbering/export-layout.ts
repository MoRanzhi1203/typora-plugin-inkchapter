import { randomBytes } from 'crypto'
import { CapabilityError } from '../core/capability-registry'
import { canOpenDialog } from '../utils/ui-interaction'
type Options = Record<string, unknown>
interface Bridge { loadExportOption(input: Options): Options }
export const layoutDefaults = {
  width: 1200, scale: 2, horizontal: 48, vertical: 40, paper: 'A4', landscape: false,
  margin: 25, background: 'inherit', caption: 87.5, gap: 6, group: 16,
  bodyWidth: 0, bodyFont: 0,
}
export type Layout = typeof layoutDefaults
const paperSizes: Record<string, number[]> = { A4: [210, 297], A3: [297, 420], Letter: [215.9, 279.4] }
const bounds = {
  width: [400, 3200], scale: [1, 3], horizontal: [0, 160], vertical: [0, 240], margin: [5, 60],
  caption: [70, 120], gap: [0, 24], group: [8, 64],
  bodyWidth: [0, 390], bodyFont: [0, 24],
}
export function checkedLayout(input: Layout): Layout {
  const value = { ...layoutDefaults, ...input }
  for (const [key, [min, max]] of Object.entries(bounds)) {
    const n = value[key as keyof Layout]
    if (typeof n !== 'number' || !Number.isInteger(key==='caption'?n*2:n) || n < min || n > max) throw Error('排版数值超出范围')
  }
  if (typeof value.landscape !== 'boolean' || typeof value.background !== 'string' || !['inherit','light','dark'].includes(value.background) ||
    typeof value.paper !== 'string' || !Object.hasOwn(paperSizes, value.paper) || value.group <= value.gap ||
    value.width - 2 * value.horizontal < 300 || (value.bodyWidth && value.bodyWidth < 60) ||
    (value.bodyFont && value.bodyFont < 8)) throw Error('请检查纸张、正文宽度及题注间距')
  return value
}

export function withLayout(options: Options, settings: Layout): Options {
  const p = checkedLayout(settings)
  const image = options.type === 'image'
  if (!image && options.type !== 'pdf') return options
  const size = [...paperSizes[p.paper]]
  if (p.landscape) size.reverse()
  const background = p.background === 'dark' ? 'background:#202124!important;color:#eee!important'
    : p.background === 'light' ? 'background:white!important;color:#222!important' : ''
  // Typora sets #write p to width:inherit. In a padded PNG page that inherits the
  // full canvas instead of its inner width and crops right-aligned images.
  const css = `
    ${image ? `html,body{${background}}` : `@page {size:${size[0]}mm ${size[1]}mm;margin:${p.margin}mm}`}
    html body.typora-export,html body{max-width:none!important;width:auto!important;margin:0!important;padding:0!important}
    html body #write{box-sizing:border-box!important;width:${image ? p.width + 'px' : '100%'}!important;max-width:${!image && p.bodyWidth ? p.bodyWidth+'mm' : 'none'}!important;
      ${image ? `zoom:${p.scale}!important;` : ''}
      ${!image && p.bodyFont ? `font-size:${p.bodyFont}pt!important;` : ''}
      padding:${image ? `${p.vertical}px ${p.horizontal}px` : '0'}!important;margin:0 auto!important}
    ${image ? 'html body #write > p{max-width:100%!important}' : ''}
    #write img,#write svg,#write figure,#write table{max-width:100%!important}
    #write pre,#write code,#write .CodeMirror-line{white-space:pre-wrap!important;overflow-wrap:anywhere}
    #write table{overflow-wrap:break-word;break-inside:auto}
    #write tr,#write .md-math-block{break-inside:avoid}
    #write :is(h1,h2,h3,h4,h5,h6){break-after:avoid}
    ${p.caption===layoutDefaults.caption?'':`#write [role=caption]{font-size:${p.caption}%!important}`}
    #write [role=caption][style*="break-before"]{margin-block:${p.gap}px ${p.group}px!important}
    #write [role=caption][style*="break-after"]{margin-block:${p.group}px ${p.gap}px!important}
  `
  return { ...options, extraCss: `${options.extraCss ?? ''}\n${css}`,
    ...image ? { imageWidth: p.width * p.scale, inkchapterSnapshot: true, inkchapterScale: p.scale, useThemeFontSize: true }
      : { paper: 'custom', 'paper.custom': size } }
}

const layoutKey = 'inkchapter.layout'
const pngOnly = new Set(['width','scale','horizontal','vertical','background'])
const pdfOnly = new Set(['paper','landscape','margin','bodyWidth','bodyFont'])
function decode(raw:string | null): Layout | null {
  if (raw === null) return null
  try {
    if (raw.length > 8192) throw Error()
    const data = JSON.parse(raw)
    if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(k=>!Object.hasOwn(layoutDefaults,k))) throw Error()
    return checkedLayout(data)
  } catch { throw new CapabilityError('CAPABILITY_UNAVAILABLE') }
}

export class ExportLayout {
  private once?: { key: string; settings: Layout }
  private dialog?: HTMLDialogElement
  constructor(private readonly key: () => string,
    private readonly enabled: (type: string) => boolean = () => true) {}

  private bound?: () => boolean
  available() { return this.bound?.() === true && (this.enabled('pdf') || this.enabled('image')) }
  private storageKey(key:string,scope:string) { return scope === 'document' ? layoutKey + ':' + key : layoutKey }
  private save(key:string,scope:string,settings:Layout | null) {
    if (scope === 'once') { this.once = settings ? { key,settings } : undefined; return }
    const target = this.storageKey(key,scope)
    if (settings) localStorage.setItem(target,JSON.stringify(settings))
    else localStorage.removeItem(target)
    this.once = undefined
  }
  private raw(key:string) {
    return { global:localStorage.getItem(layoutKey),document:localStorage.getItem(this.storageKey(key,'document')),
      once:this.once?.key === key ? this.once : undefined,pdf:this.enabled('pdf'),png:this.enabled('image') }
  }
  /** Keep pending one-shot settings private to their original editor. A read never consumes them. */
  preferences() {
    let previous: { key:string; generation:number; token:string; state:ReturnType<ExportLayout['raw']> } | undefined
    const sample = (key:string,generation:number,expected?:string) => {
      if (!this.available() || !key || key !== this.key()) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      const state = this.raw(key), prior = previous?.state
      if (!previous || previous.key !== key || previous.generation !== generation || prior?.once !== state.once ||
          prior?.global !== state.global || prior?.document !== state.document || prior?.png !== state.png || prior?.pdf !== state.pdf) {
        previous = { key,generation,state,token:randomBytes(16).toString('hex') }
      }
      if (expected !== undefined && previous.token !== expected) throw new CapabilityError('STALE_PLAN')
      return previous
    }
    const inspect = (key:string,generation:number,expected?:string) => {
      const { state,token } = sample(key,generation,expected)
      const global = decode(state.global), doc = decode(state.document), once = state.once?.settings ?? null
      return { status:'INSPECTED',configVersion:token,png:state.png,pdf:state.pdf,global,document:doc,once,
        effective:once ?? doc ?? global ?? layoutDefaults,defaults:layoutDefaults,bounds }
    }
    return { inspect,async lock<T>(work:()=>Promise<T>) { return navigator.locks.request(layoutKey,work) },
      commit:(file:string,generation:number,cmd:{ method?:string;target?:string;settings?:Options;configVersion?:string },shared:boolean,guard:()=>void) => {
        const { method,target,settings,configVersion } = cmd
        if (!target || !['once','global','document'].includes(target) || !configVersion ||
            (method === 'patch' ? !settings || !Object.keys(settings).length : method !== 'reset' || settings)) throw new CapabilityError('INVALID_REQUEST')
        if (target === 'global' && !shared) throw new CapabilityError('PERMISSION_DENIED')
        const before = inspect(file,generation,configVersion)
        for (const field of Object.keys(settings ?? {})) {
          if (!Object.hasOwn(layoutDefaults,field)) throw new CapabilityError('INVALID_REQUEST')
          if (!before.png && pngOnly.has(field) || !before.pdf && pdfOnly.has(field)) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
        }
        const initial = target === 'global' ? before.global : target === 'document' ? before.document ?? before.global : before.effective
        let next:Layout | null = null
        if (method === 'patch') {
          try { next = checkedLayout({ ...layoutDefaults,...initial,...settings }) } catch { throw new CapabilityError('INVALID_REQUEST') }
        }
        guard()
        sample(file,generation,configVersion)
        if (this.dialog?.open) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
        try {
          this.save(file,target,next)
          guard()
          const after = inspect(file,generation)
          if (JSON.stringify(after[target as 'global'|'document'|'once']) !== JSON.stringify(next) ||
              target !== 'once' && after.once !== null || target !== 'global' && JSON.stringify(after.global) !== JSON.stringify(before.global) ||
              target !== 'document' && JSON.stringify(after.document) !== JSON.stringify(before.document)) throw Error()
          return { ...after,status:before.configVersion === after.configVersion ? 'UNCHANGED' : 'PREFERENCE_VERIFIED' }
        } catch { throw new CapabilityError('READBACK_FAILED') }
      } }
  }

  current(): Layout | undefined {
    try {
      return decode(localStorage.getItem(this.storageKey(this.key(),'document')) ?? localStorage.getItem(layoutKey)) ?? undefined
    } catch { return undefined }
  }

  bind(bridge?: Bridge) {
    const original = bridge?.loadExportOption
    if (!bridge || !original) return () => this.dialog?.remove()
    const own = Object.getOwnPropertyDescriptor(bridge, 'loadExportOption')
    const wrapper = (input: Options) => {
      const options = original.call(bridge, input)
      if (!options || !['image', 'pdf'].includes(String(options.type)) || !this.enabled(String(options.type))) return options
      const settings = this.once?.key === this.key() ? this.once.settings : this.current()
      this.once = undefined
      return withLayout(options, settings ?? layoutDefaults)
    }
    bridge.loadExportOption = wrapper
    this.bound = () => bridge.loadExportOption === wrapper
    return () => {
      this.bound = undefined
      this.reset()
      if (bridge.loadExportOption !== wrapper) return
      if (own) Object.defineProperty(bridge, 'loadExportOption', own)
      else Reflect.deleteProperty(bridge, 'loadExportOption')
    }
  }

  reset() { this.dialog?.remove(); this.once = undefined }
  show() {
    if (this.dialog?.open) { this.dialog.focus(); return }
    if (!canOpenDialog()) return
    this.dialog?.remove()
    const key = this.key()
    const dialog = this.dialog = document.createElement('dialog')
    dialog.className = 'inkchapter-layout-dialog'
    dialog.dataset.inkchapterUiRoot = 'true'
    dialog.innerHTML = `<form><h3>题注与导出版式</h3>
      <fieldset><legend>PNG 长图</legend>
      <label>布局宽度 (px)<input name="width" type="number" list="ic-widths"></label>
      <datalist id="ic-widths">${[640,800,820,1000,1200,1600,1920,2400].map(n=>`<option value="${n}">`).join('')}</datalist>
      <span class="ic-pixel-width"></span>
      <label>输出倍率<select name="scale"><option value="1">1×</option><option value="2">2×</option><option value="3">3×</option></select></label>
      <label>左右边距 (px)<input type="number" name="horizontal"></label>
      <label>上下边距 (px)<input type="number" name="vertical"></label>
      <label>背景<select name="background"><option value="inherit">跟随主题</option><option value="light">浅色</option><option value="dark">深色</option></select></label></fieldset>
      <fieldset><legend>PDF 页面</legend><label>纸张<select name="paper"><option>A4</option><option>A3</option><option>Letter</option></select></label>
      <label>横向<input name="landscape" type="checkbox"></label><label>页边距 (mm)<input name="margin" type="number"></label>
      <label>正文最大宽度 (mm，0 自适应)<input type="number" name="bodyWidth" list="ic-width-mm"></label>
      <datalist id="ic-width-mm"><option value="0"><option value="140"><option value="160"><option value="190"><option value="300"></datalist>
      <label>正文字号 (pt，0 继承)<input type="number" name="bodyFont" list="ic-font-pt"></label>
      <datalist id="ic-font-pt"><option value="0"><option value="10">紧凑</option><option value="11">标准</option><option value="12">学术</option></datalist></fieldset>
      <fieldset><legend>题注</legend><label>字号 (%)<input name="caption" type="number" step=".5"></label>
      <label>对象间距 (px)<input name="gap" type="number"></label><label>组间距 (px)<input name="group" type="number"></label></fieldset>
      <label>应用范围<select name="scope"><option value="once">下次 PNG 或 PDF 导出</option><option value="document">当前文档</option><option value="global">全局默认</option></select></label>
      <output></output><footer><button type="button">取消</button><button type="submit">应用</button></footer></form>`
    const form = dialog.querySelector('form')!
    const groups = form.querySelectorAll('fieldset')
    if (!this.enabled('image')) groups[0].remove()
    if (!this.enabled('pdf')) groups[1].remove()
    const formats = [this.enabled('image') && 'PNG', this.enabled('pdf') && 'PDF'].filter(Boolean)
    form.querySelector('option[value=once]')!.textContent = '下次 ' + formats.join(' 或 ') + ' 导出'
    const original = this.raw(key)
    const value = this.current() ?? { ...layoutDefaults }
    for (const [name, val] of Object.entries(value)) {
      const input = form.elements.namedItem(name) as HTMLInputElement
      if (!input) continue
      if (typeof val === 'boolean') input.checked = val
      else input.value = String(val)
      if (input.type === 'number') {
        const [min, max] = bounds[name as keyof typeof bounds]
        input.min = String(min); input.max = String(max); input.required = true
      }
    }
    const dimensions=()=>{
      if (!this.enabled('image')) return
      const width=Number((form.elements.namedItem('width') as HTMLInputElement).value)
      const scale=Number((form.elements.namedItem('scale') as HTMLSelectElement).value)
      form.querySelector('.ic-pixel-width')!.textContent=`含边距 ${width} px × ${scale} = ${width*scale} px`
    }
    form.oninput=dimensions
    dimensions()
    const submit = () => {
      if (!dialog.open || this.dialog !== dialog) return
      try {
        const now = this.raw(key)
        if (original.once !== now.once || original.global !== now.global || original.document !== now.document) throw Error('版式已变化，请重新打开设置')
        if (key !== this.key()) throw Error('文档已切换，请重新打开设置')
        for (const [name, val] of Object.entries(value)) {
          const input = form.elements.namedItem(name) as HTMLInputElement
          if (input) Object.assign(value, { [name]: typeof val === 'boolean' ? input.checked :
            typeof val === 'number' ? Number(input.value) : input.value })
        }
        const settings = checkedLayout(value)
        const scope = new FormData(form).get('scope')
        if (scope === 'document' && !key) throw Error('请先保存文档')
        if (typeof scope !== 'string' || !['once','global','document'].includes(scope)) throw Error('请重新选择应用范围')
        this.save(key,scope,settings)
        dialog.close()
      } catch (err) { form.querySelector('output')!.textContent = (err as Error).message }
    }
    form.onsubmit = e => {
      e.preventDefault()
      if (navigator.locks) void navigator.locks.request(layoutKey,submit).catch(() => { form.querySelector('output')!.textContent = '无法取得版式写入锁' })
      else submit()
    }
    form.querySelector('button')!.onclick = () => dialog.close()
    dialog.onclose = () => { dialog.remove(); if (this.dialog === dialog) this.dialog = undefined }
    document.body.append(dialog)
    dialog.showModal()
  }
}
