import { createHash } from 'crypto'
import { parseMarkdownHeadings } from '../infrastructure/markdown-headings'
import { scanHeadingNumber } from './heading-number-source-scanner'

export interface WrittenPrefixes {
  current: () => boolean
  markdown: string
  titles: ReadonlyMap<number, string>
  pending?: ReadonlyMap<number, string>
}

/** Follow unique heading text across moves. Only an isolated title edit on
 * the same level with the exact generated prefix may change the suffix. */
export function transferPrefixes(proof: WrittenPrefixes, markdown: string) {
  const titles = new Map<number, string>()
  const before = parseMarkdownHeadings(proof.markdown).headings
  const after = parseMarkdownHeadings(markdown).headings
  const unique = new Map<string, number>()
  const seen = new Set<string>()
  for (const row of before) unique.set(row.text, unique.has(row.text) ? -1 : row.line - 1)
  const stable = before.length === after.length && after.every((row, i) =>
    row.level === before[i].level && row.line === before[i].line)
  const duplicates = new Set<string>()
  for (const row of after) {
    if (seen.has(row.text)) duplicates.add(row.text)
    seen.add(row.text)
  }
  for (const [i, row] of after.entries()) {
    if (duplicates.has(row.text)) continue
    const index = unique.get(row.text)
    if (index != null) {
      const title = proof.titles.get(index)
      if (title) titles.set(row.line - 1, title)
      continue
    }
    if (!stable) continue
    const old = before[i], title = proof.titles.get(old.line - 1)
    if (!title || unique.get(old.text) !== old.line - 1 || seen.has(old.text)) continue
    const prefix = old.text.slice(0, -title.length)
    const suffix = row.text.slice(prefix.length)
    if (prefix && row.text.startsWith(prefix) && suffix.trim() && !/^\s/.test(suffix) &&
        !scanHeadingNumber(suffix).first) titles.set(row.line - 1, suffix)
  }
  return titles
}

// Only confirmed disk versions may survive a renderer restart. Never store
// document paths, titles or source in the profile. A miss grants no ownership.
const storageKey = 'inkchapter:verified-heading-prefixes:v1'
const digest = (text: string) => createHash('sha256').update(text, 'utf16le').digest('hex')
interface SavedVersion { file: string; version: string; positions: [number, number][]; pending?: [number, number][] }
type Archive = Pick<Storage, 'getItem' | 'setItem'>

function versions(store: Archive): SavedVersion[] {
  const value = JSON.parse(store.getItem(storageKey) ?? '[]')
  return Array.isArray(value) ? value.filter(v => v && typeof v.file === 'string' &&
    typeof v.version === 'string' && Array.isArray(v.positions)).slice(0, 32) : []
}

export function savePrefixHistory(store: Archive, file: string, markdown: string, titles: ReadonlyMap<number, string>,
  demoted: ReadonlyMap<number, string>) {
  const key = digest(file)
  const recent = versions(store).filter(v => v.file !== key)
  const positions: [number, number][] = []
  for (const row of parseMarkdownHeadings(markdown).headings) {
    const title = titles.get(row.line - 1)
    if (title && row.text.endsWith(title)) positions.push([row.line, row.text.length - title.length])
  }
  const lines = demoted.size ? markdown.split(/\r\n|\r|\n/) : []
  const pending: [number, number][] = []
  for (const [line, title] of demoted) {
    if (lines[line]?.endsWith(title)) pending.push([line, lines[line].length - title.length])
  }
  if (positions.length || pending.length) recent.unshift({ file: key, version: digest(markdown), positions, pending })
  store.setItem(storageKey, JSON.stringify(recent.slice(0, 32)))
}

export function loadPrefixHistory(store: Archive, file: string, markdown: string) {
  const key = digest(file)
  const saved = versions(store).find(v => v.file === key)
  if (!saved || saved.version !== digest(markdown)) return
  const positions = new Map(saved.positions), titles = new Map<number, string>()
  for (const row of parseMarkdownHeadings(markdown).headings) {
    const size = positions.get(row.line)
    if (!size || !Number.isInteger(size) || size <= 0 || size >= row.text.length) continue
    const scan = scanHeadingNumber(row.text)
    if (scan.first && !scan.extra.length && scan.first.raw.length === size && scan.title.trim() &&
        row.text.slice(size) === scan.title) titles.set(row.line - 1, scan.title)
  }
  const pending = new Map<number, string>()
  if (saved.pending?.length) {
    const lines = markdown.split(/\r\n|\r|\n/)
    for (const [line, size] of saved.pending) {
      if (!Number.isInteger(line) || !Number.isInteger(size) || size <= 0 || !lines[line]) continue
      const scan = scanHeadingNumber(lines[line])
      if (scan.first?.raw.length === size && !scan.extra.length && scan.title.trim() &&
          lines[line].slice(size) === scan.title) pending.set(line, scan.title)
    }
  }
  return titles.size || pending.size ? { titles, pending } : undefined
}
