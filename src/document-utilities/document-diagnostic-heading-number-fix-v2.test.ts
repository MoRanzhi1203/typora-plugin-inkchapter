// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { computeDocumentDiagnostics, type DocumentDiagnosticsInput } from './document-diagnostics'
import type { DocumentDiagnostic, DocumentDiagnosticsSnapshot } from './diagnostics-types'
import {
  describeFixCapability,
  planAllAutoFixesV2,
  planDiagnosticFixV2,
  planFixesForRuleV2,
  selectNonConflictingPlans,
} from './document-diagnostic-fix-v2'
import { applyPatchesToMarkdown } from './document-diagnostic-fix-v1'
import type { HeadingNumberPersistenceFacts } from './document-diagnostics-heading-number-v1'
import type { HeadingNumberingSettings } from '../heading-numbering/heading-types'
import { getPresetLevels } from '../heading-numbering/presets'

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

const PERSISTENCE: HeadingNumberPersistenceFacts = {
  enabled: true,
  storageMode: 'source',
  policy: 'adopt',
  dedupeProjectedNumbers: true,
  settings: settings(),
  overrideEntries: [],
  counterPolicy: 'skip',
  ownership: {},
}

const MARKDOWN = [
  '# 文档',
  '',
  '## 1.1 1.1 研究背景',
  '',
  '### 2.9 问题提出',
  '',
  '## 研究方法',
  '',
].join('\n')

const SPECS = [
  { level: 1, text: '文档', line: 0 },
  { level: 2, text: '1.1 1.1 研究背景', line: 2 },
  { level: 3, text: '2.9 问题提出', line: 4 },
  { level: 2, text: '研究方法', line: 6 },
]

function buildInput(overrides: Partial<DocumentDiagnosticsInput> = {}): DocumentDiagnosticsInput {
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
    documentKey: 'doc:r09-fix',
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
    headingNumberPersistence: PERSISTENCE,
    ...overrides,
  }
}

function diagnostics(): DocumentDiagnostic[] {
  return computeDocumentDiagnostics(buildInput()).diagnostics
}

function snapshotOf(items: readonly DocumentDiagnostic[]): DocumentDiagnosticsSnapshot {
  return {
    documentKey: 'doc:r09-fix',
    revision: 1,
    sourceRevision: 1,
    generatedAt: 0,
    diagnostics: items,
    errorCount: items.filter(d => d.severity === 'error').length,
    warningCount: items.filter(d => d.severity === 'warning').length,
    infoCount: items.filter(d => d.severity === 'info').length,
  }
}

function ctxFor(items: readonly DocumentDiagnostic[], markdown = MARKDOWN) {
  return {
    markdown,
    snapshotMarkdown: markdown,
    documentKey: 'doc:r09-fix',
    snapshot: snapshotOf(items),
    locked: false,
  }
}

describe('R09 — heading number repairs', () => {
  it('repairs double numbering through the central fix planner', () => {
    const items = diagnostics()
    const target = items.find(d => d.code === 'HEADING_DOUBLE_NUMBER_PREFIX')!
    const plan = planDiagnosticFixV2(target, ctxFor(items))
    expect(plan.ok).toBe(true)
    const next = applyPatchesToMarkdown(MARKDOWN, plan.patches)
    expect(next).toContain('## 1. 研究背景')
    expect(next).not.toContain('1.1 1.1')
  })

  it('repairs a mismatch / missing heading with the same pipeline', () => {
    const items = diagnostics()
    for (const code of ['HEADING_NUMBER_MISMATCH', 'HEADING_NUMBER_MISSING']) {
      const target = items.find(d => d.code === code)!
      const plan = planDiagnosticFixV2(target, ctxFor(items))
      expect(plan.ok, code).toBe(true)
      const next = applyPatchesToMarkdown(MARKDOWN, plan.patches)
      expect(next, code).not.toBe(MARKDOWN)
    }
  })

  it('exposes double / order / confirmed mismatch as AUTO_SAFE and the rest as explicit', () => {
    expect(describeFixCapability('HEADING_DOUBLE_NUMBER_PREFIX').capability).toBe('AUTO_SAFE')
    expect(describeFixCapability('HEADING_NUMBER_ORDER_ANOMALY').capability).toBe('AUTO_SAFE')
    expect(describeFixCapability('HEADING_NUMBER_MISMATCH').capability).toBe('AUTO_SAFE')
    // A hyphenated audit rule id resolves to the SAME fixer (panel must not hide it).
    expect(describeFixCapability('HEADING-NUMBER-MISMATCH').capability).toBe('AUTO_SAFE')
    expect(describeFixCapability('HEADING_NUMBER_MISSING').capability).toBe('EXPLICIT_ONLY')
  })

  it('supports same-rule repair', () => {
    const items = diagnostics()
    const plans = planFixesForRuleV2('HEADING_NUMBER_MISSING', ctxFor(items))
    expect(plans).toHaveLength(1)
    expect(plans[0].ok).toBe(true)
  })
  it('includes safe heading repairs in the one-click pass', () => {
    const items = diagnostics()
    const plans = planAllAutoFixesV2(ctxFor(items))
    expect(plans.some(p => p.code === 'HEADING_DOUBLE_NUMBER_PREFIX')).toBe(true)
  })

  it('batch-fixes every confirmed mismatch from one snapshot (R57)', () => {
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
      '### 3.2 Python 3.12 环境',
      '',
      '### 4.1.3 数据处理',
      '',
      '### 4.7 结果分析',
      '',
    ].join('\n')
    const specs = [
      { level: 1, text: '文档', line: 0 },
      { level: 2, text: '1. 章节一', line: 2 },
      { level: 2, text: '2. 章节二', line: 4 },
      { level: 2, text: '3. 章节三', line: 6 },
      { level: 2, text: '4. 2026年研究结果', line: 8 },
      { level: 3, text: '4.11 3D模型分析', line: 10 },
      { level: 3, text: '3.2 Python 3.12 环境', line: 12 },
      { level: 3, text: '4.1.3 数据处理', line: 14 },
      { level: 3, text: '4.7 结果分析', line: 16 },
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
    const items = computeDocumentDiagnostics(buildInput({ markdown, headings })).diagnostics
    const plans = planAllAutoFixesV2(ctxFor(items, markdown))
    const mismatchPlans = plans.filter(p => p.code === 'HEADING_NUMBER_MISMATCH')
    expect(mismatchPlans.length).toBe(4)
    const { accepted } = selectNonConflictingPlans(mismatchPlans)
    expect(accepted.length).toBe(4)
    const next = applyPatchesToMarkdown(markdown, accepted.flatMap(p => p.patches))
    expect(next).toContain('### 4.1 3D模型分析')
    expect(next).toContain('### 4.2 Python 3.12 环境')
    expect(next).toContain('### 4.3 数据处理')
    expect(next).toContain('### 4.4 结果分析')
    // Idempotent: the corrected document has no remaining mismatch.
    expect(next).not.toContain('4.11')
    expect(next).not.toContain('4.1.3')
  })

  it('refuses a stale heading line', () => {
    const items = diagnostics()
    const target = items.find(d => d.code === 'HEADING_DOUBLE_NUMBER_PREFIX')!
    const changed = MARKDOWN.replace('## 1.1 1.1 研究背景', '## 1.1 1.1 研究背景（已修改）')
    const plan = planDiagnosticFixV2(target, ctxFor(items, changed))
    expect(plan.ok).toBe(false)
    expect(plan.blockers.some(b => b.code === 'STALE_SOURCE')).toBe(true)
  })

  it('clears a manual source number prefix while keeping the heading body', () => {
    const markdown = ['# 文档', '', '## 系统设计', '', '## 2. 新插入章节', ''].join('\n')
    const headings = [
      { level: 1, text: '文档', line: 0 },
      { level: 2, text: '系统设计', line: 2 },
      { level: 2, text: '2. 新插入章节', line: 4 },
    ].map((spec, index) => {
      const el = document.createElement(`h${spec.level}`)
      el.setAttribute('data-line', String(spec.line))
      el.textContent = spec.text
      return {
        level: spec.level,
        text: spec.text,
        stableIdentity: `H:${index}`,
        element: el,
        autoNumberingEffective: false,
      }
    })
    const items = computeDocumentDiagnostics(buildInput({
      markdown,
      headings,
      numberingEnabled: { heading: false },
      headingAutoNumbering: { enabled: false, h1NumberingEnabled: false },
      headingNumberPersistence: { ...PERSISTENCE, enabled: false, storageMode: 'render', policy: 'adaptive' },
    })).diagnostics
    const target = items.find(d => d.code === 'HEADING_MANUAL_NUMBER_PREFIX')!
    expect(target.metadata?.['numberingBefore']).toBe('## 2. 新插入章节')
    expect(target.metadata?.['numberingAfter']).toBe('## 新插入章节')

    expect(describeFixCapability('HEADING_MANUAL_NUMBER_PREFIX').label).toBe('清除编号')
    const plan = planDiagnosticFixV2(target, ctxFor(items, markdown))
    expect(plan.ok).toBe(true)
    const next = applyPatchesToMarkdown(markdown, plan.patches)
    expect(next).toContain('## 新插入章节')
    expect(next).not.toContain('2. 新插入章节')
    expect(next).toContain('## 系统设计')
    expect(next.startsWith('# 文档')).toBe(true)
  })

  it('never deletes semantic body numbers (3D / 5G / 2026 / Python 3.12)', () => {
    for (const title of ['3D模型分析', '5G通信技术', '2026年研究结果', 'Python 3.12 环境', 'Windows 10']) {
      const markdown = ['# 文档', '', `## ${title}`, ''].join('\n')
      const el = document.createElement('h2')
      el.setAttribute('data-line', '2')
      el.textContent = title
      const items = computeDocumentDiagnostics(buildInput({
        markdown,
        headings: [{ level: 2, text: title, stableIdentity: 'H:1', element: el, autoNumberingEffective: false }],
        numberingEnabled: { heading: false },
        headingAutoNumbering: { enabled: false, h1NumberingEnabled: false },
        headingNumberPersistence: { ...PERSISTENCE, enabled: false, storageMode: 'render', policy: 'adaptive' },
      })).diagnostics
      expect(items.some(d => d.code === 'HEADING_MANUAL_NUMBER_PREFIX'), title).toBe(false)
    }
  })

  it('plans the ownership conflict as a ledger-only repair with a 修复 action', () => {
    const capability = describeFixCapability('HEADING_NUMBER_OWNERSHIP_CONFLICT')
    expect(capability.capability).toBe('EXPLICIT_ONLY')
    expect(capability.label).toBe('修复')
    const diagnostic: DocumentDiagnostic = {
      id: 'own-1',
      code: 'HEADING_NUMBER_OWNERSHIP_CONFLICT',
      documentKey: 'doc:r09-fix',
      severity: 'warning',
      category: 'heading',
      message: '编号归属记录显示墨章已写入，但源码中不存在对应编号',
      targetIdentity: 'numbering:HEADING_NUMBER_OWNERSHIP_CONFLICT:H:2',
    } as DocumentDiagnostic
    const plan = planDiagnosticFixV2(diagnostic, ctxFor([diagnostic]))
    expect(plan.ok).toBe(true)
    expect(plan.headingOwnership).toBe(true)
    expect(plan.patches).toEqual([])
  })
})
