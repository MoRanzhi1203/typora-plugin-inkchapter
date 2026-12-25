import * as fs from 'fs'
import * as os from 'os'
import { pathToFileURL } from 'url'
import * as path from 'path'
import { linkTargetMissing, imageLocalPath } from './diagnostic-resources'
import { describe, it, expect } from 'vitest'
import {
  classifyResourceClass,
  isLocalResourceDestination,
  parseImageSourceOccurrences,
  parseLocalLinkTargets,
} from './document-resource-scanner'

describe('classifyResourceClass', () => {
  it('treats Windows absolute paths as local, not remote', () => {
    expect(classifyResourceClass('C:\\Users\\me\\Pictures\\a.png')).toBe('local')
    expect(classifyResourceClass('D:/notes/images/a.png')).toBe('local')
  })

  it('keeps URL, data and anchor classification unchanged', () => {
    expect(classifyResourceClass('https://example.test/a.png')).toBe('remote')
    expect(classifyResourceClass('http://example.test/a.png')).toBe('remote')
    expect(classifyResourceClass('data:image/png;base64,AAAA')).toBe('data')
    expect(classifyResourceClass('#section')).toBe('other')
    expect(classifyResourceClass('assets/a.png')).toBe('local')
  })
})

describe('isLocalResourceDestination', () => {
  it('accepts relative paths and Windows absolute paths', () => {
    expect(isLocalResourceDestination('assets/a.png')).toBe(true)
    expect(isLocalResourceDestination('C:\\Users\\me\\a.png')).toBe(true)
    expect(isLocalResourceDestination('D:/a.png')).toBe(true)
  })

  it('rejects remote, data and anchor destinations', () => {
    expect(isLocalResourceDestination('https://example.test/a.png')).toBe(false)
    expect(isLocalResourceDestination('data:image/png;base64,AAAA')).toBe(false)
    expect(isLocalResourceDestination('#section')).toBe(false)
    expect(isLocalResourceDestination('')).toBe(false)
  })
})

describe('image occurrence parsing for pasted Windows paths', () => {
  it('keeps the pasted absolute path and marks it local', () => {
    const markdown = '![image-20261103210839457](C:\\Users\\me\\AppData\\Roaming\\Typora\\typora-user-images\\image-20261103210839457.png)'
    const occurrences = parseImageSourceOccurrences(markdown)
    expect(occurrences).toHaveLength(1)
    expect(occurrences[0].isLocal).toBe(true)
    expect(occurrences[0].resourceClass).toBe('local')
    expect(occurrences[0].rawDestination).toBe('C:\\Users\\me\\AppData\\Roaming\\Typora\\typora-user-images\\image-20261103210839457.png')
  })

  it('includes pasted Windows paths in the local link target scan', () => {
    const markdown = '![a](C:/images/a.png)'
    const targets = parseLocalLinkTargets(markdown)
    expect(targets).toHaveLength(1)
    const target = targets[0]
    expect(typeof target === 'string' ? target : target.target).toBe('C:/images/a.png')
  })
})

it('checks the actual local file behind an encoded reference without changing the source or decoding twice', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-facts-'))
  try {
    fs.writeFileSync(path.join(dir, '合成 图#1.png'), 'sample')
    const raw = '合成%20图%231.png'
    const refs = parseImageSourceOccurrences('![图](' + raw + ')')
    expect(refs[0].rawDestination).toBe(raw)
    expect(linkTargetMissing(raw, dir)).toBe(false)
    expect(linkTargetMissing('<合成 图%231.png>', dir)).toBe(false)
    expect(linkTargetMissing('合成%2520图%231.png', dir)).toBe(true)
    expect(linkTargetMissing('合成%20图%232.png', dir)).toBe(true)
    expect(linkTargetMissing('%23missing.png', dir)).toBe(true)
    expect(linkTargetMissing('#anchor', dir)).toBe(false)
    const file = pathToFileURL(path.join(dir, '合成 图#1.png')).href
    const missing = path.join(dir, '未找到 图.png')
    expect(imageLocalPath({ getAttribute: () => pathToFileURL(missing).href } as unknown as HTMLElement, dir)).toBe(missing)
    for (const src of [raw, file, 'file://server/share/a.png', '%2F%2Fserver/share/a.png', 'blob:local', 'data:image/png;base64,AA==', 'https://example.org/a.png']) {
      expect(imageLocalPath({ getAttribute: () => src } as unknown as HTMLElement, dir)).toBeNull()
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
