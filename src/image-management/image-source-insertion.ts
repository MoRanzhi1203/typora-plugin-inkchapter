import { inlineParagraphError, inlineParagraphLimit } from './image-validation'
import { buildLineSpans, computeMarkdownLiteralRanges, isSourceRangeLiteral } from '../document-utilities/document-markdown-literal-exclusion-v1'

/** Use source lines, including their actual CRLF boundaries, in both entry points. */
export function paragraphEnd(markdown:string,lines:ReturnType<typeof buildLineSpans>,index:number) {
  const line = lines[index]
  if (line?.text.trim() && !/^\s*(?:[#>|~`$<]|[-+*]\s|\d+[.)]\s)/.test(line.text) &&
      (!line.index || lines[line.index - 1].blank || /^#{1,6}\s/.test(lines[line.index - 1].text)) &&
      (line.index === lines.length - 1 || lines[line.index + 1].blank) &&
      !isSourceRangeLiteral(computeMarkdownLiteralRanges(markdown), line.start, line.contentEnd)) return line.contentEnd
  return null
}

export function insertImageTokens(md:string,offset:number,tokens:readonly string[]) {
  const eol = md.slice(offset).match(/^(?:\r\n?|\n)/)?.[0] ?? md.match(/(?:\r\n?|\n)$/)?.[0] ?? md.match(/\r\n?|\n/)?.[0] ?? '\n'
  const prefix = md.slice(0,offset)
  const gap = !prefix || prefix.endsWith(eol+eol) ? '' : prefix.endsWith(eol) ? eol : eol+eol
  return { markdown:prefix + gap + tokens.join(eol+eol) + md.slice(offset), start:prefix.length + gap.length }
}

/** Typora reload undo restores blocks, but not the file's finalNewline flag. */
export function appendGalleryImage(md: string, token: string) {
  const end = md.match(/(?:\r\n?|\n)$/)?.index ?? md.length
  return insertImageTokens(md, end, [token])
}

/** Typora 1.6.7 refuses files over 2,000,000 bytes and shows a paragraph
 * over 100,000 characters as text. Check only generated inline paragraphs;
 * never block reading, extracting or repairing an existing document. */
export function inlineDocumentIssue(markdown:string, positions:readonly number[]) {
  if (markdown.length <= inlineParagraphLimit) return
  if (Buffer.byteLength(markdown) > 2_000_000) return '内嵌后超过 Typora 可打开的 2,000,000 字节，请使用可移植图片副本'
  const blank = /(?:\r\n|\r(?!\n)|\n)[ \t]*(?:\r\n?|\n)/g
  let start = 0, end = blank.exec(markdown)
  for (const pos of positions) {
    while (end && end.index < pos) {
      start = blank.lastIndex
      end = blank.exec(markdown)
    }
    if ((end?.index ?? markdown.length) - start > inlineParagraphLimit)
      return inlineParagraphError
  }
}

/** Layout can detach a shared definition, and figure labels can expand the same token.
 * Check the composed document, allowing edits that shrink existing oversize content. */
export function checkInlineEdit(source:string, next:string, start:number) {
  if (next.length <= inlineParagraphLimit) return
  const grows = next.length > source.length
  if (!grows && Buffer.byteLength(next) <= Buffer.byteLength(source)) return
  const issue = inlineDocumentIssue(next, grows ? [start] : [])
  if (issue) throw Error(issue)
}
