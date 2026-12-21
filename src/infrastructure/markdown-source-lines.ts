/** Controls, directional overrides and unpaired surrogates are not valid proposal text. */
export const unsafeSourceText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\uD800-\uDFFF]/u

/** UTF-16 offsets and zero-based lines in the original, unnormalised Markdown. */
export interface SourceRange {
  /** Absolute offset of the first character (inclusive). */
  start: number
  /** Absolute offset AFTER the last character (exclusive). */
  end: number
  startLine: number
  endLine: number
}

export interface LineSpan {
  index: number
  start: number
  /** Offset AFTER the line break (exclusive). */
  end: number
  /** Offset of the line content end (excludes CR / line break). */
  contentEnd: number
  text: string
  blank: boolean
}

export function parseLineSpans(markdown: string): LineSpan[] {
  const lines: LineSpan[] = []
  let start = 0
  let index = 0
  for (let i = 0; i < markdown.length; i++) {
    const ch = markdown.charCodeAt(i)
    if (ch !== 10 && ch !== 13) continue
    const contentEnd = i
    if (ch === 13 && markdown.charCodeAt(i + 1) === 10) i++
    const text = markdown.slice(start, contentEnd)
    lines.push({ index, start, end: i + 1, contentEnd, text, blank: text.trim() === '' })
    start = i + 1
    index++
  }
  const text = markdown.slice(start)
  lines.push({ index, start, end: markdown.length, contentEnd: markdown.length, text, blank: text.trim() === '' })
  return lines
}
