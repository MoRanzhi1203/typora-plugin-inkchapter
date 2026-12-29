// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { computeDocumentDiagnostics, type DocumentDiagnosticsInput } from './document-diagnostics'
import type { HeadingNumberPersistenceFacts } from './document-diagnostics-heading-number-v1'
import type { HeadingNumberingSettings } from '../heading-numbering/heading-types'
import { getPresetLevels } from '../heading-numbering/presets'

function settings(): HeadingNumberingSettings {
  return {
    enabled: true,
    numberingStart: 'h2',
    preset: 'decimal-hierarchical',
    maxDepth: 6,
    levels: getPresetLevels('decimal-hierarchical'),
  }
}

function persistenceFacts(): HeadingNumberPersistenceFacts {
  return {
    enabled: true,
    storageMode: 'source',
    policy: 'adopt',
    dedupeProjectedNumbers: true,
    settings: settings(),
    overrideEntries: [],
    counterPolicy: 'skip',
    ownership: {},
  }
}

const SPECS: Array<{ level: number; text: string; line: number }> = [
  { level: 1, text: '文档', line: 0 },
  { level: 2, text: '1.1 1.1 研究背景', line: 2 },
  { level: 3, text: '2.9 问题提出', line: 4 },
  { level: 2, text: '研究方法', line: 6 },
  { level: 2, text: '2026 年研究报告', line: 8 },
]

const MARKDOWN = [
  '# 文档',
  '',
  '## 1.1 1.1 研究背景',
  '',
  '### 2.9 问题提出',
  '',
  '## 研究方法',
  '',
  '## 2026 年研究报告',
  '',
].join('\n')

function inputOf(overrides: Partial<DocumentDiagnosticsInput> = {}): DocumentDiagnosticsInput {
  const headings = SPECS.map((spec, index) => {
    const el = document.createElement(`h${spec.level}`)
    el.setAttribute('data-line', String(spec.line))
    el.textContent = spec.text
    return {
      level: spec.level,
      text: spec.text,
      stableIdentity: `H:${index}`,
      element: el,
      autoNumberingEffective: spec.level > 1,
    }
  })
  return {
    documentKey: 'doc:r09',
    markdown: MARKDOWN,
    elevateHeadingIssues: true, requireTitle: true,
    vaultRoot: '/vault',
    headings,
    h1Facts: headings.filter(h => h.level === 1).map(h => ({
      stableIdentity: h.stableIdentity,
      element: h.element,
      text: h.text,
    })),
    latentAtxMarkers: [],
    figures: [],
    tables: [],
    codes: [],
    formulas: [],
    links: [],
    canonicalDuplicateIdentities: [],
    captionDuplicateNames: [],
    numberingEnabled: { heading: true },
    headingAutoNumbering: { enabled: true, h1NumberingEnabled: false },
    headingNumberPersistence: persistenceFacts(),
    ...overrides,
  }
}

function numberingDiagnostics(overrides: Partial<DocumentDiagnosticsInput> = {}) {
  return computeDocumentDiagnostics(inputOf(overrides)).diagnostics
    .filter(d => [
      'HEADING_DOUBLE_NUMBER_PREFIX',
      'HEADING_NUMBER_MISMATCH',
      'HEADING_NUMBER_MISSING',
      'HEADING_NUMBER_ORDER_ANOMALY',
      'HEADING_NUMBER_FORMAT_INCONSISTENT',
      'HEADING_NUMBER_OWNERSHIP_CONFLICT',
      'HEADING_MANUAL_NUMBER_PREFIX',
      'HEADING_AUTO_NUMBER_CONFLICT',
    ].includes(d.code))
}

describe('R09 — numbering diagnostics in the central panel', () => {
  it.each([false, true])('suppresses only numbering diagnostics while hidden (maintenance %s)', enabled => {
    const facts = { ...persistenceFacts(), enabled, settings: { ...settings(), enabled, headingNumberingVisible: false } }
    const input = inputOf({ headingNumberPersistence: facts })
    Object.assign(input.headings[1], { counted: true, displayCountedPath: [8] })
    expect(numberingDiagnostics(input)).toEqual([])
    expect(computeDocumentDiagnostics(input).diagnostics.map(d => d.code)).not.toContain('HEADING_NUMBER_SEQUENCE_INVALID')
    input.headings[2].level = 5
    input.markdown = MARKDOWN.replace('### 2.9', '##### 2.9')
    expect(computeDocumentDiagnostics(input).diagnostics.map(d => d.code)).toContain('HEADING_LEVEL_GAP')
  })

  it('checks gaps, duplicates and wrong numbering in visible manual mode', () => {
    const facts = { ...persistenceFacts(), enabled: false, settings: { ...settings(), enabled: false } }
    const codes = numberingDiagnostics({ headingNumberPersistence: { ...facts, writeState: 'NOT_APPLICABLE' } }).map(d => d.code)
    expect(codes).toEqual(expect.arrayContaining(['HEADING_NUMBER_MISSING', 'HEADING_DOUBLE_NUMBER_PREFIX', 'HEADING_NUMBER_MISMATCH']))
    expect(codes).not.toContain('HEADING_MANUAL_NUMBER_PREFIX')
  })

  it('publishes the three independent numbering problems with exact Lxx lines', () => {
    const diagnostics = numberingDiagnostics()
    const byCode = new Map(diagnostics.map(d => [d.code, d]))

    expect(byCode.get('HEADING_DOUBLE_NUMBER_PREFIX')?.metadata?.['numberingLine']).toBe(3)
    expect(byCode.get('HEADING_NUMBER_MISMATCH')?.metadata?.['numberingLine']).toBe(5)
    expect(diagnostics.some(d => d.code === 'HEADING_NUMBER_MISSING' && d.metadata?.['numberingLine'] === 7)).toBe(true)
    expect(diagnostics.every(d => d.location != null)).toBe(true)
    expect(diagnostics.every(d => String(d.location?.kind) === 'canonical-node')).toBe(true)
  })

  it('never reports the legacy auto conflict once the R09 authority is present', () => {
    const diagnostics = numberingDiagnostics()
    expect(diagnostics.some(d => d.code === 'HEADING_AUTO_NUMBER_CONFLICT')).toBe(false)
  })

  it('publishes one diagnostic per heading (no duplicate root cause)', () => {
    const diagnostics = numberingDiagnostics()
    const lines = diagnostics.map(d => d.metadata?.['numberingLine'])
    expect(new Set(lines).size).toBe(lines.length)
  })

  it('keeps the fix target on each diagnostic', () => {
    const diagnostics = numberingDiagnostics()
    for (const d of diagnostics) {
      expect(typeof d.metadata?.['numberingBefore']).toBe('string')
      expect(d.metadata?.['numberingBefore']).not.toBe('')
    }
    const double = diagnostics.find(d => d.code === 'HEADING_DOUBLE_NUMBER_PREFIX')
    expect(double?.metadata?.['numberingAfter']).toBe('## 1. 研究背景')
  })

  it('treats the year-prefixed heading as a normal missing number (R40 eligibility)', () => {
    const diagnostics = numberingDiagnostics()
    expect(diagnostics.some(d =>
      d.code === 'HEADING_NUMBER_MISSING' && d.metadata?.['numberingLine'] === 9)).toBe(true)
    // It is never reported as a mismatch/double — the year stays body text.
    expect(diagnostics.some(d =>
      d.metadata?.['numberingLine'] === 9
      && (d.code === 'HEADING_NUMBER_MISMATCH' || d.code === 'HEADING_DOUBLE_NUMBER_PREFIX'))).toBe(false)
  })

  it('reports a user-edited 4.11 as a sequence error bound to that heading', () => {
    const markdown = [
      '# 文档',
      '',
      '## 1. 章节一',
      '',
      '## 2. 章节二',
      '',
      '## 3. 章节三',
      '',
      '## 4. 2026年研究结果',
      '',
      '### 4.11 3D模型分析',
      '',
      '### 4.2 Python 3.12 环境',
      '',
    ].join('\n')
    const specs = [
      { level: 1, text: '文档', line: 0 },
      { level: 2, text: '1. 章节一', line: 2 },
      { level: 2, text: '2. 章节二', line: 4 },
      { level: 2, text: '3. 章节三', line: 6 },
      { level: 2, text: '4. 2026年研究结果', line: 8 },
      { level: 3, text: '4.11 3D模型分析', line: 10 },
      { level: 3, text: '4.2 Python 3.12 环境', line: 12 },
    ]
    const headings = specs.map((spec, index) => {
      const element = document.createElement(`h${spec.level}`)
      element.setAttribute('data-line', String(spec.line))
      element.textContent = spec.text
      return {
        level: spec.level,
        text: spec.text,
        stableIdentity: `H:${index}`,
        element,
        autoNumberingEffective: spec.level > 1,
      }
    })
    const diagnostics = numberingDiagnostics({ markdown, headings })
    const mismatch = diagnostics.find(d => d.code === 'HEADING_NUMBER_MISMATCH')
    expect(mismatch?.message).toBe('标题编号顺序错误')
    expect(mismatch?.metadata?.['numberingLine']).toBe(11)
    expect(mismatch?.metadata?.['detectedNumber']).toBe('4.11')
    expect(mismatch?.metadata?.['expectedLabel']).toBe('4.1')
    // R83/R84/R88 — structured reasons, real 0-based line and the fix target
    // must travel on the SAME diagnostic record the panel consumes.
    expect(mismatch?.metadata?.['mismatchReasons']).toEqual(['NUMBER_SEQUENCE_MISMATCH'])
    expect(mismatch?.metadata?.['startLine']).toBe(10)
    expect(mismatch?.metadata?.['headingLine']).toBe(10)
    expect(mismatch?.metadata?.['numberingAfter']).toBe('### 4.1 3D模型分析')
    expect(mismatch?.location).toEqual({
      kind: 'canonical-node',
      nodeKind: 'heading',
      stableIdentity: 'H:5',
    })
  })

  it('falls back to the legacy rules when the persistence facts are absent', () => {
    const diagnostics = numberingDiagnostics({ headingNumberPersistence: undefined })
    expect(diagnostics.some(d => d.code === 'HEADING_AUTO_NUMBER_CONFLICT')).toBe(true)
  })

  // ── R243 — pending write state is not a document defect ────────────────

  it('R243 — hides the missing-number warning while a save write is pending', () => {
    const diagnostics = numberingDiagnostics({
      headingNumberPersistence: { ...persistenceFacts(), writeState: 'PENDING_AUTO', syncTiming: 'save' },
    })
    expect(diagnostics.some(d => d.code === 'HEADING_NUMBER_MISSING')).toBe(false)
  })

  it('R243 — keeps a REAL write failure visible and explicitly worded', () => {
    const diagnostics = numberingDiagnostics({
      headingNumberPersistence: { ...persistenceFacts(), writeState: 'FAILED', syncTiming: 'save' },
    })
    const missing = diagnostics.filter(d => d.code === 'HEADING_NUMBER_MISSING')
    expect(missing.length).toBeGreaterThan(0)
    // Visible (never green-masked) and explicitly worded as a save failure.
    expect(missing.every(d => d.severity === 'warning' || d.severity === 'error')).toBe(true)
    expect(missing[0].detail).toContain('编号保存失败')
  })

  it('R240 — render-only facts never ask for a source number', () => {
    const diagnostics = numberingDiagnostics({
      headingNumberPersistence: { ...persistenceFacts(), storageMode: 'render', writeState: 'RENDER_ONLY' },
    })
    expect(diagnostics.some(d => d.code === 'HEADING_NUMBER_MISSING')).toBe(false)
  })
})
