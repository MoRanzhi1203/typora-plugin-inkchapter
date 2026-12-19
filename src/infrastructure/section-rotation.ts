import { parseMarkdownHeadings } from './markdown-headings'
import { sourceBlocks } from './markdown-source-blocks'

/** Host-only coordinates. Neither source offsets nor replacement text are accepted from callers. */
export interface Rotation { start: number; middle: number; end: number }

export function rotateSections(source: string, { start, middle, end }: Rotation) {
  const left = source.slice(start,middle), right = source.slice(middle,end)
  const cut = (value: string) => {
    let i = value.length
    while (i && (value[i - 1] === '\r' || value[i - 1] === '\n')) i--
    return i
  }
  const a = cut(left), b = cut(right)
  return right.slice(0,b) + left.slice(a) + left.slice(0,a) + right.slice(b)
}

/** Recompute the entire candidate at the write boundary. One side must be a single
 * subtree. A token multiset alone would allow moving code out of its section. */
export function matchesSectionMove(source: string, next: string, span: Rotation): boolean {
  const { start, middle, end } = span
  if (!(start >= 0 && start < middle && middle < end && end <= source.length) || next === source ||
      next !== source.slice(0,start) + rotateSections(source,span) + source.slice(end)) return false
  const starts = [0]
  for (const m of source.matchAll(/\r\n|\r|\n/g)) starts.push(m.index! + m[0].length)
  const headings = parseMarkdownHeadings(source).headings
  const index = (pos: number) => pos === source.length ? headings.length : headings.findIndex(h => starts[h.line - 1] === pos)
  const lo = index(start), mid = index(middle), hi = index(end)
  if (lo < 0 || mid <= lo || hi <= mid) return false
  const level = headings[lo].level
  if (level === 1 || headings[mid].level !== level || headings[hi]?.level > level) return false
  const rows = headings.slice(lo,hi)
  if (rows.some(h => h.level < level) || rows.slice(1,mid-lo).some(h => h.level === level) &&
      rows.slice(mid-lo+1).some(h => h.level === level)) return false
  const reordered = <T>(values: T[], a: number, b: number, c: number) =>
    values.slice(0,a).concat(values.slice(b,c), values.slice(a,b), values.slice(c))
  const expected = reordered(headings,lo,mid,hi), actual = parseMarkdownHeadings(next).headings
  if (expected.length !== actual.length || expected.some((h,i) => h.raw !== actual[i].raw)) return false
  const blocks = (text: string) => {
    const lines = text.split(/\r\n|\r|\n/), offsets = [0]
    for (const m of text.matchAll(/\r\n|\r|\n/g)) offsets.push(m.index! + m[0].length)
    return [...sourceBlocks(lines).values()].map(b => ({ ...b, at: offsets[b.start],
      raw: text.slice(offsets[b.start],offsets[b.end] + lines[b.end].length) }))
  }
  const before = blocks(source), after = blocks(next)
  const count = (pos: number) => before.filter(b => b.at < pos).length
  const moved = reordered(before,count(start),count(middle),count(end))
  return moved.length === after.length && moved.every((b,i) => b.closed && after[i].closed &&
    b.kind === after[i].kind && b.nested === after[i].nested && b.raw === after[i].raw)
}
