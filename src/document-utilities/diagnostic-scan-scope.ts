/** Pure, flat source rows only. One entry per scanner for the duration of a
 * synchronous diagnostics pass; never retain a document between events. */
type Scan = (text: string) => object[]
let active: Map<Scan, { text: string; rows: object[] }> | undefined

export function withinDiagnosticScan(run: () => void): void {
  const parent = active
  active = new Map()
  try { run() } finally { active = parent }
}

export function scanRows<T extends object>(text: string, compute: (text: string) => T[]): T[] {
  if (!active || text.length < 4096) return compute(text)
  const last = active.get(compute)
  if (last?.text === text) return last.rows.map(row => ({ ...row } as T))
  const rows = compute(text)
  // Public scanner results are mutable, so no caller gets the retained rows.
  if (rows.length <= 8192 && active.size < 4) active.set(compute, { text, rows: rows.map(row => ({ ...row })) })
  return rows
}
