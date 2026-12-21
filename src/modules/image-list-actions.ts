import { CapabilityError, type ActionSource, type Binding } from '../core/capability-registry'
import { object } from '../core/contract-schema'
import { imageTarget } from '../core/image-contract'
import { factPages, index, label } from '../core/fact-pages'
import { parseMarkdownImageReferences } from '../image-management/image-asset-model'
import { filterImages, imageLabel, renderedImages, renderedTarget } from '../image-management/image-list-model'
import { figureBindings } from '../image-management/image-caption'
import type { ObjectNumberingConfigs } from '../heading-numbering/object-number-persistence'
import { readImageLayout } from '../image-management/image-properties'

const kinds = { local: '本地', remote: '远程', inline: '内嵌', issue: '异常' }
const sorts = ['document','name','bytes']
const filters = {
  query: { type: 'string', maxLength: 128 }, source: { type: 'string', maxLength: 8, enum: Object.keys(kinds) },
  format: { type: 'string', maxLength: 16 }, sort: { type: 'string', maxLength: 8, enum: sorts },
} as const
const row = object({ ...imageTarget, title: label, source: label, status: label, format: label,
  bytes: { type: 'integer', minimum: -1, maximum: Number.MAX_SAFE_INTEGER }, width: label, align: label, border: { type: 'boolean' } })
function references(source: ActionSource) {
  if (source.markdown.length > 8 * 1024 * 1024) throw new CapabilityError('LIMIT_EXCEEDED')
  const refs = parseMarkdownImageReferences(source.markdown,'document.md')
  if (refs.length > 2048) throw new CapabilityError('LIMIT_EXCEEDED')
  return refs
}
export function imageListActions(configs?: () => ObjectNumberingConfigs | undefined): Binding[] {
  const search = factPages('image.search','筛选本稿图片','按图名、文件名、来源、格式和体积查询，返回全文零基序号、一基行号及版式。未知体积为 -1。',row,
    () => true,(input,source) => {
      if (!source?.imageFacts) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      const refs = references(source), facts = source.imageFacts()
      if (facts.length !== refs.length) throw new CapabilityError('STALE_PLAN')
      const lookup = figureBindings(source.markdown,source.markdown.includes('"ic:figure') ? configs?.() : undefined)
      const rows = refs.map((ref,index) => {
        const fact = facts[index], line = ref.startLine
        if (line !== fact.line || ref.syntax !== fact.syntax || ref.resolved.kind !== fact.kind) throw new CapabilityError('STALE_PLAN')
        const meta = imageLabel(source.markdown,ref,index,lookup)
        const missing = ['missing','outside_or_unsafe','unsupported'].includes(fact.status)
        return { item: { ...meta, bytes: fact.bytes ?? meta.bytes, missing }, file: ref.resolved.fsPath, ref, index, line, status: fact.status }
      })
      const kind = kinds[input.source as keyof typeof kinds] ?? ''
      return filterImages(rows,String(input.query ?? ''),kind,String(input.format ?? '').toLowerCase(),sorts.indexOf(String(input.sort)))
        .map(({ item, ref, index, line, status }) => {
          const layout = readImageLayout(source.markdown,ref)
          const format = /^[a-z0-9+-]{1,16}$/.test(item.type) ? item.type : 'unknown'
          return { index, line, title: Array.from(item.title).slice(0,256).join(''), status, format,
            source: Object.keys(kinds).find(key => kinds[key as keyof typeof kinds] === item.source)!, bytes: item.bytes,
            width: /^(?:[0-9.]+(?:px|%)?)$/.test(layout.width) ? layout.width.slice(0,32) : '', align: layout.align, border: layout.border }
        })
    },filters,['document.inspect','resource.read'])
  const locate: Binding = {
    contract: { id: 'image.locate', title: '定位文档图片', description: '核对引用、渲染位置及可见区域，不改变选区。',
      target: 'document', schemaVersion: 1, permissions: ['view.control'], inputSchema: object(imageTarget),
      outputSchema: object({ ...imageTarget, visible: { type: 'boolean' } }), effect: 'view', editOwnership: 'document-exclusive',
      idempotency: 'none', preview: false, rollback: 'none' },
    ready: () => !document.body.classList.contains('typora-sourceview-on'),
    execute(input,source) {
      if (!source) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      const refs = references(source), index = input.index as number
      if (refs[index]?.startLine !== input.line) throw new CapabilityError('STALE_PLAN')
      const img = renderedTarget(refs,index,renderedImages())
      if (!img || !img.isConnected || !img.getClientRects().length) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      img.scrollIntoView({ block: 'center', behavior: 'instant' })
      const rect = img.getBoundingClientRect(), area = document.querySelector('#content')?.getBoundingClientRect()
      if (renderedTarget(refs,index,renderedImages()) !== img || !img.isConnected || rect.width <= 0 || rect.height <= 0 ||
          rect.bottom <= Math.max(0,area?.top ?? 0) || rect.top >= Math.min(innerHeight,area?.bottom ?? innerHeight) ||
          rect.right <= Math.max(0,area?.left ?? 0) || rect.left >= Math.min(innerWidth,area?.right ?? innerWidth))
        throw new CapabilityError('READBACK_FAILED')
      return { index, line: input.line, visible: true }
    },
  }
  const extent = { type: 'integer', minimum: 1, maximum: 40000000 } as const
  const validate: Binding = {
    contract: { id: 'image.validate', title: '校验本稿图片', description: '按全文引用序号和行号校验本地或内嵌图片的实际格式、静态 SVG、字节数和解码尺寸。',
      target: 'document', schemaVersion: 1, permissions: ['document.inspect','resource.read'], inputSchema: object(imageTarget),
      outputSchema: object({ ...imageTarget, width: extent, height: extent, bytes: { ...extent, maximum: 8388608 },
        format: { type: 'string', maxLength: 8, enum: ['png','jpeg','gif','webp','svg+xml'] },
        sha256: { type: 'string', minLength: 64, maxLength: 64 } }), effect: 'read', editOwnership: 'none',
      idempotency: 'read-only', preview: false, rollback: 'none' },
    ready: () => true,
    execute(input,source) {
      if (!source?.validatedImage) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      return { index: input.index, line: input.line, ...source.validatedImage }
    },
  }
  return [search,locate,validate]
}
