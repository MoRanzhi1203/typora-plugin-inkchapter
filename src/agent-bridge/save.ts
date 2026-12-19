import type { SourceLease } from '../infrastructure/document-source-transaction'
import type { FileVersion } from '../core/document-version'
import { sameDisk } from '../core/document-version'
import { describe } from '../infrastructure/document-version-io'
import { Refusal } from './document'

export interface SavePort {
  base: FileVersion
  current(): boolean
  start(): Promise<unknown>
  read(): FileVersion
  confirm(): boolean
}
export interface SaveReceipt {
  status: 'SAVE_PENDING' | 'DISK_VERIFIED' | 'DISK_UNCONFIRMED' | 'OUTCOME_UNKNOWN'
  sha256?: string; bytes?: number; encoding?: string; eol?: string
}
/** Dispatch synchronously under the active owner. After that boundary only observe, never reissue a save. */
export function saveOnce(lease: SourceLease, port: SavePort, timeout = 7000): Promise<SaveReceipt> {
  const expected = describe(lease.markdown), base = port.base
  if (!expected.text || !base.text || [base.eol, expected.eol].some(e => e === 'mixed' || e === 'CR')) throw new Refusal('PROTECTED_SOURCE')
  if (!port.current() || !sameDisk(base,port.read())) throw new Refusal('SOURCE_DISK_CONFLICT')
  const unknown: SaveReceipt = { status: 'OUTCOME_UNKNOWN' }
  const unconfirmed: SaveReceipt = { status: 'DISK_UNCONFIRMED' }
  let native: Promise<unknown>
  try { native = port.start() } catch { return Promise.resolve(unknown) }
  return new Promise(resolve => {
    let settled = false
    const timer = setTimeout(() => { settled = true; resolve(unknown) },timeout)
    void Promise.resolve(native).then(result => {
      if (settled) return
      clearTimeout(timer)
      if (result === false || !port.current()) return resolve(unconfirmed)
      const disk = port.read()
      if (disk.document !== base.document || disk.text !== expected.text || disk.encoding !== base.encoding ||
          disk.eol !== 'none' && base.eol !== 'none' && disk.eol !== base.eol ||
          !sameDisk(disk,port.read()) || !port.current() || !port.confirm()) return resolve(unconfirmed)
      resolve({ status: 'DISK_VERIFIED', sha256: disk.sha, bytes: disk.size, encoding: disk.encoding, eol: disk.eol })
    }).catch(() => { clearTimeout(timer); resolve(unknown) })
  })
}
