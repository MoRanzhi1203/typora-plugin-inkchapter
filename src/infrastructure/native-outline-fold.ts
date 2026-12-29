import { editor } from 'typora'

/** Read and change the same branches Typora exposes through its outline arrows. */
export function nativeOutlinePanel(doc: Document): HTMLElement | null {
  if (doc.body.classList.contains('typora-sourceview-on') || doc.querySelector('.no-collapse-outline')) return null
  const root = doc.querySelector<HTMLElement>('#typora-sidebar #outline-content, .typora-sidebar #outline-content')
  return root?.isConnected && root.offsetParent ? root : null
}

function directChild(parent: HTMLElement, selector: string): HTMLElement | undefined {
  return Array.from(parent.children).find((child): child is HTMLElement =>
    child.matches(selector) && 'click' in child)
}

export function nativeOutlineBranch(row: HTMLElement) {
  const item = directChild(row, '.outline-item')
  const toggle = item && directChild(item, 'span.outline-expander')
  const children = directChild(row, '.outline-children')
  if (!toggle || !children?.querySelector('.outline-item-wrapper') ||
      toggle.closest('a,button,input,[contenteditable=true]')) return
  const folded = !row.classList.contains('outline-item-open')
  if (folded !== (row.ownerDocument.defaultView?.getComputedStyle(children).display === 'none')) return
  return { row, toggle, children, folded }
}

function branches(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>('.outline-item-wrapper'))
    .flatMap(row => nativeOutlineBranch(row) ?? [])
}

export function readNativeOutlineFold(doc: Document) {
  const root = nativeOutlinePanel(doc)
  const live = root && branches(root)
  if (!live?.length) return
  return { allFolded: live.every(branch => branch.folded), branches: live.length }
}

export function setNativeOutlineFold(doc: Document, folded: boolean, ready: () => boolean) {
  const root = ready() && nativeOutlinePanel(doc)
  if (!root) return
  const initial = branches(root)
  if (!initial.length) return
  const manager = (editor as unknown as { library?: { outline?: {
    collapseAll?: () => void
    expandAll?: () => void
  } } })?.library?.outline
  const apply = folded ? manager?.collapseAll : manager?.expandAll
  if (typeof apply === 'function' && editor && doc === globalThis.document) {
    try { apply.call(manager) } catch { return }
  } else {
    // The native arrows also work on hosts that expose no bulk method.
    for (const original of folded ? [...initial].reverse() : initial) {
      if (!ready() || !root.contains(original.row)) return
      const branch = nativeOutlineBranch(original.row)
      if (!branch || branch.toggle !== original.toggle || branch.children !== original.children) return
      if (branch.folded !== folded) branch.toggle.click()
    }
  }
  if (!ready() || root !== nativeOutlinePanel(doc)) return
  const after = branches(root)
  if (after.length !== initial.length || after.some((branch, i) => branch.row !== initial[i].row || branch.folded !== folded)) return
  const rows = Array.from(root.querySelectorAll<HTMLElement>('.outline-item-wrapper'))
  const shown = rows.filter(row => row.offsetHeight > 0)
  const depth = folded ? shown.reduce((max, row) => Math.max(max, Number(/(?:^|\s)outline-h([1-6])(?:\s|$)/.exec(row.className)?.[1] ?? 0)), 0) : 0
  return { folded, depth, total: rows.length, visible: shown.length, filtered: rows.length - shown.length }
}
