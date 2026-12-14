import * as fs from 'fs'
import * as path from 'path'
import { createHash } from 'crypto'

function signature(text: string): string {
  return createHash('sha256').update(text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')).digest('hex')
}

/** A renderer may only mutate the buffer based on the version it opened or
 * confirmed. Never use this guard to authorize an independent disk write. */
export class SourceDiskGuard {
  private baseline?: { file: string; hash: string }

  private read(file: string) {
    const canonical = fs.realpathSync(file)
    return { file: process.platform === 'win32' ? canonical.toLowerCase() : canonical,
      hash: signature(fs.readFileSync(canonical, 'utf8')) }
  }

  open(file: string | null | undefined, buffer: string): void {
    this.baseline = undefined
    if (!file || !path.isAbsolute(file)) return
    try {
      const disk = this.read(file)
      if (disk.hash === signature(buffer)) this.baseline = disk
    } catch { /* A new or unavailable file has no trusted baseline yet. */ }
  }

  allows(file: string | null | undefined, buffer: string): boolean {
    if (!file) return !this.baseline
    return this.check(file, buffer, true)
  }

  confirm(file: string, expected: string): boolean {
    return this.check(file, expected, false)
  }

  private check(file: string, buffer: string, allowBaseline: boolean): boolean {
    if (!path.isAbsolute(file)) return false
    try {
      const disk = this.read(file)
      if (this.baseline && disk.file !== this.baseline.file) return false
      if ((!allowBaseline || disk.hash !== this.baseline?.hash) && disk.hash !== signature(buffer)) return false
      this.baseline = disk
      return true
    } catch { return false }
  }
}
