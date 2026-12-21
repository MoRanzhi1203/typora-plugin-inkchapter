import { scanMarkdownNumberedObjects, visibleCaption, type ObjectNumberingConfigs } from '../heading-numbering/object-number-persistence'
import { objectLinkText } from '../heading-numbering/object-links'
import type { SourcePatch } from '../infrastructure/source-patches'
import type { MarkdownImageReference } from './image-asset-model'
import { parseCaptionLine } from '../heading-numbering/caption-line'

/** Only edit a plain, numbered caption attached to a standalone image. */
export function adjacentImageCaption(source: string, ref: MarkdownImageReference) {
  const line = source.lastIndexOf('\n', ref.tokenStart - 1) + 1
  if (line && source.slice(source.lastIndexOf('\n',line-2)+1,line).trim()) return
  if (source.slice(source.lastIndexOf('\n', ref.tokenStart - 1) + 1, ref.tokenStart).trim()) return
  const match = /^[ \t]*\r?\n[ \t]*\r?\n((?:图|Figure)[ \t]*[A-Z0-9]+(?:[.-]\d+)*)([ \t]*)([^\r\n]*)(?=\r?\n(?:[ \t]*\r?\n|$)|$)/i.exec(source.slice(ref.tokenEnd))
  if (!match || (!match[2] && match[3]) || /[<>`]|!\[|\]\(|\]\[/.test(match[3]) ||
    !parseCaptionLine('figure', match[1] + match[2] + match[3])) return
  return { start: ref.tokenEnd + match[0].length - match[3].length, before: match[3], label: match[1]+match[2] }
}

/** One source scan for the whole list, keyed by the exact occurrence rather than the asset. */
export function figureBindings(source:string, configs?:ObjectNumberingConfigs) {
  if (!source.includes('"ic:figure')) return () => undefined
  const { objects, links } = scanMarkdownNumberedObjects(source,configs)
  const figures = new Map(objects.filter(o => o.kind === 'figure').map(o => [o.sourceRange.start,o]))
  return (ref:MarkdownImageReference) => {
    const object = figures.get(ref.tokenStart)
    if (!object || object.sourceRange.end !== ref.tokenEnd) return
    const { definition, caption } = object
    if (object.blocked || object.duplicateCaptions.length && definition) return { blocked:true as const }
    if (!definition || !caption || !object.captionRange) return
    const fallback = object.figureAlt?.trim() ?? ''
    const name = caption.title || fallback
    const label = visibleCaption(object)!
    const titleStart = object.captionRange.start + (caption.numberOffset ?? 0) + caption.numberText.length
    return {
      blocked:false as const, name, label, id:definition.id, fallback, mode:definition.mode,
      rename(value:string):SourcePatch[] {
        const title = value.trim()
        if (!title && definition.mode === 'none') throw Error('无编号图题需要名称，请在文档对象中解除绑定。')
        if (title === name) return []
        const raw = source.slice(titleStart,definition.label.end)
        const numbered = definition.mode !== 'none'
        const gap = numbered ? raw.match(/^[ \t]*/)?.[0] || ' ' : ''
        const start = numbered ? titleStart : definition.label.start
        const before = source.slice(start,definition.label.end)
        const after = title && (!numbered || title !== fallback) ? gap + objectLinkText(title) : ''
        const patches = before === after ? [] : [{start,before,after}]
        const nextName = title || fallback
        for (const link of links.references) {
          if (link.id !== definition.id || link.display !== 'name' || link.text === nextName) continue
          if (!nextName) throw Error('仍有名称引用，不能清空图名。')
          patches.push({ start:link.label.start, before:source.slice(link.label.start,link.label.end), after:objectLinkText(nextName) })
        }
        return patches
      },
    }
  }
}
