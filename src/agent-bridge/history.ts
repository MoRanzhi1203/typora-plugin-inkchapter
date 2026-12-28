import type { nativeCursor } from '../infrastructure/typora-adapter'
import type { SourceLease } from '../infrastructure/document-source-transaction'

type Cursor = NonNullable<ReturnType<typeof nativeCursor>>
export type Direction = 'undo' | 'redo'
export interface NativeHistory {
  snapshot(): Cursor | undefined
  witnessed?(command:object): boolean
  apply(lease: SourceLease, direction: Direction, expected: string, current: () => boolean, matches: (after: boolean) => boolean): void
}
function reload(value: unknown) {
  const command = value as { tag?: string; undo?: unknown[]; redo?: unknown[] } | null
  const valid = (items: unknown) => Array.isArray(items) && items.some(item => item?.type === 'reload')
  if (command?.tag !== 'reload' || !valid(command.undo) || !valid(command.redo)) return
  return command
}
interface Entry extends Cursor {
  command: object; before: string; after: string; generation: number; id: string
}

/** One handoff only. Never offer Typora's previous user commands or recreate them from text. */
export class BufferHistory {
  private entries: Entry[] = []
  private position = 0
  constructor(private native: NativeHistory, private token: () => string) {}
  clear() { this.entries = []; this.position = 0 }
  private read() {
    try { return this.native.snapshot() } catch { return undefined }
  }
  capture(before: string, after: string, generation: number, write: () => void) {
    if (before === after) return write()
    const prior = this.read(), old = prior?.stack[prior.index + 1]
    const empty = prior?.index === -1 && prior.stack.length === 0
    try { write() } catch (error) { this.clear(); throw error }
    // Failure to witness an already verified commit must not invite a repeated write.
    try {
      const next = this.read(), command = next && reload(next.stack[next.index])
      if (!prior || !next || !command || command === old || next.manager !== prior.manager || next.stack !== prior.stack ||
          next.index !== next.stack.length - 1) return this.clear()
      // Typora may initialize a rich document's empty stack before appending
      // the first reload. Only the host-witnessed reload is ours, never its predecessor.
      if (next.index !== prior.index + 1 && !(empty && next.index === 1 && !reload(next.stack[0]) &&
          this.native.witnessed?.(command))) return this.clear()
      this.entries.length = this.position
      const top = this.entries[this.position - 1]
      if (top && (top.after !== before || top.generation !== generation || top.index !== prior.index || !this.matches(top,next.index,next))) this.clear()
      this.entries.push({ ...next, command, before, after, generation, id: this.token() })
      let size = 0
      for (let i = this.entries.length - 1; i >= 0; i--) {
        size += this.entries[i].before.length + this.entries[i].after.length
        if (size > 4 * 1024 * 1024 || this.entries.length - i > 16) { this.entries.splice(0,i + 1); break }
      }
      this.position = this.entries.length
    } catch { this.clear() }
  }
  private matches(entry: Entry, index: number, cursor = this.read()) {
    return !!cursor && cursor.manager === entry.manager && cursor.stack === entry.stack && cursor.index === index &&
      reload(cursor.stack[entry.index]) === entry.command
  }
  private find(direction: Direction, lease: SourceLease, generation: number) {
    const undo = direction === 'undo', entry = this.entries[this.position - Number(undo)]
    if (entry && entry.generation === generation && lease.markdown === (undo ? entry.after : entry.before) &&
        this.matches(entry,entry.index - Number(!undo))) return entry
  }
  state(lease: SourceLease, generation: number) {
    return { undo: this.find('undo',lease,generation)?.id ?? null, redo: this.find('redo',lease,generation)?.id ?? null }
  }
  apply(lease: SourceLease, generation: number, direction: Direction, id: string, current: () => boolean) {
    const entry = this.find(direction,lease,generation)
    if (!entry || entry.id !== id) return
    const undo = direction === 'undo', expected = undo ? entry.before : entry.after
    this.native.apply(lease,direction,expected,current,after => this.matches(entry,entry.index - Number(after === undo)))
    this.position += undo ? -1 : 1
    entry.id = this.token()
    return expected
  }
}
