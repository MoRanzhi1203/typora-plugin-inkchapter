/** Pure string operations for planning and validation. No editor or file access. */
export interface SourcePatch { start: number; before: string; after: string }

export function applySourcePatches(source: string, patches: readonly SourcePatch[]): string {
  let pos = 0
  let last = -1
  const parts: string[] = []
  for (const {start, before, after} of [...patches].sort((a,b) => a.start - b.start)) {
    if (!Number.isSafeInteger(start) || start < pos || start === last || start > source.length
      || source.slice(start, start + before.length) !== before) throw Error('INVALID_SOURCE_PATCH')
    parts.push(source.slice(pos, start), after)
    last = start
    pos = start + before.length
  }
  return parts.join('') + source.slice(pos)
}

/** Zero-based edits. Keep each surviving line's own delimiter, including a missing final delimiter. */
export function editSourceLines(
  source: string,
  replacements: ReadonlyMap<number, string>,
  deletions: ReadonlySet<number> = new Set(),
  insertions: ReadonlyMap<number, readonly string[]> = new Map(),
): string {
  return applySourcePatches(source,planSourceLines(source,replacements,deletions,insertions))
}

export function planSourceLines(source: string, replacements: ReadonlyMap<number, string>,
  deletions: ReadonlySet<number>, insertions: ReadonlyMap<number, readonly string[]>): SourcePatch[] {
  const lines = source.split(/\r\n|\r|\n/)
  const breaks = source.match(/\r\n|\r|\n/g) ?? []
  const patches: SourcePatch[] = []
  for (const i of [...replacements.keys(), ...deletions, ...insertions.keys()]) {
    if (!Number.isSafeInteger(i) || i < 0 || i >= lines.length + Number(insertions.has(i))
      || (i === lines.length && (replacements.has(i) || deletions.has(i)))
      || (replacements.has(i) && deletions.has(i))) throw Error('INVALID_LINE_EDIT')
  }
  let start = 0
  let emitted = false
  for (let i = 0; i <= lines.length; i++) {
    const before = i === lines.length ? '' : (breaks[i - 1] ?? '') + lines[i]
    const values = [...(insertions.get(i) ?? [])]
    if (i < lines.length && !deletions.has(i)) values.push(replacements.get(i) ?? lines[i])
    const eol = breaks[i - 1] ?? breaks[i] ?? breaks[0] ?? '\n'
    const after = values.length ? (emitted ? eol : '') + values.join(eol) : ''
    if (before !== after) patches.push({ start, before, after })
    emitted ||= values.length > 0
    start += before.length
  }
  return patches
}
