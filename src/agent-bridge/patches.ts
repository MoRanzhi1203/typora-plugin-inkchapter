import { createHash } from 'crypto'
import { matchesReviewedBody, type ReviewedBody } from '../infrastructure/reviewed-object-body'
import { matchesSectionMove, type Rotation } from '../infrastructure/section-rotation'
import { proseRows, unsafe } from '../infrastructure/prose-boundaries'
import { applySourcePatches, matchesFenceLanguages, preservesLiterals } from '../infrastructure/document-source-transaction'
import { parseMarkdownHeadings } from '../infrastructure/markdown-headings'
import { Refusal } from './document'
import type { Patch } from './protocol'

const protectedSource = () => { throw new Refusal('PROTECTED_SOURCE') }
const boundary = (s: string, i: number) => !/^(?:[\uD800-\uDBFF][\uDC00-\uDFFF]|\r\n)$/.test(s.slice(i - 1, i + 1))
type Prefixes = Parameters<typeof proseRows>[1]
export function candidate(source: string, changes: readonly Patch[], diagnostic: boolean, prefixes?: Prefixes, rotation?: Rotation, languageOnly = false, body?: ReviewedBody) {
  if (!changes.length || changes.length > 24 || source.length > 512 * 1024 ||
      (rotation ? changes.length !== 1 : Buffer.byteLength(JSON.stringify(changes)) > 12000)) throw new Refusal('LIMIT_EXCEEDED')
  let last = -1, stop = 0, retained = false
  const original = diagnostic ? undefined : proseRows(source, prefixes)
  for (const { start, end, before, after } of changes) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= last || start < stop || end < start ||
      end > source.length || before === after || !boundary(source, start) || !boundary(source, end)) throw new Refusal('INVALID_REQUEST')
    if (source.slice(start, end) !== before) throw new Refusal('STALE_SOURCE')
    if (unsafe.test(after) || unsafe.test(before)) protectedSource()
    if (!diagnostic) {
      if (!original!.allows(start, end)) protectedSource()
      if (/\r(?!\n)/.test(after) || (/\r\n/.test(source) ? /(^|[^\r])\n/.test(after) : after.includes('\r'))) protectedSource()
    }
    retained ||= !!source.slice(stop, start).trim()
    last = start; stop = end
  }
  if (!diagnostic && !retained && !source.slice(stop).trim()) protectedSource()
  const next = applySourcePatches(source, changes)
  if (next === source || !next.trim()) protectedSource()
  if (body) {
    if (!diagnostic || rotation || languageOnly || changes.length !== (body.binding?.reference ? 2 : 1) || !matchesReviewedBody(source,next,body)) protectedSource()
  } else if (rotation) {
    if (!diagnostic || languageOnly || !matchesSectionMove(source,next,rotation)) protectedSource()
  } else if (languageOnly) {
    if (!diagnostic || !matchesFenceLanguages(source,next,changes)) protectedSource()
  } else if (!preservesLiterals(source,next)) protectedSource()
  const updated = diagnostic ? undefined : proseRows(next, prefixes)
  let delta = 0
  for (const p of changes) {
    if (!diagnostic && !updated!.allows(p.start + delta, p.start + delta + p.after.length)) protectedSource()
    delta += p.after.length - p.before.length
  }
  return { next, hash: createHash('sha256').update(next).digest('hex') }
}
export function describeChanges(source: string, changes: readonly Patch[]) {
  const { at } = proseRows(source), headings = parseMarkdownHeadings(source).headings
  return changes.map(p => {
    const line = at(p.start) + 1
    let section = ''
    for (const h of headings) { if (h.line > line) break; section = h.text.slice(0, 96) }
    return { ...p, line, endLine: at(p.end) + 1, section }
  })
}
