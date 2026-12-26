import { applySourcePatches, type SourcePatch } from '../infrastructure/source-patches'
import { parseMarkdownImageReferences, type MarkdownImageReference } from './image-asset-model'
import { referenceTitle, detachedImageToken } from './image-reference-rewrite'

import { checkInlineEdit } from './image-source-insertion'
import { buildImageDestination } from './image-path-codec'

export interface ImageChange {
  alt?: string
  src?: string
  width?: string
  align?: string
  border?: boolean
}

import { adjacentImageCaption, unboundFigures, type FigureLookup } from './image-caption'
export { adjacentImageCaption }

export function imageAt(img: HTMLImageElement, source: string, file: string) {
  const refs = parseMarkdownImageReferences(source, file)
  const images = Array.from(document.querySelectorAll('#write .md-image img,#write .md-htmlblock img'))
  const ref = refs[images.indexOf(img)]
  const src = img.closest('.md-image')?.getAttribute('data-src') || img.getAttribute('src')
  if (!src || !ref || refs.length !== images.length || (src !== ref.resolved.decoded && src !== ref.rawDestination))
    throw Error('无法唯一确认图片，请重新选择')
  return ref
}

const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
function attribute(tag: string, name: string, value: string | null) {
  const attrs = Array.from(tag.matchAll(/\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))
    .filter(m => m[1].toLowerCase() === name)
  if (attrs.length > 1) throw Error('图片有重复属性，请先检查源码')
  const old = attrs[0]
  const replacement = value == null ? '' : ` ${name}="${escape(value)}"`
  return old ? tag.slice(0, old.index) + replacement + tag.slice(old.index! + old[0].length)
    : tag.replace(/(\s*\/?>)$/, end => replacement + end)
}

export function editImage(source: string, ref: MarkdownImageReference, patch: ImageChange, lookup:FigureLookup = unboundFigures) {
  return applySourcePatches(source, planImageEdit(source,ref,patch,lookup))
}

export function planImageEdit(source: string, ref: MarkdownImageReference, patch: ImageChange, lookup:FigureLookup = unboundFigures,
  bound = patch.alt === undefined ? undefined : lookup(source)(ref)): SourcePatch[] {
  if (patch.alt !== undefined) {
    if (bound?.blocked) throw Error('无法核实图名归属，请先检查文档对象。')
    if (bound) {
      const { alt, ...other } = patch
      const edits = bound.rename(alt)
      if (bound.embedded && edits.length && Object.keys(other).length) {
        // Both changes own the same token. Compose them before adding the reference patches.
        const first = edits[0]
        const [renamed] = parseMarkdownImageReferences(first.after,'')
        if (!renamed || renamed.tokenStart !== 0 || renamed.tokenEnd !== first.after.length) throw Error('图片属性无法核对。')
        first.after = editImage(first.after,renamed,other,lookup)
      } else edits.push(...planImageEdit(source,ref,other,lookup))
      const next = applySourcePatches(source,edits)
      const index = parseMarkdownImageReferences(source,'').findIndex(r => r.tokenStart === ref.tokenStart && r.tokenEnd === ref.tokenEnd)
      const image = parseMarkdownImageReferences(next,'')[index]
      const after = image && lookup(next)(image)
      if (!after || after.blocked || after.id !== bound.id || after.mode !== bound.mode || (!bound.embedded && image.altText !== ref.altText)
          || after.name !== (alt.trim() || bound.fallback)) throw Error('图名或引用校验失败。')
      if (image.resolved.kind === 'data') checkInlineEdit(source,next,image.tokenStart)
      return edits
    }
  }
  const before = source.slice(ref.tokenStart, ref.tokenEnd)
  const patches = []
  if (!Object.keys(patch).length) return []
  if (patch.alt !== undefined) {
    const caption = adjacentImageCaption(source, ref)
    if (caption) {
      const name = patch.alt.trim()
      if (/[<>`]|!\[|\]\(|\]\[/.test(name)) throw Error('请使用纯文本图片名称')
      const gap = caption.label.slice(caption.label.trimEnd().length)
      patches.push({ start: caption.start-gap.length, before: gap+caption.before, after: name ? (gap || ' ')+name : '' })
      patch = {...patch, alt:name}
    }
  }
  if (patch.src != null && (!patch.src || /[\r\n<>"]/.test(patch.src) ||
    (/^[a-z][\w+.-]*:/i.test(patch.src) && !/^(?:https?:\/\/|[a-z]:[\\/])/i.test(patch.src)))) throw Error('请指定图片路径或 HTTP(S) 链接')
  if (patch.alt != null && /[\r\n]/.test(patch.alt)) throw Error('替代文字不能换行')
  if (patch.width && (!/^\d{1,4}(?:\.\d{1,2})?(?:px|%)$/.test(patch.width) || parseFloat(patch.width) < 1 ||
      parseFloat(patch.width) > (patch.width.endsWith('%') ? 100 : 9999))) throw Error('请输入 1–100% 或 1–9999px')
  if (patch.align && !['left','center','right'].includes(patch.align)) throw Error('对齐方式无效')
  const layout = patch.width !== undefined || patch.align !== undefined || patch.border !== undefined
  if (patch.src && !layout && patch.alt === undefined && ref.syntax !== 'html-img') {
    const dest = buildImageDestination(patch.src)
    if (ref.syntax === 'markdown-reference') {
      const token = detachedImageToken(source,ref,dest)
      if (!token) throw Error('请先检查图片定义')
      return [{start:ref.tokenStart,before,after:token}]
    }
    const wrapped = source[ref.destinationStart-1] === '<' && source[ref.destinationEnd] === '>'
    return [{start:ref.destinationStart,before:ref.rawDestination,after:wrapped ? patch.src : dest}]
  }
  let after = before
  if (ref.syntax !== 'html-img' && !layout && !patch.src) {
    if (!/^!\[(?:\\.|[^\[\]\\])*\]/.test(before)) throw Error('请在源码中编辑复杂替代文字')
    after = before.replace(/^!\[(?:\\.|[^\[\]\\])*\]/, () => `![${patch.alt!.replace(/[[\]\\]/g, '\\$&')}]`)
    if (ref.syntax === 'markdown-reference') {
      const implicit = /^!\[((?:\\.|[^\[\]\\])*)\](?:\[\])?$/.exec(before)
      if (implicit) after = (before.endsWith('][]') ? after.slice(0,-2) : after) + `[${implicit[1]}]`
    }
  } else {
    if (ref.syntax !== 'html-img') {
      const indirect = ref.syntax === 'markdown-reference'
      const wrapped = source[ref.destinationStart-1] === '<' && source[ref.destinationEnd] === '>'
      const title = indirect ? referenceTitle(source, ref) : source.slice(ref.destinationEnd+(wrapped?1:0),ref.tokenEnd-1).trim()
      if (title == null || (title && !/^(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^()\r\n]*\))$/.test(title)))
        throw Error('请先将复杂标题图片转为直接引用')
      if (!before.startsWith('![') || /[\r\n]/.test(before)) throw Error('无法识别原始图片标记')
      const encoded = escape(ref.altText)
      const alt = /^['"]ic:figure(?::manual|:none)?#/.test(title) ? encoded.replace(/&amp;#(\d{1,3});/g,'&#$1;') : encoded
      after = `<img src="${escape(ref.rawDestination.replace(/^<([^<>]*)>$/,'$1'))}" alt="${alt}"${title ? ` title="${escape(title.slice(1,-1))}"` : ''}>`
    }
    if (patch.alt !== undefined) after = attribute(after, 'alt', patch.alt)
    if (patch.src !== undefined) after = attribute(after, 'src', patch.src)
    if (layout) {
      const style = Array.from(after.matchAll(/\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))
        .find(m => m[1].toLowerCase() === 'style')
      const raw = style?.[2] ?? style?.[3] ?? style?.[4] ?? ''
      if (/[()&]|\/\*/.test(raw)) throw Error('现有图片样式复杂，请在源码中调整')
      const rules = new Map<string, string>()
      if (patch.width !== undefined) {
        after = attribute(after, 'width', null)
        if (/\sheight\s*=/i.test(after) || /(?:^|;)\s*height\s*:\s*(?!auto\b)\S/i.test(raw)) throw Error('请先移除固定高度，以保持宽高比例')
        rules.set('width', patch.width)
        rules.set('height', patch.width ? 'auto' : '')
      }
      if (patch.align !== undefined) {
        // A float (including HTML align) overrides the block's auto margins.
        after = attribute(after, 'align', null)
        rules.set('float', '')
        rules.set('display', patch.align ? 'block' : '')
        rules.set('margin-left', !patch.align ? '' : patch.align === 'left' ? '0' : 'auto')
        rules.set('margin-right', !patch.align ? '' : patch.align === 'right' ? '0' : 'auto')
      }
      if (patch.border !== undefined) rules.set('border', patch.border ? '1px solid #888' : '')
      const parts = raw.split(';').filter(x => x.trim() && !rules.has(x.split(':')[0].trim().toLowerCase()))
      for (const [key, value] of rules) if (value) parts.push(`${key}:${value}`)
      after = attribute(after, 'style', parts.length ? parts.join(';') + ';' : null)
    }
  }
  const edits = [{ start: ref.tokenStart, before, after }, ...patches]
  if (ref.resolved.kind === 'data' && !patch.src) checkInlineEdit(source,applySourcePatches(source,edits),ref.tokenStart)
  return edits
}

export interface ImageLayout { width: string; align: string; border: boolean }

/** Read authored values, not the theme's computed width or default centring. */
export function readImageLayout(source: string, ref: MarkdownImageReference): ImageLayout {
  const layout = {width:'', align:'', border:false}
  if (ref.syntax !== 'html-img') return layout
  const tag = source.slice(ref.tokenStart, ref.tokenEnd)
  const attrs = new Map<string,string>()
  for (const m of tag.matchAll(/\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    const key = m[1].toLowerCase()
    if (key === 'width' || key === 'style') attrs.set(key, m[2] ?? m[3] ?? m[4] ?? '')
  }
  const raw = attrs.get('width') ?? ''
  const style = document.createElement('span').style
  style.cssText = attrs.get('style') ?? ''
  const width = style.width || (/^\d+$/.test(raw) ? raw + 'px' : raw)
  layout.width = width === 'auto' ? '' : width
  if (style.marginLeft || style.marginRight) layout.align = style.marginLeft === 'auto'
    ? style.marginRight === 'auto' ? 'center' : 'right' : 'left'
  layout.border = !!style.border && !/^(none|0(?:px)?)(?:\s|$)/.test(style.border)
  return layout
}

/** Only a single native edit of an already consistent pair can determine direction. */
export function pairedImageEdit(before:string, after:string, file:string) {
  if (before===after || !before.includes('图') && !before.includes('Figure')) return
  let at=0
  while (at<before.length && before[at]===after[at]) at++
  const previous=parseMarkdownImageReferences(before,file)
  const current=parseMarkdownImageReferences(after,file)
  if (previous.length!==current.length) return
  for (const [i,ref] of previous.entries()) {
    if (ref.tokenStart>at) return
    const old=adjacentImageCaption(before,ref)
    if (!old || at>old.start+old.before.length || old.before!==ref.altText) continue
    const next=current[i]
    const cap=adjacentImageCaption(after,next)
    if (!cap || next.tokenStart!==ref.tokenStart || next.rawDestination!==ref.rawDestination || next.syntax!==ref.syntax ||
        cap.label.trim()!==old.label.trim()) return
    if (cap.before===next.altText) return
    if (old.before===cap.before && next.altText!==ref.altText) {
      const expected=editImage(before,ref,{alt:next.altText})
      if (before.slice(ref.tokenEnd)===after.slice(next.tokenEnd) && expected.startsWith(after.slice(0,next.tokenEnd))) return expected
    } else if (next.altText===ref.altText && before.slice(0,old.start)===after.slice(0,cap.start) &&
        before.slice(old.start+old.before.length)===after.slice(cap.start+cap.before.length)) {
      return editImage(after,next,{alt:cap.before})
    }
    return
  }
}
