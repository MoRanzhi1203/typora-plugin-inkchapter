import { describe, it, expect } from 'vitest'
import { pandocCandidates } from './pandoc-executable'

describe('pandocCandidates', () => {
  it('puts PANDOC_PATH first', () => {
    const candidates = pandocCandidates({
      platform: 'win32',
      env: { PANDOC_PATH: 'D:\\tools\\pandoc.exe', PATH: 'C:\\Windows' },
      home: 'C:\\Users\\<redacted>',
    })
    expect(candidates[0]).toBe('D:\\tools\\pandoc.exe')
  })

  it('finds the standard Windows install even when PATH omits it', () => {
    const candidates = pandocCandidates({
      platform: 'win32',
      env: { PATH: 'C:\\Windows', ProgramFiles: 'C:\\Program Files' },
      home: 'C:\\Users\\<redacted>',
    })
    expect(candidates).toContain('C:\\Program Files\\Pandoc\\pandoc.exe')
  })

  it('uses the platform executable name on POSIX', () => {
    const candidates = pandocCandidates({
      platform: 'darwin',
      env: { PATH: '/usr/local/bin:/usr/bin' },
      home: '/Users/tester',
    })
    expect(candidates).toContain('/usr/local/bin/pandoc')
    expect(candidates).toContain('/opt/homebrew/bin/pandoc')
  })

  it('deduplicates repeated search locations', () => {
    const candidates = pandocCandidates({
      platform: 'linux',
      env: { PATH: '/usr/local/bin:/usr/local/bin' },
      home: '/home/tester',
    })
    expect(new Set(candidates).size).toBe(candidates.length)
  })
})
