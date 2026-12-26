import { exportBlocks } from './export-object-links'
import type { ObjectNumberPersistenceService } from './object-number-persistence-service'
import { wordHtmlBlocks } from '../infrastructure/word-html-table'

type Materialization = ReturnType<ObjectNumberPersistenceService['materializeNumberedMarkdown']>
export { markdownColumns } from './export-table-columns'
export function exportNumbers(markdown: string, { objectPlan, scan, references, headingPlan, showHeadingNumbers }: Materialization,
  presentation:'source'|'professional' = 'source') {
  // The detached professional copy fills only absent prefixes. Preserve manual and already-saved numbers.
  const headings = presentation === 'professional' && showHeadingNumbers ? headingPlan.headings.map(item=>{
    const { level,before,after,title,action,detected } = item
    const marker = /^ {0,3}#{1,6}[ \t]+/.exec(before)?.[0]
    const insert = action === 'write' && !detected && marker && title && before === marker+title &&
      after.startsWith(marker) && after.endsWith(title)
    return { level,prefix:insert ? after.slice(marker.length,after.length-title.length) : '' }
  }) : []
  // Only an explicit numbered Markdown copy may fill a historical gap.
  const binding = (o: Materialization['objectPlan']['objects'][number]) => ({
    caption: o.duplicateCaptionLines.length ? null : o.action === 'write' ? o.after : o.before,
    existing: o.captionLine != null,
    below: o.captionLine != null ? o.captionPlacement === 'below'
      : objectPlan.edits.some(e => e.kind === 'insert' && e.index === o.endLine && e.lines?.includes(o.after ?? '')),
  })
  const formulas = objectPlan.objects.filter(o => o.kind === 'formula').map(o =>
    o.action === 'write' && o.expected?.numberText ? `(${o.expected.numberText})` : null)
  return { ...exportBlocks(markdown,scan,objectPlan.objects,formulas,binding,references), ...wordHtmlBlocks(markdown), headings }
}
export type { ExportNumbers } from './export-numbers'

export { numberNativeBlocks } from './native-word-blocks'
export { bindNumberedHtml, numberHtmlFragment } from './native-web-blocks'
