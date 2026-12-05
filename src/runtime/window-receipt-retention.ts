/**
 * Window runtime receipt retention.
 *
 * Every renderer writes `window-runtime/<rendererId>.json`. Acceptances and
 * normal daily use create a new renderer id per window, so the directory grows
 * without bound (hundreds of stale receipts). This helper bounds it without
 * hiding a real cross-window build mismatch:
 *
 *   - always keep the newest `keep` receipts;
 *   - only delete an older receipt when it has not been touched for `maxAgeMs`
 *     (a window that is still open would have to live beyond both thresholds).
 *
 * Best effort: any I/O error is ignored, the caller treats this as
 * observability-only maintenance.
 */

import * as fs from 'fs'
import * as path from 'path'

export interface WindowReceiptRetentionOptions {
  /** Number of newest receipts that are never deleted. */
  keep?: number
  /** Minimum age before a receipt beyond `keep` may be deleted. */
  maxAgeMs?: number
  /** Injectable clock for tests. */
  now?: number
}

const DEFAULT_KEEP = 40
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000

export function pruneWindowReceipts(
  dir: string,
  options: WindowReceiptRetentionOptions = {},
): number {
  const keep = Math.max(1, options.keep ?? DEFAULT_KEEP)
  const maxAgeMs = Math.max(0, options.maxAgeMs ?? DEFAULT_MAX_AGE_MS)
  const now = options.now ?? Date.now()

  let entries: Array<{ file: string; mtimeMs: number }>
  try {
    entries = fs.readdirSync(dir)
      .filter(name => name.endsWith('.json'))
      .flatMap(name => {
        const file = path.join(dir, name)
        try {
          const stat = fs.statSync(file)
          return stat.isFile() ? [{ file, mtimeMs: stat.mtimeMs }] : []
        } catch {
          return []
        }
      })
  } catch {
    return 0
  }
  if (entries.length <= keep) return 0

  entries.sort((a, b) => b.mtimeMs - a.mtimeMs)
  let deleted = 0
  for (const entry of entries.slice(keep)) {
    if (now - entry.mtimeMs < maxAgeMs) continue
    try {
      fs.unlinkSync(entry.file)
      deleted++
    } catch { /* best effort */ }
  }
  return deleted
}
