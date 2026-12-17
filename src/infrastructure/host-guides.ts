/** The banner is owned by Typora. Never clone its subtree or dispatch a
 * click/change: the editor associates the checkbox with its current hint. */
const active = new WeakMap<HTMLElement, { count: number; release(): void }>()

function guideKind(root: HTMLElement) {
  const header = root.firstElementChild
  // The same native slot also presents plain results and the five-bar
  // export spinner. Rich errors, spellcheck menus and confirmations fall through.
  if (root.children.length === 1 && header?.matches('div.md-notification-content') &&
      header.firstElementChild?.matches('p:only-of-type') && !header.firstElementChild.childElementCount &&
      header.lastElementChild?.matches('span.btn.btn-xs.ok-btn') && header.children.length <= 4 &&
      Array.from(header.children).slice(1).every((item, i, buttons) => !item.childElementCount &&
        (i === buttons.length - 1 || item.matches('span.btn.btn-xs.btn-default[data-index]')))) return 'result'
  const spinner = header?.nextElementSibling
  if (header?.matches('p') && !header.childElementCount && spinner?.matches('div.typora-search-spinner.typora-export-spinner') &&
      spinner.children.length === 5 && Array.from(spinner.children).every((bar, i) => bar.matches('div.rect' + (i + 1))) &&
      (!spinner.nextElementSibling || spinner.nextElementSibling.matches('p:empty:last-child'))) return 'progress'
  const row = header?.nextElementSibling
  const detail = row?.firstElementChild
  const controls = detail?.nextElementSibling
  if (root.children.length !== 2 || !header?.matches('p.ty-enter-mode-warning-header') ||
      !detail?.matches('div.ty-enter-mode-warning-body') || !controls?.matches('div') ||
      !controls.querySelector(':scope > label > input#ty-suppress-mode-warning-input[type="checkbox"]') ||
      !controls.querySelector(':scope > button#ty-suppress-mode-warning-close-btn') ||
      controls.children.length !== 2 || row?.children.length !== 2) return
  // The link/footnote guide has one keyboard chord and one native action.
  // Other editor hints with body text must retain that content.
  if (header.querySelector(':scope > strong') && header.querySelector(':scope > a[href="#"]') &&
      !detail.textContent?.trim() && !detail.childElementCount) return 'link'
  if (!root.querySelector('form,textarea,select,progress,video,img,iframe,[role="alert"]') &&
      !detail.childElementCount && root.querySelectorAll('button,input').length === 2) return 'hint'
}

export function bindHostGuides(version: unknown, doc = document): () => void {
  const root = doc.querySelector<HTMLElement>('body > content > .md-notification-container > #md-notification')
  const box = root?.parentElement
  if (version !== '1.6.7' || !root || !box) return () => {}
  let binding = active.get(box)
  if (!binding) {
    if (box.hasAttribute('data-inkchapter-guide')) return () => {}
    const sync = () => {
      const kind = root.parentElement === box && box.childElementCount === 1 && guideKind(root)
      if (kind) box.dataset.inkchapterGuide = kind
      else box.removeAttribute('data-inkchapter-guide')
    }
    const observer = new MutationObserver(sync)
    observer.observe(box, { childList: true, subtree: true, characterData: true })
    sync()
    binding = { count: 0, release() {
      observer.disconnect()
      box.removeAttribute('data-inkchapter-guide')
      active.delete(box)
    } }
    active.set(box, binding)
  }
  const own = binding
  own.count++
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    if (!--own.count) own.release()
  }
}
