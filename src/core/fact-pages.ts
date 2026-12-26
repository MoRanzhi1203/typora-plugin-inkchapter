import { createHash } from 'crypto'
import { CapabilityError, type Binding, type Input, type ActionSource } from './capability-registry'
import { object, type Shape } from './contract-schema'

export const index = { type: 'integer', minimum: 0, maximum: 0x7fffffff } as const
export const label = { type: 'string', maxLength: 1024 } as const
const snapshot = { type: 'string', minLength: 64, maxLength: 64 } as const

/** Only deterministic projections of the authorized revision. No offsets across changes in effective settings. */
export function factPages(id: string, title: string, description: string, row: Shape,
  ready: () => boolean, read: (input: Input, source?: ActionSource) => Input[] | undefined,
  filters: Shape['properties'] = {}, permissions: string[] = ['document.inspect']): Binding {
  const inputSchema = object({ ...filters, offset: index, snapshot }, [])
  return {
    contract: { id, title, description, target: 'document', schemaVersion: 1, permissions,
      inputSchema, outputSchema: object({ items: { type: 'array', items: row, maxItems: 100 }, total: index,
        offset: index, next: index, more: { type: 'boolean' }, snapshot }),
      effect: 'read', editOwnership: 'none', idempotency: 'read-only', preview: false, rollback: 'none' },
    ready,
    execute(input,source) {
      const rows = read(input,source)
      if (!rows) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      const offset = Number(input.offset ?? 0)
      const key = createHash('sha256').update(id).update(JSON.stringify(rows)).digest('hex')
      if ((offset || input.snapshot !== undefined) && key !== input.snapshot) throw new CapabilityError('STALE_PLAN')
      if (offset > rows.length) throw new CapabilityError('INVALID_REQUEST')
      let next = offset, bytes = 0
      while (next < rows.length && next - offset < 100) {
        bytes += Buffer.byteLength(JSON.stringify(JSON.stringify(rows[next]))) + 1
        if (bytes > 56000) break
        next++
      }
      if (next === offset && offset < rows.length) throw new CapabilityError('LIMIT_EXCEEDED')
      return { items: rows.slice(offset,next), total: rows.length, offset, next, more: next < rows.length, snapshot: key }
    },
  }
}
