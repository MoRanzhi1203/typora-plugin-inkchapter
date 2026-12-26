import type { ObjectMode } from './object-links'
import type { ObjectChange } from './object-management'

export const captionTitles = { figure:'编辑图名', table:'编辑表名', code:'编辑代码片段名' }
interface Options {
  anchor: HTMLElement
  kind: keyof typeof captionTitles
  name: string
  mode: ObjectMode
  number: string
  current(): boolean
  apply(change: Extract<ObjectChange,{action:'edit'}>): void
}

const errors: Record<string,string> = {
  NUMBER_REQUIRED:'请输入有效编号，如 2-1。', NAME_REQUIRED:'无编号时需要保留名称。',
  REFERENCED:'已有引用需要此编号或名称，请先调整引用。',
  NUMBER_CONFLICT:'此编号与同一范围内的其他对象重复。',
  RICH_CAPTION:'题注包含其他格式，请在源码模式下修改。',
}

/** One transient editor per renderer. Hold the original version through confirmation. */
export class CaptionPopover {
  private dismiss?: (restore?:boolean) => void
  close() { this.dismiss?.() }

  open(options:Options) {
    this.close()
    const { anchor, kind } = options
    if (!anchor.isConnected || !options.current()) return
    const panel = document.createElement('div')
    panel.className = 'ic-caption-popover'
    panel.setAttribute('role','dialog')
    panel.setAttribute('aria-label',captionTitles[kind])
    panel.dataset.inkchapterCaptionDialog = panel.dataset.inkchapterUi = panel.dataset.inkchapterUiRoot = 'true'
    panel.innerHTML = '<strong></strong><input aria-label="名称" maxlength="256" data-inkchapter-ui-input="true">' +
      '<div role="group" aria-label="编号方式"><button value="auto">自动编号</button><button value="manual">固定编号</button><button value="none">无编号</button></div>' +
      '<input aria-label="固定编号" placeholder="固定编号，如 2-1" maxlength="40" data-inkchapter-ui-input="true">' +
      '<output role="status"></output><footer><button>清除名称</button><button>取消</button><button>确定</button></footer>'
    panel.querySelector('strong')!.textContent = captionTitles[kind]
    const [name, number] = Array.from(panel.querySelectorAll('input'))
    const [clear, cancel, confirm] = Array.from(panel.querySelectorAll<HTMLButtonElement>('footer button'))
    const choices = Array.from(panel.querySelectorAll<HTMLButtonElement>('[role=group] button'))
    const message = panel.querySelector('output')!
    const controller = new AbortController(), { signal } = controller
    let composing = false, done = false, mode = options.mode
    const close = this.dismiss = (restore = false) => {
      if (done) return
      done = true
      this.dismiss = undefined
      controller.abort(); observer.disconnect(); panel.remove()
      if (restore && anchor.isConnected) anchor.focus({ preventScroll:true })
    }
    const position = () => {
      if (!anchor.isConnected || document.body.classList.contains('typora-sourceview-on')) return close()
      const rect = anchor.getBoundingClientRect()
      const bounds = document.getElementById('content')?.getBoundingClientRect()
      const left = Math.max(8,(bounds?.left ?? 0)+8), top = Math.max(8,(bounds?.top ?? 0)+8)
      const right = Math.min(innerWidth,bounds?.right ?? innerWidth)-8, bottom = Math.min(innerHeight,bounds?.bottom ?? innerHeight)-8
      panel.style.maxWidth = Math.max(0,right-left)+'px'
      panel.style.maxHeight = Math.max(0,bottom-top)+'px'
      const height = panel.offsetHeight
      const y = rect.bottom+6+height <= bottom ? rect.bottom+6 : rect.top-height-6
      panel.style.left = Math.max(left,Math.min(right-panel.offsetWidth,rect.left+(rect.width-panel.offsetWidth)/2))+'px'
      panel.style.top = Math.max(top,Math.min(bottom-height,y))+'px'
    }
    const observer = new MutationObserver(position)
    observer.observe(document.body,{attributes:true,attributeFilter:['class']})
    const choose = (next:ObjectMode) => {
      mode = next
      number.hidden = mode !== 'manual'
      for (const b of choices) b.setAttribute('aria-pressed',String(mode === b.value))
      message.textContent = ''; position()
    }
    const submit = () => {
      if (done || composing) return
      try {
        if (!options.current() || !anchor.isConnected) throw Error('STALE_OBJECT')
        options.apply({action:'edit',name:name.value.trim(),mode,number:number.value.trim()})
        close(true)
      } catch (error) {
        message.textContent = errors[(error as Error).message] ?? '无法核对对象或文档版本，请重新选择。'
        position()
      }
    }
    for (const button of choices) button.onclick = () => {
      choose(button.value as ObjectMode)
      if (!number.hidden) { number.focus(); number.select() }
    }
    name.value = options.name; number.value = options.number
    clear.onclick = () => { name.value = ''; name.focus() }
    cancel.onclick = () => close(true); confirm.onclick = submit
    panel.addEventListener('compositionstart',() => { composing = true })
    panel.addEventListener('compositionend',() => { composing = false })
    panel.onkeydown = event => {
      event.stopPropagation()
      if (composing || event.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') { event.preventDefault(); close(true) }
      if (event.key === 'Enter' && event.target instanceof HTMLInputElement) { event.preventDefault(); submit() }
      if (event.key === 'Tab') {
        const from = event.shiftKey ? name : confirm, to = event.shiftKey ? confirm : name
        if (event.target === from) { event.preventDefault(); to.focus() }
      }
    }
    window.addEventListener('pointerdown',e => { if (!e.composedPath().includes(panel)) close() },{capture:true,signal})
    window.addEventListener('resize',position,{signal})
    window.addEventListener('scroll',position,{signal,capture:true})
    window.addEventListener('pagehide',() => close(),{signal})
    document.body.append(panel)
    choose(mode); name.focus({preventScroll:true}); name.select()
  }
}
