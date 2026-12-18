// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import {
  resolveDocumentStartState,
  validateFirstH1Topline,
} from '../document-utilities/document-title-check'

describe('STRICT-TOPLINE: STRICT-FIRST-H1 top-line validation', () => {
  it('STRICT-TOPLINE-1: "# H1\\n正文" → PASS', () => {
    const r = validateFirstH1Topline('# H1\n正文')
    expect(r.decision).toBe('PASS')
    expect(r.documentStartState).toBe('FIRST_LINE_H1')
  })

  it('STRICT-TOPLINE-2: "\\n# H1" → FAIL LEADING_EMPTY_LINE', () => {
    const r = validateFirstH1Topline('\n# H1')
    expect(r.decision).toBe('FAIL')
    expect(r.documentStartState).toBe('LEADING_EMPTY_LINE')
  })

  it('STRICT-TOPLINE-3: "\\n\\n# H1" → FAIL', () => {
    expect(validateFirstH1Topline('\n\n# H1').decision).toBe('FAIL')
  })

  it('STRICT-TOPLINE-4: "BOM# H1" → PASS', () => {
    const r = validateFirstH1Topline('\uFEFF# H1')
    expect(r.decision).toBe('PASS')
  })

  it('STRICT-TOPLINE-5: "BOM\\n# H1" → FAIL', () => {
    const r = validateFirstH1Topline('\uFEFF\n# H1')
    expect(r.decision).toBe('FAIL')
    expect(r.documentStartState).toBe('LEADING_EMPTY_LINE')
  })

  it('STRICT-TOPLINE-6: "正文\\n# H1" → FAIL LEADING_PARAGRAPH', () => {
    const r = validateFirstH1Topline('正文\n# H1')
    expect(r.decision).toBe('FAIL')
    expect(r.documentStartState).toBe('LEADING_PARAGRAPH')
  })

  it('STRICT-TOPLINE-7: "## H2\\n# H1" → FAIL LEADING_OTHER_HEADING', () => {
    const r = validateFirstH1Topline('## H2\n# H1')
    expect(r.decision).toBe('FAIL')
    expect(r.documentStartState).toBe('LEADING_OTHER_HEADING')
    expect(r.firstHeadingLevel).toBe(2)
  })

  it('STRICT-TOPLINE-8: front matter before H1 → FAIL', () => {
    const r = validateFirstH1Topline('---\ntitle: test\n---\n# H1')
    expect(r.decision).toBe('FAIL')
    expect(r.documentStartState).toBe('LEADING_OTHER_BLOCK')
  })

  it('STRICT-TOPLINE-9: quote/list/code/table/formula/image/html/hr before H1 → FAIL', () => {
    expect(resolveDocumentStartState('> quote\n# H1')).toBe('LEADING_OTHER_BLOCK')
    expect(resolveDocumentStartState('- list\n# H1')).toBe('LEADING_OTHER_BLOCK')
    expect(resolveDocumentStartState('```\ncode\n```\n# H1')).toBe('LEADING_OTHER_BLOCK')
    expect(resolveDocumentStartState('| a | b |\n# H1')).toBe('LEADING_OTHER_BLOCK')
    expect(resolveDocumentStartState('$$x$$\n# H1')).toBe('LEADING_OTHER_BLOCK')
    expect(resolveDocumentStartState('<div>\n# H1')).toBe('LEADING_OTHER_BLOCK')
    expect(resolveDocumentStartState('---\n# H1')).toBe('LEADING_OTHER_BLOCK')
    expect(validateFirstH1Topline('> quote\n# H1').decision).toBe('FAIL')
  })

  it('STRICT-TOPLINE-10: empty document → FAIL', () => {
    expect(resolveDocumentStartState('')).toBe('DOCUMENT_EMPTY')
    expect(validateFirstH1Topline('').decision).toBe('FAIL')
  })

  it('STRICT-TOPLINE-12: runtime insert top blank line → PASS→FAIL', () => {
    expect(validateFirstH1Topline('# H1\n正文').decision).toBe('PASS')
    expect(validateFirstH1Topline('\n# H1\n正文').decision).toBe('FAIL')
  })

  it('STRICT-TOPLINE-13: runtime delete top blank line → FAIL→PASS', () => {
    expect(validateFirstH1Topline('\n# H1\n正文').decision).toBe('FAIL')
    expect(validateFirstH1Topline('# H1\n正文').decision).toBe('PASS')
  })

  it('STRICT-TOPLINE-REAL-1: visual top empty paragraph then H1 → top-line FAIL, count PASS', () => {
    // Real screenshot scenario: a blank line before H1.
    const md = '\n# H1\n\n正文'
    const topline = validateFirstH1Topline(md)
    expect(topline.decision).toBe('FAIL')
    expect(topline.documentStartState).toBe('LEADING_EMPTY_LINE')
    expect(topline.message).toContain('一级标题必须位于文档首行')
  })
})
