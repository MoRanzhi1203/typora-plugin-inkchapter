import { createHash, randomBytes } from 'crypto'
import { CapabilityError, type ActionSource, type Binding, type Input } from '../core/capability-registry'
import { object } from '../core/contract-schema'
import { factPages, index, label } from '../core/fact-pages'
import { DocumentObjectRegistry, type DocumentObject } from '../heading-numbering/document-object-registry'
import type { ObjectNumberPersistenceService } from '../heading-numbering/object-number-persistence-service'
import { markdownColumns } from '../heading-numbering/export-table-columns'
import { planObjectChange } from '../heading-numbering/object-management'
import { planReferenceInsertion, newObjectId } from '../heading-numbering/object-reference-edit'
import type { ObjectMode, ReferenceDisplay } from '../heading-numbering/object-links'
import { proseRows } from '../infrastructure/prose-boundaries'
import { applySourcePatches } from '../infrastructure/source-patches'
import { bodyRange, type ReviewedBody } from '../infrastructure/reviewed-object-body'
import { parseLineSpans } from '../infrastructure/markdown-source-lines'
import { splitTableRow } from '../document-utilities/document-source-syntax-authority'
import { boundedImageReferences } from '../image-management/image-asset-model'
import { applyReferenceDestination } from '../image-management/image-reference-rewrite'
import { objectPatchSchema } from './object-source-actions'

const id = { type:'string', minLength:1, maxLength:64 } as const
const handle = { type:'string', minLength:32, maxLength:32 } as const
const title = { type:'string', maxLength:16000 } as const
const kind = { ...label, enum:['figure','table','code','diagram','formula'] } as const

/** Reuse a reference already in this version. Never accept a URL, path or image bytes. */
function reuseImage(markdown:string, item:DocumentObject, from:DocumentObject) {
  if (item.kind !== 'figure' || from.kind !== 'figure' || from.binding === 'ambiguous') throw new CapabilityError('INVALID_REQUEST')
  const refs = boundedImageReferences({markdown,key:'document.md'})
  if (!refs) throw new CapabilityError('LIMIT_EXCEEDED')
  const locate = (o:DocumentObject) => refs.find(r => r.syntax === 'markdown-inline' && r.tokenStart === o.sourceRange.start && r.tokenEnd === o.sourceRange.end)
  const target = locate(item), donor = locate(from)
  if (!target || !donor || donor.resolved.kind !== 'local-relative' || /[:?#<>"'()\\\s%]/.test(donor.rawDestination) ||
      donor.rawDestination.split('/').some(p => !p || p === '..')) throw new CapabilityError('PROTECTED_SOURCE')
  const result = applyReferenceDestination(markdown,target,donor.rawDestination)
  const patch = {start:target.destinationStart,before:target.rawDestination,after:donor.rawDestination}
  if (!result || applySourcePatches(markdown,[patch]) !== result.markdown) throw new CapabilityError('PROTECTED_SOURCE')
  const after = boundedImageReferences({markdown:result.markdown,key:'document.md'})
  if (!after || after.length !== refs.length || after.some((r,i) => r.syntax !== refs[i].syntax || r.altText !== refs[i].altText ||
      r.rawDestination !== (refs[i] === target ? donor : refs[i]).rawDestination)) throw new CapabilityError('PROTECTED_SOURCE')
  return patch
}

function editCell(markdown:string, item:DocumentObject, input:Input) {
  if (item.kind !== 'table') throw new CapabilityError('INVALID_REQUEST')
  const { startLine,endLine } = item.sourceRange
  const row = Number(input.row), col = Number(input.column), lines = parseLineSpans(markdown)
  const at = startLine + row + (row ? 1 : 0)
  if (at > endLine) throw new CapabilityError('INVALID_REQUEST')
  const cells = splitTableRow(lines[at]), cell = cells[col], text = String(input.text)
  if (!cell || cells.length !== splitTableRow(lines[startLine]).length) throw new CapabilityError('INVALID_REQUEST')
  const plain = (s:string) => !/[\r\n|\\<>\[\]*_~$\x60]/.test(s) && !/(?:https?|file|data|javascript):/i.test(s)
  if (/^[: -]+$/.test(text) || !plain(text) || !plain(cell.raw) || text !== text.trim() || !text) throw new CapabilityError('PROTECTED_SOURCE')
  return { start:cell.start,before:cell.raw,after:text }
}

/** Only fields from the authorized Markdown snapshot. No filesystem or image fetches. */
export function documentObjectActions(service: () => ObjectNumberPersistenceService | undefined) {
  const ready = () => !!service()
  const key = (item: DocumentObject, handles: WeakMap<object,string>) => {
    let value = handles.get(item)
    if (!value) { value = randomBytes(16).toString('hex'); handles.set(item,value) }
    return value
  }
  const registry = (source?: ActionSource) => {
    if (!source?.objectHandles) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
    if (source.markdown.length > 524288) throw new CapabilityError('LIMIT_EXCEEDED')
    const owner = service(), view = owner?.getObjectRegistry(source.markdown)
    if (!view || !owner) throw new CapabilityError('STALE_PLAN')
    return { owner, view, handles:source.objectHandles, markdown:source.markdown }
  }
  const resolve = (input:Input, source?:ActionSource) => {
    const data = registry(source)
    if (!!input.id === !!input.handle) throw new CapabilityError('INVALID_REQUEST')
    const { view,handles,markdown } = data
    const item = input.id ? view.getById(String(input.id)) : view.objects.find(o => handles.get(o) === input.handle)
    if (!item || !view.owns(item,markdown)) throw new CapabilityError('STALE_PLAN')
    return { ...data,item }
  }
  // Revalidation receives the same private request object. Never take a new label ID from a caller.
  const allocations = new WeakMap<Input,string>()
  function proposal(action:'edit-body'|'edit-cell'|'reuse-image'|'insert-reference'|'repair'|'edit-caption', title:string, inputSchema:ReturnType<typeof object>, hint = ''): Binding {
    return {
      contract:{ id:'object.'+action, title, description:'按唯一 id 或当前 handle 预览差异，需本地审批，不保存。'+hint,
        schemaVersion:1, inputSchema, outputSchema:objectPatchSchema, permissions:action === 'reuse-image' ? ['document.write','resource.read'] : ['document.write'], target:'document',
        effect:'buffer-write', editOwnership:'document-exclusive', idempotency:'none', preview:true, rollback:'undo' },
      ready,
      execute(input,source) {
        const { owner,view,markdown,item } = resolve(input,source)
        if (!source?.stage || item.binding === 'ambiguous' || item.binding === 'author-tag') throw new CapabilityError('PROTECTED_SOURCE')
        const facts = owner.getDiagnosticsFacts()
        let body: ReviewedBody | undefined
        const plan = () => {
          if (action === 'edit-body' || action === 'edit-cell' || action === 'reuse-image') {
            let patch
            if (action === 'reuse-image') {
              const from = resolve({ handle:input.fromHandle },source)
              if (from.view !== view) throw new CapabilityError('STALE_PLAN')
              patch = reuseImage(markdown,item,from.item)
            } else if (action === 'edit-body') {
              if (item.kind !== 'code' && item.kind !== 'formula') throw new CapabilityError('INVALID_REQUEST')
              body = { line:item.sourceRange.startLine, kind:item.kind }
              const range = bodyRange(markdown,body)
              if (!range || range.start <= item.sourceRange.start || range.end >= item.sourceRange.end) throw new CapabilityError('PROTECTED_SOURCE')
              patch = { start:range.start,before:range.text,after:String(input.text).replace(/\r?\n/g,range.eol) }
            } else {
              patch = editCell(markdown,item,input)
            }
            const patches = patch.before === patch.after ? [] : [patch]
            const next = applySourcePatches(markdown,patches)
            const after = new DocumentObjectRegistry({documentKey:null,markdown:next},facts)
            if (after.objects.length !== view.objects.length || after.references.length !== view.references.length ||
                after.objects.some((o,i) => {
                  const old = view.objects[i]
                  return o.kind !== old.kind || o.persistentId !== old.persistentId || o.binding !== old.binding || o.name !== old.name ||
                    o.effectiveNumber !== old.effectiveNumber || o.references.length !== old.references.length ||
                    old !== item && o.numbering.contentSignature !== old.numbering.contentSignature
                })) throw new CapabilityError('PROTECTED_SOURCE')
            return { next,patches }
          }
          if (action === 'insert-reference') {
            const at = Number(input.at), rows = proseRows(markdown)
            if (at > markdown.length || !rows.allows(at,at) || !rows.lines[rows.at(at)].trim()) throw new CapabilityError('PROTECTED_SOURCE')
            const insertion = planReferenceInsertion(view,item,markdown,facts,at,input.display as ReferenceDisplay,kind => {
              const allocated = allocations.get(input) ?? newObjectId(kind)
              allocations.set(input,allocated)
              return allocated
            })
            body = insertion.witness
            return insertion
          }
          if (action === 'repair') return planObjectChange(view,markdown,facts,[item],{ action:'repair' })
          if (item.kind === 'formula') throw new CapabilityError('PROTECTED_SOURCE')
          if ((input.mode === 'manual') !== !!input.number) throw new CapabilityError('INVALID_REQUEST')
          return planObjectChange(view,markdown,facts,[item],{ action:'edit',name:String(input.name),mode:input.mode as ObjectMode,number:String(input.number ?? '') })
        }
        let result
        try { result = plan() } catch (error) {
          if (error instanceof CapabilityError) throw error
          throw new CapabilityError('PROTECTED_SOURCE')
        }
        const patches = result.patches.map(({start,before,after}) => ({ start,end:start+before.length,before,after })).sort((a,b) => a.start-b.start)
        if (patches.length > 24 || Buffer.byteLength(JSON.stringify(patches)) > 12000) throw new CapabilityError('LIMIT_EXCEEDED')
        if (applySourcePatches(markdown,patches) !== result.next) throw new CapabilityError('READBACK_FAILED')
        const proof = createHash('sha256').update(JSON.stringify([action,input,facts,patches])).digest('hex')
        source.stage({ proof, body, current:() => owner === service() && owner.getObjectRegistry(markdown) === view,
          verified:next => next === result.next && owner === service() && !!owner.getObjectRegistry(next) })
        return { summary:title,patches }
      },
    }
  }
  return [
    factPages('object.list','查询文档对象','按类型、编号、名称子串或稳定 ID 筛选。行号从 1 开始，handle 仅对当前版本及配置有效。',
      object({ handle, id:label, kind, number:label, name:title, mode:label, binding:label, heading:title, headingLine:index,
        line:index, endLine:index, references:index, expected:label, duplicateCaptions:index }),ready,(input,source) => {
        const { view, handles } = registry(source)
        const query = String(input.name ?? '').toLowerCase()
        return view.objects.filter(o => (input.kind === undefined || input.kind === o.kind) &&
          (input.id === undefined || input.id === o.persistentId) && (input.number === undefined || input.number === o.effectiveNumber) &&
          (!query || o.name.toLowerCase().includes(query))).map(o => ({ handle:key(o,handles), id:o.persistentId ?? '', kind:o.kind,
          number:o.effectiveNumber, name:o.name, mode:o.mode, binding:o.binding, heading:o.headingTitle, headingLine:o.headingLine ?? 0,
          line:o.numbering.startLine, endLine:o.numbering.endLine, references:o.references.length,
          expected:o.numbering.expected?.numberText ?? '', duplicateCaptions:o.numbering.duplicateCaptionLines.length }))
      },{ kind, number:label, name:label, id }),
    factPages('object.read','读取对象源码','提供唯一 id 或本次查询的 handle。按顺序拼接 markdown；表格另含数据行数及列对齐，不读取图片文件。',
      object({ start:index, markdown:title, rows:index, alignment:title }),ready,(input,source) => {
        const { item,markdown } = resolve(input,source)
        const { start,end } = item.sourceRange
        const table = item.kind === 'table'
        const alignment = table ? markdownColumns(markdown,{ objects:[item.numbering] })[0].join('|') : ''
        const rows = table ? Math.max(0,item.numbering.endLine - item.numbering.startLine - 1) : 0
        const parts = []
        for (let at = start; at < end;) {
          let stop = Math.min(end,at + 6000)
          if (stop < end && /[\uDC00-\uDFFF]/.test(markdown[stop])) stop--
          parts.push({ start:at,markdown:markdown.slice(at,stop),rows,alignment })
          at = stop
        }
        return parts
      },{ id,handle }),
    factPages('object.links','查看对象引用和诊断','列出受管引用及预期文字，或用 issues=true 查询对象绑定和引用问题。行号从 1 开始。',
      object({ line:index, start:index, end:index, id:label, state:label, text:title, expected:title, display:label }),ready,(input,source) => {
        const { view } = registry(source)
        if (input.issues) {
          if (input.id) throw new CapabilityError('INVALID_REQUEST')
          return view.issues.map(({ code,range }) => ({ line:range.startLine+1, start:range.start, end:range.end,
            id:'', state:code, text:'', expected:'', display:'' }))
        }
        return view.references.filter(ref => !input.id || ref.id === input.id).map(ref => ({ line:ref.range.startLine+1,
          start:ref.range.start, end:ref.range.end, id:ref.id, state:ref.state, text:ref.text, expected:ref.expectedText ?? '', display:ref.display }))
      },{ id, issues:{ type:'boolean' } }),
    proposal('reuse-image','用本稿另一张图片替换当前图片',object({id,handle,fromHandle:handle},['fromHandle']),'fromHandle 指向本稿已引用的相对路径图片。'),
    proposal('edit-body','修改代码块或独立公式正文',object({id,handle,text:{type:'string',minLength:1,maxLength:6000}},['text']),'text 仅为完整块的内部正文，不含围栏或公式定界符。'),
    proposal('edit-cell','修改表格纯文本单元格',object({id,handle,row:index,column:index,text:label},['row','column','text']),'行列从 0 开始，表头为第 0 行，不计分隔行。'),
    proposal('edit-caption','修改对象题注与编号',object({id,handle,name:label,mode:{...label,enum:['auto','manual','none']},number:label},['name','mode'])),
    proposal('insert-reference','插入交叉引用',object({id,handle,at:index,display:{...label,enum:['ref','eqref','number','name']}},['at','display']),'at 为普通正文的 UTF-16 偏移。'),
    proposal('repair','修复对象编号和已有引用',object({id,handle},[])),
  ]
}
