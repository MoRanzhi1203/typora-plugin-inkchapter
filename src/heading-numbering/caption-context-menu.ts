import { navigateMenu } from '../utils/ui-interaction'
/**
 * Caption Context Menu — right-click entry point for table and code naming.
 *
 * Event-chain guarantee:
 * - The menu and its items are marked with data-inkchapter-ui.
 * - Outside pointerdown close uses event.composedPath() so a click INSIDE the
 *   menu never closes it before the item action runs.
 * - The naming target snapshot is frozen at resolve time; the item action uses
 *   that frozen snapshot (never event.target / selection / activeElement).
 * - The action executes once (guarded) on click, then closes the menu.
 */

import { isRuntimeAuditConsoleRequested } from '../core/audit-console'
import type { CaptionService, CaptionNamingTarget } from './caption-service'
import { CAPTION_TYPE_CONFIG } from './caption-system'
import { promptCaptionTitle } from './caption-dialog'

const MENU_CLASS = 'inkchapter-caption-menu'
const MENU_ITEM_CLASS = 'inkchapter-caption-menu__item'

export interface CaptionMenuLabels {
  set: string
  edit: string
  clear: string
}

type MenuKind = 'table' | 'code'
export interface CaptionMenuItem { label: string; action(): void; edit?:boolean; disabled?:boolean }

export function captionMenuLabels(type: MenuKind): CaptionMenuLabels {
  if (type === 'table') return { set: '设置表名…', edit: '编辑表名…', clear: '清除表名' }
  return { set: '设置代码片段名称…', edit: '编辑代码片段名称…', clear: '清除代码片段名称' }
}

function typeLabel(type: MenuKind): string {
  if (type === 'table') return '表名'
  return '代码片段名'
}

export class CaptionContextMenu {
  private currentMenu: HTMLElement | null = null
  private disposers: Array<() => void> = []
  private actionConsumed = false

  constructor(private service: CaptionService, private objectItems?: (el: Element) => CaptionMenuItem[]) {}

  attach(getRoot: () => HTMLElement | null): () => void {
    const handler = (e: MouseEvent) => {
      if (e.defaultPrevented || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
      if (this.objectItems && e.target instanceof Element) {
        if (e.target.closest('img')) return // append to Typora's native image menu instead
        const items = this.objectItems(e.target)
        if (items.length) this.show(e,items)
        return
      }
      // Caption branch first: if the event path touches an InkChapter caption,
      // resolve via its owner map (not the nearest img/table/code).
      const captionEl = this.findCaptionFromPath(e)
      let target: CaptionNamingTarget | null
      if (captionEl) {
        target = this.service.resolveCaptionOwner(captionEl)
      } else {
        const el = e.target as Element | null
        target = el ? this.service.resolveCaptionNamingTarget(el) : null
      }
      if (!target) return

      // ImageToolbar owns the figure label; Typora owns the image itself.
      if (target.type === 'figure') return

      this.show(e,this.legacyItems(target,target.type),target)
    }

    const root = getRoot()
    const route = (e:MouseEvent) => {
      if (!this.objectItems || !(e.target instanceof Element) || e.button !== 0 || document.body.classList.contains('typora-sourceview-on')) return
      const row = e.target.closest<HTMLElement>('[data-inkchapter-object-link="caption"], .inkchapter-caption, .inkchapter-source-caption')
      if (!row || !root?.contains(row)) return
      if (e.type === 'dblclick' && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
        const edit = this.objectItems(row).find(item => item.edit)
        if (!edit) return
        e.preventDefault(); e.stopImmediatePropagation(); edit.action()
      } else if (row.dataset.inkchapterObjectLink === 'caption') {
        // Do not let Typora expand the native link or run its first-use prompt.
        if (e.type === 'click' || e.ctrlKey || e.metaKey) e.preventDefault()
        e.stopImmediatePropagation()
        if (e.type === 'mousedown' && !e.shiftKey) row.focus({preventScroll:true})
      }
    }
    const mouse = ['mousedown','mouseup','click','dblclick'] as const
    if (this.objectItems) for (const type of mouse) window.addEventListener(type,route,true)
    if (root) root.addEventListener('contextmenu', handler as EventListener)
    const dispose = () => {
      for (const type of mouse) window.removeEventListener(type,route,true)
      if (root) root.removeEventListener('contextmenu', handler as EventListener)
    }
    this.disposers.push(dispose)
    return dispose
  }

  private findCaptionFromPath(e: Event): HTMLElement | null {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : []
    for (const node of path) {
      if (node instanceof HTMLElement && node.matches('[data-inkchapter-caption]')) return node
    }
    const target = e.target
    if (target instanceof Element) {
      return target.closest('[data-inkchapter-caption]') as HTMLElement | null
    }
    return null
  }

  dispose(): void {
    this.close()
    for (const d of this.disposers) { try { d() } catch { /* ignore */ } }
    this.disposers = []
  }

  private readonly dismissOnMove = (event:Event) => {
    if (!(event.target instanceof Node && this.currentMenu?.contains(event.target))) this.close()
  }

  private legacyItems(target: CaptionNamingTarget, kind: MenuKind): CaptionMenuItem[] {
    const labels = captionMenuLabels(kind)

    const items: Array<{ label: string; action: () => void }> = []
    if (target.currentName) {
      items.push({ label: labels.edit, action: () => void this.promptName(target, kind, 'edit') })
      items.push({ label: labels.clear, action: () => this.clearName(target) })
    } else {
      items.push({ label: labels.set, action: () => void this.promptName(target, kind, 'set') })
    }

    return items
  }

  private show(event: MouseEvent, items: CaptionMenuItem[], target?: CaptionNamingTarget): void {
    event.preventDefault()
    event.stopPropagation()
    this.close()
    this.actionConsumed = false
    const { clientX:x, clientY:y } = event
    const menu = document.createElement('div')
    menu.className = MENU_CLASS
    menu.setAttribute('data-inkchapter-caption-menu', 'true')
    menu.setAttribute('data-inkchapter-ui', 'true')
    menu.style.left = `${x}px`
    menu.style.top = `${y}px`

    // Internal pointerdown must never bubble out and close the menu.
    menu.addEventListener('pointerdown', (e) => e.stopPropagation())
    menu.addEventListener('mousedown', (e) => e.stopPropagation())

    for (const item of items) {
      const el = document.createElement('div')
      el.className = MENU_ITEM_CLASS
      el.setAttribute('role','menuitem'); el.tabIndex = -1
      el.setAttribute('data-inkchapter-ui', 'true')
      el.textContent = item.label
      if (item.disabled) el.setAttribute('aria-disabled','true')
      if (item.edit) el.style.borderBottom = '1px solid color-mix(in srgb,currentColor 16%,transparent)'

      el.addEventListener('pointerdown', (e) => {
        e.stopPropagation()
        if (target) this.logItemEvent('NAME-MENU-ITEM-POINTERDOWN', e, target)
      })
      el.addEventListener('mousedown', (e) => {
        e.stopPropagation()
        if (target) this.logItemEvent('NAME-MENU-ITEM-MOUSEDOWN', e, target)
      })
      el.addEventListener('click', (e) => {
        e.stopPropagation()
        if (target) this.logItemEvent('NAME-MENU-ITEM-CLICK', e, target)
        if (this.actionConsumed || item.disabled) return
        this.actionConsumed = true
        this.close()
        item.action()
      })
      menu.appendChild(el)
    }

    document.body.appendChild(menu)
    this.currentMenu = menu

    const rect = menu.getBoundingClientRect()
    menu.style.left = Math.max(6,Math.min(x,window.innerWidth-rect.width-6))+'px'
    menu.style.top = Math.max(6,Math.min(y,window.innerHeight-rect.height-6))+'px'
    const previous = document.activeElement
    navigateMenu(menu,'[role=menuitem]',() => {
      this.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll:true})
    })
    menu.querySelector<HTMLElement>('[role=menuitem]')?.focus({preventScroll:true})
    window.addEventListener('resize',this.dismissOnMove)
    document.addEventListener('scroll',this.dismissOnMove,true)
    const activeEl = document.activeElement
    if (target) isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter Caption] NAME-MENU-OPEN type=${target.type} runtimeKey=${target.runtimeKey} ` +
      `number=${target.currentNumber} hasName=${!!target.currentName} ` +
      `menuConnected=${menu.isConnected} menuParent=${menu.parentElement ? menu.parentElement.tagName : 'null'} ` +
      `menuRect=${Math.round(rect.width)}x${Math.round(rect.height)} ` +
      `activeElement=${activeEl ? activeEl.tagName : 'null'} decision=OPENED`,
    )

    // Outside pointerdown closes the menu only when NOT inside the menu tree.
    const onDocPointerDown = (e: Event) => {
      if (this.currentMenu && e.composedPath && e.composedPath().includes(this.currentMenu)) return
      this.close()
    }
    document.addEventListener('pointerdown', onDocPointerDown, true)
    this.menuDocCloseHandler = onDocPointerDown
  }

  private menuDocCloseHandler: ((e: Event) => void) | null = null

  private logItemEvent(logName: string, e: Event, target: CaptionNamingTarget): void {
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter Caption] ${logName} type=${target.type} runtimeKey=${target.runtimeKey} ` +
      `eventPhase=${e.eventPhase} defaultPrevented=${e.defaultPrevented} ` +
      `target=${(e.target as Element | null)?.tagName ?? 'null'} ` +
      `currentTarget=${(e.currentTarget as Element | null)?.tagName ?? 'null'} ` +
      `menuConnected=${this.currentMenu ? this.currentMenu.isConnected : false} decision=RECEIVED`,
    )
  }

  private async promptName(target: CaptionNamingTarget, kind: MenuKind, action: 'set' | 'edit'): Promise<void> {
    if (!this.validateBeforeDialog(target)) return
    this.emitDialogOpenRequest(target, action)
    const title = await promptCaptionTitle({
      typeLabel: (action === 'set' ? '设置' : '编辑') + typeLabel(kind),
      currentLabel: CAPTION_TYPE_CONFIG[kind].prefix + ' ' + target.currentNumber,
      initialTitle: target.currentName ?? '',
    })
    if (title === null || !this.validateBeforeDialog(target)) return
    const trimmed = title.trim()
    if (!trimmed) {
      if (action === 'edit') this.service.clearCaptionName(kind, target.target)
    } else if (action === 'edit' && target.recordId) {
      this.service.editCaption(target.recordId, trimmed)
    } else {
      this.service.setCaption(kind, target.target, trimmed)
    }
  }

  private clearName(target: CaptionNamingTarget): void {
    if (!this.validateBeforeDialog(target)) return
    this.service.clearCaptionName(target.type, target.target)
  }

  /** Snapshot must still point at a live target in the same document. */
  private validateBeforeDialog(target: CaptionNamingTarget): boolean {
    if (!this.service.isNamingTargetValid(target)) {
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter Caption] NAME-DIALOG-OPEN-REQUEST type=${target.type} runtimeKey=${target.runtimeKey} ` +
        `decision=BLOCK reason=TARGET_STALE_BEFORE_DIALOG`,
      )
      return false
    }
    return true
  }

  private emitDialogOpenRequest(target: CaptionNamingTarget, action: 'set' | 'edit'): void {
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter Caption] NAME-DIALOG-OPEN-REQUEST type=${target.type} runtimeKey=${target.runtimeKey} ` +
      `number=${target.currentNumber} action=${action} decision=REQUESTED`,
    )
  }

  close(): void {
    if (this.currentMenu) {
      isRuntimeAuditConsoleRequested() && console.info('[InkChapter Caption] NAME-MENU-CLOSE decision=CLOSED')
    }
    if (this.menuDocCloseHandler) {
      document.removeEventListener('pointerdown', this.menuDocCloseHandler, true)
      this.menuDocCloseHandler = null
    }
    window.removeEventListener('resize',this.dismissOnMove)
    document.removeEventListener('scroll',this.dismissOnMove,true)
    this.currentMenu?.remove()
    this.currentMenu = null
  }
}
