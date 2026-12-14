import { expect, it } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { SourceDiskGuard } from './source-disk-guard'

it('requires the saved version for ownership and follows verified ordinary saves', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkchapter-guard-'))
  const file = path.join(dir, 'draft.md')
  const guard = new SourceDiskGuard()
  try {
    fs.writeFileSync(file, 'original')
    guard.open(file, 'original')
    expect(guard.allows(path.basename(file), 'original')).toBe(false)
    expect(guard.allows(file, 'edited')).toBe(true)
    fs.writeFileSync(file, 'numbered')
    expect(fs.readFileSync(file, 'utf8')).toBe('numbered')
    fs.writeFileSync(file, 'original')
    expect(guard.confirm(file, 'numbered')).toBe(false)
    fs.writeFileSync(file, 'edited')
    expect(guard.confirm(process.platform === 'win32' ? file.toUpperCase() : file, 'edited')).toBe(true)
    expect(guard.allows(file, 'another edit')).toBe(true)
    fs.writeFileSync(file, 'original')
    expect(guard.allows(file, 'another edit')).toBe(false)
  } finally {
    fs.unlinkSync(file)
    fs.rmdirSync(dir)
  }
})

it('refuses a stale window after a same-size external save, including a path alias', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkchapter-guard-'))
  const file = path.join(dir, 'source.md')
  const other = path.join(dir, 'other.md')
  try {
    fs.writeFileSync(file, '\uFEFF# V1\r\n')
    fs.writeFileSync(other, '# V1\n')
    const a = new SourceDiskGuard(), b = new SourceDiskGuard()
    a.open(file, '# V1\n')
    b.open(file, '# V1\n')
    expect(a.allows(file, '# V2\n')).toBe(true)
    expect(b.allows(other, '# V1\n')).toBe(false)
    fs.writeFileSync(file, '\uFEFF# V2\r\n')
    expect(b.allows(path.join(dir, '.', 'source.md'), '# V1\nlocal')).toBe(false)
    expect(b.allows(file, '# V1\n')).toBe(false)
    expect(a.allows(file, '# V2\n')).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe('\uFEFF# V2\r\n')
  } finally {
    fs.unlinkSync(file)
    fs.unlinkSync(other)
    fs.rmdirSync(dir)
  }
})
