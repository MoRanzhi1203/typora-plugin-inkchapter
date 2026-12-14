// @vitest-environment jsdom
/**
 * V5.2 STATUS-AUTHORITY — the square color and the visible diagnostic list must
 * derive from ONE admitted snapshot / ONE document-domain projection.
 *
 * Regression: `01-中文学术论文模板.md` showed "1 项警告：表格缺少表名" while the
 * square stayed GRAY because an unverified (incremental-mirror) snapshot was
 * allowed to win the GRAY branch over a KNOWN warning. The matrix below freezes
 * the corrected priority and the document-identity guard.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { DocumentUtilityOverlayHost } from './document-utility-overlay-host'
import type { DocumentDiagnosticsProviders } from './document-diagnostics-authority'
import type { DocumentUtilitiesContext } from './document-utilities-context'
import type { DocumentDiagnosticsSnapshot } from './diagnostics-types'

let activeKey: string | null = 'doc:a'
let activePath: string | null = '/vault/a.md'

function fakeContext(): DocumentUtilitiesContext {
  return {
    authority: {
      getActiveFilePath: () => activePath,
      getDocumentKey: () => activeKey,
      getMarkdown: () => '# A\n\nbody',
      isStrictMode: () => true,
      vaultRoot: '/vault',
      getCanonicalDuplicateIdentities: () => [],
      getCaptionDuplicateNames: () => [],
    },
    hasActiveDocument: () => true,
  }
}

function fakeProviders(): DocumentDiagnosticsProviders {
  return {
    getFormulaVisibleTagTokens: () => [],
    getFigureName: () => null,
    getTableName: () => null,
    getCodeName: () => null,
    getCodeLanguage: () => null,
    resolveImageLocalPath: () => ({ localPath: null }),
    isLinkTargetMissing: () => false,
    getHeadingIdentity: () => null,
    parseLocalLinkTargets: () => [],
  }
}

type Severity = 'error' | 'warning' | 'info'

function diagnostic(id: string, severity: Severity): DocumentDiagnosticsSnapshot['diagnostics'][number] {
  return {
    id,
    severity,
    code: 'TABLE_MISSING_NAME',
    message: severity === 'warning' ? '表格缺少表名' : `问题 ${id}`,
    category: 'document',
    domain: 'document',
    stableIdentity: id,
    targetIdentity: id,
    metadata: {},
    location: null,
  } as unknown as DocumentDiagnosticsSnapshot['diagnostics'][number]
}

function snapshotFor(
  key: string,
  severity: Severity,
  count: number,
  structuralVerified = true,
): DocumentDiagnosticsSnapshot {
  const diagnostics = Array.from({ length: count }, (_, index) => diagnostic(`${key}:${severity}:${index}`, severity))
  return {
    documentKey: key,
    revision: 1,
    sourceRevision: 1,
    generatedAt: 0,
    diagnostics,
    errorCount: severity === 'error' ? count : 0,
    warningCount: severity === 'warning' ? count : 0,
    infoCount: severity === 'info' ? count : 0,
    structuralVerified,
  } as unknown as DocumentDiagnosticsSnapshot
}

function mountHost(): DocumentUtilityOverlayHost {
  const host = new DocumentUtilityOverlayHost({
    ctx: fakeContext(),
    providers: fakeProviders(),
    onBindDocument: () => {},
  })
  host.mount()
  return host
}

function inject(host: DocumentUtilityOverlayHost, snapshot: DocumentDiagnosticsSnapshot): void {
  ;(host as unknown as { snapshot: DocumentDiagnosticsSnapshot | null }).snapshot = snapshot
  ;(host as unknown as { refreshDocumentHub: () => void }).refreshDocumentHub()
}

function statusEl(): HTMLElement {
  return document.querySelector('.inkchapter-doc-status') as HTMLElement
}

function square(): HTMLElement {
  return document.querySelector('.inkchapter-doc-status__square') as HTMLElement
}

function openHub(host: DocumentUtilityOverlayHost): void {
  ;(host as unknown as { documentHub: { open: () => void } }).documentHub.open()
}

beforeEach(() => {
  document.body.innerHTML = ''
  activeKey = 'doc:a'
  activePath = '/vault/a.md'
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} unobserve(): void {} })
  vi.stubGlobal('requestAnimationFrame', ((cb: FrameRequestCallback) => { cb(0); return 1 }) as typeof requestAnimationFrame)
})

describe('V5.2 hub status authority', () => {
  it('unverified snapshot with one warning paints YELLOW and the list shows the same count', () => {
    const host = mountHost()
    inject(host, snapshotFor('doc:a', 'warning', 1, false))
    expect(statusEl().dataset['status']).toBe('YELLOW')
    expect(statusEl().dataset['warningCount']).toBe('1')
    expect(square().style.backgroundColor).toBe('rgb(212, 156, 36)')
    expect(getComputedStyle(square()).backgroundColor).toBe('rgb(212, 156, 36)')
    openHub(host)
    const rows = document.querySelectorAll('.inkchapter-doc-expand__panel .inkchapter-doc-drawer__item[data-diagnostic-id]')
    expect(rows).toHaveLength(1)
    expect(document.querySelector('.inkchapter-doc-expand__summary')?.textContent).toContain('1 项警告')
  })

  it('B1 §B1-02 — a stale same-document revision is rejected by the admission fence', () => {
    const host = mountHost()
    const admit = (host as unknown as {
      admitDiagnosticsSnapshot: (
        snapshot: DocumentDiagnosticsSnapshot,
        source: string,
      ) => { decision: string; reason: string }
    }).admitDiagnosticsSnapshot.bind(host)
    const fresh = snapshotFor('doc:a', 'warning', 2, true)
    fresh.revision = 2
    expect(admit(fresh, 'TEST').decision).toBe('ADMITTED')
    const stale = snapshotFor('doc:a', 'warning', 0, true)
    stale.revision = 1
    const rejected = admit(stale, 'TEST')
    expect(rejected.decision).toBe('DISCARD_STALE_DIAGNOSTICS_RESULT')
    expect(rejected.reason).toBe('STALE_REVISION')
  })

  it('B1 §B1-03 — a multi-target warning is ONE event but TWO clickable rows', () => {
    const host = mountHost()
    const multi = diagnostic('doc:a:multi', 'warning') as unknown as Record<string, unknown>
    multi['code'] = 'HEADING_DUPLICATE_TEXT'
    multi['category'] = 'heading'
    multi['location'] = {
      kind: 'multi-target',
      targets: [
        { kind: 'source-range', startLine: 1, startColumn: 0 },
        { kind: 'source-range', startLine: 4, startColumn: 0 },
      ],
    }
    inject(host, {
      documentKey: 'doc:a',
      revision: 1,
      sourceRevision: 1,
      generatedAt: 0,
      diagnostics: [multi as unknown as DocumentDiagnosticsSnapshot['diagnostics'][number]],
      errorCount: 0,
      warningCount: 1,
      infoCount: 0,
      structuralVerified: true,
    } as DocumentDiagnosticsSnapshot)
    expect(statusEl().dataset['status']).toBe('YELLOW')
    expect(statusEl().dataset['warningCount']).toBe('1')
    expect(getComputedStyle(square()).backgroundColor).toBe('rgb(212, 156, 36)')
    openHub(host)
    expect(document.querySelectorAll('.inkchapter-doc-expand__panel .inkchapter-doc-drawer__item[data-diagnostic-id]')).toHaveLength(2)
    const summary = document.querySelector('.inkchapter-doc-expand__summary')?.textContent ?? ''
    expect(summary).toContain('1 项警告')
    expect(summary).toContain('2 行')
  })

  it('freezes the severity matrix: error > warning > hint > green, unknown gray', () => {
    const host = mountHost()
    inject(host, snapshotFor('doc:a', 'error', 2, false))
    expect(statusEl().dataset['status']).toBe('RED')
    expect(square().style.backgroundColor).toBe('rgb(199, 83, 94)')

    inject(host, snapshotFor('doc:a', 'warning', 2, false))
    expect(statusEl().dataset['status']).toBe('YELLOW')
    expect(statusEl().dataset['warningCount']).toBe('2')
    expect(square().style.backgroundColor).toBe('rgb(212, 156, 36)')

    inject(host, snapshotFor('doc:a', 'info', 3, false))
    expect(statusEl().dataset['status']).toBe('HINT')
    expect(square().style.backgroundColor).toBe('rgb(64, 144, 107)')

    inject(host, snapshotFor('doc:a', 'warning', 0, true))
    expect(statusEl().dataset['status']).toBe('GREEN')
    expect(square().style.backgroundColor).toBe('rgb(64, 144, 107)')

    inject(host, snapshotFor('doc:a', 'warning', 0, false))
    expect(statusEl().dataset['status']).toBe('GRAY')
    expect(square().style.backgroundColor).toBe('rgb(150, 157, 167)')
  })

  it('keeps the lock outline independent from the severity color', () => {
    const host = mountHost()
    inject(host, snapshotFor('doc:a', 'warning', 1, false))
    const lockState = (host as unknown as { lockState: Map<string, boolean> }).lockState
    lockState.set('doc:a', true)
    ;(host as unknown as { refreshDocumentHub: () => void }).refreshDocumentHub()
    expect(statusEl().dataset['status']).toBe('YELLOW')
    expect(statusEl().dataset['locked']).toBe('1')
    expect(square().style.backgroundColor).toBe('rgb(212, 156, 36)')
    const frame = document.querySelector('.inkchapter-doc-status__lock-frame') as HTMLElement
    expect(frame.style.borderColor.toLowerCase()).toBe('currentcolor')
  })

  it('A(7w) -> B(1w) -> C(1e) -> D(0) -> empty and 10 reverse switches keep counts/colors/lists', () => {
    const host = mountHost()
    const visit = (
      key: string,
      severity: Severity,
      count: number,
      expectedStatus: string,
      expectedRows: number,
    ): void => {
      activeKey = key
      activePath = `/vault/${key}.md`
      inject(host, snapshotFor(key, severity, count, true))
      expect(statusEl().dataset['status']).toBe(expectedStatus)
      openHub(host)
      expect(document.querySelectorAll('.inkchapter-doc-expand__panel .inkchapter-doc-drawer__item[data-diagnostic-id]')).toHaveLength(expectedRows)
    }
    visit('doc:a', 'warning', 7, 'YELLOW', 7)
    visit('doc:b', 'warning', 1, 'YELLOW', 1)
    visit('doc:c', 'error', 1, 'RED', 1)
    visit('doc:d', 'warning', 0, 'GREEN', 0)

    // Empty workspace: no active document path -> unknown + empty list, never
    // the previous document's warnings.
    activeKey = null
    activePath = null
    inject(host, snapshotFor('doc:d', 'warning', 0, true))
    expect(statusEl().dataset['status']).toBe('GRAY')
    expect(document.querySelectorAll('.inkchapter-doc-expand__panel .inkchapter-doc-drawer__item[data-diagnostic-id]')).toHaveLength(0)

    const reverse: Array<[string, Severity, number, string, number]> = [
      ['doc:d', 'warning', 0, 'GREEN', 0],
      ['doc:c', 'error', 1, 'RED', 1],
      ['doc:b', 'warning', 1, 'YELLOW', 1],
      ['doc:a', 'warning', 7, 'YELLOW', 7],
    ]
    for (let index = 0; index < 10; index++) {
      const step = reverse[index % reverse.length]
      visit(step[0], step[1], step[2], step[3], step[4])
    }
  })

  it('rapid A -> B -> A switches never reuse the previous document color or list', () => {
    const host = mountHost()
    inject(host, snapshotFor('doc:a', 'warning', 2, true))
    expect(statusEl().dataset['status']).toBe('YELLOW')
    openHub(host)
    expect(document.querySelectorAll('.inkchapter-doc-expand__panel .inkchapter-doc-drawer__item[data-diagnostic-id]')).toHaveLength(2)

    activeKey = 'doc:b'
    activePath = '/vault/b.md'
    inject(host, snapshotFor('doc:b', 'error', 1, true))
    expect(statusEl().dataset['status']).toBe('RED')
    expect(statusEl().dataset['errorCount']).toBe('1')
    ;(host as unknown as { documentHub: { renderPanel: () => void } }).documentHub.renderPanel()
    expect(document.querySelectorAll('.inkchapter-doc-expand__panel .inkchapter-doc-drawer__item[data-diagnostic-id]')).toHaveLength(1)

    // A stale snapshot from A while B is active must never paint B.
    inject(host, snapshotFor('doc:a', 'warning', 2, true))
    expect(statusEl().dataset['status']).toBe('GRAY')
    expect(statusEl().dataset['warningCount']).toBe('0')
    ;(host as unknown as { documentHub: { renderPanel: () => void } }).documentHub.renderPanel()
    expect(document.querySelectorAll('.inkchapter-doc-expand__panel .inkchapter-doc-drawer__item[data-diagnostic-id]')).toHaveLength(0)

    activeKey = 'doc:a'
    activePath = '/vault/a.md'
    inject(host, snapshotFor('doc:a', 'warning', 2, true))
    expect(statusEl().dataset['status']).toBe('YELLOW')
    expect(statusEl().dataset['warningCount']).toBe('2')
    ;(host as unknown as { documentHub: { renderPanel: () => void } }).documentHub.renderPanel()
    expect(document.querySelectorAll('.inkchapter-doc-expand__panel .inkchapter-doc-drawer__item[data-diagnostic-id]')).toHaveLength(2)
  })
})
