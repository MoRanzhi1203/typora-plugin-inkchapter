import { describe, expect, it } from 'vitest'
import {
  buildDocumentStatusView,
  buildNoticeKey,
  canRunImageBatch,
  canRunMarkdownWrite,
  markNoticeSeen,
  resolveDocumentStatusCode,
  shouldShowNotice,
  type DocumentStatusFacts,
} from './document-status-indicator'

function facts(overrides: Partial<DocumentStatusFacts> = {}): DocumentStatusFacts {
  return {
    hasDocument: true,
    diagnosticsEnabled: true,
    checking: false,
    structuralVerified: true,
    hasProjection: true,
    errorCount: 0,
    warningCount: 0,
    hintCount: 0,
    ...overrides,
  }
}

describe('resolveDocumentStatusCode', () => {
  it('returns GREEN only for a verified 0/0 document', () => {
    expect(resolveDocumentStatusCode(facts())).toBe('GREEN')
  })

  it('returns RED when at least one error exists', () => {
    expect(resolveDocumentStatusCode(facts({ errorCount: 1 }))).toBe('RED')
    expect(resolveDocumentStatusCode(facts({ errorCount: 1, warningCount: 3 }))).toBe('RED')
  })

  it('returns YELLOW for warnings without errors', () => {
    expect(resolveDocumentStatusCode(facts({ warningCount: 2 }))).toBe('YELLOW')
  })

  it('returns GRAY when no document / diagnostics off / no projection', () => {
    expect(resolveDocumentStatusCode(facts({ hasDocument: false }))).toBe('GRAY')
    expect(resolveDocumentStatusCode(facts({ diagnosticsEnabled: false }))).toBe('GRAY')
    expect(resolveDocumentStatusCode(facts({ hasProjection: false }))).toBe('GRAY')
  })

  it('returns CHECKING (neutral) while a detection is really running (R148/R150)', () => {
    expect(resolveDocumentStatusCode(facts({ checking: true }))).toBe('CHECKING')
    expect(buildDocumentStatusView(facts({ checking: true }), false).color).toBe('#969da7')
    expect(buildDocumentStatusView(facts({ checking: true }), false).label).toBe('检测中…')
  })

  it('known severities win over an unverified structure; unverified hints cannot produce a pass', () => {
    expect(resolveDocumentStatusCode(facts({ structuralVerified: false, errorCount: 1 }))).toBe('RED')
    expect(resolveDocumentStatusCode(facts({ structuralVerified: false, warningCount: 1 }))).toBe('YELLOW')
    expect(resolveDocumentStatusCode(facts({ structuralVerified: false, hintCount: 2 }))).toBe('GRAY')
    expect(resolveDocumentStatusCode(facts({ structuralVerified: false }))).toBe('GRAY')
  })

  it('uses the PASSED GREEN when only hints exist (R148 §14.4)', () => {
    const view = buildDocumentStatusView(facts({ hintCount: 4 }), false)
    expect(view.code).toBe('HINT')
    expect(view.color).toBe('#40906b')
    expect(view.label).toBe('检测通过 · 4 项提示')
  })

  it('distinguishes CHECKED+empty (GREEN) from UNCHECKED (GRAY)', () => {
    // R107 — both states have zero diagnostics; completion is the difference.
    expect(resolveDocumentStatusCode(facts({ errorCount: 0, warningCount: 0 }))).toBe('GREEN')
    expect(resolveDocumentStatusCode(facts({ errorCount: 0, warningCount: 0, hasProjection: false }))).toBe('GRAY')
  })

  it('keeps the lock outline independent from every severity color', () => {
    const locked = buildDocumentStatusView(facts({ warningCount: 1 }), true)
    expect(locked.code).toBe('YELLOW')
    expect(locked.color).toBe('#c7535e')
    expect(locked.label).toContain('已锁定')
  })
})

describe('buildDocumentStatusView', () => {
  it('keeps the detection color when locked and adds lock text', () => {
    const view = buildDocumentStatusView(facts({ warningCount: 1 }), true)
    expect(view.code).toBe('YELLOW')
    expect(view.locked).toBe(true)
    expect(view.label).toContain('警告')
    expect(view.label).toContain('已锁定')
  })

  it('uses neutral pending, green passed and red for either actionable severity', () => {
    expect(buildDocumentStatusView(facts(), false).color).toBe('#40906b')
    expect(buildDocumentStatusView(facts(), false).label).toBe('检测通过')
    expect(buildDocumentStatusView(facts(), false).color).not.toBe('#4f7cac')
    expect(buildDocumentStatusView(facts({ warningCount: 1 }), false).color).toBe('#c7535e')
    expect(buildDocumentStatusView(facts({ warningCount: 1 }), false).label).toBe('1 项警告')
    expect(buildDocumentStatusView(facts({ errorCount: 1 }), false).color).toBe('#c7535e')
    expect(buildDocumentStatusView(facts({ errorCount: 1 }), false).label).toBe('1 项错误')
    expect(buildDocumentStatusView(facts({ errorCount: 1, warningCount: 2 }), false).label).toBe('1 项错误 · 2 项警告')
    expect(buildDocumentStatusView(facts({ hasDocument: false }), false).color).toBe('#969da7')
    expect(buildDocumentStatusView(facts({ hasDocument: false }), false).label).toBe('未检测')
  })

  it('never describes an unchecked, disabled or stale document as passed', () => {
    expect(buildDocumentStatusView(facts({ diagnosticsEnabled: false }), false).label).toBe('检测已关闭')
    expect(buildDocumentStatusView(facts({ hasProjection: false }), false).label).toBe('未检测')
    expect(buildDocumentStatusView(facts({ structuralVerified: false }), false).label).toBe('待重新检测')
  })
})

describe('write permissions and notices', () => {
  it('blocks markdown rewrite only when locked', () => {
    expect(canRunMarkdownWrite(false)).toBe(true)
    expect(canRunMarkdownWrite(true)).toBe(false)
  })

  it('keeps read/transfer batch actions available while locked', () => {
    expect(canRunImageBatch(true, 'upload')).toBe(true)
    expect(canRunImageBatch(true, 'download')).toBe(true)
    expect(canRunImageBatch(true, 'dual-link')).toBe(true)
    expect(canRunImageBatch(true, 'rewrite-reference')).toBe(false)
  })

  it('deduplicates notices by document + config + reference revision + kind', () => {
    const key = buildNoticeKey({
      documentKey: 'doc', configRevision: 'c1', referenceRevision: 'r1', kind: 'first-enable',
    })
    const state = { seen: new Set<string>() }
    expect(shouldShowNotice(state, key)).toBe(true)
    const next = markNoticeSeen(state, key)
    expect(shouldShowNotice(next, key)).toBe(false)
    expect(shouldShowNotice(state, key)).toBe(true)
    const otherKind = buildNoticeKey({
      documentKey: 'doc', configRevision: 'c1', referenceRevision: 'r1', kind: 'mode-change',
    })
    expect(shouldShowNotice(next, otherKind)).toBe(true)
  })
})
