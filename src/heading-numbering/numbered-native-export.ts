import { exportHeadingPrefixes } from './export-heading-prefixes'
import type { ObjectNumberPersistenceService } from './object-number-persistence-service'
import type { Typography } from './document-typography'
import { htmlTableBindings } from '../infrastructure/word-html-table'

type Materialization = ReturnType<ObjectNumberPersistenceService['materializeNumberedMarkdown']>
import { markdownColumns } from './export-table-columns'
export { markdownColumns } from './export-table-columns'
export function exportNumbers(markdown: string, { headingPlan, objectPlan }: Materialization) {
  const lines = markdown.split(/\r\n?|\n/)
  const headings = exportHeadingPrefixes(headingPlan)
  const binding = (o: Materialization['objectPlan']['objects'][number]) => ({
    caption: o.duplicateCaptionLines.length ? null : o.action === 'write' ? o.after : o.before,
    existing: o.captionLine != null,
    below: o.captionLine != null ? o.captionPlacement === 'below'
      : objectPlan.edits.some(e => e.kind === 'insert' && e.index === o.endLine && e.lines?.includes(o.after ?? '')),
  })
  const fences = objectPlan.objects.filter(o => o.kind === 'code').map(o => ({
    body: lines.slice(o.startLine, o.endLine - 1).join('\n'),
    ...binding(o),
  }))
  const formulas = objectPlan.objects.filter(o => o.kind === 'formula').map(o =>
    o.action === 'write' && o.expected?.numberText ? `(${o.expected.numberText})` : null)
  const captions = (kind: 'figure' | 'table') => objectPlan.objects.filter(o => o.kind === kind).map(binding)
  const htmlTables = typeof document !== 'undefined' && /<table\b/i.test(markdown)
    ? htmlTableBindings(markdown,document) : []
  const imageParagraphs = markdown.match(/^ {0,3}<p(?:[ \t][^>]*)?>[^\r\n]*<img\b[^\r\n]*<\/p>[ \t]*$/gim) ?? []
  return { imageParagraphs, headings, fences, formulas, figures: captions('figure'), tables: captions('table'), htmlTables, columns:markdownColumns(markdown,objectPlan), styled: true }
}
type Numbers = ReturnType<typeof exportNumbers>
type Binding = { caption: string | null; below: boolean; existing?: boolean }
export type ExportNumbers = Pick<Numbers, 'headings'> & Partial<Pick<Numbers, 'formulas' | 'styled'>> & {
  figures?: Binding[]; tables?: Binding[]; fences: (Binding & { body: string })[]
  typography?: Typography; title?: boolean
  htmlTables?: ReturnType<typeof htmlTableBindings>
  imageParagraphs?: string[]
  imageData?: (src:string)=>string | undefined
  columns?:string[][]
}

export { numberNativeBlocks } from './native-word-blocks'
export { bindNumberedHtml, numberHtmlFragment } from './native-web-blocks'
