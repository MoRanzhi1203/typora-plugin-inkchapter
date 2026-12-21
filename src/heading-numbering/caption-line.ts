import { standaloneFormulaNumber } from '../infrastructure/markdown-source-blocks'
export type NumberedObjectKind = 'figure' | 'table' | 'code' | 'formula'

const DEFAULT_PREFIX: Readonly<Record<NumberedObjectKind, string>> = {
  figure: '图',
  table: '表',
  code: '代码',
  formula: '式',
}

export const NUMBER_TOKEN = '(?:[A-Z][.\\-]|[A-Z]{2,}[.\\-](?=[0-9０-９])|[0-9０-９])[0-9A-Za-z０-９.\\-－]*'

export function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Parse a standalone caption paragraph for one object kind. */
export function parseCaptionLine(
  kind: NumberedObjectKind,
  raw: string,
  configuredPrefix?: string,
  explicit = false,
): { prefix: string; numberText: string; title: string } | null {
  if (/^(?: {4}| {0,3}\t)/.test(raw)) return null
  const text = raw.trim()
  if (kind === 'formula') {
    const numberText = standaloneFormulaNumber(raw)
    return numberText ? { prefix: '', numberText, title: '' } : null
  }
  const aliases = { figure: ['Figure', 'Fig.'], table: ['Table', 'Tab.'], code: ['Code', 'Listing'] }
  const prefixes = new Set<string>([DEFAULT_PREFIX[kind], ...aliases[kind]])
  if (configuredPrefix != null && configuredPrefix.trim() !== '') prefixes.add(configuredPrefix.trim())
  for (const prefix of prefixes) {
    const regex = new RegExp(`^${escapeRegExp(prefix)}\\s*(${NUMBER_TOKEN})(?:\\s+(.*))?$`)
    const match = regex.exec(text)
    if (!match) continue
    const title = (match[2] ?? '').trim()
    // A reference predicates something of the object. Sentence punctuation
    // alone is not evidence: scientific legends routinely span several sentences.
    if (!explicit && /^(?:(?:中|里|上|下)?(?:展示了|显示了|说明了|列出了|给出了|描绘了|表明了|所示|可见|可以看出|可以发现|为我们)|(?:shows?|illustrates?|presents?|demonstrates?|depicts?|lists?|summari[sz]es?)\b)/i.test(title)) return null
    return { prefix, numberText: match[1], title }
  }
  return null
}
