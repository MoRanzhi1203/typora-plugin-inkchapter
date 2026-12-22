import type { ImageChange, ImageLayout } from '../image-management/image-properties'

/** One selection, one source lease. Nothing in this view serializes editor DOM. */
export interface ImageEditSession {
  editCaption?(): boolean
  layout: ImageLayout
  name: string
  caption?: string
  fallback?: string
  markdown: string
  current(): boolean
  writable(): boolean
  commit(change: ImageChange, active: () => boolean): Promise<void>
  resource(): { lines: string[]; location?: string; local?: boolean; library?: boolean; canPickLibrary?: boolean }
  reveal(): void
  pick(library: boolean): Promise<string | null>
  conversions: { label: string; run(): void }[]
}

type Unit = '%' | 'px'
type Panel = 'width' | 'align' | 'name' | 'replace' | 'info'
const numberText = (n: number) => String(Math.round(n * 100) / 100)
export function imageWidthIn(pixels: number, basis: number, unit: Unit): string {
  if (!(basis > 0 && pixels > 0)) return ''
  return numberText(unit === '%' ? pixels * 100 / basis : pixels) + unit
}

function basisOf(img: HTMLImageElement): number {
  const block = img.closest<HTMLElement>('p,figure,.md-htmlblock,#write')
  if (!block) return 0
  const style = getComputedStyle(block)
  return Math.max(0, block.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0))
}

const alignment = [['', '默认对齐'], ['left', '左对齐'], ['center', '居中'], ['right', '右对齐']] as const
const paths: Record<string,string> = {
  default: 'M3 4h14M3 8h10M3 12h14M3 16h10',
  left: 'M3 3v14M6 6h11v3H6zM6 12h7v3H6z',
  center: 'M10 2v3m0 4v3m0 3v3M3 5h14v4H3zM6 12h8v3H6z',
  right: 'M17 3v14M3 6h11v3H3zM7 12h7v3H7z',
  name: 'M4 13l9-9 3 3-9 9-4 1zM11 6l3 3',
  border: 'M3 3h14v14H3z', replace: 'M3 6h14l-3-3m3 11H3l3 3',
  reset: 'M3 4v5h5M3 9a7 7 0 1 1 1 5', info: 'M10 3a7 7 0 1 1 0 14 7 7 0 0 1 0-14M10 9v5m0-8v.5',
  folder: 'M2 5h6l2 2h8v9H2z', copy: 'M7 7h10v10H7zM4 13H3V3h10v1',
  transfer: 'M10 2v11m-4-4 4 4 4-4M3 14v3h14v-3',
}
export function imageIcon(icon: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg')
  svg.setAttribute('viewBox','0 0 20 20')
  svg.setAttribute('aria-hidden','true')
  const line = document.createElementNS(svg.namespaceURI,'path')
  line.setAttribute('d',paths[icon || 'default'] || paths.transfer)
  svg.append(line)
  return svg
}
function button(label: string, run: () => void, icon?: string) {
  const b = document.createElement('button')
  b.type = 'button'
  b.title = label
  b.setAttribute('aria-label',label)
  if (icon !== undefined) b.append(imageIcon(icon))
  else b.textContent = label
  b.onclick = e => { e.preventDefault(); e.stopPropagation(); run() }
  return b
}

export class ImageEditSurface {
  private readonly tools = document.createElement('div')
  private readonly ring = document.createElement('div')
  private readonly grip = button('拖动角点等比缩放', () => {})
  private readonly widthButton = button('显示宽度', () => this.open('width'))
  private readonly panel = document.createElement('div')
  private readonly error = document.createElement('output')
  private preview?: Animation
  private draft?: ImageChange
  private dragging = false
  private sliding = false
  private composing = false
  private busy = false
  private disposed = false
  private invalid = false
  private epoch = 0
  private mode?: Panel
  private caption?: HTMLElement
  private readonly events = new AbortController()
  private resize?: ResizeObserver

  constructor(private readonly img: HTMLImageElement, private readonly bar: HTMLElement,
    private readonly session: ImageEditSession, private readonly reposition: () => void,
    private readonly dismiss: () => void, private readonly feedback: (msg:string) => void,
    private readonly copy: (label:string,text:string) => void) {
    const {signal} = this.events
    this.widthButton.removeAttribute('title')
    this.tools.className = 'ic-image-tools'
    this.widthButton.dataset.action = 'image-width'
    this.widthButton.setAttribute('aria-haspopup','dialog')
    this.tools.append(this.widthButton)
    const group = document.createElement('div')
    group.className = 'ic-image-align'
    for (const [value,label] of alignment) {
      const b = button(label, () => this.apply({align:value}),value)
      b.dataset.align = value
      b.setAttribute('aria-pressed',String(value === session.layout.align))
      group.append(b)
    }
    const compact = button('图片对齐',()=>this.open('align'),session.layout.align)
    compact.dataset.action = 'image-align'
    this.tools.append(group, compact)
    this.panel.className = 'ic-image-panel'
    this.panel.hidden = true
    this.panel.setAttribute('role','dialog')
    this.error.setAttribute('aria-live','polite')
    this.grip.className = 'inkchapter-image-grip'
    this.grip.textContent = ''
    this.grip.tabIndex = -1
    bar.prepend(this.tools)
    this.ring.className = 'ic-image-selection'
    bar.append(this.ring, this.panel, this.grip)
    this.readout()
    this.bindGrip()
    this.panel.addEventListener('compositionstart',()=>{ this.composing = true })
    this.panel.addEventListener('compositionend',()=>{ this.composing = false })
    this.panel.onkeydown = e => {
      if (e.isComposing || this.composing) { e.stopPropagation(); return }
      if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
        e.preventDefault(); this.finish()
      }
      if (e.key !== 'Escape') e.stopPropagation()
    }
    // A preview is a presentation animation, never an inline style or source attribute.
    const cancel = (event:Event) => { if (!(event.target instanceof Node && this.panel.contains(event.target)) && (this.preview || this.dragging)) this.close() }
    window.addEventListener('beforeprint',cancel,{signal})
    window.addEventListener('blur',cancel,{signal})
    document.addEventListener('copy',cancel,{capture:true,signal})
    if (typeof ResizeObserver !== 'undefined') {
      this.resize = new ResizeObserver(() => { if (!this.disposed) reposition() })
      this.resize.observe(img)
      if (img.parentElement) this.resize.observe(img.parentElement)
    }
  }

  private readout(width = this.session.layout.width) {
    const text = width || '自适应'
    if (text !== this.widthButton.textContent) this.widthButton.textContent = text
  }

  get slidingWidth(): boolean { return this.sliding }

  private paint(width:string) {
    this.preview?.cancel()
    this.preview = undefined
    this.draft = { width }
    this.readout(width)
    if (width && this.img.animate) {
      const value = {width, height:'auto', maxWidth:'100%'}
      this.preview = this.img.animate([value,value], {duration:1,fill:'both'})
    }
    this.reposition()
  }

  private bindGrip() {
    const grip = this.grip
    grip.onpointerdown = start => {
      if (start.button || !start.isPrimary || !this.session.writable() || this.busy) return
      start.preventDefault(); start.stopPropagation()
      this.close()
      const basis = basisOf(this.img), rect = this.img.getBoundingClientRect()
      if (!basis || !rect.width) return
      const {width,align} = this.session.layout
      const unit = width.endsWith('%') ? '%' : 'px'
      grip.setPointerCapture(start.pointerId)
      this.dragging = true
      grip.onpointermove = e => {
        if (!this.dragging || e.pointerId !== start.pointerId) return
        const dx = e.clientX - start.clientX
        if (Math.abs(dx) < 2) { this.paint(''); this.draft = undefined; this.readout(); return }
        const pixels = Math.min(basis,Math.max(1,rect.width + dx * (align === 'right' ? -1 : align === 'left' ? 1 : 2)))
        this.paint(unit === '%' ? Math.max(1, Math.round(pixels*100/basis))+'%' : Math.round(pixels)+'px')
      }
      grip.onpointerup = e => {
        if (this.dragging && e.pointerId === start.pointerId) { this.dragging = false; this.finish() }
      }
      grip.onpointercancel = grip.onlostpointercapture = () => { if (this.dragging) this.close() }
    }
  }

  private showError(message: string) {
    if (this.disposed) return
    if (this.mode) { this.error.textContent = message; this.reposition() }
    else this.feedback(message)
  }

  private async apply(change: ImageChange) {
    if (this.busy || this.composing || this.disposed) return
    if (!this.session.writable()) { this.close(); this.feedback('文档已锁定或发生变化，请重新选择'); return }
    const {layout,name,caption} = this.session
    if (Object.entries(change).every(([key,value]) => key === 'alt' ? value === name && (caption == null || caption === name)
        : key !== 'src' && value === layout[key as keyof ImageLayout])) { this.close(); return }
    const token = ++this.epoch
    const live = () => !this.disposed && token === this.epoch
    this.busy = true
    this.preview?.cancel(); this.preview = undefined
    try {
      await this.session.commit(change,live)
      if (live()) this.dismiss()
    } catch (e) {
      if (live()) { this.readout(); this.showError((e as Error).message) }
    } finally { if (live()) this.busy = false }
  }

  finish(): boolean {
    if (this.composing || this.busy) return false
    if (this.invalid) { this.showError('请先修正输入，或按 Esc 取消'); return false }
    if (this.draft) { void this.apply(this.draft); return false }
    this.close()
    return true
  }

  close() {
    this.epoch++
    this.preview?.cancel(); this.preview = undefined
    this.sliding = this.dragging = this.invalid = this.composing = this.busy = false
    this.grip.onpointermove = this.grip.onpointerup = null
    this.grip.onpointercancel = this.grip.onlostpointercapture = null
    this.draft = this.mode = this.caption = undefined
    this.error.textContent = ''
    this.panel.hidden = true
    this.panel.replaceChildren()
    this.widthButton.setAttribute('aria-expanded','false')
    this.readout()
  }

  dispose() {
    this.disposed = true
    this.events.abort()
    this.resize?.disconnect()
    this.close()
    this.ring.remove(); this.tools.remove(); this.grip.remove(); this.panel.remove()
  }

  escape(): boolean {
    if (!this.mode && !this.dragging) return false
    this.close(); this.widthButton.focus({preventScroll:true})
    return true
  }

  open(mode: Panel, caption?: HTMLElement) {
    if (this.composing || this.busy) return
    if (mode === 'name' && this.session.editCaption?.()) return
    if (mode === 'name' && this.mode === 'name') {
      if (caption) this.close()
      else this.panel.querySelector('input')?.focus({preventScroll:true})
      return
    }
    const same = this.mode === mode
    if (!this.finish() || same) return
    if (mode !== 'info' && !this.session.writable()) { this.feedback('图片暂不可编辑'); return }
    this.mode = mode
    this.caption = caption
    const panel = this.panel
    panel.dataset.panel = mode
    panel.hidden = false
    panel.setAttribute('aria-label', {width:'显示宽度',name:'编辑图片名称',align:'图片对齐',replace:'替换当前图片',info:'资源信息'}[mode])
    if (mode === 'width') this.widthPanel()
    if (mode === 'align') for (const [value,label] of alignment) {
      const item = button(label,()=>this.apply({align:value}),value)
      item.append(label); item.setAttribute('aria-pressed',String(value === this.session.layout.align)); panel.append(item)
    }
    if (mode === 'name' || mode === 'replace') this.textPanel(mode)
    if (mode === 'info') {
      const data = this.session.resource()
      for (const text of data.lines) {
        const row = document.createElement('div'); row.textContent = text; row.title = text; panel.append(row)
      }
      if (data.location) {
        const location = data.location
        const b = button(location,()=>this.copy('资源位置',location))
        b.title = location + ' · 点击复制'; panel.append(b)
      }
    }
    panel.append(this.error)
    this.reposition()
    const input = panel.querySelector('input')
    input?.focus({preventScroll:true}); input?.select()
  }

  private widthPanel() {
    const row = document.createElement('div'); row.className = 'ic-image-row'
    this.widthButton.setAttribute('aria-expanded','true')
    const field = document.createElement('input')
    field.name = 'width'; field.inputMode = 'decimal'; field.setAttribute('aria-label','宽度数值')
    field.placeholder = '自适应'
    const range = document.createElement('input'); range.type = 'range'; range.min = '1'; range.max = '100'
    range.step = 'any' // Preserve fractional typed widths; drag in whole percentages.
    range.setAttribute('aria-label','按正文宽度缩放')
    const position = (value:number) => (value - Number(range.min)) / (Number(range.max) - Number(range.min)) * 100 + '%'
    const adaptive = button('自适应',()=>this.apply({width:''}))
    adaptive.dataset.width = ''
    const presets = document.createElement('div'); presets.className = 'ic-image-row ic-image-presets'
    let unit: Unit = this.session.layout.width.endsWith('px') ? 'px' : '%'
    const sync = (width:string, writeField = true) => {
      this.invalid = false; this.error.textContent = ''
      if (writeField) field.value = width.replace(/(px|%)$/,'')
      for (const b of Array.from(row.querySelectorAll<HTMLButtonElement>('button[data-unit]'))) b.setAttribute('aria-pressed', String(b.dataset.unit === unit))
      adaptive.setAttribute('aria-pressed',String(!width))
      for (const b of Array.from(presets.querySelectorAll('button'))) b.setAttribute('aria-pressed',String(b.dataset.width === width))
      const basis = basisOf(this.img)
      range.value = width.endsWith('%') ? width.slice(0,-1) : String(basis ? (width.endsWith('px') ? parseFloat(width) : this.img.getBoundingClientRect().width) * 100 / basis : 100)
      range.style.setProperty('--ic-progress',position(range.valueAsNumber))
    }
    row.append(adaptive,field)
    for (const next of ['%','px'] as const) {
      const b = button(next,()=>{
        if (next === unit || this.invalid) return
        const val = imageWidthIn(this.img.getBoundingClientRect().width,basisOf(this.img),next)
        if (!val || parseFloat(val)<1 || parseFloat(val)>(next==='%'?100:9999)) { this.showError('当前宽度无法无损换算'); return }
        unit = next; sync(val)
        // Unit changes alone never turn adaptive sizing into a fixed width.
        if (this.draft || this.session.layout.width) this.paint(val)
      }); b.dataset.unit = next; row.append(b)
    }
    row.append(button('确定',()=>this.finish()))
    for (const percent of [1,25,50,75,100]) {
      const width = percent + '%'
      const b = button(width,()=>this.apply({width}))
      b.dataset.width = width
      b.style.left = position(percent)
      presets.append(b)
    }
    field.oninput = () => {
      const value = field.value.trim()
      if (!/^\d{1,4}(?:\.\d{1,2})?$/.test(value) || +value<1 || +value>(unit==='%'?100:9999)) {
        this.invalid = true; this.showError(unit==='%'?'请输入 1–100 的百分比':'请输入 1–9999 的像素值'); return
      }
      const width = numberText(+value) + unit
      sync(width,false); this.paint(width)
    }
    const releaseSlider = () => {
      if (!this.sliding) return
      this.sliding = false
      this.reposition()
    }
    range.oninput = () => {
      this.sliding = true
      const percent = Math.round(range.valueAsNumber)
      const width = unit==='%' ? percent+'%' : Math.max(1,Math.round(basisOf(this.img)*percent/100))+'px'
      sync(width); this.paint(width)
    }
    // Returning to the starting value can end the drag without a change event.
    range.onpointerup = range.onlostpointercapture = releaseSlider
    range.onchange = () => { releaseSlider(); this.finish() }
    range.onpointercancel = () => this.close()
    this.panel.append(row,range,presets); sync(this.session.layout.width)
  }

  private textPanel(mode: 'name' | 'replace') {
    const field = document.createElement('input'), name = mode === 'name'
    const row = document.createElement('div'); row.className = 'ic-image-row'
    field.name = name ? 'alt' : 'src'; field.value = name ? this.session.name : ''
    field.placeholder = name ? '图片名称（不含编号）' : '图片路径或 HTTP(S) 地址'
    field.setAttribute('aria-label',field.placeholder)
    const change = () => {
      this.error.textContent = ''
      this.invalid = !name && (!field.value.trim() || /^data:/i.test(field.value.trim()))
      this.draft = name ? {alt:field.value.trim()} : {src:field.value.trim()}
      if (this.invalid) this.showError('请输入有效路径或链接')
    }
    field.oninput = change
    if (!name) field.onpaste = e => {
      if (/^data:/i.test(e.clipboardData?.getData('text/plain').trim() || '')) {
        e.preventDefault(); this.showError('请选择文件，不要粘贴内嵌数据')
      }
    }
    const confirm = button('确定',()=>{change(); this.finish()})
    row.append(field)
    if (!name) row.append(confirm)
    this.panel.append(row)
    const actions = document.createElement('div'); actions.className='ic-image-row'
    if (name) {
      const caption = this.session.caption
      if (caption != null && caption.trim() !== this.session.name.trim()) {
        const conflict = document.createElement('div'); conflict.textContent='已有题注：'+caption; conflict.title=caption
        this.panel.append(conflict)
        actions.append(button('使用引用名称',()=>this.apply({alt:this.session.name})),button('使用题注',()=>this.apply({alt:caption})))
      }
      if (this.session.fallback) {
        if (this.session.name !== this.session.fallback) actions.append(button('恢复替代文字',()=>this.apply({alt:''})))
      } else if (this.session.name || caption) actions.append(button('清除名称',()=>this.apply({alt:''})))
    } else {
      const pick = async (library:boolean) => {
        if (this.busy) return
        const token = ++this.epoch
        this.busy = true
        try {
          const selected = await this.session.pick(library)
          if (token !== this.epoch || this.disposed || !selected) return
          if (!this.session.current()) { this.dismiss(); return }
          field.value = selected; change(); field.focus()
        } catch { if (token === this.epoch) this.showError('文件选择失败') }
        finally { if (token === this.epoch) this.busy = false }
      }
      actions.append(button('选择本地图片…',()=>void pick(false)))
      if (this.session.resource().canPickLibrary) actions.append(button('从图库选择…',()=>void pick(true)))
    }
    actions.append(button('取消',()=>this.close()))
    if (name) actions.append(confirm)
    this.panel.append(actions)
  }

  menu(add:(label:string,run:()=>void,icon:string,checked?:boolean)=>void) {
    const s = this.session, l = s.layout, info = s.resource()
    if (s.writable()) {
      add('编辑图片名称',()=>this.open('name'),'name')
      add('图片边框',()=>this.apply({border:!l.border}),'border',l.border)
      add('替换当前图片…',()=>this.open('replace'),'replace')
      if (l.width || l.align || l.border) add('恢复默认排版',()=>this.apply({width:'',align:'',border:false}),'reset')
    }
    add('资源信息',()=>this.open('info'),'info')
    if (info.local) add(info.library?'在图库中查看':'打开所在目录',()=>s.reveal(),'folder')
    if (s.writable() && (info.local || !info.location)) for (const item of s.conversions) add(item.label,item.run,'transfer')
  }

  position(rect: DOMRect, editor: {left:number;right:number;top:number;bottom:number}) {
    const left = Math.max(editor.left,4), right = Math.min(editor.right,innerWidth-4)
    const top = Math.max(editor.top,6), bottom = Math.min(editor.bottom,innerHeight-8)
    const reverse = this.session.layout.align === 'right'
    const x = reverse ? rect.left : rect.right
    const ring = this.ring
    ring.style.left = rect.left+'px'; ring.style.top = rect.top+'px'
    ring.style.width = rect.width+'px'; ring.style.height = rect.height+'px'
    ring.style.clipPath = 'inset('+ [Math.max(0,top-rect.top),Math.max(0,rect.right-right),Math.max(0,rect.bottom-bottom),Math.max(0,left-rect.left)].map(n=>n+'px').join(' ')+')'
    const grip = this.grip
    grip.hidden = !this.img.naturalWidth || !this.session.writable() || x < left || x > right || rect.bottom < top || rect.bottom > bottom
    grip.style.left = (x-6)+'px'; grip.style.top = (rect.bottom-6)+'px'
    grip.style.cursor = reverse ? 'nesw-resize' : 'nwse-resize'
    if (this.mode && !this.sliding) positionImagePanel(this.panel,this.caption?.isConnected ? this.caption : this.bar,editor,!!this.caption)
  }
}

export function positionImagePanel(panel: HTMLElement, anchor: HTMLElement,
  editor: {left:number;right:number;top:number;bottom:number}, inline = false) {
  const r = anchor.getBoundingClientRect()
  const left = Math.max(6,editor.left+4), right = Math.min(innerWidth-6,editor.right-4)
  const top = Math.max(6,editor.top+4), bottom = Math.min(innerHeight-8,editor.bottom-4)
  panel.style.maxWidth = Math.max(1,right-left)+'px'
  const w = panel.offsetWidth
  const below = bottom-r.bottom-5, above = r.top-top-5
  const side = Math.max(right-r.right,r.left-left) >= w+6 && Math.max(above,below)<panel.scrollHeight
  panel.style.maxHeight = Math.max(1,side || inline ? bottom-top : Math.max(above,below))+'px'
  const h = panel.offsetHeight
  const x = inline ? r.left+(r.width-w)/2 : side ? (right-r.right>=w+6 ? r.right+5 : r.left-w-5) : r.right-w
  const y = side && !inline ? r.top : (below>=h || below>=above) ? r.bottom+5 : r.top-h-5
  panel.style.left = Math.round(Math.max(left,Math.min(right-w,x)))+'px'
  panel.style.top = Math.round(Math.max(top,Math.min(bottom-h,y)))+'px'
}
