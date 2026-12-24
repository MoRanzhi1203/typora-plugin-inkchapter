import { onlyTableStyleChanged } from './document-properties'
import { canonicalNumberLabel } from './heading-number-source-scanner'
import { objectLinkText, referenceLabel, type ObjectLinkIssue, type ObjectMode, type ResolvedReference } from './object-links'
import type { SourcePatch } from '../infrastructure/source-patches'
import { parseLineSpans, type SourceRange } from '../infrastructure/markdown-source-lines'
import type { SourceHeadingLine } from '../infrastructure/markdown-headings'
import {
  analyzeObjectNumbers, renumberCaption,
  type NumberedObjectKind, type ObjectNumberPersistenceFacts, type PlannedObjectNumber,
} from './object-number-persistence'

export interface ObjectSourceVersion {
  documentKey: string | null
  sourceRevision?: number | null
  markdown: string
}

/** A symbol is local to one snapshot. It cannot be serialized into the ownership ledger. */
export interface DocumentObject {
  readonly equationIdRange?: Readonly<SourceRange>
  readonly runtimeKey: symbol
  readonly kind: NumberedObjectKind | 'diagram'
  readonly persistentId?: string
  readonly mode: ObjectMode
  readonly references: readonly ResolvedReference[]
  readonly metadataRange?: Readonly<SourceRange>
  readonly labelRange?: Readonly<SourceRange>
  readonly definitionText?: string
  readonly imageTitle?: string
  readonly numberRange?: Readonly<SourceRange>
  readonly name: string
  readonly figureAlt?: string
  readonly sourceRange: Readonly<SourceRange>
  readonly captionRange?: Readonly<SourceRange>
  readonly headingLine: number | null
  readonly headingTitle: string
  readonly prefix: string
  readonly binding: 'unbound' | 'explicit' | 'candidate' | 'managed' | 'ambiguous' | 'author-tag'
  readonly numbering: Readonly<PlannedObjectNumber>
  readonly effectiveNumber: string
  readonly proposedCaption?: string
}

/** Both workbench views present the number already resolved for this occurrence. */
export function objectListLabel(item: DocumentObject, fallback = '') {
  const number = item.mode === 'none' ? '' : item.effectiveNumber
  const label = referenceLabel({kind:item.numbering.kind, prefix:item.prefix, number, name:item.name, index:item.numbering.ordinal}, 'ref')
  if (item.kind === 'formula') return label || '公式'
  if (!label || item.name === label || item.name.startsWith(label + ' ')) return item.name || label
  return [label, item.name || fallback].filter(Boolean).join(' ')
}

/** Read-only source view. Neither stale numbers nor repeated content identify a persistent object. */
export class DocumentObjectRegistry {
  readonly objects: readonly DocumentObject[]
  readonly references: readonly ResolvedReference[]
  readonly issues: readonly ObjectLinkIssue[]
  private readonly byId = new Map<string, DocumentObject>()
  private readonly byKey = new Map<symbol, DocumentObject>()
  private readonly locations: { range: Readonly<SourceRange>; object: DocumentObject }[] = []
  private readonly version: ObjectSourceVersion
  readonly headings: readonly Readonly<SourceHeadingLine>[]
  readonly duplicateIds:ReadonlySet<string>

  constructor(source: ObjectSourceVersion, facts: ObjectNumberPersistenceFacts) {
    const { markdown, documentKey, sourceRevision } = source
    this.version = { markdown, documentKey, sourceRevision }
    const { scan, plan, references } = analyzeObjectNumbers(markdown, { ...facts, mode: 'render', policy: 'detect-only' })
    this.headings = scan.headings
    this.duplicateIds = scan.links.duplicates
    const headingNames = new Map(scan.headings.map(h => [h.line, h.text]))
    const inbound = new Map<number, ResolvedReference[]>()
    for (const ref of references) {
      Object.freeze(ref.label); Object.freeze(ref.range); Object.freeze(ref)
      if (ref.targetIndex == null) continue
      const group = inbound.get(ref.targetIndex) ?? []
      group.push(ref)
      inbound.set(ref.targetIndex, group)
    }
    this.references = Object.freeze(references)

    this.objects = Object.freeze(scan.objects.map((item, index) => {
      const numbering = plan.objects[index]
      const { caption, sourceRange, captionRange } = item
      const enabled = facts.configs[item.kind].enabled === true
      const expected = enabled ? numbering.expected?.numberText ?? '' : ''
      const managed = numbering.ownership === 'inkchapter' || numbering.ownership === 'adopted'
      const { definition } = item
      const mode = definition?.mode ?? 'auto'
      const binding = item.blocked || item.duplicateCaptions.length ? 'ambiguous' : definition || item.equationId ? 'explicit' : !caption ? 'unbound'
        : caption.placement === 'tag' ? 'author-tag' : managed ? 'managed' : 'candidate'
      const proposed = mode === 'auto' && caption && expected && item.kind !== 'formula' && binding !== 'ambiguous'
        ? renumberCaption(caption, expected) : undefined
      // Diagrams retain the code counter and ordinal, never an extra figure counter.
      const kind = item.kind === 'code' && /^mermaid(?:\s|$)/i.test(item.fenceInfo ?? '') ? 'diagram' : item.kind
      if (numbering.expected) Object.freeze(numbering.expected)
      Object.freeze(numbering.duplicateCaptionLines)
      const object: DocumentObject = Object.freeze({
        runtimeKey: Symbol(kind), kind, mode, persistentId: item.equationId?.id || definition?.id || undefined, definitionText: definition?.text, imageTitle:definition?.imageTitle,
        equationIdRange: item.equationId && Object.freeze(item.equationId.range),
        labelRange: definition && Object.freeze(definition.label),
        metadataRange: definition && Object.freeze(definition.range), references: Object.freeze(inbound.get(index) ?? []),
        numberRange: captionRange && caption?.numberOffset != null && caption.numberText ? Object.freeze({ ...captionRange,
          start: captionRange.start + caption.numberOffset, end: captionRange.start + caption.numberOffset + caption.numberText.length,
        }) : undefined,
        figureAlt: item.figureAlt?.trim(),
        name: kind === 'formula' ? '' : caption?.title || item.figureAlt?.trim() || '',
        sourceRange: Object.freeze(sourceRange), captionRange: captionRange && Object.freeze(captionRange),
        headingLine: item.headingLine, headingTitle: headingNames.get(item.headingLine ?? 0) ?? '',
        prefix: caption?.prefix || facts.configs[item.kind].prefix.trim(), binding, numbering: Object.freeze(numbering),
        effectiveNumber: numbering.detectedNumber || expected,
        proposedCaption: proposed !== caption?.raw ? proposed : undefined,
      })
      if (object.persistentId && binding === 'explicit') this.byId.set(object.persistentId, object)
      this.byKey.set(object.runtimeKey, object)
      this.locations.push({ range: sourceRange, object })
      const title = captionRange ?? definition?.range
      if (title) this.locations.push({ range: title, object })
      return object
    }))
    if (this.objects.some(o => o.mode === 'manual')) {
      const used = new Map<string, number>()
      const key = (o: DocumentObject) => o.numbering.kind + ':' + o.numbering.expected?.scopeKey + ':' + canonicalNumberLabel(o.effectiveNumber)
      for (const o of this.objects) {
        if (!o.effectiveNumber || o.binding === 'ambiguous') continue
        const id = key(o)
        used.set(id, (used.get(id) ?? 0) + 1)
      }
      for (const o of this.objects) {
        if (o.mode === 'manual' && o.metadataRange && (used.get(key(o)) ?? 0) > 1) {
          scan.links.issues.push({ code:'number-conflict', range:o.metadataRange })
        }
      }
    }
    this.issues = Object.freeze(scan.links.issues.map(issue => Object.freeze({ ...issue, range:Object.freeze(issue.range) })))
    this.locations.sort((a, b) => a.range.start - b.range.start)
  }

  /** Locate the referring section, not the target section. Bound work even on Base64 lines. */
  referenceContext(ref:ResolvedReference) {
    const { start, end, startLine } = ref.range
    // The Markdown walk already emits references in source order. Reject other snapshots.
    let index = 0, limit = this.references.length
    while (index < limit) {
      const mid = (index+limit) >>> 1
      if (this.references[mid].range.start < start) index = mid+1
      else limit = mid
    }
    if (this.references[index] !== ref) return
    const { markdown } = this.version
    let lo = 0, hi = this.headings.length
    while (lo < hi) {
      const mid = (lo+hi) >>> 1
      if (this.headings[mid].line <= startLine+1) lo = mid+1
      else hi = mid
    }
    // Do not show another link's raw destination as context for this target.
    const left=this.references[index-1]?.range.end ?? 0
    const right=this.references[index+1]?.range.start ?? markdown.length
    const before = markdown.slice(Math.max(left,start-42),start).split(/\r?\n/).pop() ?? ''
    const after = markdown.slice(end,Math.min(right,end+42)).split(/\r?\n/)[0]
    return { line:startLine+1, heading:this.headings[lo-1]?.text ?? '',
      excerpt:(before+ref.text.slice(0,80)+after).trim() }
  }

  /** Repair a typed number together with just its dependent labels, in original coordinates. */
  numberRepair(item: DocumentObject) {
    const expected = item.numbering.expected?.numberText
    if (!expected || !item.numberRange || !item.proposedCaption || this.byKey.get(item.runtimeKey) !== item) return []
    const result = [this.replacement(item.numberRange, expected)]
    for (const ref of item.references) {
      if (ref.display === 'name' || ref.state === 'unavailable') continue
      const label = referenceLabel({ kind:item.numbering.kind, number:expected, prefix:item.prefix,
        name:item.name, index:item.numbering.ordinal }, ref.display)
      if (label && label !== ref.text) result.push(this.replacement(ref.label, objectLinkText(label)))
    }
    return result
  }

  referenceRepair(ref: ResolvedReference) {
    if (ref.state !== 'stale' || !ref.expectedText || ref.targetIndex == null) return
    const target = this.objects[ref.targetIndex]
    if (!target?.references.includes(ref) || (target.proposedCaption && ref.display !== 'name')) return
    return this.replacement(ref.label, objectLinkText(ref.expectedText))
  }

  private replacement(range: SourceRange, after: string): SourcePatch & { line: number } {
    return { start:range.start, before:this.version.markdown.slice(range.start, range.end), after, line:range.startLine }
  }

  /** Bound a section by its ATX heading and the next peer or ancestor, never a text search. */
  sectionOf(item: DocumentObject) {
    if (item.headingLine == null || this.byKey.get(item.runtimeKey) !== item) return
    const heading = this.headings.find(h => h.line === item.headingLine)
    if (!heading) return
    const next = this.headings.find(h => h.line > heading.line && h.level <= heading.level)
    const lines = parseLineSpans(this.version.markdown)
    return { start:lines[heading.line - 1].start, end:next ? lines[next.line - 1].start : this.version.markdown.length }
  }

  getById(id: string): DocumentObject | undefined { return this.byId.get(id) }

  owns(item: DocumentObject, markdown: string): boolean {
    return this.version.markdown === markdown && this.byKey.get(item.runtimeKey) === item
  }

  /** Caption text / link decoration only. Offsets and runtime handles remain stale. */
  samePresentation(source: ObjectSourceVersion): boolean {
    return !!source.documentKey && source.documentKey===this.version.documentKey &&
      onlyTableStyleChanged(this.version.markdown,source.markdown)
  }

  matches(source: ObjectSourceVersion): boolean {
    return this.version.documentKey === source.documentKey && this.version.sourceRevision === source.sourceRevision
      && this.version.markdown === source.markdown
  }

  resolve(key: symbol, current: ObjectSourceVersion): DocumentObject | undefined {
    return this.matches(current) ? this.byKey.get(key) : undefined
  }

  at(offset: number): DocumentObject | undefined {
    if (!Number.isSafeInteger(offset) || offset < 0) return undefined
    let lo = 0, hi = this.locations.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      const { range, object } = this.locations[mid]
      if (offset < range.start) hi = mid
      else if (offset >= range.end) lo = mid + 1
      else return object
    }
  }
}
