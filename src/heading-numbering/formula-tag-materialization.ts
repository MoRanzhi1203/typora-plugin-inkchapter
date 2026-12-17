/**
 * DOCX-only formula number materialisation.
 *
 * Typora / MathJax renders `\tag{…}` as the formula number, but Pandoc's DOCX
 * writer converts TeX to OMML and DROPS `\tag`, so the exported Word document
 * silently loses that formula's number. This helper produces a converter-only
 * copy in which every tagged display formula also carries a visible standalone
 * `（x-y）` paragraph. The tag itself is kept untouched, and the original
 * Markdown plus the user-facing `*.numbered.md` copy are never modified.
 *
 * Guarantees:
 *   - only display math (`$$ … $$`) is considered; inline math is untouched;
 *   - code fences are skipped;
 *   - the tag value is preserved verbatim (a WRONG source number stays wrong);
 *   - idempotent: an existing `（x-y）` paragraph suppresses the insertion;
 *   - the input line ending style (LF / CRLF) is preserved.
 */

import { sourceBlocks, standaloneFormulaNumber } from '../infrastructure/markdown-source-blocks'
import { legacyTag } from './object-number-persistence'

interface DisplayMathBlock {
  start: number
  end: number
  tagNumber: string
}

function collectTaggedBlocks(lines: readonly string[]): DisplayMathBlock[] {
  const blocks: DisplayMathBlock[] = []
  for (const { kind, start, end, closed, nested } of sourceBlocks(lines).values()) {
    if (kind !== 'formula' || !closed || nested) continue
    const tag = legacyTag(lines.slice(start, end + 1).join('\n'))
    if (tag?.value) blocks.push({ start, end, tagNumber: tag.value })
  }
  return blocks
}

/**
 * A number paragraph directly after the block already provides the visible
 * number (either the correct one or a preserved wrong one) → never duplicate.
 */
function hasVisibleNumber(lines: readonly string[], afterIndex: number): boolean {
  for (let probe = afterIndex + 1; probe <= Math.min(afterIndex + 3, lines.length - 1); probe++) {
    if (!lines[probe].trim()) continue
    return standaloneFormulaNumber(lines[probe]) != null
  }
  return false
}

/** Add a standalone `（x-y）` paragraph after every tagged display formula. */
export function materializeFormulaTagNumbers(markdown: string): string {
  const eol = markdown.match(/\r\n?|\n/)?.[0] ?? '\n'
  const lines = markdown.split(/\r\n?|\n/)
  const blocks = collectTaggedBlocks(lines)
  if (blocks.length === 0) return markdown

  for (const block of blocks.slice().reverse()) {
    if (hasVisibleNumber(lines, block.end)) continue
    // Keep the caption as its own block: blank line before it, and a trailing
    // blank line when the next source line is not already empty.
    const insertion = ['', `（${block.tagNumber}）`]
    if (lines[block.end + 1] !== undefined && lines[block.end + 1].trim() !== '') insertion.push('')
    lines.splice(block.end + 1, 0, ...insertion)
  }
  return lines.join(eol)
}
