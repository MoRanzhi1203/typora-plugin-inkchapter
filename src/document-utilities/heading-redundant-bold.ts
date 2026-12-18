import { fromMarkdown } from 'mdast-util-from-markdown'
import { math } from 'micromark-extension-math'
import { mathFromMarkdown } from 'mdast-util-math'
import { gfmStrikethrough } from 'micromark-extension-gfm-strikethrough'
import { gfmStrikethroughFromMarkdown } from 'mdast-util-gfm-strikethrough'

const options = {
  extensions: [math(), gfmStrikethrough({ singleTilde: false })],
  mdastExtensions: [mathFromMarkdown(), gfmStrikethroughFromMarkdown()],
}

type Inline = Extract<ReturnType<typeof fromMarkdown>['children'][number], { type: 'heading' }>['children'][number]

/** Compare the entire inline tree, joining adjacent text only after unwrapping
 * strong. The emitted Markdown is always sliced from the original, never serialized. */
function parse(line: string, level: number) {
  const { children } = fromMarkdown(line, options)
  const heading = children[0]
  if (children.length !== 1 || heading?.type !== 'heading' || heading.depth !== level) return
  const cuts: number[] = []
  const visit = (nodes: readonly Inline[], result: unknown[] = []) => {
    for (const node of nodes) {
      const { position, ...props } = node
      if (node.type === 'strong') {
        const start = position?.start.offset, end = position?.end.offset
        if (start == null || end == null || end - start <= 4) throw Error('missing range')
        const mark = line.slice(start, start + 2)
        if ((mark !== '**' && mark !== '__') || line.slice(end - 2, end) !== mark) throw Error('delimiter mismatch')
        cuts.push(start)
        visit(node.children, result)
        cuts.push(end - 2)
      } else if (node.type === 'text') {
        // Unresolved references, unmatched code/math and extension syntax can
        // acquire different semantics in the context of the whole document.
        const raw = line.slice(position?.start.offset, position?.end.offset)
        if (/(?:^|[^\\])(?:\\\\)*[\[\]$`<>]/.test(raw) || /(?:^|[^\\])(?:\\\\)*(?:\*\*|__|~~)/.test(raw)) {
          throw Error('ambiguous inline syntax')
        }
        const last = result.length - 1
        if (typeof result[last] === 'string') result[last] += node.value
        else result.push(node.value)
      } else if (node.type === 'link' || node.type === 'emphasis' || node.type === 'delete') {
        result.push({ ...props, children: visit(node.children) })
      } else if (node.type === 'inlineCode' || node.type === 'inlineMath') {
        result.push(props)
      } else throw Error('unsupported inline syntax')
    }
    return result
  }
  return { semantics: JSON.stringify(visit(heading.children)), cuts }
}

export function planHeadingBold(line: string, level: number) {
  if (!line.includes('**') && !line.includes('__')) return
  try {
    const parsed = parse(line, level)
    if (!parsed?.cuts.length) return
    let after = '', offset = 0
    for (const cut of parsed.cuts) {
      if (cut < offset) return
      after += line.slice(offset, cut)
      offset = cut + 2
    }
    after += line.slice(offset)
    const next = parse(after, level)
    if (next?.semantics !== parsed.semantics || next.cuts.length) return
    return { after, count: parsed.cuts.length / 2, column: parsed.cuts[0] }
  } catch { return }
}

export function boldHeadingMatches(element: HTMLElement | null, count: number) {
  if (!element?.isConnected) return false
  const weight = element.ownerDocument.defaultView?.getComputedStyle(element).fontWeight
  return (weight === 'bold' || Number(weight) >= 600) &&
    element.querySelectorAll('strong').length === count
}
