import { applySourcePatches, type SourcePatch } from '../infrastructure/source-patches'
import { DocumentObjectRegistry, type DocumentObject } from './document-object-registry'
import { adoptTitle, insertTitle, newObjectId, referencePreview } from './object-reference-edit'
import { objectDefinition, objectReference, renameObjectLabel, type ObjectMode } from './object-links'
import { NUMBER_TOKEN } from './caption-line'
import type { ObjectNumberPersistenceFacts } from './object-number-persistence'

export type ObjectChange = { action:'adopt' | 'release' | 'repair' }
  | { action:'edit'; name:string; mode:ObjectMode; number:string }

/** A detached caption stays readable. Never turn an entity into active Markdown. */
function release(item: DocumentObject, md: string) {
  if (item.references.length) throw Error('REFERENCED')
  if (!item.metadataRange) throw Error('NOT_MANAGED')
  const { start, end } = item.metadataRange
  const before = md.slice(start, end)
  return { start, before, after:before.slice(1, before.lastIndexOf('](#')) }
}

function editTitle(item: DocumentObject, md: string, change: Extract<ObjectChange,{ action:'edit' }>) {
  const { kind } = item.numbering
  const name = change.name.trim()
  const mode = change.mode
  if (kind === 'formula' && (mode !== 'auto' || !name || item.captionRange)) throw Error('FORMULA_NAME_REQUIRED')
  const number = mode === 'manual' ? change.number.trim() : item.numbering.expected?.numberText || item.numbering.resumeNumber || item.effectiveNumber
  const numbered = kind !== 'formula' && mode !== 'none'
  if (numbered && (!item.prefix || !new RegExp('^' + NUMBER_TOKEN + '$').test(number))) throw Error('NUMBER_REQUIRED')
  if (!numbered && !name) throw Error('NAME_REQUIRED')
  // A number-only link inherits the original alt; do not duplicate it when changing modes.
  const titleName = kind === 'figure' && name === item.figureAlt && name !== item.numbering.detectedTitle ? '' : name
  if (item.labelRange && item.mode === mode) {
    const title = numbered ? titleName : name
    const unchanged = title === (numbered ? item.numbering.detectedTitle : item.name)
    if (mode !== 'manual' || number === item.effectiveNumber) {
      if (unchanged) return { start:item.labelRange.start, before:'', after:'' }
      return renameObjectLabel(md,item.labelRange,item.numberRange?.end,title)
    }
    if (unchanged && item.numberRange) {
      const { start,end } = item.numberRange
      return { start, before:md.slice(start,end), after:number }
    }
  }
  const label = numbered ? [item.prefix,number,titleName].filter(Boolean).join(' ') : name
  const title = objectDefinition(kind, label, item.persistentId, mode)
  if (item.metadataRange) {
    const { start, end } = item.metadataRange
    return { start, before:md.slice(start, end), after:title }
  }
  if (item.captionRange) return { ...adoptTitle(item,md), after:title }
  return insertTitle(item, md, title)
}

/** One snapshot and one preview for a selection. Reject a partial migration or a guessed binding. */
export function planObjectChange(view: DocumentObjectRegistry, md:string, facts:ObjectNumberPersistenceFacts,
  items: readonly DocumentObject[], change:ObjectChange) {
  if (!items.length || new Set(items).size !== items.length || (change.action === 'edit' && items.length !== 1)) throw Error('INVALID_SELECTION')
  const selected = new Set(items)
  const patches: SourcePatch[] = []
  for (const item of items) {
    if (!view.owns(item,md) || item.binding === 'ambiguous' || item.binding === 'author-tag') throw Error('STALE_OBJECT')
    if (change.action === 'adopt') {
      if (!item.metadataRange) patches.push(adoptTitle(item,md))
    } else if (change.action === 'release') {
      if (item.metadataRange) patches.push(release(item,md))
    } else if (change.action === 'repair') {
      if (item.proposedCaption && item.captionRange && !item.metadataRange) {
        const { start,end } = item.captionRange
        patches.push({ start, before:md.slice(start,end), after:item.proposedCaption })
      } else patches.push(...view.numberRepair(item))
      for (const ref of item.references) {
        const repair = view.referenceRepair(ref)
        if (repair) patches.push(repair)
      }
    } else if (change.action === 'edit') {
      const patch = editTitle(item, md, change)
      if (patch.before !== patch.after) patches.push(patch)
    }
  }
  const verify = (text:string) => {
    const after = new DocumentObjectRegistry({ documentKey:null, markdown:text }, facts)
    if (after.objects.length !== view.objects.length || after.references.length !== view.references.length ||
        after.objects.some((o,i) => {
          const old = view.objects[i]
          if (o.kind !== old.kind || o.numbering.contentSignature !== old.numbering.contentSignature ||
              o.references.length !== old.references.length) return true
          if (!selected.has(old)) return old.binding !== o.binding || o.persistentId !== old.persistentId || old.name !== o.name
          if (change.action === 'release') return !!o.metadataRange || o.binding === 'ambiguous'
          if (o.persistentId !== old.persistentId || o.binding === 'ambiguous') return true
          if (change.action === 'edit') return !o.metadataRange || o.mode !== change.mode || o.name !== (change.name.trim() || old.figureAlt || '')
          return old.name !== o.name || (change.action === 'adopt' && !o.metadataRange)
        })) throw Error('OBJECT_CHANGE_MISMATCH')
    return after
  }
  const initial = applySourcePatches(md,patches)
  const after = verify(initial)
  if (change.action === 'edit') {
    const target = after.objects[view.objects.indexOf(items[0])]
    // Moving into or out of the counter changes later managed labels in this scope.
    // Only include newly affected labels; do not repair unrelated existing mismatches.
    if ((items[0].mode === 'none') !== (change.mode === 'none')) {
      const shift = initial.length - md.length
      after.objects.forEach((item,index) => {
        const previous = view.objects[index]
        if (item === target || item.numbering.kind !== target.numbering.kind || !item.metadataRange
            || item.numbering.expected?.numberText === previous.numbering.expected?.numberText) return
        for (const patch of after.numberRepair(item)) {
          const start = patch.start >= patches[0].start + patches[0].after.length ? patch.start - shift : patch.start
          patches.push({ ...patch, start })
        }
      })
    }
    target.references.forEach((ref,i) => {
      const previous = items[0].references[i]
      if (previous.expectedText === ref.expectedText && previous.state === ref.state) return
      if (ref.state === 'unavailable') throw Error('REFERENCED')
      const repair = after.referenceRepair(ref)
      if (repair) patches.push({ ...repair, start:previous.label.start })
    })
  }
  const next = applySourcePatches(md,patches)
  if (next !== initial) verify(next)
  return { next, patches }
}


export type ObjectCopy = 'object' | 'section' | 'reference'

/** Explicit Markdown copy only. Native cut/paste and the open buffer remain untouched. */
export function copyObjectMarkdown(view:DocumentObjectRegistry, md:string, item:DocumentObject, scope:ObjectCopy) {
  if (!view.owns(item, md) || item.binding === 'ambiguous') throw Error('STALE_OBJECT')
  if (scope === 'reference') {
    if (!item.persistentId) throw Error('UNBOUND')
    const display = item.effectiveNumber ? 'ref' : 'name'
    return objectReference(item.persistentId,referencePreview(item,display),display)
  }
  const caption = item.metadataRange ?? item.captionRange ?? item.sourceRange
  const span = scope === 'section' ? view.sectionOf(item) : {
    start:Math.min(caption.start,item.sourceRange.start), end:Math.max(caption.end,item.sourceRange.end),
  }
  if (!span) throw Error('NO_SECTION')
  const inside = (range:{start:number; end:number}) => range.start >= span.start && range.end <= span.end
  if (view.issues.some(issue => inside(issue.range) && !['stale','number-conflict'].includes(issue.code))) throw Error('UNSAFE_COPY')
  const patches:SourcePatch[] = []
  const ids = new Map<string,string>()
  const replace = (range:{start:number;end:number}, before:string, after:string) => {
    const text = md.slice(range.start,range.end)
    const offset = text.lastIndexOf('](#' + before + ' "ic:')
    if (offset < 0) throw Error('UNSAFE_COPY')
    patches.push({ start:range.start - span.start + offset + 3, before, after })
  }
  for (const target of view.objects) {
    if (!inside(target.sourceRange) || !target.persistentId) continue
    if (!target.metadataRange || !inside(target.metadataRange) || target.binding !== 'explicit') throw Error('UNSAFE_COPY')
    const id = newObjectId(target.numbering.kind)
    ids.set(target.persistentId,id)
    replace(target.metadataRange,target.persistentId,id)
  }
  for (const ref of view.references) {
    if (!inside(ref.range)) continue
    const id = ids.get(ref.id)
    if (id) replace(ref.range,ref.id,id)
  }
  return applySourcePatches(md.slice(span.start,span.end),patches)
}
