import type { CaptionCollector } from './caption-projection'

export const collectTables: CaptionCollector = (root, raw) => {
  // Tables (exclude those inside code fences or caption projections).
  root.querySelectorAll<HTMLElement>('table').forEach(t => {
    if (t.closest('pre, code, .md-codeblock')) return
    if (t.closest('[data-inkchapter-caption]')) return
    raw.push({ type: 'table', root: t, contentNode: t })
  })
}

/** Typora positions the native editing strip above the active table. Reserve
 * only its measured overlap, outside the editable DOM and only while visible. */
export function bindTableCaptionGap() {
  let active: HTMLElement | null = null
  let frame = 0
  let settle = 0
  const clear = () => {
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
    if (!table || !bar || !caption?.matches('.inkchapter-source-caption-table,.inkchapter-caption-table') ||
        !bar.offsetHeight || getComputedStyle(bar).visibility === 'hidden') return clear()
    const gap = parseFloat(table.style.getPropertyValue('--ic-table-gap')) || 0
    const needed = Math.ceil(caption.getBoundingClientRect().bottom - bar.getBoundingClientRect().top + gap)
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
