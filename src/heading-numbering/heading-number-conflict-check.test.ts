import { describe, it, expect } from 'vitest'
import type { HeadingNumberingSettings } from './heading-types'
import { getPresetLevels } from './presets'
import {
  planHeadingNumberPersistence,
  type HeadingNumberPlanOptions,
} from './heading-number-persistence'
import {
  NUMBERING_CONFLICT_CODES,
  checkNumberingConflicts,
  formatNumberingConflictSummary,
} from './heading-number-conflict-check'

function settings(overrides: Partial<HeadingNumberingSettings> = {}): HeadingNumberingSettings {
  return {
    enabled: true,
    numberingStart: 'h2',
    preset: 'decimal-hierarchical',
    maxDepth: 6,
    levels: getPresetLevels('decimal-hierarchical'),
    ...overrides,
  }
}

function report(
  markdown: string,
  options: Partial<HeadingNumberPlanOptions> = {},
  conflictOptions: Parameters<typeof checkNumberingConflicts>[1] = {
    numberingEnabled: true,
    storageMode: 'render',
    policy: 'detect-only',
  },
  s = settings(),
) {
  const plan = planHeadingNumberPersistence(markdown, s, {
    mode: 'render',
    policy: 'detect-only',
    now: 1,
    ...options,
  })
  return checkNumberingConflicts(plan, conflictOptions)
}

describe('R08 — numbering conflict detection', () => {
  it('reports HEADING_AUTO_NUMBER_CONFLICT in render mode', () => {
    const result = report(['# 文档', '## 1.5 研究背景'].join('\n'))
    const codes = result.issues.map(i => i.code)
    expect(codes).toContain(NUMBERING_CONFLICT_CODES.autoNumberConflict)
    expect(codes).toContain(NUMBERING_CONFLICT_CODES.numberMismatch)
    expect(result.errorCount).toBeGreaterThan(0)
  })

  it('R132 — a confirmed source number is still adopted with the dedupe switch OFF', () => {
    // The independent dedupe compatibility switch must not decide adaptive.
    const result = report(
      ['# 文档', '## 1. 研究背景'].join('\n'),
      { policy: 'adaptive' },
      { numberingEnabled: true, storageMode: 'render', policy: 'adaptive' },
    )
    expect(result.issues).toEqual([])
  })

  it('reports HEADING_MANUAL_NUMBER_PREFIX when numbering is off', () => {
    const result = report(
      ['# 文档', '## 1 研究背景'].join('\n'),
      {},
      { numberingEnabled: false, storageMode: 'render', policy: 'detect-only' },
    )
    expect(result.issues.map(i => i.code)).toContain(NUMBERING_CONFLICT_CODES.manualNumberPrefix)
  })

  it('reports HEADING_NUMBER_MISSING in source mode', () => {
    const result = report(
      ['# 文档', '## 研究背景'].join('\n'),
      {},
      { numberingEnabled: true, storageMode: 'source', policy: 'adopt' },
    )
    const issue = result.issues.find(i => i.code === NUMBERING_CONFLICT_CODES.numberMissing)
    expect(issue?.line).toBe(2)
    expect(issue?.fix).toBe('write')
  })

  it('reports double numbering with a remove-duplicate fix', () => {
    const result = report(['# 文档', '## 1 1 研究背景'].join('\n'))
    const issue = result.issues.find(i => i.code === NUMBERING_CONFLICT_CODES.doubleNumberPrefix)
    expect(issue?.fix).toBe('remove-duplicate')
    expect(issue?.line).toBe(2)
  })

  it('reports order anomalies for a repeated number', () => {
    const result = report(['# 文档', '## 1 A', '## 1 B'].join('\n'))
    expect(result.issues.map(i => i.code)).toContain(NUMBERING_CONFLICT_CODES.numberOrderAnomaly)
  })

  it('compares numbering families within each physical level and reports the actual outlier', () => {
    const custom = settings({ preset: 'custom' })
    const level = structuredClone(custom.levels[1])
    const ref = level.contextualFormatVariants.withLevelOne[0]
    if (ref.type !== 'level-reference') throw Error('missing reference')
    Object.assign(ref.appearance, { prefix: '第', suffix: '编' })
    level.startAt = 4
    custom.levels = { ...custom.levels, 1: level }
    const md = '# Book\n## 第4编 Intro\n### 4.1 Detail\n### 4.2 More\n## 第5编 Method\n### 5.1 Result'
    const lines = (text: string) => report(text, {}, { numberingEnabled: true, storageMode: 'source', policy: 'replace' }, custom)
      .issues.filter(i => i.code === NUMBERING_CONFLICT_CODES.numberFormatInconsistent).map(i => i.line)
    expect(lines(md)).toEqual([])
    expect(lines(md.replace('第4编', '4.'))).toEqual([2])
    expect(lines(md.replace('第5编', '5.'))).toEqual([5])
  })

  it('reports inconsistent formats', () => {
    const result = report(['# 文档', '## 1 A', '## 第一章 B'].join('\n'))
    expect(result.issues.map(i => i.code)).toContain(NUMBERING_CONFLICT_CODES.numberFormatInconsistent)
  })

  it('never treats 1 and 1.1 as different formats (same decimal family)', () => {
    const result = report(
      ['# 文档', '## 1 A', '### 1.1 B'].join('\n'),
      {},
      { numberingEnabled: true, storageMode: 'source', policy: 'adopt' },
    )
    expect(result.issues.map(i => i.code)).not.toContain(NUMBERING_CONFLICT_CODES.numberFormatInconsistent)
  })

  it('reports ownership conflicts against the ledger', () => {
    const markdown = ['# 文档', '## 研究背景'].join('\n')
    const first = planHeadingNumberPersistence(markdown, settings(), {
      mode: 'source',
      policy: 'adopt',
      now: 1,
    })
    const record = Object.values(first.ownership).find(r => r.numberText === '1.')
    expect(record).toBeTruthy()
    const plan = planHeadingNumberPersistence(markdown, settings(), {
      mode: 'source',
      policy: 'adopt',
      ownership: record ? { [record.identity]: record } : {},
      now: 1,
    })
    const conflicts = checkNumberingConflicts(plan, {
      numberingEnabled: true,
      storageMode: 'source',
      policy: 'adopt',
    })
    expect(conflicts.issues.map(i => i.code)).toContain(NUMBERING_CONFLICT_CODES.numberOwnershipConflict)
  })

  it('every issue carries a 1-based line', () => {
    const result = report(['# 文档', '', '## 1.5 研究背景'].join('\n'))
    expect(result.issues.every(i => i.line >= 1)).toBe(true)
    expect(result.issues.some(i => i.line === 3)).toBe(true)
  })

  it('formats a human-readable summary', () => {
    expect(formatNumberingConflictSummary({ issues: [], errorCount: 0, warningCount: 0, hasConflict: false, formatLine: l => `L${l}` }))
      .toBe('未发现编号冲突')
    const result = report(['# 文档', '## 1.5 研究背景'].join('\n'))
    expect(formatNumberingConflictSummary(result)).toContain('L2')
  })

  // ── R239/R240/R243 — write-state aware missing-number rule ─────────────

  it('R243 — suppresses the missing warning while an automatic write is pending', () => {
    const result = report(
      ['# 文档', '## 研究背景'].join('\n'),
      {},
      {
        numberingEnabled: true,
        storageMode: 'source',
        policy: 'adaptive',
        writeState: 'PENDING_AUTO',
        syncTiming: 'save',
      },
    )
    expect(result.issues.some(i => i.code === NUMBERING_CONFLICT_CODES.numberMissing)).toBe(false)
  })

  it('R243 — a pending manual write is not a document-format warning either', () => {
    const result = report(
      ['# 文档', '## 研究背景'].join('\n'),
      {},
      {
        numberingEnabled: true,
        storageMode: 'source',
        policy: 'adaptive',
        writeState: 'PENDING_MANUAL',
        syncTiming: 'manual',
      },
    )
    expect(result.issues.some(i => i.code === NUMBERING_CONFLICT_CODES.numberMissing)).toBe(false)
  })

  it('R243 — a REAL write failure escalates to a numbered-save error', () => {
    const result = report(
      ['# 文档', '## 研究背景'].join('\n'),
      {},
      {
        numberingEnabled: true,
        storageMode: 'source',
        policy: 'adaptive',
        writeState: 'FAILED',
      },
    )
    const issue = result.issues.find(i => i.code === NUMBERING_CONFLICT_CODES.numberMissing)
    expect(issue?.severity).toBe('warning')
    expect(issue?.message).toContain('编号保存失败')
  })

  it('R240 — render-only mode never reports a missing source number', () => {
    const result = report(
      ['# 文档', '## 研究背景'].join('\n'),
      {},
      { numberingEnabled: true, storageMode: 'render', policy: 'adaptive', writeState: 'RENDER_ONLY' },
    )
    expect(result.issues.some(i => i.code === NUMBERING_CONFLICT_CODES.numberMissing)).toBe(false)
  })

  it('ownership conflict: a settled render-mode ledger is reported, a pending write is not', () => {
    const markdown = ['# 文档', '## 系统设计'].join('\n')
    const probe = planHeadingNumberPersistence(markdown, settings(), {
      mode: 'render',
      policy: 'adaptive',
      now: 1,
    })
    const identity = probe.headings.find(h => h.level === 2)!.identity
    const ownership = {
      [identity]: { identity, ownership: 'inkchapter' as const, numberText: '1.', updatedAt: 1 },
    }
    const renderPlan = planHeadingNumberPersistence(markdown, settings(), {
      mode: 'render',
      policy: 'adaptive',
      ownership,
      now: 1,
    })
    const settled = checkNumberingConflicts(renderPlan, {
      numberingEnabled: true,
      storageMode: 'render',
      policy: 'adaptive',
      writeState: 'RENDER_ONLY',
    })
    expect(settled.issues.some(i => i.code === NUMBERING_CONFLICT_CODES.numberOwnershipConflict)).toBe(true)

    // Source mode: the plan WILL write the number — a normal pending state.
    const sourcePlan = planHeadingNumberPersistence(markdown, settings(), {
      mode: 'source',
      policy: 'adaptive',
      ownership,
      now: 1,
    })
    const pending = checkNumberingConflicts(sourcePlan, {
      numberingEnabled: true,
      storageMode: 'source',
      policy: 'adaptive',
      writeState: 'PENDING_AUTO',
      syncTiming: 'edit',
    })
    expect(pending.issues.some(i => i.code === NUMBERING_CONFLICT_CODES.numberOwnershipConflict)).toBe(false)
  })
})
