export interface Inline { t: string; c?: unknown }
export interface Block { t: string; c: Inline[] }
const xml = (value: string): Inline => ({ t: 'RawInline', c: ['openxml', value] })
const tab = (alignment: 'center' | 'right') => xml('<w:r><w:ptab w:alignment="' + alignment + '" w:relativeTo="margin" w:leader="none"/></w:r>')

/** Only pair a whole display-math paragraph with its immediately adjacent numeric label.
 * Leave all other blocks, including code, tables and inline equations, in Pandoc's AST. */
export function applyEquationFields(blocks: Block[]): Block[] {
  const result: Block[] = []
  let previousScope: string | undefined
  let previousValue = 0
  const letterChapters = new Map<number, string>()
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    const next = blocks[i + 1]
    // Multi-letter labels can also be ordinary text (e.g. “(ABC-1)”).
    // Only pair them in the context of a matching Pandoc heading.
    if (block.t === 'Header') {
      const level = Number(block.c[0])
      for (const rank of letterChapters.keys()) if (rank >= level) letterChapters.delete(rank)
      const inlines = Array.isArray(block.c[2]) ? block.c[2] as Inline[] : []
      const start = inlines.slice(0, 3).map(i => i.t === 'Str' ? i.c : i.t === 'Space' ? ' ' : '').join('')
      const token = /^(?:附录\s*|Appendix\s+)?([A-Z]+)(?:\.[1-9]\d*)*[.、]?(?:\s|$)/.exec(start)?.[1]
      if (token && level >= 1 && level <= 6) letterChapters.set(level, token)
    }
    const math = block.t === 'Para' && block.c.length === 1 && block.c[0].t === 'Math' ? block.c[0].c : null
    const label = next?.t === 'Para' && next.c.length === 1 && next.c[0].t === 'Str' ? next.c[0].c : null
    const parts = typeof label === 'string' && /^([（(])((?:[A-Z]+|[0-9]+)(?:[.－—–-][0-9]+)*[.－—–-])?(0{0,5}[1-9][0-9]*)([）)])$/.exec(label)
    const letters = parts && /^[A-Z]{2,}/.exec(parts[2] ?? '')
    if ((letters && !Array.from(letterChapters.values()).includes(letters[0])) || !Array.isArray(math) || math[0]?.t !== 'DisplayMath' || !parts || (parts[1] === '（') !== (parts[4] === '）')) {
      result.push(block)
      continue
    }
    const [, open, scope = '', value, close] = parts
    const reset = (previousScope !== scope && !!(scope || previousScope)) || Number(value) !== previousValue + 1
    if (!Number.isSafeInteger(Number(value)) || (value.startsWith('0') && value.length > 6)) { result.push(block); continue }
    const format = value.startsWith('0') ? '\\# ' + '0'.repeat(value.length) : '\\* ARABIC'
    const instruction = ' SEQ eq ' + (reset ? '\\r ' + Number(value) + ' ' : '') + format + ' '
    const field = xml('<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
      + '<w:r><w:instrText xml:space="preserve">' + instruction + '</w:instrText></w:r>'
      + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
      + '<w:r><w:t>' + value + '</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>')
    result.push({ t:'Para', c:[tab('center'), { t:'Math', c:[{t:'InlineMath'}, math[1]] },
      tab('right'), {t:'Str',c:open + scope}, field, {t:'Str',c:close}] })
    previousScope = scope
    previousValue = Number(value)
    i++
  }
  return result
}
