import { sourceBlocks, standaloneFormulaNumber } from '../infrastructure/markdown-source-blocks'

/** Keep the render hash and optional visible number on the same source block.
 * Literal examples are not math hosts. Never look across another block for a label. */
export function scanDisplayFormulas(markdown: string): Array<{ tex: string; number: string | null }> {
  const lines = markdown.split(/\r\n?|\n/)
  const blocks = sourceBlocks(lines)
  const result: Array<{ tex: string; number: string | null }> = []
  for (const { kind, start, end, closed, nested } of blocks.values()) {
    if (kind !== 'formula' || !closed) continue
    const body = lines.slice(start, end + 1)
    // The editor also exposes block math in lists and quotes. Strip only the
    // quote prefix actually present on the opener; do not trim the TeX itself.
    const quote = nested && /^(?: {0,3}>[ \t]?)+/.exec(body[0])?.[0]
    if (quote) for (let i = 1; i < body.length; i++) body[i] = body[i].slice(quote.length)
    const raw = body.join('\n')
    const tex = raw.slice(raw.indexOf('$$') + 2, raw.lastIndexOf('$$'))
    let next = end + 1
    while (next < lines.length && !lines[next].trim()) next++
    const label = next < lines.length && !blocks.has(next) ? standaloneFormulaNumber(lines[next]) : null
    result.push({ tex, number: label?.replace(/[－—–]/g, '-') ?? null })
  }
  return result
}

/** Deterministic, bounded source hash used only for render-call↔host correlation. */
export function hashFormulaSource(tex: string): string {
  let h = 5381
  const s = (tex ?? '').replace(/\s+/g, ' ').trim()
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0
  }
  return `h${(h >>> 0).toString(36)}`
}
