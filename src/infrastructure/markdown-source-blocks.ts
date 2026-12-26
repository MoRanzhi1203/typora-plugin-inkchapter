/** Closed and incomplete literals are equally protected. Indices are zero based. */
export interface SourceBlock {
  kind: 'frontMatter' | 'code' | 'formula' | 'html'
  start: number
  end: number
  closed: boolean
  nested: boolean
  /** Only fenced code has a DOM fence ordinal; plain indented literals do not. */
  fence?: { info: string; quoteDepth: number; listWidth: number; indent: number }
}

/** Strip exactly the opening quote depth. Extra '>' characters are literal code. */
export function quotePrefixLength(line: string, depth: number): number {
  let offset = 0
  for (let i = 0; i < depth; i++) {
    const marker = /^ {0,3}>[ \t]?/.exec(line.slice(offset))
    if (!marker) return -1
    offset += marker[0].length
  }
  return offset
}

export const frontMatterOpener = /^\uFEFF?---\s*$/
export const frontMatterCloser = /^(---|\.\.\.)\s*$/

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
    const listWidth = continuation ? listIndent : list.length
    const text = rest.slice(listWidth)
    const fence = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(text)
    const validFence = fence && !(fence[1][0] === '\x60' && fence[2].includes('\x60'))
    if (/^(?: {4}| {0,3}\t)/.test(rest) && !validFence) {
      const start = i
      while (i + 1 < lines.length) {
        const next = lines[i + 1]
        const nextQuote = /^(?: {0,3}>[ \t]?)+/.exec(next)?.[0] ?? ''
        if (nextQuote !== quote || !/^(?: {4}| {0,3}\t)/.test(next.slice(nextQuote.length))) break
        i++
      }
      result.set(start, { kind: 'code', start, end: i, closed: true, nested: true })
      continue
    }
    const html = /^ {0,3}<(pre|style|script|textarea)(?:\s|>)/i.exec(text)
    let kind: SourceBlock['kind']
    let closes: (value: string) => boolean
    let single = false
    if (i === 0 && frontMatterOpener.test(line)) {
      kind = 'frontMatter'
      closes = value => frontMatterCloser.test(value)
    } else if (validFence) {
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
    const quoteDepth = quote.split('>').length - 1
    const bodyIndent = kind === 'code' ? listWidth : list.length
    let closed = single
    while (!closed && i + 1 < lines.length) {
      let next = lines[i + 1]
      const prefix = quotePrefixLength(next, quoteDepth)
      if (prefix < 0) break
      next = next.slice(prefix)
      if (bodyIndent && next.trim() && !next.startsWith(' '.repeat(bodyIndent))) break
      closed = closes(next.slice(bodyIndent))
      i++
    }
    const block: SourceBlock = { kind, start, end: i, closed, nested: !!(quote || list || continuation) }
    if (kind === 'code' && fence) {
      block.fence = { info: fence[2].trim(), quoteDepth, listWidth, indent: text.indexOf(fence[1]) }
    }
    result.set(start, block)
  }
  return result
}

/** A number on its own paragraph. Keep its exact spelling for portable copies. */
export function standaloneFormulaNumber(line: string): string | null {
  const label = /^ {0,3}([（(])[ \t]*((?:[A-Z]+[.\-－—–])?\d+(?:[.\-－—–]\d+)*)[ \t]*([）)])[ \t]*$/.exec(line)
  return label && (label[1] === '（') === (label[3] === '）') ? label[2] : null
}
