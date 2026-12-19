import { parseCaptionLine } from '../heading-numbering/caption-line'
import { sourceBlocks, standaloneFormulaNumber } from './markdown-source-blocks'

export const unsafe = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\uD800-\uDFFF]/u
// Editing is deliberately limited to ordinary prose. Check the complete affected
// lines on BOTH sides: punctuation split between two patches can form markup.
type Prefixes = Partial<Record<'figure' | 'table' | 'code', string>>
function prose(line: string, prefixes?: Prefixes) {
  for (const kind of ['figure','table','code'] as const) if (parseCaptionLine(kind, line, prefixes?.[kind])) return false
  return !unsafe.test(line) && !standaloneFormulaNumber(line) &&
    !/^(?: {4}|\s*\t)/.test(line) && !/[\x60~*_\[\]<>|$\\]/.test(line) &&
    !/^\s*(?:[#>+=-]|\d+[.)]\s|(?:图|表|代码|公式|fig(?:ure)?\.?|table|listing|code)\s*[A-Z0-9一二三四五六七八九十])/i.test(line) &&
    !/(?:https?|file|data|javascript):/i.test(line)
}
export function proseRows(source: string, prefixes?: Prefixes) {
  const lines = source.split(/\r\n|\r|\n/), starts = [0]
  for (const m of source.matchAll(/\r\n|\r|\n/g)) starts.push(m.index! + m[0].length)
  const reserved = new Set<number>()
  for (const block of sourceBlocks(lines).values()) for (let i = block.start; i <= block.end; i++) reserved.add(i)
  const at = (offset: number) => {
    let lo = 0, hi = starts.length
    while (lo + 1 < hi) { const mid = (lo + hi) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid }
    return lo
  }
  const editable = (i: number) => !reserved.has(i) && prose(lines[i], prefixes) && !/^ {0,3}(?:=+|-+)\s*$/.test(lines[i + 1] ?? '')
  const allows = (start: number, end: number) => {
    for (let i = at(start); i <= at(end); i++) if (!editable(i)) return false
    return true
  }
  return { lines, starts, at, editable, allows }
}
