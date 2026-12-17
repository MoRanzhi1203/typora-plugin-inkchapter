/** Typora 1.6.7 regenerates the native TOC synchronously before loading
 * image options. The framework reports that replacement as
 * an edit ~400 ms later. Never consume a revision outside this export. */
export interface RedrawHost {
  undo?: { index?: number; commandStack?: unknown[] }
  onEdit(fn: () => void): () => void
}
// Only undelivered mutations from the export call stack are eligible.
// No retained history, scanning or processing on normal editor callbacks.
export function exportMutationQueue() {
  const root = document.getElementById('write')
  if (!root) return
  const observer = new MutationObserver(() => {})
  observer.observe(root, { childList: true, characterData: true, subtree: true })
  return { root, observer }
}

function nativeTocRefresh(records: MutationRecord[]) {
  return records.length > 0 && records.every(({ type, target, addedNodes, removedNodes }) =>
    type === 'childList' && target instanceof Element && target.matches('.md-toc .md-toc-content') &&
    addedNodes.length > 0 && addedNodes.length === removedNodes.length &&
    Array.from(addedNodes).every((item, i) => item instanceof Element && item.matches('.md-toc-item[data-ref]') &&
      removedNodes[i] instanceof Element && (removedNodes[i] as Element).matches('.md-toc-item[data-ref]') &&
      item.getAttribute('data-ref') === (removedNodes[i] as Element).getAttribute('data-ref')))
}

export function consumeExportRedraw(session: ReturnType<typeof exportMutationQueue>, host: RedrawHost | undefined, accept: () => void) {
  if (!session) return
  const { observer, root } = session
  const changes = observer.takeRecords()
  const undo = host?.undo, stack = undo?.commandStack, index = undo?.index
  if (!host || !undo || !Array.isArray(stack) || typeof index !== 'number' || !nativeTocRefresh(changes)) return
  const commands = stack.slice(), start = performance.now()
  const events = ['beforeinput', 'input', 'paste', 'cut', 'compositionstart', 'drop']
  const stop = () => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    guard.disconnect()
    for (const event of events) document.removeEventListener(event, stop, true)
    off()
  }
  let closed = false
  const guard = new MutationObserver(stop)
  const off = host.onEdit(() => {
    const elapsed = performance.now() - start
    const valid = elapsed >= 300 && elapsed <= 800 && root === document.getElementById('write') &&
      !guard.takeRecords().length && undo.index === index && undo.commandStack === stack &&
      commands.length === stack.length && commands.every((item, i) => item === stack[i])
    stop()
    if (valid) accept()
  })
  const timer = setTimeout(stop, 800)
  guard.observe(root, { childList: true, characterData: true, subtree: true })
  for (const event of events) document.addEventListener(event, stop, true)
  return stop
}
