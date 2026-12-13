import { sourceBlocks } from './markdown-source-blocks'

export interface SourceLease {
  key: string
  renderer: string
  editor: object
  generation: number
  revision: number
  markdown: string
}
export interface SourcePatch { start: number; before: string; after: string }
export type SourceAction = 'save' | 'numbering' | 'remove-owned-tag' | 'diagnostic' | 'image' | 'caption' | 'acceptance'

/** Observe the host save without issuing our own write or restoring an older buffer. */
export async function confirmDiskSave(expected: string, current: () => boolean,
  readDisk: () => Promise<string>, wait: (ms: number) => Promise<void>,
): Promise<'DISK_VERIFIED' | 'DISK_UNCONFIRMED' | 'SUPERSEDED'> {
  for (const delay of [100, 300, 700, 1400]) {
    await wait(delay)
    if (!current()) return 'SUPERSEDED'
    try {
      const disk = await readDisk()
      if (!current()) return 'SUPERSEDED'
      if (disk === expected) return 'DISK_VERIFIED'
    } catch { /* The host may be replacing the destination. Retry boundedly. */ }
  }
  return current() ? 'DISK_UNCONFIRMED' : 'SUPERSEDED'
}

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

/** Zero-based edits. Keep each surviving line's own delimiter, including a missing final LF. */
export function editSourceLines(
  source: string,
  replacements: ReadonlyMap<number, string>,
  deletions: ReadonlySet<number> = new Set(),
  insertions: ReadonlyMap<number, readonly string[]> = new Map(),
): string {
  const lines = source.split(/\r?\n/)
  const breaks = source.match(/\r?\n/g) ?? []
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
  return applySourcePatches(source, patches)
}

function literals(source: string): string[] {
  const lines = source.split(/\r?\n/)
  const offsets = [0]
  for (const match of source.matchAll(/\n/g)) offsets.push(match.index + 1)
  return [...sourceBlocks(lines).values()].map(block =>
    source.slice(offsets[block.start], offsets[block.end] + lines[block.end].length))
}

export function commitSource(lease: SourceLease, action: SourceAction, next: string, host: {
  read: () => SourceLease
  authorized: () => boolean
  write: (markdown: string) => void
  allowTagRemoval?: (before: string, after: string) => boolean
}): 'UNCHANGED' | 'BUFFER_VERIFIED' {
  const check = (expected: string, before: boolean) => {
    const current = host.read()
    if (!host.authorized()) throw Error('SOURCE_WRITE_DENIED')
    if (current.key !== lease.key || current.renderer !== lease.renderer || current.editor !== lease.editor
      || current.generation !== lease.generation || (before && current.revision !== lease.revision)
      || current.markdown !== expected) throw Error(before ? 'STALE_SOURCE' : 'SOURCE_READBACK_FAILED')
  }
  if (lease.markdown === next) { check(next, true); return 'UNCHANGED' }
  const original = literals(lease.markdown)
  const updated = literals(next)
  if (original.length !== updated.length || original.some((value, i) => value !== updated[i]
    && !(action === 'remove-owned-tag' && host.allowTagRemoval?.(value, updated[i])))) {
    throw Error('PROTECTED_SOURCE')
  }
  check(lease.markdown, true)
  host.write(next)
  check(next, false)
  return 'BUFFER_VERIFIED'
}
