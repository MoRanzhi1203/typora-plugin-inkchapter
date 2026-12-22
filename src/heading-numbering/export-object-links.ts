import { markdownColumns } from './export-table-columns'
import type { ExportNumbers } from './export-numbers'
import { resolveObjectReferences, type ObjectMode, type ReferenceTarget, type ResolvedReference } from './object-links'
import { visibleCaption, type ParsedNumberedObjects } from './object-number-persistence'

/** Both packages project the same coordinates; only caption ownership differs. */
export function exportBlocks<T extends { kind:string; startLine:number; endLine:number }>(
  markdown:string, scan:ParsedNumberedObjects, objects:readonly T[], formulas:(string|null)[],
  binding:(object:T)=>NonNullable<ExportNumbers['figures']>[number], references?:ResolvedReference[],
) {
  const lines = markdown.split(/\r\n?|\n/)
  const fences:ExportNumbers['fences'] = [], figures:NonNullable<ExportNumbers['figures']> = [], tables:typeof figures = []
  for (const item of objects) {
    if (item.kind === 'code') fences.push({ ...binding(item), body:lines.slice(item.startLine,item.endLine-1).join('\n') })
    else if (item.kind === 'figure') figures.push(binding(item))
    else if (item.kind === 'table') tables.push(binding(item))
  }
  return { links:exportObjectLinks(scan,formulas,references), fences, formulas, figures, tables,
    columns:markdownColumns(lines,{ objects }), styled:true }
}

export class ObjectExportError extends Error {
  constructor() { super('题注或交叉引用与文档不一致，请检查文档对象后再导出') }
}

export interface ExportDefinition extends ReferenceTarget {
  id: string
  role: string
  mode: ObjectMode
  ordinal: number
  text: string
  imageTitle?: string
  caption: string
}
export interface ExportObjectLinks {
  equations?: readonly (ReferenceTarget & { id:string; ordinal:number; sequence:number })[]
  definitions: readonly ExportDefinition[]
  references: readonly ResolvedReference[]
}

/** Typora 1.6.7 collapses non-heading destinations to '#'. Preserve identity before serialization. */
export function exportObjectLinks(scan: ParsedNumberedObjects, formulas: (string | null)[],
  resolved?: ResolvedReference[]): ExportObjectLinks | undefined {
  const { links } = scan
  const equations: NonNullable<ExportObjectLinks['equations']>[number][] = []
  if (!scan.objects.some(o => o.equationId) && !links.definitions.size && !links.references.length && !links.issues.length) return
  const definitions: ExportDefinition[] = []
  const targets = new Map<string, ReferenceTarget>()
  let sequence = 0
  scan.objects.forEach((item, index) => {
    const { definition, kind, ordinal, caption } = item
    if (kind === 'formula' && formulas[ordinal]) sequence++
    if (item.equationId) {
      if (item.blocked || item.duplicateCaptions.length) throw new ObjectExportError()
      const target = { id:item.equationId.id, index, kind, ordinal, sequence:sequence-1,
        prefix:'公式', name:'', number:formulas[ordinal]?.slice(1,-1) ?? '' }
      equations.push(target)
      targets.set(target.id,target)
    }
    if (!definition) return
    if (item.blocked || item.duplicateCaptions.length) throw new ObjectExportError()
    const { id, text, mode } = definition
    const role = 'ic:' + (kind === 'formula' ? 'equation' : kind) + (mode === 'auto' ? '' : ':' + mode)
    const target = { id, text, role, mode, kind, ordinal, index, imageTitle:definition.imageTitle, caption:visibleCaption(item)!,
      prefix:caption?.prefix ?? '', number:caption?.numberText ?? (kind === 'formula' ? formulas[ordinal]?.slice(1,-1) ?? '' : ''),
      name:kind === 'formula' ? text : caption?.title || item.figureAlt?.trim() || '' }
    definitions.push(target)
    if (id) targets.set(id, target)
  })
  const references = resolved ?? resolveObjectReferences(links, targets)
  if (links.issues.some(issue => issue.code !== 'stale') || definitions.length !== links.definitions.size ||
      references.some(ref => !ref.expectedText || targets.get(ref.id)?.index !== ref.targetIndex)) throw new ObjectExportError()
  return { definitions, references, equations }
}

export function matchesObjectLink(text: string, href: string | null, title: string | null,
  item: ExportDefinition | ResolvedReference): boolean {
  const role = 'role' in item ? item.role : 'ic:' + item.display
  if (title !== role || text !== item.text) return false
  if (href === '#' || href === '#' + item.id) return true
  // Typora 1.6.7 treats a trailing duplicate-heading suffix as part of
  // the collapsed anchor (#fig-2 → #-2). Never accept a different suffix.
  return !!href && /^#-(?:[2-9]|[1-9]\d+)$/.test(href) && item.id.endsWith(href.slice(1))
}
