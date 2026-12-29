import { sourceBlocks } from './markdown-source-blocks'

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6

export interface SourceHeadingLine {
  /** 1-based line number. */
  line: number
  level: HeadingLevel
  /** Everything before the heading text (indent + hashes + at least one space). */
  marker: string
  /** Heading text after the marker, may still contain an existing number. */
  text: string
  /** The complete original line. */
  raw: string
}

export interface ParsedMarkdownHeadings {
  headings: SourceHeadingLine[]
  lineCount: number
  /** Detected line ending (defaults to `\n`). */
  eol: string
}

const HEADING_LINE = /^( {0,3})(#{1,6})([ \t]+)(.*)$/
/**
 * Parse ATX headings outside fenced code blocks and YAML front matter.
 * Setext headings are intentionally not interpreted as headings here.
 */
export function parseMarkdownHeadings(markdown: string): ParsedMarkdownHeadings {
  const eol = markdown.match(/\r\n|\r|\n/)?.[0] ?? '\n'
  const lines = markdown.split(/\r\n|\r|\n/)
  return parseHeadingLines(lines, sourceBlocks(lines), eol)
}

/** Reuse the object scanner's literal boundaries when both views are needed. */
export function parseHeadingLines(
  lines: readonly string[], blocks: ReadonlyMap<number, { end: number }>, eol: string,
): ParsedMarkdownHeadings {
  const headings: SourceHeadingLine[] = []
  let listIndent = 0
  let htmlBlock = false
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (!raw.trim()) { htmlBlock = false; continue }
    if (htmlBlock) continue
    const block = blocks.get(i)
    if (block) {
      i = block.end
      continue
    }
    // Block HTML ends at a blank line. Do not interpret literal ATX lines
    // inside it, or headings indented as content of a Markdown list item.
    if (/^ {0,3}<\/?(?:address|article|aside|blockquote|body|details|dialog|div|figure|footer|form|h[1-6]|header|html|main|nav|ol|p|section|summary|table|tbody|td|th|tr|ul)(?:[ \t]|\/?>|$)/i.test(raw)) {
      htmlBlock = true
      continue
    }
    if (listIndent && raw.startsWith(' '.repeat(listIndent))) continue
    listIndent = /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+/.exec(raw)?.[0].length ?? 0
    const match = HEADING_LINE.exec(raw)
    if (!match) continue
    const marker = `${match[1]}${match[2]}${match[3]}`
    headings.push({
      line: i + 1,
      level: match[2].length as HeadingLevel,
      marker,
      text: match[4],
      raw,
    })
  }

  return { headings, lineCount: lines.length, eol }
}
