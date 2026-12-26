import type { CaptionCollector } from './caption-projection'

export const collectTables: CaptionCollector = (root, raw) => {
  // Tables (exclude those inside code fences or caption projections).
  root.querySelectorAll<HTMLElement>('table').forEach(t => {
    if (t.closest('pre, code, .md-codeblock')) return
    if (t.closest('[data-inkchapter-caption]')) return
    raw.push({ type: 'table', root: t, contentNode: t })
  })
}

// The native strip spans the entire table, but the space between its two
// button groups is transparent. Measure each line, not the full-width caption.
function toolbarOverlap(caption: Element, bar: HTMLElement, gap: number): number {
  const buttons = bar.querySelectorAll('button, [role="button"]')
  const range = document.createRange()
  range.selectNodeContents(caption)
  const lines = Array.from(range.getClientRects?.() ?? []).filter(r => r.width && r.height)
  if (!buttons.length || !lines.length) {
    return caption.getBoundingClientRect().bottom - bar.getBoundingClientRect().top + gap
  }
  let overlap = 0
  for (const button of buttons) {
    const rect = button.getBoundingClientRect()
    if (!rect.width || !rect.height || getComputedStyle(button).visibility === 'hidden') continue
    // Compare with the unshifted controls so a genuine clearance stays stable.
    for (const line of lines) {
      if (line.right <= rect.left || line.left >= rect.right || line.top >= rect.bottom - gap) continue
      overlap = Math.max(overlap, line.bottom - rect.top + gap)
    }
  }
  return overlap
}

/** Typora positions the native editing strip above the active table. Reserve
 * only its measured overlap, outside the editable DOM and only while visible. */
export function bindTableCaptionGap() {
  let active: HTMLElement | null = null
  let frame = 0
  let settle = 0
  // The strip can arrive after the delayed selection check. Watch only the
  // current figure until its controls mount; do not wait for a second click.
  const mount = new MutationObserver(() => schedule())
  const clear = () => {
    mount.disconnect()
    active?.style.removeProperty('--ic-table-gap')
    active = null
  }
  const measure = () => {
    frame = 0
    const cell = window.getSelection()?.anchorNode
    const anchor = cell instanceof Element ? cell : cell?.parentElement
    const table = anchor?.closest<HTMLElement>('#write > .table-figure')
    const bar = table?.querySelector<HTMLElement>('.md-table-edit')
    // Live captions precede the TABLE inside Typora's figure; source captions precede the figure.
    const caption = table?.querySelector('.inkchapter-caption-table[data-inkchapter-caption]:has(~ table)')
      ?? table?.previousElementSibling
    if (table !== active) clear()
    if (!table || !caption?.matches('.inkchapter-source-caption-table,.inkchapter-caption-table')) return clear()
    if (!bar) {
      clear()
      mount.observe(table, { childList: true })
      return
    }
    mount.disconnect()
    if (!bar.offsetHeight || getComputedStyle(bar).visibility === 'hidden') return clear()
    const gap = parseFloat(table.style.getPropertyValue('--ic-table-gap')) || 0
    const needed = Math.ceil(toolbarOverlap(caption, bar, gap))
    if (needed<=0) return clear()
    active = table
    const next = Math.min(bar.offsetHeight+8,needed+4)
    if (next!==gap) table.style.setProperty('--ic-table-gap',next+'px')
  }
  const schedule = () => {
    if (!frame) frame=requestAnimationFrame(measure)
    clearTimeout(settle)
    // Typora mounts its strip asynchronously after entering a cell.
    settle=window.setTimeout(measure,180)
  }
  for (const event of ['selectionchange','pointerup','keyup','focusin','resize','scroll']) window.addEventListener(event,schedule,true)
  window.addEventListener('blur',clear)
  return () => {
    for (const event of ['selectionchange','pointerup','keyup','focusin','resize','scroll']) window.removeEventListener(event,schedule,true)
    window.removeEventListener('blur',clear)
    cancelAnimationFrame(frame)
    clearTimeout(settle)
    clear()
  }
}
