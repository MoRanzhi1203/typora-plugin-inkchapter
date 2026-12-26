import { createHash } from 'crypto'
import { preservesLiterals } from '../infrastructure/document-source-transaction'
import { unsafe } from '../infrastructure/prose-boundaries'
import { Refusal } from './document'
import type { Args, Patch } from './protocol'

export interface Assembly { parts: string[]; received: number; total: number }
export function appendChunk(state: Assembly, args: Args) {
  const text = args.chunk
  if (!text || args.overwrite !== 'current-buffer' || state.received !== args.offset || state.total !== args.totalLength ||
      state.received + text.length > state.total) throw new Refusal('INVALID_REQUEST')
  if (state.parts.length >= 1024 || Buffer.byteLength(JSON.stringify(text)) > 3000) throw new Refusal('LIMIT_EXCEEDED')
  state.parts.push(text)
  state.received += text.length
  return state.received === state.total
}

// A replacement authorizes new prose and structure, not new resource access or active markup.
// Keep literal blocks byte-exact, and preserve the ordered lines containing links, raw tags or inline literals.
function protectedLines(text: string) {
  return text.split(/\r\n|\r|\n/).filter(line => /[\[\]<>\x60$\\]|(?:https?|file|data|javascript):/i.test(line))
}
export function replacementCandidate(source: string, changes: Patch[]) {
  const patch = changes[0]
  if (changes.length !== 1 || patch.start !== 0 || patch.end !== source.length || patch.before !== source) throw new Refusal('STALE_SOURCE')
  const next = patch.after
  if (next.length > 524288 || source.length > 524288) throw new Refusal('LIMIT_EXCEEDED')
  if (!next.trim() || unsafe.test(next) || unsafe.test(source) || !preservesLiterals(source,next) ||
      JSON.stringify(protectedLines(source)) !== JSON.stringify(protectedLines(next))) throw new Refusal('PROTECTED_SOURCE')
  return { next,hash:createHash('sha256').update(next).digest('hex') }
}
