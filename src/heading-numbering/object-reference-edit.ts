import { randomBytes } from 'crypto'
import { applySourcePatches, type SourcePatch } from '../infrastructure/source-patches'
import { DocumentObjectRegistry, type DocumentObject } from './document-object-registry'
import type { ObjectNumberPersistenceFacts } from './object-number-persistence'
import { objectDefinition, objectPrefixes, objectReference, referenceLabel, type ReferenceDisplay } from './object-links'

export function newObjectId(kind: DocumentObject['numbering']['kind']) {
  return objectPrefixes[kind] + randomBytes(12).toString('hex')
}

export function referencePreview(item: DocumentObject, display: ReferenceDisplay, formulaName = '') {
  const kind = item.numbering.kind
  return referenceLabel({ kind, index:item.numbering.ordinal, number:item.effectiveNumber,
    name:item.name || (kind === 'formula' ? formulaName.trim() : ''), prefix:item.prefix }, display)
}

export function insertTitle(item: DocumentObject, markdown: string, title: string): SourcePatch {
  const { start, end } = item.sourceRange
  const above = item.numbering.kind === 'table' || item.numbering.kind === 'code'
  const eol = markdown.slice(end).match(/^[ \t]*(\r\n?|\n)/)?.[1] ?? markdown.match(/\r\n?|\n/)?.[0] ?? '\n'
  const gap = eol + eol
  const at = above ? start : end + (markdown.slice(end).match(/^[ \t]*/)?.[0].length ?? 0)
  return { start:at, before:'', after:above ? title + gap : gap + title }
}

/** Adopt only a plain title. Markdown formatting and author escapes must survive untouched. */
export function adoptTitle(item: DocumentObject, markdown: string, id = ''): SourcePatch {
  if (!item.captionRange || item.metadataRange || item.binding === 'ambiguous' || item.kind === 'formula') throw Error('UNSAFE_CAPTION')
  const { start, end } = item.captionRange
  const raw = markdown.slice(start, end), title = raw.trim()
  if (/[\\\[\]<>*_~$|\x60]|&(?:#\d+|\w+);/.test(title)) throw Error('RICH_CAPTION')
  return { start:start + raw.indexOf(title), before:title, after:objectDefinition(item.numbering.kind, title, id) }
}

/** One user-initiated edit: bind the chosen occurrence if needed, then insert its first reference. */
export function planReferenceInsertion(
  view: DocumentObjectRegistry, item: DocumentObject, markdown: string, facts: ObjectNumberPersistenceFacts,
  offset: number, display: ReferenceDisplay, formulaName = '', allocate = newObjectId,
) {
  if (!view.owns(item, markdown) || item.binding === 'ambiguous' || !Number.isSafeInteger(offset)
    || offset < 0 || offset > markdown.length || view.at(offset) || (offset && view.at(offset - 1))) throw Error('STALE_OBJECT')
  const { kind, ordinal } = item.numbering
  const id = item.persistentId || allocate(kind)
  const text = referencePreview(item, display, formulaName)
  if (!text || (display === 'eqref' && kind !== 'formula')) throw Error('UNAVAILABLE_REFERENCE')
  const token = objectReference(id, text, display)
  const patches: SourcePatch[] = [{ start:offset, before:'', after:token }]
  if (!item.persistentId) {
    if (item.metadataRange) {
      const { start, end } = item.metadataRange
      const marker = markdown.slice(start, end).lastIndexOf('](# "ic:')
      if (marker < 0) throw Error('UNSAFE_OBJECT_METADATA')
      patches.push({ start:start + marker + 3, before:'', after:id })
    } else if (item.captionRange && kind !== 'formula') {
      patches.push(adoptTitle(item, markdown, id))
    } else {
      if (kind === 'formula' && (!formulaName.trim() || item.captionRange)) throw Error('FORMULA_NAME_REQUIRED')
      if (kind !== 'formula' && !item.effectiveNumber) throw Error('UNAVAILABLE_REFERENCE')
      const label = kind === 'formula' ? formulaName.trim() : referencePreview(item, 'ref')
      const title = objectDefinition(kind, label, id)
      patches.push(insertTitle(item, markdown, title))
    }
  }
  const next = applySourcePatches(markdown, patches)
  const after = new DocumentObjectRegistry({ documentKey:null, markdown:next }, facts)
  const target = after.getById(id)
  const at = patches.reduce((pos, p) => p.start < offset ? pos + p.after.length - p.before.length : pos, offset)
  if (!target || target.numbering.ordinal !== ordinal || target.numbering.kind !== kind ||
      target.references.length !== item.references.length + 1 || after.references.length !== view.references.length + 1 ||
      !target.references.some(ref => ref.state === 'current' && ref.range.start === at && ref.display === display) ||
      after.objects.length !== view.objects.length || after.objects.some((o, i) => {
        const original = view.objects[i]
        return o.numbering.kind !== original.numbering.kind || o.numbering.contentSignature !== original.numbering.contentSignature ||
          (original !== item && (o.persistentId !== original.persistentId || o.name !== original.name ||
            o.binding !== original.binding || o.effectiveNumber !== original.effectiveNumber))
      })) throw Error('OBJECT_INSERTION_MISMATCH')
  return { next, patches, id, token }
}
