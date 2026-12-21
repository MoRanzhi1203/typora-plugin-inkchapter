import { exportObjectLinks } from './export-object-links'
import type { ObjectNumberPersistenceService } from './object-number-persistence-service'
import { htmlTableBindings } from '../infrastructure/word-html-table'

type Materialization = ReturnType<ObjectNumberPersistenceService['materializeNumberedMarkdown']>
import { markdownColumns } from './export-table-columns'
export { markdownColumns } from './export-table-columns'
export function exportNumbers(markdown: string, { objectPlan, scan, references }: Materialization) {
  const lines = markdown.split(/\r\n?|\n/)
  // Only an explicit numbered Markdown copy may fill a historical gap.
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
  return { links:exportObjectLinks(scan, formulas, references), imageParagraphs, headings: [] as import('./export-numbers').ExportNumbers['headings'], fences, formulas, figures: captions('figure'), tables: captions('table'), htmlTables, columns:markdownColumns(markdown,objectPlan), styled: true }
}
export type { ExportNumbers } from './export-numbers'

export { numberNativeBlocks } from './native-word-blocks'
export { bindNumberedHtml, numberHtmlFragment } from './native-web-blocks'
