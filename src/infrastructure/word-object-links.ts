import { createHash } from 'crypto'
import { matchesObjectLink, ObjectExportError, type ExportDefinition, type ExportObjectLinks } from '../heading-numbering/export-object-links'
import type { ResolvedReference } from '../heading-numbering/object-links'
import type { Block, Inline } from './word-equation-fields'

export type WordLink = ExportDefinition | ResolvedReference

/** Word limits bookmark names to 40 characters and compares them case-insensitively. */
export function bookmark(item: { id:string; index?:number }, part: string) {
  const key = item.id || ('index' in item ? ':' + item.index : '')
  return 'IC_' + part + '_' + createHash('sha256').update(key).digest('hex').slice(0,24)
}

export function destination(item: WordLink) {
  return bookmark(item, 'role' in item ? 'caption' : item.display)
}

// Both Pandoc routes must retain exactly the reserved links from the checked snapshot.
function linkCursor(links: ExportObjectLinks) {
  const definitions = links.definitions.filter(item => !item.imageTitle)
  let ref = 0, title = 0
  return {
    take(text: string, href: string, role: string) {
      const item = /^ic:(?:ref|number|name|eqref)$/.test(role) ? links.references[ref++] : definitions[title++]
      if (!item || !matchesObjectLink(text,href,role,item)) throw new ObjectExportError()
      return '#' + destination(item)
    },
    finish() {
      if (ref !== links.references.length || title !== definitions.length) throw new ObjectExportError()
    },
  }
}

export function nativeWordLinks(native: string, links: ExportObjectLinks) {
  const cursor = linkCursor(links)
  // Consume entire quoted strings first: even a literal Pandoc Link in code is opaque.
  const token = /"(?:[^"\\]|\\.)*"|\bLink \("",\s*\[\],\s*\[\]\) \[((?:Str "(?:[^"\\]|\\.)*"|Space|,\s*)+)\] \("(#[^"]*)",\s*"(ic:[a-z:]+)"\)/g
  const result = native.replace(token, (full, body: string | undefined, href: string, role: string) => {
    if (!body) return full
    const text = Array.from(body.matchAll(/Str ("(?:[^"\\]|\\.)*")|Space/g), m => m[1] ? JSON.parse(m[1]) : ' ').join('')
    return 'Link ("", [], []) [' + body + '] ("' + cursor.take(text, href, role) + '", "")'
  })
  cursor.finish()
  return result
}

export function jsonWordLinks(blocks: Block[], links: ExportObjectLinks) {
  const cursor = linkCursor(links)
  function visit(value: unknown) {
    if (Array.isArray(value)) return value.forEach(visit)
    if (!value || typeof value !== 'object') return
    const node = value as Inline
    if (node.t !== 'Link') { if (node.c) visit(node.c); return }
    if (!Array.isArray(node.c)) return
    const [, label, target] = node.c
    if (!Array.isArray(label) || !Array.isArray(target) || !target[1]?.startsWith('ic:')) return
    const text = label.map((n: Inline) => n.t === 'Str' ? n.c : n.t === 'Space' ? ' ' : '\0').join('')
    node.c[2] = [cursor.take(text, target[0], target[1]), '']
  }
  visit(blocks)
  cursor.finish()
}
