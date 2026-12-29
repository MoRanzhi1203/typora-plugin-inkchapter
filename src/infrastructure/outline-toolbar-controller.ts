import { readNativeOutlineFold, setNativeOutlineFold } from './native-outline-fold'
import './outline-toolbar.scss'

export interface OutlineNumberingMenu {
  ready: () => boolean
  state: () => { displayEnabled: boolean; autoMaintainEnabled: boolean; canRefreshNumbering: boolean }
  refreshNumbering: () => void
  toggleNumbering: () => void
  toggleNumberingVisibility: () => void
}

type Items = { numbering?: OutlineNumberingMenu; folding?: () => boolean }
const views = new WeakMap<Document, OutlineToolbarController>()

/** Contributions belong to their feature's lifetime. A renderer owns one toolbar. */
export function bindOutlineMenu<K extends keyof Items>(doc: Document, kind: K, feature: NonNullable<Items[K]>) {
  const view = views.get(doc) ?? new OutlineToolbarController(doc)
  views.set(doc, view)
  const remove = view.bind(kind, feature)
  return {
    refresh: () => view.refresh(),
    documentChanged: () => { view.close(); view.refresh() },
    dispose() { if (remove()) views.delete(doc) },
  }
}

const ITEM = '.inkchapter-outline-menu-item'
type MenuItem = { label: string; checked?: boolean; disabled?: boolean; run: () => void }

class OutlineToolbarController {
  private features: Items = {}
  private readonly observer: MutationObserver
  private sidebar: Element | null = null
  private row?: HTMLElement
  private button?: HTMLButtonElement
  private menu?: HTMLElement
  private itemsKey = ''

  constructor(private readonly doc: Document) {
    this.observer = new doc.defaultView!.MutationObserver(records => {
      if (!this.sidebar?.isConnected || records.some(r => r.target === this.doc.body ||
        this.sidebar?.contains(r.target) && !this.row?.contains(r.target))) this.refresh()
    })
    this.observer.observe(doc.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['class', 'style', 'hidden'] })
  }

  bind<K extends keyof Items>(kind: K, feature: NonNullable<Items[K]>) {
    if (this.features[kind]) throw Error('Duplicate outline menu contribution: ' + kind)
    this.features[kind] = feature
    this.refresh()
    let active = true
    return () => {
      if (!active) return false
      active = false
      delete this.features[kind]
      if (this.features.numbering || this.features.folding) { this.refresh(); return false }
      this.observer.disconnect()
      this.removeRow()
      return true
    }
  }

  private groups(availabilityOnly = false): MenuItem[][] {
    const groups: MenuItem[][] = [], numbering = this.features.numbering, folding = this.features.folding
    if (numbering?.ready()) {
      const state = numbering.state()
      const run = (action: () => void, needsDisplay = true) => () => {
        if (this.features.numbering === numbering && numbering.ready() &&
            (!needsDisplay || numbering.state().canRefreshNumbering)) action()
      }
      groups.push([
        { label: '显示标题编号', checked: state.displayEnabled, run: run(numbering.toggleNumberingVisibility, false) },
        { label: '自动维护标题编号', checked: state.autoMaintainEnabled, disabled: !state.displayEnabled, run: run(numbering.toggleNumbering) },
        { label: '刷新标题编号', disabled: !state.canRefreshNumbering, run: run(numbering.refreshNumbering) },
      ])
    }
    if (availabilityOnly && groups.length) return groups
    const state = folding?.() && readNativeOutlineFold(this.doc)
    if (state && folding) {
      const ready = () => this.features.folding === folding && folding()
      groups.push([{ label: state.allFolded ? '展开所有标题' : '折叠所有标题', run: () => {
        const actual = ready() && readNativeOutlineFold(this.doc)
        if (actual) setNativeOutlineFold(this.doc, !actual.allFolded, ready)
      } }])
    }
    return groups
  }

  refresh(): void {
    const tabBar = this.doc.querySelector('.info-panel-tab-wrapper')
    this.sidebar = tabBar?.closest('#typora-sidebar, .typora-sidebar') ?? null
    const groups = this.groups(!this.menu)
    if (!tabBar || !this.sidebar || !groups.length) { this.removeRow(); return }
    if (this.row?.previousElementSibling !== tabBar) {
      this.removeRow()
      const row = this.row = this.doc.createElement('div')
      row.className = 'inkchapter-outline-command-row'
      row.setAttribute('data-inkchapter-outline-actions', 'true')
      const button = this.button = this.doc.createElement('button')
      button.type = 'button'
      button.className = 'inkchapter-outline-menu-trigger'
      button.textContent = '⋯'
      button.title = '大纲操作'
      button.setAttribute('aria-label', button.title)
      button.setAttribute('aria-haspopup', 'menu')
      button.setAttribute('aria-expanded', 'false')
      button.onclick = event => {
        if (!button.isConnected) return
        event.stopPropagation()
        if (this.menu) this.close(true)
        else this.open()
      }
      row.append(button)
      tabBar.after(row)
    }
    const active = tabBar.querySelector('.info-panel-tab.active')
    const outline = this.doc.getElementById('outline-content')
    const outlineTab = tabBar.querySelector('#info-panel-tab-outline')
    const shown = active && outlineTab ? active === outlineTab :
      /大纲|Outline/i.test(active?.textContent ?? '') || !!outline?.offsetParent
    if (this.row.hidden === shown) this.row.hidden = !shown
    if (!shown) this.close()
    else if (this.menu) this.render(groups)
  }

  private open(): void {
    const groups = this.groups()
    if (!groups.length || this.row?.hidden || !this.button) return
    const menu = this.menu = this.doc.createElement('div')
    menu.className = 'inkchapter-outline-menu'
    menu.role = 'menu'
    menu.setAttribute('aria-label', '大纲操作')
    this.button.setAttribute('aria-expanded', 'true')
    this.doc.body.append(menu)
    this.render(groups)
    this.doc.addEventListener('click', this.outsideClick, true)
    this.doc.addEventListener('keydown', this.keydown, true)
    this.doc.defaultView!.addEventListener('resize', this.position)
  }

  private render(groups: MenuItem[][]): void {
    const menu = this.menu!
    const key = JSON.stringify(groups.map(group => group.map(({ label, checked, disabled }) => [label, checked, disabled])))
    if (this.itemsKey === key) return
    this.itemsKey = key
    const previous = Array.from(menu.querySelectorAll(ITEM)).indexOf(this.doc.activeElement!)
    menu.replaceChildren()
    for (const group of groups) {
      if (menu.childElementCount) {
        const divider = this.doc.createElement('div')
        divider.className = 'inkchapter-outline-menu-divider'
        divider.role = 'separator'
        menu.append(divider)
      }
      for (const item of group) {
        const el = this.doc.createElement('div')
        el.className = ITEM.slice(1)
        el.role = item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'
        el.tabIndex = -1
        if (item.disabled) el.setAttribute('aria-disabled', 'true')
        if (item.checked !== undefined) el.setAttribute('aria-checked', String(item.checked))
        el.textContent = (item.checked === undefined ? '' : item.checked ? '✓ ' : '  ') + item.label
        const run = (event: Event) => {
          if (!this.menu?.contains(el)) return
          event.preventDefault()
          event.stopPropagation()
          if (item.disabled) return
          this.close(true)
          item.run()
          this.refresh()
        }
        el.onclick = run
        el.onkeydown = event => { if (!event.isComposing && (event.key === 'Enter' || event.key === ' ')) run(event) }
        el.onmouseenter = () => this.highlight(el)
        menu.append(el)
      }
    }
    this.position()
    const items = menu.querySelectorAll<HTMLElement>(ITEM)
    this.focus(items[Math.min(Math.max(0, previous), items.length - 1)])
  }

  private readonly position = (): void => {
    if (!this.menu || !this.button) return
    const menu = this.menu, win = this.doc.defaultView!, rect = this.button.getBoundingClientRect()
    const width = Math.min(240, Math.max(0, win.innerWidth - 8))
    const left = Math.max(4, Math.min(rect.right - width, win.innerWidth - width - 4))
    menu.style.cssText = `position:fixed;left:${left}px;width:${width}px;max-height:calc(100vh - 8px);overflow-y:auto;box-sizing:border-box;z-index:10001;`
    const top = rect.bottom + 4
    menu.style.top = (top + menu.offsetHeight > win.innerHeight - 4 ? Math.max(4, rect.top - menu.offsetHeight - 4) : top) + 'px'
  }

  private focus(el?: HTMLElement): void { if (el) { el.focus(); this.highlight(el) } }
  private highlight(el: HTMLElement): void {
    this.menu?.querySelectorAll(ITEM).forEach(item => item.classList.toggle('focused', item === el))
  }

  private readonly outsideClick = (event: MouseEvent): void => {
    if (event.target !== this.button && !this.menu?.contains(event.target as Node)) this.close()
  }

  private readonly keydown = (event: KeyboardEvent): void => {
    if (!this.menu || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
        !this.menu.contains(event.target as Node) && event.target !== this.button) return
    if (event.key === 'Tab') { this.close(); return }
    if (!['Escape', 'Home', 'End', 'ArrowDown', 'ArrowUp'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') { this.close(true); return }
    const items = Array.from(this.menu.querySelectorAll<HTMLElement>(ITEM))
    const i = items.indexOf(this.doc.activeElement as HTMLElement)
    this.focus(items[event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
      (i + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length])
  }

  close(focus = false): void {
    if (!this.menu) return
    this.menu.remove()
    this.menu = undefined
    this.itemsKey = ''
    this.doc.removeEventListener('click', this.outsideClick, true)
    this.doc.removeEventListener('keydown', this.keydown, true)
    this.doc.defaultView!.removeEventListener('resize', this.position)
    this.button?.setAttribute('aria-expanded', 'false')
    if (focus) this.button?.focus()
  }

  private removeRow(): void {
    this.close()
    this.row?.remove()
    this.row = this.button = undefined
  }
}
