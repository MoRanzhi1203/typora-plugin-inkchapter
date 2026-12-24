import * as path from 'path'
import type { MarkdownImageReference } from './image-asset-model'
import { adjacentImageCaption, type FigureLookup } from './image-caption'

export function imageLabel(markdown: string, ref: MarkdownImageReference, i: number, lookup?: ReturnType<FigureLookup>) {
  const { kind, fsPath, decoded } = ref.resolved
  const embedded = kind === 'data'
  const source = embedded ? '内嵌' : fsPath ? '本地' : /^https?:/i.test(decoded) ? '远程' : '异常'
  const managed = lookup?.(ref)
  const caption = lookup && !managed && adjacentImageCaption(markdown, ref)
  const title = managed && !managed.blocked ? managed.label : caption ? caption.label + caption.before : ref.altText || (fsPath && path.basename(fsPath)) || `图片 ${i + 1}`
  const mime = embedded ? /^data:image\/([\w+.-]+)/i.exec(decoded)?.[1] : path.extname(decoded.split(/[?#]/)[0]).slice(1)
  const type = (mime || '未知').toLowerCase().replace(/^jpg$/,'jpeg').replace(/^svg\+xml$/,'svg')
  let bytes = -1
  if (embedded) {
    const payload = decoded.slice(decoded.indexOf(',') + 1)
    bytes = Math.floor((payload.length - (payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0)) * .75)
  }
  return { title, type, mime, source, bytes }
}

export const renderedImages = () => Array.from(document.querySelectorAll<HTMLImageElement>('#write .md-image img,#write .md-htmlblock img'))
export function renderedTarget(refs: MarkdownImageReference[], i: number, all: HTMLImageElement[]) {
  const ref = refs[i]
  if (!ref) return
  const { decoded } = ref.resolved
  const img = all[i]
  const raw = img?.closest('.md-image')?.getAttribute('data-src') || img?.getAttribute('src')
  return all.length === refs.length && raw && (raw === decoded || raw === ref.rawDestination) ? img : undefined
}

interface Row { item: { title: string; source: string; type: string; bytes: number; missing: boolean }; file: string | null }
export function filterImages<T extends Row>(items: T[], search: string, source: string, format: string, sort: number) {
  const query = search.toLocaleLowerCase()
  const matching = items.filter(({item, file}) => (!format || format === item.type) && (!source || source === item.source ||
    (source === '异常' && item.missing)) && `${item.title} ${file ? path.basename(file) : ''}`.toLocaleLowerCase().includes(query))
  if (sort === 1) matching.sort((a,b) => a.item.title.localeCompare(b.item.title))
  if (sort === 2) matching.sort((a,b) => b.item.bytes - a.item.bytes)
  return matching
}
