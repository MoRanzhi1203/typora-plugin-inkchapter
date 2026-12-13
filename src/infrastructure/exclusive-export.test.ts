import { it, expect } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { writeNumberedCopy } from './exclusive-export'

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
