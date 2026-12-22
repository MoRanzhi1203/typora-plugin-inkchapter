import { scanMarkdownNumberedObjects, visibleCaption, type ObjectNumberingConfigs } from '../heading-numbering/object-number-persistence'
import { figurePatch } from '../heading-numbering/figure-expression'
import { objectLinkText, renameObjectLabel } from '../heading-numbering/object-links'
import type { SourcePatch } from '../infrastructure/source-patches'
import type { MarkdownImageReference } from './image-asset-model'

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
      blocked:false as const, embedded:!!definition.imageTitle, name, label, id:definition.id, fallback, mode:definition.mode,
      rename(value:string):SourcePatch[] {
        const title = value.trim()
        if (!title && definition.mode === 'none') throw Error('无编号图题需要名称，请在文档对象中解除绑定。')
        if (title === name) return []
        const numbered = definition.mode !== 'none'
        const patch = definition.imageTitle
          ? figurePatch(source,object.sourceRange,numbered ? [caption.prefix,caption.numberText,title].filter(Boolean).join(' ') : title,
            definition.id,definition.mode,definition.imageTitle)
          : renameObjectLabel(source,definition.label,numbered ? titleStart : undefined,numbered && title === fallback ? '' : title)
        const patches = patch.before === patch.after ? [] : [patch]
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
