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
