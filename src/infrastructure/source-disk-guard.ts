import * as path from 'path'
import type { Buffer } from 'buffer'
import { sameDisk, versionState, type ContentVersion, type FileVersion, type VersionState } from '../core/document-version'
import { describe, documentId, sampleDisk, type DiskSample } from './document-version-io'

export interface DiskObservation {
  state: VersionState; file: string; local: string; disk?: DiskSample; base?: DiskSample
}

/** One authority for optimistic buffer writes and the currently verified disk version.
 * The sole resident content is the last confirmed Base, needed after an external overwrite. */
export class SourceDiskGuard {
  private baseline?: DiskSample
  private expected?: { text: string | null; document: string; expires: number; current: () => boolean }
  private file?: string
  private observed?: (change: DiskObservation) => void
  private denied?: (file: string) => boolean
  readonly metrics = { reads: 0, hashes: 0, lastRead: 0, confirmed: 0 }
  get base(): FileVersion | undefined { return this.baseline?.version }
  get baseBytes(): Buffer | undefined { return this.baseline?.bytes }
  get bound() { return this.file }

  connect(observed: (change: DiskObservation) => void, denied: (file: string) => boolean) {
    this.observed = observed
    this.denied = denied
    return () => { this.observed = this.denied = undefined; this.release() }
  }
  release() {
    this.baseline = this.expected = this.file = undefined
    this.metrics.confirmed = 0
  }
  sample(file: string) {
    this.metrics.reads++
    const result = sampleDisk(file)
    this.metrics.hashes++
    this.metrics.lastRead = Date.now()
    return result
  }
  private adopt(file: string, disk: DiskSample) {
    this.file = file
    this.baseline = disk
    this.metrics.confirmed = Date.now()
    this.expected = undefined
  }
  open(file: string | null | undefined, buffer: string): void {
    this.release()
    if (!file || !path.isAbsolute(file)) return
    this.file = file
    try {
      const disk = this.sample(file)
      if (disk.version.text && disk.version.text === describe(buffer).text) this.adopt(file,disk)
    } catch { /* No verified baseline; a later check may rebind. */ }
  }
  anticipate(file: string, buffer: string, current = () => true) {
    if (this.file && documentId(file) === documentId(this.file)) {
      this.expected = { document: documentId(file), text: describe(buffer).text, current, expires: Date.now()+3000 }
    }
  }
  private pending(disk: FileVersion) {
    const p = this.expected
    return p && p.current() && p.expires >= Date.now() && p.document === disk.document && !!disk.text && p.text === disk.text
  }

  inspect(file: string, local: string): DiskObservation {
    const base = this.baseline
    let disk: DiskSample
    try { disk = this.sample(file) } catch (e) {
      const missing = (e as NodeJS.ErrnoException).code === 'ENOENT'
      return { file, local, base, state: missing ? 'missing' : 'unknown' }
    }
    const client: ContentVersion = describe(local)
    let state = versionState(base?.version,client,disk.version)
    if (this.file && documentId(this.file) !== disk.version.document) state = 'identity'
    else if (!this.denied?.(file) && (state === 'synchronized' || this.pending(disk.version))) {
      // A sync candidate needs a second stable physical version, not just a save or watch event.
      try {
        const repeated = this.sample(file)
        if (!sameDisk(repeated.version, disk.version)) state = 'unknown'
        else {
          this.adopt(file,disk)
          state = disk.version.text === client.text ? 'normal' : 'dirty'
        }
      } catch { state = 'unknown' }
    }
    return { file, local, state, base, disk }
  }
  allows(file: string | null | undefined, buffer: string): boolean {
    if (!file) return !this.file && !this.baseline
    if (!path.isAbsolute(file) || (this.file && documentId(file) !== documentId(this.file))) return false
    const observation = this.inspect(file,buffer)
    if (this.denied?.(file) || !['normal','dirty'].includes(observation.state)) {
      this.observed?.(observation)
      return false
    }
    return true
  }
  confirm(file: string, expected: string): boolean {
    if (!path.isAbsolute(file) || this.denied?.(file) || (this.file && documentId(file) !== documentId(this.file))) return false
    try {
      const disk = this.sample(file)
      if (!disk.version.text || disk.version.text !== describe(expected).text) return false
      if (this.base && this.base.physical !== disk.version.physical && !this.pending(disk.version)) return false
      this.adopt(file,disk)
      return true
    } catch { return false }
  }
}
