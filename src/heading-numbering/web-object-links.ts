import { matchesObjectLink, ObjectExportError, type ExportObjectLinks } from './export-object-links'
import type { NumberedObjectKind } from './object-number-persistence'

/** Only the detached, complete export is eligible. Never infer a destination from a title or number. */
export function bindWebObjects(root: DocumentFragment, links: ExportObjectLinks,
  groups: Record<NumberedObjectKind, Element[]>, style: (label: Element, below: boolean, target: Element) => void) {
  const doc = root.ownerDocument
  const ids = new Set(Array.from(root.querySelectorAll('[id],a[name]'), el => el.id || el.getAttribute('name')))
  const labels = new Set<Element>()
  function anchorEquation(math:Element, id:string) {
    if (!math || ids.has(id)) throw new ObjectExportError()
    // Typora owns mathjax-n… on the original block; preserve it for native math links.
    if (math.id) {
      const group = doc.createElement('div')
      group.id = id
      group.style.breakInside = 'avoid'
      math.before(group)
      group.append(math)
    } else math.id = id
    ids.add(id)
  }
  for (const { id, ordinal } of links.equations ?? []) {
    const math = groups.formula[ordinal]
    anchorEquation(math,id)
  }
  for (const item of links.definitions) {
    const { kind, ordinal, id } = item
    const block = groups[kind][ordinal]
    const below = kind === 'figure' || kind === 'formula'
    if (item.imageTitle) {
      const img = block?.querySelector('img:only-of-type')
      if (!img || kind !== 'figure' || (id && ids.has(id)) ||
          (img.hasAttribute('title') && img.getAttribute('title') !== item.imageTitle) ||
          img.getAttribute('alt') !== item.text) throw new ObjectExportError()
      img.removeAttribute('title')
      if (id) ids.add(id)
      labels.add(img)
      continue
    }
    const label = below ? block?.nextElementSibling : block?.previousElementSibling
    const link = label?.firstElementChild
    if (!block || !label?.matches('p') || !link?.matches('a:only-child') || label.textContent !== link.textContent ||
        !matchesObjectLink(link.textContent ?? '', link.getAttribute('href'), link.getAttribute('title'), item) ||
        (id && ids.has(id))) throw new ObjectExportError()
    labels.add(link)
    if (id && kind !== 'formula') ids.add(id)
  }
  const refs = Array.from(root.querySelectorAll('a[title^="ic:"]')).filter(a => !labels.has(a))
  if (refs.length !== links.references.length) throw new ObjectExportError()
  refs.forEach((link, i) => {
    const ref = links.references[i]
    if (!matchesObjectLink(link.textContent ?? '', link.getAttribute('href'), link.getAttribute('title'), ref)) throw new ObjectExportError()
    link.setAttribute('href', '#' + ref.id)
    link.removeAttribute('title')
    const style = (link as HTMLElement).style
    style.setProperty('color','inherit','important')
    style.setProperty('text-decoration','none','important')
    style.setProperty('font-weight','400','important')
    if (ref.state === 'stale') link.textContent = ref.expectedText!
  })
  let index = 0
  for (const link of labels) {
    const item = links.definitions[index++]
    const { kind, ordinal, id } = item
    const block = groups[kind][ordinal] as HTMLElement
    const label = link.parentElement!
    if (kind === 'formula') {
      if (id) anchorEquation(block,id)
      link.replaceWith(doc.createTextNode(item.text)) // preserve historical author prose
      continue
    }
    if (kind === 'table') {
      label.textContent = item.caption
      const table = block.matches('table') ? block as HTMLTableElement : block.querySelector('table')
      if (!table || table.caption || (id && table.id)) throw new ObjectExportError()
      if (id) table.id = id
      style(label, false, block)
      // Chromium constrains a caption to the intrinsic width of even a two-cell table.
      // Let a short label contribute to the minimum, but keep long titles wrappable.
      if (item.caption.length <= 18) label.style.whiteSpace = 'nowrap'
      table.createCaption().append(label)
      continue
    }
    const figure = doc.createElement('figure')
    if (id) figure.id = id
    figure.style.margin = '0'
    const caption = doc.createElement('figcaption')
    caption.textContent = item.caption
    block.before(figure)
    if (!item.imageTitle) label.remove()
    if (kind === 'code') {
      figure.setAttribute('data-code-group','')
      figure.append(caption, block)
      if ((block.textContent?.length ?? 0) < 320 && block.querySelectorAll('.CodeMirror-line').length < 6)
        figure.style.breakInside = 'avoid'
    } else {
      figure.append(block, caption)
    }
    style(caption, kind !== 'code', block)
  }
}
