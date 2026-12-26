import { fromMarkdown } from 'mdast-util-from-markdown'
import { math } from 'micromark-extension-math'
import { mathFromMarkdown } from 'mdast-util-math'
import type { SourceRange } from '../infrastructure/markdown-source-lines'
import type { SourceBlock } from '../infrastructure/markdown-source-blocks'
import type { NumberedObjectKind } from './caption-line'

/** Visible Markdown links, version 1. Only a reserved title opts text into maintenance. */
export type ObjectMode = 'auto' | 'manual' | 'none'
export type ReferenceDisplay = 'ref' | 'eqref' | 'number' | 'name'
export const objectPrefixes = { figure: 'fig-', table: 'tab-', code: 'lst-', formula: 'eq-' } as const
const kinds = { figure: 'figure', table: 'table', code: 'code', equation: 'formula' } as const
const idPattern = /^(?:fig|tab|lst|eq)-[a-z0-9][a-z0-9_-]{0,59}$/
const unsafe = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u

export interface ObjectLink {
  id: string
  text: string
  range: SourceRange
  /** Raw label, excluding brackets; visible characters may be entities. */
  label: SourceRange
}
export interface ObjectDefinition extends ObjectLink {
  kind: NumberedObjectKind
  mode: ObjectMode
  /** The label is the image alt itself, not a neighbouring paragraph. */
  imageTitle?: string
}
export interface ObjectReference extends ObjectLink {
  display: ReferenceDisplay
}
export interface ObjectLinkIssue {
  objectLinkId?: string
  code: 'invalid' | 'type' | 'competing' | 'orphan' | 'duplicate' | 'missing' | 'ambiguous' | 'unavailable' | 'stale' | 'number-conflict'
  range: SourceRange
}
export interface ObjectLinks {
  /** One-based line, like the caption scanner. */
  definitions: Map<number, ObjectDefinition>
  references: ObjectReference[]
  duplicates: Set<string>
  issues: ObjectLinkIssue[]
}

/** Backslash-escaped brackets break the entire link in Typora 1.6.7. */
export function objectLinkText(value: string): string {
  if (!value.trim() || unsafe.test(value) || value.length > 1024) throw Error('INVALID_OBJECT_TEXT')
  return value.replace(/[&<>\[\]\\*_~$|\x60]/g, ch => '&#' + ch.charCodeAt(0) + ';')
}

/** Keep the raw prefix, number and separator when only a caption name changes. */
export function renameObjectLabel(md:string, label:Readonly<SourceRange>, numberEnd:number | undefined, name:string) {
  let start = numberEnd ?? label.start
  let gap = ''
  if (numberEnd != null && name) {
    const spaces = md.slice(start,label.end).match(/^[ \t]*/)![0]
    start += spaces.length
    if (!spaces) gap = ' '
  }
  return { start, before:md.slice(start,label.end), after:name ? gap + objectLinkText(name) : '' }
}

export function objectDefinition(kind: NumberedObjectKind, text: string, id = '', mode: ObjectMode = 'auto'): string {
  if (id && (!idPattern.test(id) || !id.startsWith(objectPrefixes[kind]))) throw Error('INVALID_OBJECT_ID')
  if (kind === 'formula') throw Error('NOT_CAPTION_OBJECT')
  const title = kind
  return '[' + objectLinkText(text) + '](#' + id + ' "ic:' + title + (mode === 'auto' ? '' : ':' + mode) + '")'
}

export function objectReference(id: string, text: string, display: ReferenceDisplay): string {
  if (!idPattern.test(id) || (display === 'eqref' && !id.startsWith('eq-'))) throw Error('INVALID_OBJECT_ID')
  return '[' + objectLinkText(text) + '](#' + id + ' "ic:' + display + '")'
}

type Inline = Extract<ReturnType<typeof fromMarkdown>['children'][number], { type: 'paragraph' }>['children'][number]

export function definitionKind(role:string) {
  const match = /^(figure|table|code|equation)(?::(manual|none))?$/.exec(role)
  if (!match || match[1] === 'equation' && match[2]) return
  return { kind:kinds[match[1] as keyof typeof kinds], mode:(match[2] ?? 'auto') as ObjectMode }
}

export function figureRole(title:string) {
  const split = title.indexOf('#')
  if (!title.startsWith('ic:figure') || split < 0) return
  const parsed = definitionKind(title.slice(3,split)), id = title.slice(split+1)
  if (parsed?.kind !== 'figure' || id && (!idPattern.test(id) || !id.startsWith(objectPrefixes.figure))) return
  return { ...parsed,id }
}

/** No AST work on ordinary documents. The Markdown parser owns escapes and literal exclusion. */
export function scanObjectLinks(markdown: string, blocks: ReadonlyMap<number, SourceBlock>): ObjectLinks {
  const result: ObjectLinks = { definitions: new Map(), references: [], duplicates: new Set(), issues: [] }
  if (!markdown.includes('"ic:')) return result
  const protectedLines = new Set<number>()
  for (const block of blocks.values()) for (let i = block.start; i <= block.end; i++) protectedLines.add(i)
  const ids = new Set<string>()
  function visit(node: Inline, standalone: boolean): void {
    if (node.type === 'emphasis' || node.type === 'strong') {
      for (const child of node.children) visit(child, false)
      return
    }
    if (node.type !== 'link' || !node.title?.startsWith('ic:') || !node.position) return
    const { start, end } = node.position
    if (start.offset == null || end.offset == null || protectedLines.has(start.line - 1)) return
    const range = { start: start.offset, end: end.offset, startLine: start.line - 1, endLine: end.line - 1 }
    const fail = (code: ObjectLinkIssue['code']) => { result.issues.push({ code, range }) }
    const raw = markdown.slice(range.start, range.end)
    const tail = '](' + node.url + ' "' + node.title + '")'
    if (start.line !== end.line || !raw.endsWith(tail) || !node.url.startsWith('#') ||
        node.children.length !== 1 || node.children[0].type !== 'text') return fail('invalid')
    const text = node.children[0].value, id = node.url.slice(1)
    if (!text.trim() || text.length > 1024 || unsafe.test(text) || (id && !idPattern.test(id))) return fail('invalid')
    const label = { ...range, start: range.start + 1, end: range.end - tail.length }
    const link = { id, text, range, label }
    const role = node.title.slice(3)
    if (role === 'ref' || role === 'eqref' || role === 'number' || role === 'name') {
      if (!id) return fail('invalid')
      if (role === 'eqref' && !id.startsWith('eq-')) return fail('type')
      result.references.push({ ...link, display: role })
      return
    }
    const parsed = definitionKind(role)
    if (!parsed || !standalone) return fail('invalid')
    const { kind, mode } = parsed
    if (id && !id.startsWith(objectPrefixes[kind])) return fail('type')
    if (id && ids.has(id)) result.duplicates.add(id)
    if (id) ids.add(id)
    result.definitions.set(start.line, { ...link, kind, mode })
  }
  const tree = fromMarkdown(markdown, { extensions: [math()], mdastExtensions: [mathFromMarkdown()] })
  for (const block of tree.children) {
    if (block.type !== 'paragraph' && block.type !== 'heading') continue
    for (const node of block.children) visit(node, block.type === 'paragraph' && block.children.length === 1)
  }
  for (const { id, range } of result.definitions.values()) {
    if (result.duplicates.has(id)) result.issues.push({ code: 'duplicate', range, objectLinkId: id })
  }
  return result
}

export interface ResolvedReference extends ObjectReference {
  /** Only unique, well-bound definitions have a target index in this source snapshot. */
  targetIndex?: number
  expectedText?: string
  state: 'current' | 'stale' | 'ambiguous' | 'missing' | 'unavailable'
}

export interface ReferenceTarget {
  index: number
  name: string
  number: string
  prefix: string
  kind: NumberedObjectKind
}

export function referenceLabel(target: ReferenceTarget, display: ReferenceDisplay): string {
  if (display === 'name') return target.name // historical name references are read-only for equations
  if (!target.number || display === 'number') return target.number
  if (display === 'eqref') return target.kind === 'formula' ? '(' + target.number + ')' : ''
  if (target.kind === 'formula') return (target.prefix || '公式') + ' (' + target.number + ')'
  return [target.prefix, target.number].filter(Boolean).join(' ')
}

export function resolveObjectReferences(links: ObjectLinks, targets: ReadonlyMap<string, ReferenceTarget>): ResolvedReference[] {
  return links.references.map(ref => {
    const target = targets.get(ref.id)
    const expectedText = target && referenceLabel(target, ref.display)
    const state = links.duplicates.has(ref.id) ? 'ambiguous' : !target ? 'missing'
      : !expectedText || expectedText.length > 1024 || unsafe.test(expectedText) ? 'unavailable'
      : ref.text === expectedText ? 'current' : 'stale'
    if (state !== 'current') links.issues.push({ code: state, range: ref.range, ...(state === 'missing' && { objectLinkId: ref.id }) })
    return { ...ref, state, targetIndex: target?.index, expectedText }
  })
}
