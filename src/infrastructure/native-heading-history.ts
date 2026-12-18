interface NativeHeadingHost {
  nodeMap?: { toc?: {
    headers?: { cid: string; get(key: 'depth'): number }[]
    refreshTimeout?: unknown
    refresh?(immediate: boolean): void
  } }
}

/** Typora can replay a block conversion without invalidating its heading list.
 * Only respond to actual heading replacements; never rebuild native DOM ourselves.
 * The host's own scheduled refresh takes precedence. No task survives a file switch. */
export function reconcileNativeHeadings(host: unknown, root: Element, changes: readonly MutationRecord[]): void {
  const heading = (node: Node) => /^H[1-6]$/.test(node.nodeName)
  if (!changes.some(m => m.target === root && m.type === 'childList' &&
    (Array.from(m.removedNodes).some(heading) || Array.from(m.addedNodes).some(heading)))) return
  if (root !== document.getElementById('write') || document.body.classList.contains('typora-sourceview-on')) return
  const toc = (host as NativeHeadingHost)?.nodeMap?.toc
  if (typeof toc?.refresh !== 'function' || toc.refreshTimeout != null || !Array.isArray(toc.headers) ||
      toc.headers.some(item => typeof item?.cid !== 'string' || typeof item.get !== 'function')) return
  const live = root.querySelectorAll(':scope > :is(h1,h2,h3,h4,h5,h6)')
  if (live.length === toc.headers.length && toc.headers.every((item, i) =>
    item.cid === live[i].getAttribute('cid') && 'H' + item.get('depth') === live[i].tagName)) return
  try { toc.refresh(true) } catch { /* Optional native adapter: leave subsequent editor work intact. */ }
}
