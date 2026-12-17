import { it, expect } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { writeNumberedCopy, writePngExclusive } from './exclusive-export'

it('keeps existing Markdown, DOCX and legacy temporary paths intact', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkchapter-'))
  try {
    const existing = ['a.numbered.md', 'a.numbered.docx', 'a.docx-source.md']
    for (const name of existing) fs.writeFileSync(path.join(dir,name), 'owner')
    for (const name of existing.slice(0,2)) {
      const copy = writeNumberedCopy(dir,name,'copy')
      expect(fs.readFileSync(path.join(dir,copy),'utf8')).toBe('copy')
    }
    for (const name of existing) expect(fs.readFileSync(path.join(dir,name),'utf8')).toBe('owner')
    expect(()=>writeNumberedCopy(dir,'../a.numbered.md','bad')).toThrow()
  } finally { fs.rmSync(dir,{recursive:true,force:true}) }
})

it('removes an invalidated PNG but preserves a competing file at the same path', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkchapter-png-'))
  const file = path.join(dir, 'result.png')
  try {
    const bytes = new Uint8Array([1, 2, 3])
    await expect(writePngExclusive(file, bytes, () => fs.statSync(file).size === 0)).rejects.toThrow('文档已变化')
    expect(fs.existsSync(file)).toBe(false)
    await expect(writePngExclusive(file, bytes, () => {
      if (!fs.statSync(file).size) return true
      fs.renameSync(file, path.join(dir, 'other.png'))
      fs.writeFileSync(file, 'owner')
      return false
    })).rejects.toThrow('文档已变化')
    expect(fs.readFileSync(file, 'utf8')).toBe('owner')
    await expect(writePngExclusive(file, bytes, () => true)).rejects.toMatchObject({code: 'EEXIST'})
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
