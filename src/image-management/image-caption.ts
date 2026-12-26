import type { figureBindings } from './managed-figure'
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

export type FirstFigureName = (source:string, ref:MarkdownImageReference, name:string) => ReturnType<typeof import('./managed-figure').firstFigureName>
export type FigureLookup = (source:string) => ReturnType<typeof figureBindings>

/** A standalone image editor must not treat a managed name as alt text. */
export const unboundFigures: FigureLookup = source => {
  if (!source.includes('ic:figure')) return () => undefined
  return ref => source.slice(ref.tokenStart,ref.tokenEnd).includes('ic:figure') || /^\s*\[[^\r\n]*\]\(#.*"ic:figure/.test(source.slice(ref.tokenEnd)) ? { blocked:true } : undefined
}
