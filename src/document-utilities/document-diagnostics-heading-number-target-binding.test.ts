// @vitest-environment jsdom
/**
 * R36–R38 regression — the diagnostic of `### 6. 表格 C` (source L19) must bind
 * to 表格 C, never to 表格 A (the first H3 of the document).
 *
 * The old producer used `headings[line - 1]` and then fell back to "the first
 * heading with the same level" whenever that index missed — exactly the
 * reported `2.1 表格 A [编号不一致]` screenshot.
 */
import { describe, it, expect } from 'vitest'
import { computeDocumentDiagnostics, type DocumentDiagnosticsInput } from './document-diagnostics'
import type { HeadingNumberPersistenceFacts } from './document-diagnostics-heading-number-v1'
import type { HeadingNumberingSettings } from '../heading-numbering/heading-types'
import { getPresetLevels } from '../heading-numbering/presets'

const MARKDOWN = [
  '# 对象题注 Runtime Fixture',
  '',
  '## 说明段落',
  '',
  '## 表格区',
  '',
  '### 表格 A',
  '',
  '### 表格 B',
  '',
  '## 图片区',
  '',
  '## 代码区',
  '',
  '## 公式区',
  '',
  '## 混合区',
  '',
  '### 6. 表格 C',
  '',
].join('\n')

const SPECS = [
  { level: 1, text: '对象题注 Runtime Fixture', line: 1 },
  { level: 2, text: '说明段落', line: 3 },
  { level: 2, text: '表格区', line: 5 },
  { level: 3, text: '表格 A', line: 7 },
  { level: 3, text: '表格 B', line: 9 },
  { level: 2, text: '图片区', line: 11 },
  { level: 2, text: '代码区', line: 13 },
  { level: 2, text: '公式区', line: 15 },
  { level: 2, text: '混合区', line: 17 },
  { level: 3, text: '6. 表格 C', line: 19 },
]

function settings(): HeadingNumberingSettings {
  return {
    enabled: true,
    headingStructureMode: 'strict',
    showLevelOneNumber: false,
    preset: 'decimal-hierarchical',
    maxDepth: 6,
    levels: getPresetLevels('decimal-hierarchical'),
  }
}

function facts(): HeadingNumberPersistenceFacts {
  return {
    enabled: true,
    storageMode: 'source',
    policy: 'adaptive',
    dedupeProjectedNumbers: true,
    settings: settings(),
    overrideEntries: [],
    counterPolicy: 'skip',
    ownership: {},
  }
}

function inputWithDataLine(mode: 'none' | 'zero' | 'one'): DocumentDiagnosticsInput {
  const headings = SPECS.map((spec, index) => {
    const element = document.createElement(`h${spec.level}`)
    if (mode !== 'none') {
      element.setAttribute('data-line', String(mode === 'one' ? spec.line : spec.line - 1))
    }
    element.textContent = spec.text
    return {
      level: spec.level,
      text: spec.text,
      stableIdentity: `H:${index}`,
      element,
      autoNumberingEffective: spec.level > 1,
    }
  })
  return {
    documentKey: 'doc:r38-binding',
    markdown: MARKDOWN,
    strictMode: true,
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
    headingNumberPersistence: facts(),
  }
}

describe.each([
  { label: '0-based data-line', mode: 'zero' as const },
  { label: '1-based data-line', mode: 'one' as const },
  // Real Typora 1.6.7 headings carry NO `data-line`; the text fallback is the
  // only authority there.
  { label: 'no data-line (text fallback)', mode: 'none' as const },
])('R37/R38 — heading-number diagnostic target binding ($label)', ({ mode }) => {
  it('binds the `6.` mismatch to 表格 C at L19, not to 表格 A at L7', () => {
    const diagnostics = computeDocumentDiagnostics(inputWithDataLine(mode)).diagnostics
    const mismatch = diagnostics.filter(d => d.code === 'HEADING_NUMBER_MISMATCH')
    expect(mismatch).toHaveLength(1)
    expect(mismatch[0].metadata?.['numberingLine']).toBe(19)
    expect(mismatch[0].metadata?.['expectedLabel']).toBe('6.1')
    expect(mismatch[0].metadata?.['detectedNumber']).toBe('6')
    // The target really is 表格 C (H:9), not 表格 A (H:3).
    expect(mismatch[0].location).toEqual({
      kind: 'canonical-node',
      nodeKind: 'heading',
      stableIdentity: 'H:9',
    })
    // 表格 A never inherits the defect.
    expect(diagnostics.some(d =>
      d.code === 'HEADING_NUMBER_MISMATCH'
      && d.location?.kind === 'canonical-node'
      && d.location.stableIdentity === 'H:3')).toBe(false)
  })

  it('keeps the fix target on the same line as the diagnostic', () => {
    const diagnostics = computeDocumentDiagnostics(inputWithDataLine(mode)).diagnostics
    const mismatch = diagnostics.find(d => d.code === 'HEADING_NUMBER_MISMATCH')
    expect(mismatch?.metadata?.['numberingBefore']).toBe('### 6. 表格 C')
    expect(mismatch?.metadata?.['numberingAfter']).toBe('### 6.1 表格 C')
  })
})
