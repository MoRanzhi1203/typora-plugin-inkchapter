import { canOpenDialog } from '../utils/ui-interaction'
import type { DocumentObject, DocumentObjectRegistry } from './document-object-registry'
import type { ReferenceDisplay } from './object-links'
import { referencePreview } from './object-reference-edit'
import { getCanonicalCaptionOwnerRoot } from './caption-projection'

export const objectKinds = { figure:'图片', table:'表格', code:'代码', diagram:'图形', formula:'公式' }

/** Capture the caret before focus enters a plugin control. Only use an independently verified plain paragraph. */
export function referenceCaret(markdown: string, endOf: (text: string, p: HTMLElement) => number): number {
  const selection = document.getSelection()
  if (!selection?.isCollapsed || selection.rangeCount !== 1) throw Error('NO_CARET')
  const tail = selection.getRangeAt(0).cloneRange()
  const node = tail.startContainer
  const p = (node instanceof Element ? node : node.parentElement)?.closest('p')
  if (!p || p.parentElement?.id !== 'write' || !p.textContent?.replace(/\u200b/g,'')) throw Error('NO_CARET')
  const end = endOf(markdown, p)
  tail.setEnd(p,p.childNodes.length)
  return end - tail.toString().replace(/\u200b/g,'').length
}

export function openReferenceDialog(view: DocumentObjectRegistry,
  insert: (item: DocumentObject, display: ReferenceDisplay, name: string) => void, initial?: DocumentObject) {
  if (!canOpenDialog()) return
  const dialog = document.createElement('dialog')
  dialog.className = 'inkchapter-layout-dialog inkchapter-reference-dialog'
  dialog.dataset.inkchapterUiRoot = 'true'
  dialog.setAttribute('aria-label','插入交叉引用')
  dialog.innerHTML = '<form><h3>插入交叉引用</h3>' +
    '<label>查找<input type="search" placeholder="名称、编号或章节" autofocus></label>' +
    '<label>类型<select name="kind"><option value="">全部对象</option></select></label>' +
    '<select name="target" size="6" aria-label="引用对象"></select>' +
    '<label>显示<select name="display"><option value="ref">类型和编号</option><option value="number">仅编号</option>' +
    '<option value="name">名称</option><option value="eqref">括号公式编号</option></select></label>' +
    '<label>可见公式名称<input name="equation" maxlength="160"></label>' +
    '<p></p><output role="status"></output><footer><button type="button">取消</button><button type="submit">插入</button></footer></form>'
  const form = dialog.querySelector('form')!
  const field = (name: string) => form.elements.namedItem(name) as HTMLSelectElement
  const search = form.querySelector('input')!, kind = field('kind'), target = field('target'), display = field('display')
  const name = form.elements.namedItem('equation') as HTMLInputElement
  const message = form.querySelector('output')!, preview = form.querySelector('p')!
  const apply = form.querySelector<HTMLButtonElement>('[type=submit]')!
  for (const [key, label] of Object.entries(objectKinds)) kind.add(new Option(label, key))
  const selected = () => target.value ? view.objects[Number(target.value)] : undefined
  function refresh() {
    const item = selected()
    const needsName = item?.kind === 'formula' && !item.metadataRange
    name.parentElement!.hidden = !needsName
    name.disabled = !needsName
    display.options[3].disabled = item?.kind !== 'formula'
    if (display.value === 'eqref' && item?.kind !== 'formula') display.value = 'ref'
    const value = item && referencePreview(item, display.value as ReferenceDisplay, name.value)
    preview.textContent = value ? '显示为：' + value : ''
    const problem = !item ? '没有匹配的对象。' : item.binding === 'ambiguous' ? '请先解决题名或标识冲突。'
      : needsName && !name.value.trim() ? '请填写公式下方的可见名称。' : !value ? '此对象没有可用的名称或编号。' : ''
    message.textContent = problem
    if (!problem && item && !item.persistentId) preview.textContent += item.metadataRange
      ? '。将为现有题名添加引用标识。' : item.captionRange ? '。将接管现有题名并保留原文。' : '。将同时添加可见题名。'
    apply.disabled = !!problem
  }
  function filter() {
    const previous = target.value, query = search.value.trim().toLowerCase()
    const list = document.createDocumentFragment()
    view.objects.forEach((item, i) => {
      if (kind.value && item.kind !== kind.value) return
      const label = [objectKinds[item.kind], item.effectiveNumber, item.name, item.headingTitle, '第 ' + item.numbering.startLine + ' 行'].filter(Boolean).join(' · ')
      if (query && !label.toLowerCase().includes(query)) return
      list.append(new Option(label, String(i), false, previous === String(i)))
    })
    target.replaceChildren(list)
    if (target.options.length && target.selectedIndex < 0) target.selectedIndex = 0
    refresh()
  }
  let composing = false
  form.addEventListener('compositionstart', () => { composing = true })
  form.addEventListener('compositionend', () => { composing = false })
  form.onkeydown = event => { if (event.isComposing || composing) event.stopPropagation() }
  search.oninput = kind.onchange = filter
  target.onchange = display.onchange = name.oninput = refresh
  form.querySelector('button')!.onclick = () => dialog.close()
  form.onsubmit = event => {
    event.preventDefault()
    const item = selected()
    if (composing || !item || apply.disabled) return
    try {
      insert(item, display.value as ReferenceDisplay, name.value)
      dialog.close()
    } catch (error) {
      message.textContent = (error as Error).message === 'RICH_CAPTION' ? '题名含有其他格式，无法自动接管。'
        : '无法核实对象或插入位置，请检查文档和编辑锁后重新选择。'
    }
  }
  dialog.onclose = () => dialog.remove()
  filter()
  if (initial) { target.value = String(view.objects.indexOf(initial)); refresh() }
  document.body.append(dialog)
  dialog.showModal()
  return dialog
}


// Typora renders Markdown links to fragment IDs, but does not expose a corresponding
// anchor for a visible caption. Resolve only source-backed links in the active editor.
function linkText(a: Element) {
  return Array.from(a.childNodes, node => node instanceof HTMLElement && node.matches('.md-entity')
    ? node.dataset.content : node.textContent).join('').replace(/\u200b/g, '')
}

function definitionRole(item: DocumentObject) {
  const role = item.numbering.kind === 'formula' ? 'equation' : item.numbering.kind
  return 'ic:' + role + (item.mode === 'auto' ? '' : ':' + item.mode)
}

const hosts = { table: 'figure.md-table-fig', code:'pre.md-fences', formula:'.md-math-block' }

/** Only top-level native blocks, with source and DOM in agreement. Never use a displayed number as identity. */
export function objectContextTarget(view: DocumentObjectRegistry, el: Element): DocumentObject | undefined {
  const write = document.getElementById('write')
  if (!write?.contains(el) || el.closest('[data-inkchapter-ui-root], .md-math-block .CodeMirror, .md-url, .md-link-title, .md-meta')) return
  const generated = el.closest<HTMLElement>('[data-inkchapter-caption]')
  const owner = generated ? getCanonicalCaptionOwnerRoot(generated) : el
  const source = el.closest<HTMLElement>('#write > p')
  const link = el.closest<HTMLAnchorElement>('.md-link > a.md-inner-link')
  const typed = link?.title.match(/^ic:(table|code|equation)(?::(?:manual|none))?$/)?.[1]
  const step = (block: Element, above: boolean) => {
    let next = above ? block.previousElementSibling : block.nextElementSibling
    while (next?.matches('p.md-p') && !next.textContent?.trim() && !next.querySelector('img,a,code,[md-inline]')) {
      next = above ? next.previousElementSibling : next.nextElementSibling
    }
    return next
  }
  const row = source && (typed || source.matches('.inkchapter-source-caption-table, .inkchapter-source-caption-code')) ? source : null
  if (row && !typed) {
    const candidates = [step(row,true),step(row,false)].flatMap((neighbor,index) => {
      if (!neighbor || !neighbor.matches(hosts.table + ',' + hosts.code)) return []
      const target = objectContextTarget(view,neighbor)
      return target && !target.metadataRange && target.captionRange && target.numbering.captionPlacement === (index ? 'above' : 'below')
        && row.textContent?.trim() === target.numbering.before?.trim() ? [target] : []
    })
    return candidates.length === 1 ? candidates[0] : undefined
  }
  const block = row ? step(row,typed === 'equation') : owner?.closest('#write > *')
  if (!block) return
  const kind = (Object.keys(hosts) as (keyof typeof hosts)[]).find(k => block.matches(hosts[k]))
  if (!kind || (kind === 'table' && !block.querySelector(':scope > table.md-table'))) return
  const live = Array.from(write.querySelectorAll(':scope > ' + hosts[kind]))
  const items = view.objects.filter(o => o.numbering.kind === kind)
  if (live.length !== items.length) return
  const item = items[live.indexOf(block)]
  if (!item || item.binding === 'ambiguous' || item.binding === 'author-tag') return
  if (item.metadataRange) {
    const title = step(block,kind !== 'formula')
    const anchor = title?.querySelector<HTMLAnchorElement>('.md-link > a.md-inner-link')
    if (!anchor || !title?.matches('p') || anchor.title !== definitionRole(item) || anchor.getAttribute('href') !== '#' + (item.persistentId ?? '')
      || linkText(anchor) !== item.definitionText || row && (row !== title || link !== anchor)) return
  } else if (row) return
  return item
}

export function objectLinkLocations(item: DocumentObject) {
  if (!item.persistentId || item.binding !== 'explicit') return
  const title = definitionRole(item)
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('#write .md-link > a.md-inner-link'))
    .filter(a => a.getAttribute('href') === '#' + item.persistentId && a.title.startsWith('ic:'))
  const definitions = links.filter(a => a.title === title)
  const refs = links.filter(a => a.title !== title)
  if (definitions.length !== 1 || !definitions[0].closest('#write > p') || linkText(definitions[0]) !== item.definitionText
      || refs.length !== item.references.length || refs.some((a, i) => a.title !== 'ic:' + item.references[i].display
        || linkText(a) !== item.references[i].text)) return
  return { target:definitions[0], refs }
}

export function bindReferenceNavigation(current: () => DocumentObjectRegistry | null) {
  const follow = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey
        || !(event.target instanceof Element)) return
    const link = event.target.closest<HTMLAnchorElement>('#write .md-link > a.md-inner-link')
    const url = link?.getAttribute('href')
    if (!link || !url?.startsWith('#') || !/^ic:(ref|name|number|eqref)$/.test(link.title)) return
    const item = current()?.getById(url.slice(1))
    const locations = item && objectLinkLocations(item)
    if (!locations || !locations.refs.includes(link) || !locations.target.getClientRects().length) return
    event.preventDefault()
    event.stopImmediatePropagation()
    locations.target.scrollIntoView({ block:'center', inline:'nearest' })
  }
  window.addEventListener('click', follow, true)
  return () => window.removeEventListener('click', follow, true)
}
