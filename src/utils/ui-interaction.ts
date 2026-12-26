/** One renderer owns one decision surface. No native window interception. */
let current: { root:HTMLElement; owner:object; close:(restore:boolean)=>void } | undefined
export function canOpenDialog() {
  return !current && !document.querySelector('body.modal-open, #common-dialog.in, dialog[open], .ic-recovery:not([hidden])') &&
    document.visibilityState !== 'hidden' && (!document.defaultView || !foreground || foreground())
}
let foreground: (()=>boolean) | undefined
export function bindForeground(ready?:()=>boolean) { foreground = ready }
export function dismissDialog(owner?:object, restore=false) {
  if (current && (!owner || owner === current.owner || owner === current.root)) current.close(restore)
}
export function mountDialog(root:HTMLElement, owner:object, cancel:()=>void) {
  if (!canOpenDialog()) return false
  const previous = document.activeElement
  const editor = document.getElementById('write')
  root.dataset.inkchapterUiRoot = 'true'
  root.setAttribute('role','dialog'); root.setAttribute('aria-modal','true')
  const close = (restore:boolean) => {
    if (current?.root !== root) return
    current = undefined
    root.remove()
    if (restore && previous instanceof HTMLElement && previous.isConnected && editor === document.getElementById('write')) previous.focus({preventScroll:true})
    cancel()
  }
  current = { root,owner,close }
  root.onclick = event => { if (event.target === root) close(true) }
  root.onkeydown = event => {
    event.stopPropagation()
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape') { event.preventDefault(); close(true) }
    if (event.key !== 'Tab') return
    const items = Array.from(root.querySelectorAll<HTMLElement>('input,textarea,select,button,[tabindex]'))
      .filter(el => !el.matches(':disabled') && el.tabIndex >= 0 && !el.closest('[hidden]') && getComputedStyle(el).display !== 'none')
    const first = items[0], last = items[items.length-1]
    if (first && document.activeElement === (event.shiftKey ? first : last)) {
      event.preventDefault(); (event.shiftKey ? last : first).focus()
    }
  }
  document.body.append(root)
  queueMicrotask(() => {
    if (!root.isConnected) return
    root.setAttribute('aria-label',root.querySelector('.inkchapter-dialog-title,.inkchapter-caption-dialog__heading')?.textContent || '墨章')
    if (!root.contains(document.activeElement)) root.querySelector<HTMLElement>('button:not(:disabled)')?.focus({preventScroll:true})
  })
  return true
}

export function navigateMenu(menu:HTMLElement, selector:string, close:()=>void) {
  menu.setAttribute('role','menu')
  menu.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229) return
    const items = Array.from(menu.querySelectorAll<HTMLElement>(selector)).filter(el=>!el.matches(':disabled,[aria-disabled=true],[hidden]'))
    const i = items.indexOf(document.activeElement as HTMLElement)
    if (!items.length) return
    switch (event.key) {
      case 'Escape': close(); break
      case 'Home': items[0].focus(); break
      case 'End': items[items.length-1].focus(); break
      case 'ArrowDown': items[(i+1)%items.length].focus(); break
      case 'ArrowUp': items[(i<0?items.length-1:i+items.length-1)%items.length].focus(); break
      case 'Enter': case ' ': if (i<0) return; items[i].click(); break
      default: return
    }
    event.preventDefault(); event.stopPropagation()
  }
}

/** Delegation is limited to our chrome. Keep native titles on everything else. */
export function installHints() {
  const scope = '.inkchapter-content-toolbar,.inkchapter-doc-toolbar-ui,.ic-image-tools,.ic-image-panel,[data-inkchapter-outline-actions],.inkchapter-wb-tabs,.inkchapter-doc-navigator,.inkchapter-settings'
  let target:HTMLElement | undefined, tip:HTMLElement | undefined, saved:string | null = null
  let delay: ReturnType<typeof setTimeout> | undefined
  const clear = () => {
    clearTimeout(delay)
    target?.removeEventListener('blur',clear)
    if (target && saved !== null && !target.hasAttribute('title')) target.setAttribute('title',saved)
    target = undefined; saved = null; tip?.remove()
  }
  const enter = (event:Event) => {
    const el = event.target instanceof Element ? event.target.closest<HTMLElement>('button,[role=button]') : null
    if (!el || el === target || !el.closest(scope)) return
    clear()
    const text = el.title || el.getAttribute('aria-label')
    if (!text || text === el.textContent?.trim() || el.matches(':disabled')) return
    target = el; saved = el.getAttribute('title'); el.removeAttribute('title')
    el.addEventListener('blur',clear,{once:true})
    delay = setTimeout(() => {
      if (!el.isConnected || target !== el || el.title || (foreground && !foreground())) return clear()
      const rect = el.getBoundingClientRect()
      if (!rect.width || !rect.height) return clear()
      tip ??= document.createElement('div')
      tip.className = 'inkchapter-hint'; tip.dataset.inkchapterUiRoot = 'true'; tip.setAttribute('role','tooltip')
      tip.textContent = text; document.body.append(tip)
      const {width,height} = tip.getBoundingClientRect()
      tip.style.left = Math.max(6,Math.min(innerWidth-width-6,rect.left+(rect.width-width)/2))+'px'
      tip.style.top = Math.max(6,rect.bottom+height+12 > innerHeight ? rect.top-height-6 : rect.bottom+6)+'px'
    },400)
  }
  const leave = (event:Event) => {
    const next = (event as MouseEvent).relatedTarget
    if (target && event.target instanceof Node && target.contains(event.target) && !(next instanceof Node && target.contains(next))) clear()
  }
  const key = (event:KeyboardEvent) => { if (event.key === 'Escape') clear() }
  const events = {mouseover:enter,focusin:enter,mouseout:leave,scroll:clear,pointerdown:clear}
  for (const [name,fn] of Object.entries(events)) document.addEventListener(name,fn,true)
  window.addEventListener('resize',clear); document.addEventListener('keydown',key,true)
  return { clear, dispose() {
    clear(); tip = undefined
    for (const [name,fn] of Object.entries(events)) document.removeEventListener(name,fn,true)
    window.removeEventListener('resize',clear); document.removeEventListener('keydown',key,true)
  } }
}

export function buildSvgIcon(path: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  icon.setAttribute('d', path)
  icon.setAttribute('fill', 'none')
  icon.setAttribute('stroke', 'currentColor')
  icon.setAttribute('stroke-width', '1.3')
  icon.setAttribute('stroke-linecap', 'round')
  icon.setAttribute('stroke-linejoin', 'round')
  svg.appendChild(icon)
  return svg
}

export const FILTER_ICON_PATH = 'M2.5 3.5h11M4.5 8h7M6.5 12.5h3'

/** Local to the active list; native details owns its open state. */
export function listFilter(menu: HTMLDetailsElement, reset: () => void) {
  const summary = menu.querySelector('summary')!
  summary.title = '筛选'
  summary.setAttribute('aria-label', '筛选')
  summary.append(buildSvgIcon(FILTER_ICON_PATH))
  const clear = document.createElement('button')
  clear.type = 'button'
  clear.textContent = '重置筛选'
  clear.onclick = () => { reset(); menu.open = false }
  menu.lastElementChild!.append(clear)
  return (active: boolean) => {
    summary.classList.toggle('is-active', active)
    summary.title = active ? '筛选已启用' : '筛选'
  }
}

export function checkboxGroup<K extends string>(labels:Record<K,string>, change:(values:K[])=>void) {
  const group = document.createElement('span')
  group.className = 'ic-check-group'
  const keys = Object.keys(labels) as K[]
  const inputs = keys.map(key=>{
    const label = document.createElement('label'), box = document.createElement('input')
    box.type = 'checkbox'; box.value = key
    box.onchange = () => change(keys.filter((_,i)=>inputs[i].checked))
    label.append(box,labels[key]); group.append(label)
    return box
  })
  return { group, set:(values:unknown)=>inputs.forEach((box,i)=>{ box.checked = Array.isArray(values) && values.includes(keys[i]) }) }
}
