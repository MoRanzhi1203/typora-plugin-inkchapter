import { matchesSectionMove, type Rotation } from './section-rotation'
import { matchesReviewedBody, type ReviewedBody } from './reviewed-object-body'
import { parseLineSpans } from './markdown-source-lines'
import { sourceBlocks } from './markdown-source-blocks'

export interface SourceLease {
  key: string
  renderer: string
  editor: object
  /** DOM hosts must bind edits to the live surface, not just a window singleton. */
  root?: Element
  generation: number
  revision: number
  markdown: string
}
import { applySourcePatches, type SourcePatch } from './source-patches'
export { applySourcePatches, editSourceLines, type SourcePatch } from './source-patches'
export type SourceAction = 'save' | 'properties' | 'insert-toc' | 'migrate-indent' | 'numbering' | 'remove-owned-tag' | 'diagnostic' | 'image' | 'caption' | 'acceptance' | 'recovery' | 'agent'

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

function literals(source: string): string[] {
  const lines = source.split(/\r\n|\r|\n/)
  const breaks = source.match(/\r\n|\r|\n/g) ?? []
  const offsets: number[] = []
  let offset = 0
  for (let i = 0; i < lines.length; i++) {
    offsets.push(offset)
    offset += lines[i].length + (breaks[i]?.length ?? 0)
  }
  return [...sourceBlocks(lines).values()].map(block =>
    source.slice(offsets[block.start], offsets[block.end] + lines[block.end].length))
}

export function preservesLiterals(source: string, next: string): boolean {
  const before = literals(source), after = literals(next)
  return before.length === after.length && before.every((value, i) => value === after[i])
}

/** Only omit one closed, top-level literal from protection after an explicit local deletion. */
function matchesRemoval(source:string, next:string, target:ReviewedBody) {
  const rows = parseLineSpans(source)
  const block = sourceBlocks(rows.map(r=>r.text)).get(target.line)
  if (!target.removal || target.binding || target.identities || !block?.closed || block.nested || block.kind !== target.kind ||
      (block.kind !== 'formula' && (block.kind !== 'code' || !block.fence))) return false
  const {start,end} = target.removal
  if (rows[block.start].start !== start || rows[block.end].contentEnd !== end) return false
  return preservesLiterals(source.slice(0,start)+source.slice(end),next)
}

/** A confirmed language repair may only insert tokens into empty opening
 * fences. Reconstruct the entire result to exclude edits outside that plan. */
export function matchesFenceLanguages(source: string, next: string, inserts: readonly SourcePatch[]): boolean {
  if (!inserts.length) return false
  const lines = source.split(/\r\n|\r|\n/)
  const breaks = source.match(/\r\n|\r|\n/g) ?? []
  const blocks = sourceBlocks(lines)
  const allowed = new Set<number>()
  let offset = 0
  for (let i = 0; i < lines.length; i++) {
    const block = blocks.get(i)
    if (block?.kind === 'code' && block.closed && !block.nested) {
      const opening = /^( {0,3}(?:\x60{3,}|~{3,}))[ \t]*$/.exec(lines[i])
      if (opening) allowed.add(offset + opening[1].length)
    }
    offset += lines[i].length + (breaks[i]?.length ?? 0)
  }
  return inserts.every(p => allowed.delete(p.start) && p.before === '' && /^[A-Za-z0-9_+#.-]{1,32}$/.test(p.after))
    && applySourcePatches(source, inserts) === next
}

/** Shared final checks around a synchronous host edit, including native history traversal. */
export function verifySourceLease(lease: SourceLease, current: SourceLease, expected: string, before: boolean) {
  if (current.key !== lease.key || current.renderer !== lease.renderer || current.editor !== lease.editor || current.root !== lease.root
    || current.generation !== lease.generation || (before && current.revision !== lease.revision)
    || current.markdown !== expected) throw Error(before ? 'STALE_SOURCE' : 'SOURCE_READBACK_FAILED')
}

export function commitSource(lease: SourceLease, action: SourceAction, next: string, host: {
  read: () => SourceLease
  authorized: () => boolean
  write: (markdown: string) => void
  /** One-shot, byte-verified and user-approved whole-document replacement. */
  /** Consumed once, after the final live lease check, before entering the host writer. */
  authorizeAgent?: (lease: SourceLease, next: string) => boolean
  authorizeRecovery?: () => boolean
  sectionMove?: Rotation
  reviewedBody?: ReviewedBody
  fenceLanguages?: readonly SourcePatch[]
  allowProperties?: (before: string, after: string) => boolean
  allowIndentMigration?: (before: string, after: string) => boolean
  allowTagRemoval?: (before: string, after: string) => boolean
}): 'UNCHANGED' | 'BUFFER_VERIFIED' {
  const check = (expected: string, before: boolean) => {
    const current = host.read()
    if (!host.authorized() || (before && action === 'recovery' && !host.authorizeRecovery?.())) throw Error('SOURCE_WRITE_DENIED')
    verifySourceLease(lease,current,expected,before)
  }
  if (lease.markdown === next) {
    check(next, true)
    if (action === 'agent' && !host.authorizeAgent?.(lease,next)) throw Error('APPROVAL_REQUIRED')
    return 'UNCHANGED'
  }
  if (host.reviewedBody?.removal) {
    if (action !== 'caption' || host.sectionMove || host.fenceLanguages || !matchesRemoval(lease.markdown,next,host.reviewedBody)) {
      throw Error('PROTECTED_SOURCE')
    }
  } else if (host.reviewedBody) {
    const explicit = action === 'caption' && (host.reviewedBody.binding || host.reviewedBody.identities)
    if (host.reviewedBody.identities && !explicit || (!explicit && (action !== 'agent' || !host.authorizeAgent)) || host.sectionMove || host.fenceLanguages ||
        !matchesReviewedBody(lease.markdown,next,host.reviewedBody)) throw Error('PROTECTED_SOURCE')
  } else if (host.sectionMove) {
    if (action !== 'agent' || host.fenceLanguages || !matchesSectionMove(lease.markdown,next,host.sectionMove)) throw Error('PROTECTED_SOURCE')
  } else if (action === 'recovery') {
    if (host.fenceLanguages || !host.authorizeRecovery) throw Error('SOURCE_WRITE_DENIED')
  } else if ((action === 'properties' || action === 'agent') && host.allowProperties?.(lease.markdown,next)) {
    // A document property transaction owns this exact pair. Agent approval is
    // still consumed below, after the final binding and ownership checks.
    if (host.fenceLanguages) throw Error('PROTECTED_SOURCE')
  } else if (action === 'properties') {
    throw Error('PROTECTED_SOURCE')
  } else if (action === 'migrate-indent') {
    if (host.fenceLanguages || !host.allowIndentMigration?.(lease.markdown, next)) throw Error('PROTECTED_SOURCE')
  } else if (host.fenceLanguages) {
    if ((action !== 'diagnostic' && action !== 'agent') || !matchesFenceLanguages(lease.markdown, next, host.fenceLanguages)) {
      throw Error('PROTECTED_SOURCE')
    }
  } else {
    const original = literals(lease.markdown)
    const updated = literals(next)
    if (original.length !== updated.length || original.some((value, i) => value !== updated[i]
      && !(action === 'remove-owned-tag' && host.allowTagRemoval?.(value, updated[i])))) {
      throw Error('PROTECTED_SOURCE')
    }
  }
  check(lease.markdown, true)
  if (action === 'agent' && !host.authorizeAgent?.(lease, next)) throw Error('APPROVAL_REQUIRED')
  try {
    host.write(next)
    check(next, false)
  } catch (error) {
    if (action === 'agent' && !(error instanceof Error && error.message === 'SOURCE_DISK_CONFLICT')) throw Error('SOURCE_READBACK_FAILED')
    throw error
  }
  return 'BUFFER_VERIFIED'
}
