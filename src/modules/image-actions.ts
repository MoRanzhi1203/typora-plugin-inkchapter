import { CapabilityError, type Binding } from '../core/capability-registry'
import { object } from '../core/contract-schema'
import { imageStyleInput, imageTarget, validImageStyle } from '../core/image-contract'
import { applySourcePatches } from '../infrastructure/source-patches'
import { parseMarkdownImageReferences } from '../image-management/image-asset-model'
import { unboundFigures, type FigureLookup, type FirstFigureName } from '../image-management/image-caption'
import { adjacentImageCaption, planImageEdit, readImageLayout, type ImageChange } from '../image-management/image-properties'

const offset = { type: 'integer', minimum: 0, maximum: 524288 } as const
const fragment = { type: 'string', maxLength: 12000 } as const
const outputSchema = (maxItems:number) => object({ summary: { type: 'string', maxLength: 80 }, patches: { type: 'array', maxItems,
  items: object({ start: offset, end: offset, before: fragment, after: fragment }) } })
const nameInput = object({ ...imageTarget, name: { type: 'string', maxLength: 160 } })
const parse = (text: string) => parseMarkdownImageReferences(text,'document.md')
function changeFor(style: boolean, input: Record<string,unknown>): ImageChange {
  if (style) {
    if (!validImageStyle(input)) throw new CapabilityError('INVALID_REQUEST')
    const change: ImageChange = {}
    if (typeof input.width === 'string') change.width = input.width
    if (typeof input.align === 'string') change.align = input.align
    if (typeof input.border === 'boolean') change.border = input.border
    return change
  }
  const alt = input.name as string
  if (alt !== alt.trim() || /[^\p{L}\p{N}\p{M} \u3000.,:;!?，。！？：；、（）()“”‘’《》—–…·+%-]/u.test(alt))
    throw new CapabilityError('INVALID_REQUEST')
  return { alt }
}

export function imageEditAction(id: 'image.style' | 'figure.caption', lookup:FigureLookup = unboundFigures, firstName?:FirstFigureName): Binding {
  const style = id === 'image.style', title = style ? '修改图片样式' : '编辑图片名称'
  return {
    contract: { id, title, schemaVersion: 1, target: 'document',
      description: '按全文零基引用序号和一基行号核对。' + (style ? '宽度和对齐可传空串复原；边框传布尔值。' : '修改图内名称并同步受管名称引用；兼容题注保留独立替代文字。'),
      inputSchema: style ? imageStyleInput : nameInput, outputSchema:outputSchema(style ? 2 : 24),
      permissions: ['document.write'], effect: 'buffer-write', editOwnership: 'document-exclusive',
      idempotency: 'none', preview: true, rollback: 'undo' },
    ready: () => true,
    execute(input,source) {
      if (!source || source.markdown.length > offset.maximum) throw new CapabilityError('LIMIT_EXCEEDED')
      const text = source.markdown, refs = parse(text), index = input.index as number, ref = refs[index]
      if (refs.length > 2048) throw new CapabilityError('LIMIT_EXCEEDED')
      if (!ref || ref.startLine !== input.line) throw new CapabilityError('STALE_PLAN')
      const change = changeFor(style,input), summary = title + ' · 第 ' + ref.startLine + ' 行'
      const bound = style ? undefined : lookup(text)(ref)
      if (bound?.blocked) throw new CapabilityError('PROTECTED_SOURCE')
      const caption = !bound && adjacentImageCaption(text,ref)
      if (style && ref.syntax !== 'html-img' && !change.width && !change.align && !change.border) return { summary, patches: [] }
      try {
        const first = !bound && !caption && change.alt ? firstName?.(text,ref,change.alt) : undefined
        if (!style && !first && !bound && ref.altText === change.alt && (!caption || caption.before === change.alt)) return { summary, patches: [] }
        const patches = (first?.patches ?? planImageEdit(text,ref,change,lookup,bound)).filter(p => p.before !== p.after)
          .map(p => ({ ...p, end: p.start + p.before.length }))
        if (patches.length > (style ? 2 : 24)) throw new CapabilityError('LIMIT_EXCEEDED')
        const next = applySourcePatches(text,patches), after = parse(next), target = after[index]
        if (first && next !== first.next) throw new CapabilityError('READBACK_FAILED')
        const extraLines = first ? next.split('\n').length - text.split('\n').length : 0
        if (refs.length !== after.length || refs.some((old,i) => old.resolved.decoded !== after[i].resolved.decoded ||
            old.resolved.kind !== after[i].resolved.kind || old.startLine + (i > index ? extraLines : 0) !== after[i].startLine || i !== index &&
            text.slice(old.tokenStart,old.tokenEnd) !== next.slice(after[i].tokenStart,after[i].tokenEnd)))
          throw new CapabilityError('PROTECTED_SOURCE')
        // Embedded labels own alt; planImageEdit has already re-read their name, ID and mode.
        if ((!first && !bound?.embedded && target.altText !== (bound ? ref.altText : change.alt ?? ref.altText)) ||
            !style && caption && adjacentImageCaption(next,target)?.before !== change.alt)
          throw new CapabilityError('READBACK_FAILED')
        if (style) {
          const layout = readImageLayout(next,target)
          const width = change.width?.replace(/^[\d.]+/, n => String(Number(n)))
          if (width !== undefined && layout.width !== width || change.align !== undefined && layout.align !== change.align ||
              change.border !== undefined && layout.border !== change.border) throw new CapabilityError('READBACK_FAILED')
        }
        return { summary, patches }
      } catch (error) {
        if (error instanceof CapabilityError) throw error
        throw new CapabilityError('PROTECTED_SOURCE')
      }
    },
  }
}
