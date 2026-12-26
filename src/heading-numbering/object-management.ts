import type { ReviewedBody } from '../infrastructure/reviewed-object-body'
import { applySourcePatches, type SourcePatch } from '../infrastructure/source-patches'
import { DocumentObjectRegistry, type DocumentObject } from './document-object-registry'
import { adoptTitle, insertTitle, newObjectId, referencePreview } from './object-reference-edit'
import { objectDefinition, objectPrefixes, type ResolvedReference, objectLinkText, objectReference, renameObjectLabel, type ObjectMode } from './object-links'
import { detachFigure, figureFields, figurePatch } from './figure-expression'
import { NUMBER_TOKEN } from './caption-line'
import type { ObjectNumberPersistenceFacts } from './object-number-persistence'

export type ObjectChange = { action:'adopt' | 'release' | 'remove' | 'repair' }
  | { action:'retain' }
  | { action:'rebind'; reference:ResolvedReference }
  | { action:'delete'; references:'keep'|'unlink'|DocumentObject }
  | { action:'edit'; name:string; mode:ObjectMode; number:string }

/** A detached caption stays readable. Never turn an entity into active Markdown. */
function release(item: DocumentObject, md: string, remove:boolean) {
  if (item.references.length) throw Error('REFERENCED')
  if (!item.metadataRange) throw Error('NOT_MANAGED')
  if (item.imageTitle) return detachFigure(md,item.sourceRange,item.imageTitle,remove ? item.name : undefined)
  if (remove) {
    if (item.kind !== 'figure') throw Error('NOT_CAPTION_OBJECT')
    return removeFigureRow(item,md)
  }
  const { start, end } = item.metadataRange
  const before = md.slice(start, end)
  return { start, before, after:before.slice(1, before.lastIndexOf('](#')) }
}

function removeFigureRow(item:DocumentObject, md:string):SourcePatch {
  const row = item.captionRange!, image = item.sourceRange
  const start = row.start < image.start ? row.start : image.end
  const end = row.start < image.start ? image.start : row.end
  const gap = row.start < image.start ? md.slice(row.end,image.start) : md.slice(image.end,row.start)
  if (!/^\s+$/.test(gap)) throw Error('UNSAFE_CAPTION')
  return {start,before:md.slice(start,end),after:''}
}

function migrateFigure(item:DocumentObject, md:string) {
  if (item.imageTitle) return []
  if (!item.captionRange) throw Error('UNSAFE_CAPTION')
  if (!item.metadataRange) adoptTitle(item,md) // validate legacy plain text before removing it
  const alt = item.figureAlt, name = item.numbering.detectedTitle
  if (alt && name && alt !== name) throw Error('FIGURE_ALT')
  const label = item.definitionText ?? md.slice(item.captionRange.start,item.captionRange.end).trim()
  const patch = figurePatch(md,item.sourceRange,alt && !name ? label + ' ' + alt : label,
    item.persistentId ?? '',item.mode)
  return [patch,removeFigureRow(item,md)]
}

function editTitle(item: DocumentObject, md: string, change: Extract<ObjectChange,{ action:'edit' }>) {
  const { kind } = item.numbering
  const name = change.name.trim()
  const mode = change.mode
  if (kind === 'formula') throw Error('NOT_CAPTION_OBJECT')
  const number = mode === 'manual' ? change.number.trim() : item.numbering.expected?.numberText || item.numbering.resumeNumber || item.effectiveNumber
  const numbered = mode !== 'none'
  if (numbered && (!item.prefix || !new RegExp('^' + NUMBER_TOKEN + '$').test(number))) throw Error('NUMBER_REQUIRED')
  if (!numbered && !name) throw Error('NAME_REQUIRED')
  if (kind === 'figure' && (item.imageTitle || !item.captionRange)) {
    const range = item.sourceRange, fields = figureFields(md.slice(range.start,range.end))
    if (item.imageTitle || fields?.title == null) {
      const label = numbered ? [item.prefix,number,name].filter(Boolean).join(' ') : name
      return figurePatch(md,range,label,item.persistentId ?? '',mode,item.imageTitle)
    }
  }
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

function identityPatch(md:string,item:DocumentObject,after:string):SourcePatch {
  const before=item.persistentId
  if (!before) throw Error('UNBOUND')
  if (item.equationIdRange) return {start:item.equationIdRange.start,before,after}
  const range=item.metadataRange
  if (!range) throw Error('NOT_MANAGED')
  const raw=md.slice(range.start,range.end)
  if (item.imageTitle) {
    const fields=figureFields(raw)
    if (fields?.title!==item.imageTitle) throw Error('FIGURE_TITLE')
    return {start:range.start+fields.end-1-before.length,before,after}
  }
  const at=raw.lastIndexOf('](#'+before+' "ic:')
  if (at<0) throw Error('UNSAFE_CAPTION')
  return {start:range.start+at+3,before,after}
}

/** The user chooses which occurrence retains the old ID. Never assign references by proximity. */
function resolveIdentity(view:DocumentObjectRegistry,md:string,facts:ObjectNumberPersistenceFacts,
  item:DocumentObject,change:Extract<ObjectChange,{action:'retain'|'rebind'}>) {
  const id=item.persistentId
  if (!id || !view.owns(item,md)) throw Error('STALE_OBJECT')
  const patches:SourcePatch[]=[]
  let witness:ReviewedBody|undefined
  if (change.action==='retain') {
    const matches=view.objects.filter(o=>o.persistentId===id)
    if (!view.duplicateIds.has(id) || matches.length<2) throw Error('INVALID_SELECTION')
    for (const other of matches) {
      if (other!==item) patches.push(identityPatch(md,other,newObjectId(other.numbering.kind)))
    }
    if (matches.some(o=>o.equationIdRange)) {
      if (!matches.every(o=>o.equationIdRange)) throw Error('INVALID_SELECTION')
      witness={kind:'formula',line:item.sourceRange.startLine,identities:patches}
    }
  } else {
    const ref=change.reference
    if (view.getById(id)!==item || !view.references.includes(ref) || ref.id===id ||
        !ref.id.startsWith(objectPrefixes[item.numbering.kind])) throw Error('INVALID_SELECTION')
    const label=referencePreview(item,ref.display)
    if (!label) throw Error('REFERENCED')
    patches.push({start:ref.range.start,before:md.slice(ref.range.start,ref.range.end),after:objectReference(id,label,ref.display)})
  }
  const next=applySourcePatches(md,patches)
  const after=new DocumentObjectRegistry({markdown:next,documentKey:null},facts)
  const selected=after.objects[view.objects.indexOf(item)]
  if (after.getById(id)!==selected || !selected || after.objects.length!==view.objects.length ||
      after.references.length!==view.references.length || after.objects.some((o,i)=>{
        const old=view.objects[i]
        if (old.kind!==o.kind || old.mode!==o.mode || old.name!==o.name) return true
        if (old.persistentId!==id || old===item) return old.persistentId!==o.persistentId
        return !o.persistentId || o.persistentId===id || after.getById(o.persistentId)!==o
      }) || after.references.some((ref,i)=>{
        const old=view.references[i]
        if (change.action==='rebind' && old===change.reference) return ref.id!==id || ref.state!=='current'
        return old.id!==ref.id || old.text!==ref.text || old.display!==ref.display ||
          old.id===id && ref.targetIndex!==view.objects.indexOf(item)
      })) throw Error('OBJECT_CHANGE_MISMATCH')
  return {next,patches,witness}
}

/** Delete one explicitly identified object, never an inferred caption or a resource file.
 * All patch offsets refer to the previewed source, including references after the deletion. */
function planRemoval(view:DocumentObjectRegistry, md:string, facts:ObjectNumberPersistenceFacts,
  item:DocumentObject, choice:'keep'|'unlink'|DocumentObject) {
  const id = item.persistentId
  if (!view.owns(item,md) || !id || view.getById(id)!==item || item.binding!=='explicit' || view.duplicateIds.has(id)) throw Error('STALE_OBJECT')
  const target = typeof choice==='object' ? choice : undefined
  if (target && (target===item || !target.persistentId || view.getById(target.persistentId)!==target ||
      target.numbering.kind!==item.numbering.kind || target.binding!=='explicit')) throw Error('INVALID_SELECTION')
  if (!target && choice!=='keep' && choice!=='unlink') throw Error('INVALID_SELECTION')
  const block = item.sourceRange, title = item.metadataRange
  if ((!title && !item.equationIdRange) || item.captionRange && !title || item.numbering.duplicateCaptionLines.length) throw Error('UNSAFE_CAPTION')
  const start = Math.min(block.start,title?.start ?? block.start), end = Math.max(block.end,title?.end ?? block.end)
  if (title && (title.end <= block.start ? md.slice(title.end,block.start) : md.slice(block.end,title.start)).trim()) throw Error('UNSAFE_CAPTION')
  const deletion = {start,before:md.slice(start,end),after:''}
  const patches:SourcePatch[] = [deletion]
  const rest = view.objects.filter(o=>o!==item)
  const inspect = (text:string) => {
    const after = new DocumentObjectRegistry({markdown:text,documentKey:null},facts)
    if (after.objects.length !== rest.length || after.objects.some((o,i)=>{
      const prev = rest[i]
      if (prev.kind!==o.kind || prev.persistentId!==o.persistentId || prev.name!==o.name || prev.binding!==o.binding) return true
      if (o.imageTitle && prev.imageTitle) return figureFields(text.slice(o.sourceRange.start,o.sourceRange.end))?.src !==
        figureFields(md.slice(prev.sourceRange.start,prev.sourceRange.end))?.src
      return prev.numbering.contentSignature!==o.numbering.contentSignature
    })) throw Error('OBJECT_CHANGE_MISMATCH')
    return after
  }
  const remaining = inspect(applySourcePatches(md,patches))
  const original = (patch:SourcePatch) => ({...patch,start:patch.start<start ? patch.start : patch.start+end-start})
  for (const [i,o] of remaining.objects.entries()) {
    if (o.binding!=='explicit' || o.mode!=='auto' || o.numbering.expected?.numberText===rest[i].numbering.expected?.numberText) continue
    const number = remaining.numberRepair(o)
    if (number.length) patches.push(...number.map(original))
    else for (const ref of o.references) {
      const patch = remaining.referenceRepair(ref)
      if (patch) patches.push(original(patch))
    }
  }
  const renumbered = patches.length>1 ? inspect(applySourcePatches(md,patches)) : remaining
  const replacement = target?.persistentId ? renumbered.getById(target.persistentId) : undefined
  if (target && !replacement) throw Error('INVALID_SELECTION')
  if (choice!=='keep') for (const ref of item.references) {
    const {start,end}=ref.range
    const text = replacement && referencePreview(replacement,ref.display)
    if (replacement && !text) throw Error('REFERENCED')
    const after = replacement ? objectReference(replacement.persistentId!,text!,ref.display)
      : objectLinkText(ref.text).replace(/^[#>+!=-]|^\d+[.)]/, s=>s.slice(0,-1)+'&#'+s.charCodeAt(s.length-1)+';')
    patches.push({start,before:md.slice(start,end),after})
  }
  const next=applySourcePatches(md,patches)
  const verified=inspect(next)
  const expected=view.references.filter(r=>choice!=='unlink'||r.id!==id)
  if (verified.references.length!==expected.length || verified.references.some((r,i)=>{
    const before=expected[i]
    if (r.display!==before.display) return true
    if (before.id!==id) return r.id!==before.id
    return replacement ? r.id!==replacement.persistentId || r.state!=='current' : r.id!==id || r.state!=='missing'
  })) throw Error('OBJECT_CHANGE_MISMATCH')
  const kind=item.numbering.kind
  const witness:ReviewedBody|undefined=kind==='code'||kind==='formula'
    ? {kind,line:block.startLine,removal:{start:block.start,end:block.end}} : undefined
  return { next, patches, witness }
}

/** One snapshot and one preview for a selection. Reject a partial migration or a guessed binding. */
export function planObjectChange(view: DocumentObjectRegistry, md:string, facts:ObjectNumberPersistenceFacts,
  items: readonly DocumentObject[], change:ObjectChange):{ next:string; patches:SourcePatch[]; witness?:ReviewedBody } {
  if (!items.length || new Set(items).size !== items.length || (change.action === 'edit' && items.length !== 1)) throw Error('INVALID_SELECTION')
  if (change.action==='retain' || change.action==='rebind') {
    if (items.length!==1) throw Error('INVALID_SELECTION')
    return resolveIdentity(view,md,facts,items[0],change)
  }
  if (change.action==='delete') {
    if (items.length!==1) throw Error('INVALID_SELECTION')
    return planRemoval(view,md,facts,items[0],change.references)
  }
  const selected = new Set(items)
  const patches: SourcePatch[] = []
  for (const item of items) {
    if (!view.owns(item,md) || item.binding === 'ambiguous' || item.binding === 'author-tag') throw Error('STALE_OBJECT')
    if (item.kind === 'formula' && change.action !== 'repair') throw Error('NOT_CAPTION_OBJECT')
    if (change.action === 'adopt') {
      if (item.kind === 'figure') patches.push(...migrateFigure(item,md))
      else if (!item.metadataRange) patches.push(adoptTitle(item,md))
    } else if (change.action === 'release' || change.action === 'remove') {
      if (item.metadataRange) patches.push(release(item,md,change.action === 'remove'))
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
          const changedImage = o.kind === 'figure' && (old.imageTitle || o.imageTitle)
          const resource = (obj:DocumentObject, src:string) => figureFields(src.slice(obj.sourceRange.start,obj.sourceRange.end))?.src
          if (o.kind !== old.kind || (changedImage ? resource(o,text) !== resource(old,md)
            : o.numbering.contentSignature !== old.numbering.contentSignature) ||
              o.references.length !== old.references.length) return true
          if (!selected.has(old)) return old.binding !== o.binding || o.persistentId !== old.persistentId || old.name !== o.name
          if (change.action === 'release' || change.action === 'remove') return !!o.metadataRange || o.binding === 'ambiguous'
          if (o.persistentId !== old.persistentId || o.binding === 'ambiguous') return true
          if (change.action === 'edit') return !o.metadataRange || o.mode !== change.mode || o.name !== (change.name.trim() || (o.imageTitle ? '' : old.figureAlt) || '')
          return old.name !== o.name || (change.action === 'adopt' && !o.metadataRange)
        })) throw Error('OBJECT_CHANGE_MISMATCH')
    if (change.action === 'edit' && change.mode === 'manual' &&
        after.issues.some(issue => issue.code === 'number-conflict' && issue.range === after.objects[view.objects.indexOf(items[0])].metadataRange)) {
      throw Error('NUMBER_CONFLICT')
    }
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
    if (target.binding!=='explicit' || !target.equationIdRange && (!target.metadataRange || !inside(target.metadataRange))) throw Error('UNSAFE_COPY')
    const id = newObjectId(target.numbering.kind)
    ids.set(target.persistentId,id)
    const patch = identityPatch(md,target,id)
    patches.push({...patch,start:patch.start-span.start})
  }
  for (const ref of view.references) {
    if (!inside(ref.range)) continue
    const id = ids.get(ref.id)
    if (id) replace(ref.range,ref.id,id)
  }
  return applySourcePatches(md.slice(span.start,span.end),patches)
}
