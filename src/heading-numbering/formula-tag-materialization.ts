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

const STANDALONE_FORMULA_NUMBER = /^[（(]\s*[0-9][0-9.\-]*\s*[）)]$/
const TAG_PATTERN = /\\tag\*?\{([^}]*)\}/

interface DisplayMathBlock {
  start: number
  end: number
  tagNumber: string
}

function isFenceStart(line: string): boolean {
  const trimmed = line.trimStart()
  return trimmed.startsWith('```') || trimmed.startsWith('~~~')
}

function isDisplayMathDelimiter(line: string): boolean {
  return line.trim() === '$$'
}

/** A one-line `$$ … $$` block that carries a tag. */
function singleLineMathTag(line: string): string | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('$$') || !trimmed.endsWith('$$') || trimmed.length <= 4) return null
  const match = TAG_PATTERN.exec(trimmed)
  return match ? match[1].trim() : null
}

function collectTaggedBlocks(lines: readonly string[]): DisplayMathBlock[] {
  const blocks: DisplayMathBlock[] = []
  let inFence = false
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    if (isFenceStart(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue

    const oneLineTag = singleLineMathTag(line)
    if (oneLineTag != null) {
      if (oneLineTag !== '') blocks.push({ start: index, end: index, tagNumber: oneLineTag })
      continue
    }

    if (!isDisplayMathDelimiter(line)) continue
    let close = -1
    for (let probe = index + 1; probe < lines.length; probe++) {
      if (isDisplayMathDelimiter(lines[probe])) { close = probe; break }
    }
    if (close < 0) break
    let tagNumber = ''
    for (let probe = index + 1; probe < close; probe++) {
      const match = TAG_PATTERN.exec(lines[probe])
      if (match && match[1].trim() !== '') { tagNumber = match[1].trim(); break }
    }
    if (tagNumber !== '') blocks.push({ start: index, end: close, tagNumber })
    index = close
  }
  return blocks
}

/**
 * A number paragraph directly after the block already provides the visible
 * number (either the correct one or a preserved wrong one) → never duplicate.
 */
function hasVisibleNumber(lines: readonly string[], afterIndex: number): boolean {
  for (let probe = afterIndex + 1; probe <= Math.min(afterIndex + 3, lines.length - 1); probe++) {
    const text = lines[probe].trim()
    if (text === '') continue
    return STANDALONE_FORMULA_NUMBER.test(text)
  }
  return false
}

/** Add a standalone `（x-y）` paragraph after every tagged display formula. */
export function materializeFormulaTagNumbers(markdown: string): string {
  const usesCrlf = markdown.includes('\r\n')
  const lines = markdown.split(/\r?\n/)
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
  return lines.join(usesCrlf ? '\r\n' : '\n')
}
