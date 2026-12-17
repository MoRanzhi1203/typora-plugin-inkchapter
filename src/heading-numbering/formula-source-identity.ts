export function legacyTag(raw: string): { start: number; end: number; value: string } | null {
  let found = null
  let depth = 0
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '%') {
      const newline = raw.indexOf('\n', i)
      if (newline < 0) break
      i = newline
      continue
    }
    if (raw[i] === '{') depth++
    if (raw[i] === '}' && --depth < 0) return null
    if (raw[i] !== '\\') continue
    const open = /^\\tag\*?\s*\{/.exec(raw.slice(i))
    if (!open) {
      if (/^\\tag(?![A-Za-z])/.test(raw.slice(i))) return null
      i++
      continue
    }
    if (depth !== 0 || open[0].includes('\n')) return null
    if (found) return null
    const start = i
    const valueStart = i + open[0].length
    let nesting = 1
    for (i = valueStart; i < raw.length; i++) {
      if (raw[i] === '\\') {
        if (/^\\tag(?![A-Za-z])/.test(raw.slice(i))) return null
        i++
        continue
      }
      if (raw[i] === '%') return null
      if (raw[i] === '{') nesting++
      if (raw[i] === '}' && --nesting === 0) break
    }
    if (nesting || raw.slice(valueStart, i).includes('\n')) return null
    found = { start, end: i + 1, value: raw.slice(valueStart, i).trim() }
  }
  return depth === 0 ? found : null
}

export function normalizeFormulaNumberToken(value: string): string {
  return value.replace(/[－—–]/g, '-').replace(/\s+/g, '').replace(/^（/, '(').replace(/）$/, ')')
}

/** Explicit TeX tags own their display, but still consume an ordinal. */
export function formulaOwnsNumber(source: { tex: string; number: string | null }, rawNumber: string): boolean {
  return !!legacyTag(source.tex) || (source.number != null &&
    normalizeFormulaNumberToken(source.number) === normalizeFormulaNumberToken(rawNumber))
}
