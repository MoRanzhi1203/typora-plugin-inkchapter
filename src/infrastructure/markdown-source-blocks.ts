/** Closed and incomplete literals are equally protected. Indices are zero based. */
export interface SourceBlock {
  kind: 'frontMatter' | 'code' | 'formula' | 'html'
  start: number
  end: number
  closed: boolean
  nested: boolean
}

export function sourceBlocks(lines: readonly string[]): Map<number, SourceBlock> {
  const result = new Map<number, SourceBlock>()
  let listIndent = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const quote = /^(?: {0,3}>[ \t]?)+/.exec(line)?.[0] ?? ''
    const rest = line.slice(quote.length)
    const list = /^ {0,3}(?:[-+*]|\d+[.)])[ \t]+/.exec(rest)?.[0] ?? ''
    if (list && !quote) listIndent = list.length
    else if (line.trim() && !line.startsWith(' '.repeat(listIndent))) listIndent = 0
    const continuation = !list && listIndent > 0 && line.startsWith(' '.repeat(listIndent))
    if (!quote && !list && /^(?: {4}| {0,3}\t)/.test(line)) {
      const start = i
      while (i + 1 < lines.length && /^(?: {4}| {0,3}\t)/.test(lines[i + 1])) i++
      result.set(start, { kind: 'code', start, end: i, closed: true, nested: true })
      continue
    }
    const text = rest.slice(list.length)
    const fence = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(text)
    const html = /^ {0,3}<(pre|style|script|textarea)(?:\s|>)/i.exec(text)
    let kind: SourceBlock['kind']
    let closes: (value: string) => boolean
    let single = false
    if (i === 0 && /^\uFEFF?---\s*$/.test(line)) {
      kind = 'frontMatter'
      closes = value => /^(---|\.\.\.)\s*$/.test(value)
    } else if (fence && !(fence[1][0] === '\x60' && fence[2].includes('\x60'))) {
      kind = 'code'
      const marker = fence[1]
      closes = value => {
        const match = /^ {0,3}(\x60+|~+)[ \t]*$/.exec(value)
        return !!match && match[1].startsWith(marker)
      }
    } else if (/^ {0,3}\$\$/.test(text)) {
      kind = 'formula'
      single = text.trim().length >= 4 && text.trimEnd().endsWith('$$')
      closes = value => value.trim() === '$$'
    } else if (html || /^ {0,3}<!--/.test(text)) {
      kind = 'html'
      const close = html ? '</' + html[1].toLowerCase() + '>' : '-->'
      closes = value => value.toLowerCase().includes(close)
      single = closes(text)
    } else continue
    const start = i
    let closed = single
    while (!closed && i + 1 < lines.length) {
      let next = lines[i + 1]
      if (quote && !next.startsWith(quote)) break
      next = next.slice(quote.length)
      if (list && next.trim() && !next.startsWith(' '.repeat(list.length))) break
      closed = closes(next.slice(list.length))
      i++
    }
    result.set(start, { kind, start, end: i, closed, nested: !!(quote || list || continuation) })
  }
  return result
}
