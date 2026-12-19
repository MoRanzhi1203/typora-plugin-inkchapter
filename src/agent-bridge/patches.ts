import { createHash } from 'crypto'
import { parseCaptionLine } from '../heading-numbering/caption-line'
import { sourceBlocks, standaloneFormulaNumber } from '../infrastructure/markdown-source-blocks'
import { applySourcePatches, preservesLiterals } from '../infrastructure/document-source-transaction'
import { parseMarkdownHeadings } from '../heading-numbering/heading-number-persistence'
import { Refusal } from './document'
import type { Patch } from './protocol'

const protectedSource = () => { throw new Refusal('PROTECTED_SOURCE') }
const boundary = (s: string, i: number) => !/^(?:[\uD800-\uDBFF][\uDC00-\uDFFF]|\r\n)$/.test(s.slice(i - 1, i + 1))
const unsafe = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\uD800-\uDFFF]/u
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
function rows(source: string, prefixes?: Prefixes) {
  const lines = source.split(/\r\n|\r|\n/), starts = [0]
  for (const m of source.matchAll(/\r\n|\r|\n/g)) starts.push(m.index! + m[0].length)
  const reserved = new Set<number>()
  for (const block of sourceBlocks(lines).values()) for (let i = block.start; i <= block.end; i++) reserved.add(i)
  const at = (offset: number) => {
    let lo = 0, hi = starts.length
    while (lo + 1 < hi) { const mid = (lo + hi) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid }
    return lo
  }
  const verify = (start: number, end: number) => {
    for (let i = at(start); i <= at(end); i++) {
      if (reserved.has(i) || !prose(lines[i], prefixes) || /^ {0,3}(?:=+|-+)\s*$/.test(lines[i + 1] ?? '')) protectedSource()
    }
  }
  return { at, verify }
}
export function candidate(source: string, changes: readonly Patch[], diagnostic: boolean, prefixes?: Prefixes) {
  if (!changes.length || changes.length > 24 || source.length > 512 * 1024 ||
      Buffer.byteLength(JSON.stringify(changes)) > 12000) throw new Refusal('LIMIT_EXCEEDED')
  let last = -1, stop = 0, retained = false
  const original = rows(source, prefixes)
  for (const { start, end, before, after } of changes) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= last || start < stop || end < start ||
      end > source.length || before === after || !boundary(source, start) || !boundary(source, end)) throw new Refusal('INVALID_REQUEST')
    if (source.slice(start, end) !== before) throw new Refusal('STALE_SOURCE')
    if (unsafe.test(after) || unsafe.test(before)) protectedSource()
    if (!diagnostic) {
      original.verify(start, end)
      if (/\r(?!\n)/.test(after) || (/\r\n/.test(source) ? /(^|[^\r])\n/.test(after) : after.includes('\r'))) protectedSource()
    }
    retained ||= !!source.slice(stop, start).trim()
    last = start; stop = end
  }
  if (!diagnostic && !retained && !source.slice(stop).trim()) protectedSource()
  const next = applySourcePatches(source, changes)
  if (next === source || !next.trim() || !preservesLiterals(source, next)) protectedSource()
  const updated = rows(next, prefixes)
  let delta = 0
  for (const p of changes) {
    if (!diagnostic) updated.verify(p.start + delta, p.start + delta + p.after.length)
    delta += p.after.length - p.before.length
  }
  return { next, hash: createHash('sha256').update(next).digest('hex') }
}
export function describeChanges(source: string, changes: readonly Patch[]) {
  const { at } = rows(source), headings = parseMarkdownHeadings(source).headings
  return changes.map(p => {
    const line = at(p.start) + 1
    let section = ''
    for (const h of headings) { if (h.line > line) break; section = h.text.slice(0, 96) }
    return { ...p, line, endLine: at(p.end) + 1, section }
  })
}
