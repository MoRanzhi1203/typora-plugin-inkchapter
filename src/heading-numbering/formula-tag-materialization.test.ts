import { describe, it, expect } from 'vitest'
import {
  materializeFormulaTagNumbers,
} from './formula-tag-materialization'

describe('materializeFormulaTagNumbers', () => {
  it.each(['\r', '\r\n', '\n'])('does not repeat preserved formula labels on conversion (%#)', eol => {
    const source = ['$$', 'x \\tag{A-01}', '$$', '', '（A－01）', '', '$$', 'y \\tag{B-02}', '$$'].join(eol)
    const out = materializeFormulaTagNumbers(source)
    expect(out).toBe(source + eol + eol + '（B-02）')
    expect(materializeFormulaTagNumbers(out)).toBe(out)
  })

  it('adds a visible number paragraph after a tagged display formula', () => {
    const md = ['## 第二章', '', '$$', 'a = b', '\\tag{2-1}', '$$', '', '正文'].join('\n')
    const out = materializeFormulaTagNumbers(md)
    expect(out).toBe([
      '## 第二章',
      '',
      '$$',
      'a = b',
      '\\tag{2-1}',
      '$$',
      '',
      '（2-1）',
      '',
      '正文',
    ].join('\n'))
    expect(out).toContain('\\tag{2-1}')
  })

  it('is idempotent and does not duplicate an existing number paragraph', () => {
    const md = ['$$', 'a = b', '\\tag{2-1}', '$$', '', '（2-1）', '', '正文'].join('\n')
    const once = materializeFormulaTagNumbers(md)
    expect(once).toBe(md)
    expect(materializeFormulaTagNumbers(once)).toBe(once)
  })

  it('skips a block that already has a different (preserved) number paragraph', () => {
    const md = ['$$', 'a = b', '\\tag{9-9}', '$$', '', '（1-1）', '', '正文'].join('\n')
    expect(materializeFormulaTagNumbers(md)).toBe(md)
  })

  it('ignores inline math and code fences', () => {
    const md = [
      '行内公式 $E=mc^2$ 不受影响。',
      '',
      '```latex',
      '$$',
      'E=mc^2',
      '\\tag{9-9}',
      '$$',
      '```',
    ].join('\n')
    expect(materializeFormulaTagNumbers(md)).toBe(md)
  })

  it('handles a single-line display formula and \\tag*', () => {
    const md = ['$$ E=mc^2 \\tag*{1-1} $$', '', '正文'].join('\n')
    expect(materializeFormulaTagNumbers(md)).toBe([
      '$$ E=mc^2 \\tag*{1-1} $$',
      '',
      '（1-1）',
      '',
      '正文',
    ].join('\n'))
  })

  it('preserves CRLF line endings', () => {
    const md = ['$$', 'a = b', '\\tag{1-1}', '$$', '', '正文'].join('\r\n')
    const out = materializeFormulaTagNumbers(md)
    expect(out).toContain('\r\n（1-1）\r\n')
    expect(out.includes('\n\n')).toBe(false)
  })

  it('materialises every tagged block independently', () => {
    const md = [
      '$$', 'x', '\\tag{1-1}', '$$', '',
      '中间',
      '',
      '$$', 'y', '\\tag{1-2}', '$$', '',
      '结尾',
    ].join('\n')
    const out = materializeFormulaTagNumbers(md)
    expect(out).toContain('（1-1）')
    expect(out).toContain('（1-2）')
    expect(out.match(/（1-1）/g)).toHaveLength(1)
    expect(out.match(/（1-2）/g)).toHaveLength(1)
  })
})
