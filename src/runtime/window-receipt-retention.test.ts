import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { pruneWindowReceipts } from './window-receipt-retention'

const dirs: string[] = []

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkchapter-window-runtime-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

describe('pruneWindowReceipts', () => {
  it('keeps the newest receipts and deletes only aged ones beyond the keep window', () => {
    const dir = makeDir()
    const now = Date.now()
    for (let index = 0; index < 50; index++) {
      const file = path.join(dir, `r${index}.json`)
      fs.writeFileSync(file, '{}', 'utf8')
      const age = index < 5 ? 48 * 60 * 60 * 1000 : 60 * 1000
      fs.utimesSync(file, new Date(now - age), new Date(now - age))
    }

    const deleted = pruneWindowReceipts(dir, { keep: 40, maxAgeMs: 24 * 60 * 60 * 1000, now })
    expect(deleted).toBe(5)
    expect(fs.readdirSync(dir).length).toBe(45)
    for (let index = 0; index < 5; index++) {
      expect(fs.existsSync(path.join(dir, `r${index}.json`))).toBe(false)
    }
  })

  it('does nothing while the directory is within the keep window', () => {
    const dir = makeDir()
    for (let index = 0; index < 10; index++) fs.writeFileSync(path.join(dir, `r${index}.json`), '{}', 'utf8')
    expect(pruneWindowReceipts(dir, { keep: 40 })).toBe(0)
    expect(fs.readdirSync(dir).length).toBe(10)
  })

  it('ignores a missing directory', () => {
    expect(pruneWindowReceipts(path.join(os.tmpdir(), 'inkchapter-missing-window-runtime'), { keep: 1 })).toBe(0)
  })
})
