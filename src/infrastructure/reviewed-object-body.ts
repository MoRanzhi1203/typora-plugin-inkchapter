import { parseLineSpans } from './markdown-source-lines'
import { sourceBlocks } from './markdown-source-blocks'
import { unsafe } from './prose-boundaries'

/** Internal witness for one locally reviewed body. Never accepted as a wire argument. */
export interface ReviewedBody { readonly line:number; readonly kind:'code' | 'formula' }

export function bodyRange(markdown:string, target:ReviewedBody) {
  const rows = parseLineSpans(markdown), lines = rows.map(row => row.text)
  const block = sourceBlocks(lines).get(target.line)
  if (!block?.closed || block.nested || block.kind !== target.kind || block.end <= block.start + 1) return
  if (block.kind === 'code') {
    if (!block.fence || /^(?:mermaid|flow|sequence|plantuml)(?:\s|$)/i.test(block.fence.info)) return
  } else if (block.kind !== 'formula' || lines[block.start].trim() !== '$$') return
  const start = rows[block.start].end, end = rows[block.end-1].contentEnd
  const text = markdown.slice(start,end)
  if (unsafe.test(text) || block.kind === 'formula' && (/\$\$|\\(?:tag|label|href|url|html\w*|includegraphics|require|class|style|cssId)\b/i.test(text) || /[<>]/.test(text))) return
  return { start,end,text,eol:markdown.slice(rows[block.start].contentEnd,start) }
}

/** Reparse both buffers. Even one changed fence character or byte outside the body fails. */
export function matchesReviewedBody(source:string,next:string,target:ReviewedBody) {
  const a = bodyRange(source,target), b = bodyRange(next,target)
  return !!a && !!b && !!b.text.trim() && a.text !== b.text && a.text.length + b.text.length <= 12000 &&
    source.slice(0,a.start) === next.slice(0,b.start) && source.slice(a.end) === next.slice(b.end) &&
    !b.text.split(a.eol).some(part => /[\r\n]/.test(part))
}
