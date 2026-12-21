// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { commitSource } from '../infrastructure/document-source-transaction'
import type { DocumentDiagnostic, DocumentDiagnosticsSnapshot } from './diagnostics-types'
import {
  DiagnosticFixController,
  type CaptionNameRequest,
  type DiagnosticFixEnvironment,
  type DiagnosticFixUi,
} from './document-diagnostic-fix-controller'
import { buildFixPanel } from './document-diagnostic-fix-panel'
import type { FixPanelHandlers, FixPanelState } from './document-diagnostic-fix-panel'
import { analyzeInternalBlankLineGaps, internalBlankGapIdentity } from './document-diagnostic-internal-blank-lines-v1'

function diag(
  code: string,
  metadata: Record<string, unknown> = {},
  location?: DocumentDiagnostic['location'],
  id = `${code}:1`,
  targetIdentity?: string,
): DocumentDiagnostic {
  return {
    id,
    documentKey: 'doc:fix',
    severity: 'warning',
    category: 'document',
    code,
    message: code,
    detail: '',
    metadata,
    ...(targetIdentity ? { targetIdentity } : {}),
    ...(location ? { location } : {}),
  }
}

function snapshot(diagnostics: readonly DocumentDiagnostic[], documentKey = 'doc:fix'): DocumentDiagnosticsSnapshot {
  return {
    documentKey,
    revision: 7,
    sourceRevision: 1,
    generatedAt: 1,
    diagnostics,
    errorCount: 0,
    warningCount: diagnostics.length,
    infoCount: 0,
    structuralVerified: true,
  }
}

interface Harness {
  controller: DiagnosticFixController
  ui: DiagnosticFixUi & { state: FixPanelState | null; handlers: FixPanelHandlers | null; closed: number }
  env: DiagnosticFixEnvironment
  state: {
    markdown: string
    snapshot: DocumentDiagnosticsSnapshot
    docKey: string
    locked: boolean
    writes: string[]
    captions: CaptionNameRequest[]
  }
  notify: ReturnType<typeof vi.fn>
}

function createHarness(input: {
  markdown: string
  diagnostics: readonly DocumentDiagnostic[]
  locked?: boolean
  captionAvailable?: boolean
  sourceVerified?: boolean
  onRecheck?: (state: Harness['state']) => void
}): Harness {
  const state = {
    markdown: input.markdown,
    snapshot: snapshot(input.diagnostics),
    docKey: 'doc:fix',
    locked: input.locked === true,
    writes: [] as string[],
    captions: [] as CaptionNameRequest[],
  }
  const notify = vi.fn()
  const ui = {
    state: null as FixPanelState | null,
    handlers: null as FixPanelHandlers | null,
    closed: 0,
    renderFixPanel(next: FixPanelState, handlers: FixPanelHandlers) {
      this.state = next
      this.handlers = handlers
      this.closed = 0
    },
    closeFixPanel() {
      this.state = null
      this.handlers = null
      this.closed++
    },
  }
  const env: DiagnosticFixEnvironment = {
    getMarkdown: () => state.markdown,
    getDocumentKey: () => state.docKey,
    getSnapshot: () => state.snapshot,
    isLocked: () => state.locked,
    applyMarkdown: (next) => {
      state.writes.push(next)
      state.markdown = next
      return { ok: true }
    },
    setCaptionName: (request) => {
      if (input.captionAvailable === false) return { ok: false, reason: 'CAPTION_SERVICE_UNAVAILABLE' }
      state.captions.push(request)
      return { ok: true }
    },
    recheck: () => {
      input.onRecheck?.(state)
    },
    notify,
    getCaptionElement: () => null,
    isSourceVerified: () => input.sourceVerified !== false,
    schedule: (fn) => fn(),
  }
  return {
    controller: new DiagnosticFixController(env, ui),
    ui,
    env,
    state,
    notify,
  }
}

const blankMeta = { firstBlankLine: 1, lastBlankLine: 4, actualBlankLines: 4, passMaxBlankLines: 1 }
const blankLocation = { kind: 'source-range' as const, startLine: 3, startColumn: 0 }

function confirmPreview(harness: Harness): void {
  harness.ui.handlers?.onConfirm('')
}

describe('fix controller — auto-safe one-click flow', () => {
  it('applies immediately without any intermediate panel, then verifies the new snapshot', () => {
    const d = diag('EXCESSIVE_INTERNAL_BLANK_LINES', blankMeta, blankLocation)
    const h = createHarness({
      markdown: '# H1\n\n\n\n\nBody\n',
      diagnostics: [d],
      onRecheck: (state) => {
        state.markdown = '# H1\n\nBody\n'
        state.snapshot = snapshot([])
      },
    })
    h.controller.startAllAuto()
    // 直接修复：点击后立即写回，绝不弹出预览中间界面。
    expect(h.ui.state).toBeNull()
    expect(h.state.writes).toEqual(['# H1\n\nBody\n'])
    expect(h.notify).toHaveBeenLastCalledWith('已修复 1 项（Ctrl+Z 可撤销）', 'info')
    expect(h.ui.state).toBeNull()
  })

  it('applies the EOF tail repair directly (no panel) and stops exactly one transaction', () => {
    const d = diag('DOCUMENT_TRAILING_BLANK_LINES_EXCESSIVE', { extraTrailingBlankLineCount: 3 })
    const h = createHarness({
      markdown: '# 标题\n\n最后一段。\n\n\n\n',
      diagnostics: [d],
      onRecheck: (state) => {
        state.markdown = '# 标题\n\n最后一段。\n'
        state.snapshot = snapshot([])
      },
    })
    h.controller.startAllAuto()
    expect(h.ui.state).toBeNull()
    expect(h.state.writes).toEqual(['# 标题\n\n最后一段。\n'])
  })

  it('REPRO §doc.md — 删除文末多余空行不得改动前置代码块正文', () => {
    // Real defect: the write base used to be the STRUCTURAL serializer, whose
    // fence body is DOM text (`" 1<code>TXT纯文本1 行"`), so this repair wrote the
    // code-block chrome into the document. The base is now the exact text mirror,
    // and this contract pins it: only the extra newlines may change.
    const fence = '```text\nruntime/smoke/Document-Diagnostics-Block-Gap-Presentation-Extent-Test.md\n```\n'
    const base = `# 墨章 Runtime 根文档\n\n打开：\n\n\n\n\n\n${fence}\n\n\n\n\n`
    const d = diag('DOCUMENT_TRAILING_BLANK_LINES_EXCESSIVE', { extraTrailingBlankLineCount: 4 })
    const h = createHarness({
      markdown: base,
      diagnostics: [d],
      onRecheck: (state) => { state.snapshot = snapshot([]) },
    })
    h.controller.startAllAuto()
    expect(h.state.writes).toHaveLength(1)
    const written = h.state.writes[0]
    expect(written).toBe(`# 墨章 Runtime 根文档\n\n打开：\n\n\n\n\n\n${fence}`)
    expect(written).toContain(fence)
    expect(written).not.toContain('纯文本')
  })

  it('a late cancel after the direct fix performs ZERO extra writes', () => {
    const d = diag('EXCESSIVE_INTERNAL_BLANK_LINES', blankMeta, blankLocation)
    const h = createHarness({
      markdown: '# H1\n\n\n\n\nBody\n',
      diagnostics: [d],
      onRecheck: (state) => {
        state.markdown = '# H1\n\nBody\n'
        state.snapshot = snapshot([])
      },
    })
    h.controller.startDiagnostic(d.id)
    expect(h.state.writes).toHaveLength(1)
    h.controller.cancel()
    expect(h.state.writes).toHaveLength(1)
    expect(h.ui.state).toBeNull()
  })

  it('reports a persisting diagnostic honestly instead of claiming success', () => {
    const d = diag('EXCESSIVE_INTERNAL_BLANK_LINES', blankMeta, blankLocation)
    const rechecks: number[] = []
    const h = createHarness({
      markdown: '# H1\n\n\n\n\nBody\n',
      diagnostics: [d],
      onRecheck: (state) => {
        rechecks.push(1)
        // The write landed but the same diagnostic is still published.
        state.markdown = '# H1\n\n\n\n\nBody\n'
        state.snapshot = snapshot([d])
      },
    })
    h.controller.startAllAuto()
    confirmPreview(h)
    expect(h.notify).toHaveBeenLastCalledWith('已修改，但仍有 1 项诊断存在', 'error')
    // 1 initial + up to 3 bounded retries
    expect(rechecks.length).toBe(4)
  })

  it('ignores a delayed verification retry after cancel and a newer request', () => {
    const first = diag('EXCESSIVE_INTERNAL_BLANK_LINES', blankMeta, blankLocation)
    const second = diag(
      'CODE_MISSING_LANGUAGE',
      {},
      { kind: 'block-node', blockKind: 'code', stableIdentity: 'block:code:0' },
      'new-code-diagnostic',
    )
    let diagnosticsOnRecheck: readonly DocumentDiagnostic[] = [first]
    let rechecks = 0
    const h = createHarness({
      markdown: '# H1\n\n\n\n\nBody\n',
      diagnostics: [first],
      onRecheck: (state) => {
        rechecks++
        state.snapshot = snapshot(diagnosticsOnRecheck)
      },
    })
    const delayed: Array<() => void> = []
    h.env.schedule = fn => { delayed.push(fn) }

    h.controller.startAllAuto()
    expect(h.state.writes).toHaveLength(1)
    expect(delayed).toHaveLength(1)

    h.controller.cancel()
    diagnosticsOnRecheck = [second]
    h.state.snapshot = snapshot([second])
    h.state.markdown = '```\ncode\n```\n'
    h.controller.startDiagnostic(second.id)
    expect(h.ui.state?.phase).toBe('input')
    const rechecksBeforeOldTimer = rechecks

    delayed[0]()

    expect(rechecks).toBe(rechecksBeforeOldTimer)
    expect(h.ui.state?.phase).toBe('input')
    expect(h.controller.hasPendingRequest()).toBe(true)
    expect(h.state.writes).toHaveLength(1)
  })

  it('cancels a delayed verification retry when its document identity changes', () => {
    const d = diag('EXCESSIVE_INTERNAL_BLANK_LINES', blankMeta, blankLocation)
    let rechecks = 0
    const h = createHarness({
      markdown: '# H1\n\n\n\n\nBody\n',
      diagnostics: [d],
      onRecheck: () => { rechecks++ },
    })
    const delayed: Array<() => void> = []
    h.env.schedule = fn => { delayed.push(fn) }

    h.controller.startAllAuto()
    expect(delayed).toHaveLength(1)
    const completedRequestRechecks = rechecks
    h.state.docKey = 'doc:switched-without-event'

    delayed[0]()

    expect(rechecks).toBe(completedRequestRechecks)
    expect(h.controller.hasPendingRequest()).toBe(false)
    expect(h.ui.state).toBeNull()
    expect(h.state.writes).toHaveLength(1)
  })

  it('refuses a locked document before opening any plan', () => {
    const d = diag('EXCESSIVE_INTERNAL_BLANK_LINES', blankMeta, blankLocation)
    const h = createHarness({ markdown: '# H1\n\n\n\n\nBody\n', diagnostics: [d], locked: true })
    h.controller.startAllAuto()
    expect(h.ui.state).toBeNull()
    expect(h.notify).toHaveBeenCalledWith('文档已锁定：请先解锁再修复正文。', 'error')
    expect(h.state.writes).toEqual([])
  })

  it('fails closed when lock authority throws before body, caption, or ownership repairs', () => {
    const bodyDiagnostic = diag('EXCESSIVE_INTERNAL_BLANK_LINES', blankMeta, blankLocation)
    const captionDiagnostic = diag('TABLE_MISSING_NAME', {}, undefined, 'table-name', 'block:table:0')
    const ownershipDiagnostic = diag('HEADING_NUMBER_OWNERSHIP_CONFLICT')

    for (const diagnostic of [bodyDiagnostic, captionDiagnostic, ownershipDiagnostic]) {
      const h = createHarness({
        markdown: diagnostic.code === 'TABLE_MISSING_NAME'
          ? '| a |\n| - |\n'
          : '# H1\n\n\n\n\nBody\n',
        diagnostics: [diagnostic],
      })
      h.env.isLocked = () => { throw new Error('lock authority unavailable') }
      const repairOwnership = vi.fn(() => true)
      h.env.repairHeadingOwnership = repairOwnership

      h.controller.startDiagnostic(diagnostic.id)

      expect(h.state.writes).toEqual([])
      expect(h.state.captions).toEqual([])
      expect(repairOwnership).not.toHaveBeenCalled()
      expect(h.ui.state).toBeNull()
      expect(h.notify).toHaveBeenCalledWith('文档已锁定：请先解锁再修复正文。', 'error')
    }
  })

  it('rechecks write authorization when a body or caption fix is confirmed', () => {
    const cases = [
      {
        diagnostic: diag(
          'CODE_MISSING_LANGUAGE',
          {},
          { kind: 'block-node' as const, blockKind: 'code' as const, stableIdentity: 'block:code:0' },
        ),
        markdown: '```\ncode\n```\n',
        input: 'ts',
      },
      {
        diagnostic: diag('TABLE_MISSING_NAME', {}, undefined, 'table-name', 'block:table:0'),
        markdown: '| a |\n| - |\n',
        input: '接口表',
      },
    ]

    for (const item of cases) {
      const h = createHarness({ markdown: item.markdown, diagnostics: [item.diagnostic] })
      let locked = false
      h.env.isLocked = () => locked

      h.controller.startDiagnostic(item.diagnostic.id)
      h.ui.handlers?.onConfirm(item.input)
      expect(h.ui.state?.phase).toBe('preview')

      locked = true
      confirmPreview(h)

      expect(h.state.writes).toEqual([])
      expect(h.state.captions).toEqual([])
      expect(h.ui.state).toBeNull()
    }
  })

  it('refuses a source-patch fix when the structural serializer is degraded', () => {
    const d = diag('EXCESSIVE_INTERNAL_BLANK_LINES', blankMeta, blankLocation)
    const h = createHarness({
      markdown: '# H1\n\n\n\n\nBody\n',
      diagnostics: [d],
      sourceVerified: false,
    })
    h.controller.startAllAuto()
    expect(h.ui.state).toBeNull()
    expect(h.state.writes).toEqual([])
    expect(h.notify).toHaveBeenLastCalledWith('当前文档结构读取未验证，已取消自动修复；请稍后重试。', 'error')
  })

  it('rejects the plan when the document switched before the input fix confirmed', () => {
    const d = diag('CODE_MISSING_LANGUAGE', {}, { kind: 'block-node', blockKind: 'code', stableIdentity: 'block:code:0' })
    const h = createHarness({ markdown: '```\na\n```\n', diagnostics: [d] })
    h.controller.startDiagnostic(d.id)
    h.ui.handlers?.onConfirm('ts')
    expect(h.ui.state?.phase).toBe('preview')
    h.state.docKey = 'doc:other'
    confirmPreview(h)
    expect(h.state.writes).toEqual([])
    expect(h.notify).toHaveBeenLastCalledWith('文档已切换，修复已取消。', 'error')
  })
})

describe('fix controller — interactive input fixes', () => {
  it('does not let an old input-panel cancel handler cancel a newer request', () => {
    const d = diag(
      'CODE_MISSING_LANGUAGE',
      {},
      { kind: 'block-node', blockKind: 'code', stableIdentity: 'block:code:0' },
    )
    const h = createHarness({ markdown: '```\na\n```\n', diagnostics: [d] })
    h.controller.startDiagnostic(d.id)
    const oldCancel = h.ui.handlers?.onCancel
    expect(h.ui.state?.phase).toBe('input')

    h.controller.cancel()
    h.controller.startDiagnostic(d.id)
    expect(h.ui.state?.phase).toBe('input')
    expect(h.controller.hasPendingRequest()).toBe(true)

    oldCancel?.()

    expect(h.controller.hasPendingRequest()).toBe(true)
    expect(h.ui.state?.phase).toBe('input')
  })

  it('does not let an old preview-panel cancel handler cancel a newer request', () => {
    const d = diag(
      'CODE_MISSING_LANGUAGE',
      {},
      { kind: 'block-node', blockKind: 'code', stableIdentity: 'block:code:0' },
    )
    const h = createHarness({ markdown: '```\na\n```\n', diagnostics: [d] })
    h.controller.startDiagnostic(d.id)
    h.ui.handlers?.onConfirm('ts')
    expect(h.ui.state?.phase).toBe('preview')
    const oldCancel = h.ui.handlers?.onCancel

    h.controller.cancel()
    h.controller.startDiagnostic(d.id)
    expect(h.ui.state?.phase).toBe('input')

    oldCancel?.()

    expect(h.controller.hasPendingRequest()).toBe(true)
    expect(h.ui.state?.phase).toBe('input')
  })

  it('asks for a language, previews, then patches only the fence info', () => {
    const d = diag('CODE_MISSING_LANGUAGE', {}, { kind: 'block-node', blockKind: 'code', stableIdentity: 'block:code:0' })
    const h = createHarness({
      markdown: '```\na\n```\n',
      diagnostics: [d],
      onRecheck: (state) => {
        state.snapshot = snapshot([])
      },
    })
    h.controller.startDiagnostic(d.id)
    expect(h.ui.state?.phase).toBe('input')
    h.ui.handlers?.onConfirm('ts')
    expect(h.ui.state?.phase).toBe('preview')
    expect(h.state.writes).toEqual([])

    confirmPreview(h)
    expect(h.state.writes).toEqual(['```ts\na\n```\n'])
    expect(h.notify).toHaveBeenLastCalledWith('已修复 1 项（Ctrl+Z 可撤销）', 'info')
  })

  it('previews missing names as source edits, rejects a changed base and never falls back to sidecar writes', () => {
    const d = diag('CODE_MISSING_NAME', {}, undefined, 'c1', 'block:code:0')
    const markdown = '~~~js\na\n~~~\n'
    const title = '[代码 1 初始化](# "ic:code")\n\n'
    for (const scenario of ['apply','stale','unresolved']) {
      const h = createHarness({markdown,diagnostics:[d]})
      h.env.planCaptionName = (request,source) => scenario !== 'unresolved' && request.name === '初始化' && source === markdown
        ? [{start:0,before:'',after:title}] : undefined
      h.controller.startDiagnostic(d.id)
      h.ui.handlers?.onConfirm('初始化')
      expect(h.state.writes).toEqual([])
      if (scenario === 'unresolved') expect(h.ui.state?.phase).toBe('input')
      else {
        expect(h.ui.state).toMatchObject({phase:'preview',metadataOnly:false})
        expect(JSON.stringify(h.ui.state)).toContain('代码 1 初始化')
        if (scenario === 'stale') h.state.markdown += '正文'
        confirmPreview(h)
      }
      expect(h.state.writes).toEqual(scenario === 'apply' ? [title + markdown] : [])
      expect(h.state.captions).toEqual([])
    }
  })

  it('writes a code caption name through the caption service, never the Markdown', async () => {
    const d = diag('CODE_MISSING_NAME', {}, undefined, 'c1', 'block:code:0')
    const h = createHarness({
      markdown: '```js\na\n```\n',
      diagnostics: [d],
      onRecheck: (state) => { state.snapshot = snapshot([]) },
    })
    h.controller.startDiagnostic(d.id)
    h.ui.handlers?.onConfirm('初始化流程')
    expect(h.ui.state?.phase).toBe('preview')
    expect(h.state.writes).toEqual([])

    confirmPreview(h)
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(h.state.writes).toEqual([])
    expect(h.state.captions).toEqual([{
      kind: 'code',
      targetIdentity: 'block:code:0',
      name: '初始化流程',
      element: null,
    }])
    expect(h.notify).toHaveBeenLastCalledWith('已修复 1 项', 'info')
  })

  it('同类修复 applies every instance of the rule in ONE direct write', () => {
    const d1 = diag('EXCESSIVE_INTERNAL_BLANK_LINES', blankMeta, blankLocation, 'b1')
    const d2 = diag('EXCESSIVE_INTERNAL_BLANK_LINES', {
      firstBlankLine: 6, lastBlankLine: 8, actualBlankLines: 3, passMaxBlankLines: 1,
    }, { kind: 'source-range', startLine: 8, startColumn: 0 }, 'b2')
    const h = createHarness({
      markdown: '# A\n\n\n\n\nB\n\n\n\nC\n',
      diagnostics: [d1, d2],
      onRecheck: (state) => { state.snapshot = snapshot([]) },
    })
    h.controller.startRule('EXCESSIVE_INTERNAL_BLANK_LINES')
    expect(h.ui.state).toBeNull()
    expect(h.state.writes).toEqual(['# A\n\nB\n\nC\n'])
    expect(h.notify).toHaveBeenLastCalledWith('已修复 2 项（Ctrl+Z 可撤销）', 'info')
  })

  it('ignores a double submit while the caption write is in flight', async () => {
    const d = diag('TABLE_MISSING_NAME', {}, undefined, 't1', 'block:table:0')
    const h = createHarness({
      markdown: '| a |\n| - |\n',
      diagnostics: [d],
      onRecheck: (state) => { state.snapshot = snapshot([]) },
    })
    h.controller.startDiagnostic(d.id)
    h.ui.handlers?.onConfirm('接口表')
    confirmPreview(h)
    confirmPreview(h)
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(h.state.captions).toHaveLength(1)
  })

  it('keeps the input panel and shows the real blocker when the value is unusable', () => {
    const d = diag('CODE_MISSING_LANGUAGE', {}, { kind: 'block-node', blockKind: 'code', stableIdentity: 'block:code:3' })
    const h = createHarness({ markdown: '```\na\n```\n', diagnostics: [d] })
    h.controller.startDiagnostic(d.id)
    h.ui.handlers?.onConfirm('ts')
    expect(h.ui.state?.phase).toBe('input')
    expect(h.notify).not.toHaveBeenCalled()
  })
})

describe('fix controller — stale snapshot vs shifted editor buffer (L26 / line 12)', () => {
  it('re-locates by identity against the LIVE markdown and writes the correct repair', () => {
    const oldParagraph = Array.from({ length: 10 }, (_, i) => `旧段落第 ${i + 1} 行。`).join('\n')
    const oldMarkdown = `${oldParagraph}\n\n\n\n# 标题\n\n正文\n`
    const gap = analyzeInternalBlankLineGaps(oldMarkdown)[0]
    expect(gap).toBeDefined()

    const prefix = `## 新增节\n\n${Array.from({ length: 12 }, (_, i) => `新增内容第 ${i + 1} 行。`).join('\n')}\n\n`
    const newMarkdown = `${prefix}${oldMarkdown}`
    const fixed = `${prefix}${oldParagraph}\n\n# 标题\n\n正文\n`

    // Stale diagnostic: lines from the OLD revision; the editor buffer is NEW.
    const d = diag('EXCESSIVE_INTERNAL_BLANK_LINES', {
      firstBlankLine: 11, lastBlankLine: 12, actualBlankLines: 2, passMaxBlankLines: 1,
    }, blankLocation, 'stale-l26', internalBlankGapIdentity(gap))

    const h = createHarness({
      markdown: newMarkdown,
      diagnostics: [d],
      onRecheck: (state) => {
        state.markdown = fixed
        state.snapshot = snapshot([])
      },
    })
    h.controller.startDiagnostic(d.id)
    expect(h.state.writes).toEqual([fixed])
    expect(h.state.writes[0]).toContain('新增内容第 12 行。')
    expect(h.state.writes[0]).toContain('旧段落第 10 行。')
    expect(h.state.writes[0]).toContain('# 标题')
    expect(h.notify).toHaveBeenLastCalledWith('已修复 1 项（Ctrl+Z 可撤销）', 'info')
  })
})

describe('R06-02 — automatic re-diagnosis on a stale target', () => {
  it('rechecks but never transfers an explicit placeholder deletion to the replacement at the same offset', () => {
    const make = (rawToken: string, id: string) => diag('FIGURE_EMPTY_SOURCE', { rawToken, startLine: 0 }, {
      kind: 'source-range', startLine: 0, startColumn: 2, sourceStart: 2, sourceEnd: 2 + rawToken.length,
      sourceFingerprint: 'empty-source:2',
    }, id, 'empty-source:2')
    const old = make('![甲]()', 'old')
    const fresh = make('![乙]()', 'new')
    const h = createHarness({ markdown: '前 ![乙]() 后\n', diagnostics: [old], onRecheck: state => {
      state.snapshot = snapshot([fresh])
    } })
    h.controller.startDiagnostic(old.id)
    expect(h.state.snapshot.diagnostics).toEqual([fresh])
    expect(h.state.writes).toEqual([])
    h.controller.startDiagnostic(fresh.id)
    expect(h.state.writes).toEqual(['前 后\n'])
  })

  it('clicking REPAIR once refreshes diagnostics and fixes the re-bound target', () => {
    const markdown = '# 标题\n\n\n\n正文\n'
    const gap = analyzeInternalBlankLineGaps(markdown)[0]
    expect(gap).toBeDefined()
    const meta = {
      firstBlankLine: gap.firstBlankLine,
      lastBlankLine: gap.lastBlankLine,
      actualBlankLines: gap.actualBlankLines,
      passMaxBlankLines: 1,
      previousBlockKind: gap.previousBlockKind,
      nextBlockKind: gap.nextBlockKind,
    }
    const old = diag('EXCESSIVE_INTERNAL_BLANK_LINES', meta, blankLocation, 'old-stale', 'blank-gap:old>>gone')
    const fresh = diag('EXCESSIVE_INTERNAL_BLANK_LINES', meta, blankLocation, 'fresh-target', internalBlankGapIdentity(gap))

    let rechecks = 0
    const h = createHarness({
      markdown,
      diagnostics: [old],
      onRecheck: (state) => {
        rechecks++
        state.snapshot = rechecks === 1 ? snapshot([fresh]) : snapshot([])
      },
    })
    h.controller.startDiagnostic(old.id)
    expect(rechecks).toBeGreaterThanOrEqual(1)
    expect(h.state.writes).toEqual(['# 标题\n\n正文\n'])
    expect(h.notify).toHaveBeenLastCalledWith('已修复 1 项（Ctrl+Z 可撤销）', 'info')
  })

  it('does NOT retry infinitely or guess when multiple same-rule targets exist', () => {
    const markdown = 'P1\n\n\n\nP2\n\n\n\nP3\n'
    const gaps = analyzeInternalBlankLineGaps(markdown)
    expect(gaps.length).toBe(2)
    const old = diag('EXCESSIVE_INTERNAL_BLANK_LINES', {
      firstBlankLine: 1, lastBlankLine: 3, actualBlankLines: 3, passMaxBlankLines: 1,
      previousBlockKind: 'paragraph', nextBlockKind: 'paragraph',
    }, blankLocation, 'old-ambiguous', 'blank-gap:old>>gone')
    const fresh = gaps.map((g, i) => diag('EXCESSIVE_INTERNAL_BLANK_LINES', {
      firstBlankLine: g.firstBlankLine, lastBlankLine: g.lastBlankLine,
      actualBlankLines: g.actualBlankLines, passMaxBlankLines: 1,
      previousBlockKind: g.previousBlockKind, nextBlockKind: g.nextBlockKind,
    }, blankLocation, `fresh-${i}`, internalBlankGapIdentity(g)))

    let rechecks = 0
    const h = createHarness({
      markdown,
      diagnostics: [old],
      onRecheck: (state) => { rechecks++; state.snapshot = snapshot(fresh) },
    })
    h.controller.startDiagnostic(old.id)
    expect(rechecks).toBe(1)
    expect(h.state.writes).toHaveLength(0)
    expect(h.notify).toHaveBeenCalled()
  })
})

describe('R07-02 — start-time re-diagnosis against the CURRENT document', () => {
  function freshDiagnostic(markdown: string, id = 'fresh') {
    const gap = analyzeInternalBlankLineGaps(markdown)[0]
    return diag('EXCESSIVE_INTERNAL_BLANK_LINES', {
      firstBlankLine: gap.firstBlankLine,
      lastBlankLine: gap.lastBlankLine,
      actualBlankLines: gap.actualBlankLines,
      passMaxBlankLines: 1,
      previousBlockKind: gap.previousBlockKind,
      nextBlockKind: gap.nextBlockKind,
    }, blankLocation, id, internalBlankGapIdentity(gap))
  }

  it('a rule request continues on the refreshed list after ONE recheck', () => {
    const markdown = 'P1\n\n\n\nP2\n'
    let rechecks = 0
    const h = createHarness({
      markdown,
      diagnostics: [],
      // The live re-diagnosis parses the CURRENT markdown (a real recompute).
      onRecheck: (state) => {
        rechecks++
        const gaps = analyzeInternalBlankLineGaps(state.markdown)
        state.snapshot = snapshot(gaps.length === 0 ? [] : [freshDiagnostic(state.markdown)])
      },
    })
    h.controller.startRule('EXCESSIVE_INTERNAL_BLANK_LINES')
    expect(rechecks).toBeGreaterThanOrEqual(1)
    expect(h.state.writes).toEqual(['P1\n\nP2\n'])
  })

  it('when nothing remains, it refreshes the list and writes NOTHING', () => {
    let rechecks = 0
    const h = createHarness({
      markdown: 'P1\n\nP2\n',
      diagnostics: [],
      onRecheck: (state) => {
        rechecks++
        state.snapshot = snapshot([])
      },
    })
    h.controller.startDiagnostic('vanished-id')
    expect(rechecks).toBe(1)
    expect(h.state.writes).toHaveLength(0)
    expect(h.notify).toHaveBeenCalledWith(expect.stringContaining('检测列表已刷新'), 'error')
  })
})

describe('fix controller — heading ownership ledger repair', () => {
  it('reconciles the ledger WITHOUT writing Markdown and then re-checks', () => {
    const d = diag('HEADING_NUMBER_OWNERSHIP_CONFLICT')
    let rechecks = 0
    const h = createHarness({
      markdown: '# 文档\n\n## 系统设计\n',
      diagnostics: [d],
      onRecheck: (state) => {
        rechecks++
        state.snapshot = snapshot([])
      },
    })
    let repairs = 0
    h.env.repairHeadingOwnership = () => { repairs++; return true }

    h.controller.startDiagnostic(d.id)
    expect(repairs).toBe(1)
    expect(rechecks).toBe(1)
    expect(h.state.writes).toEqual([])
    expect(h.notify).toHaveBeenLastCalledWith('已修复 1 项', 'info')
  })

  it.each(['missing','failed'])('reports a ledger repair failure and applies nothing: %s', outcome => {
    const d = diag('HEADING_NUMBER_OWNERSHIP_CONFLICT')
    const h = createHarness({ markdown: '# 文档\n\n## 系统设计\n', diagnostics: [d] })
    if (outcome === 'failed') h.env.repairHeadingOwnership = () => false

    h.controller.startDiagnostic(d.id)
    expect(h.state.writes).toEqual([])
    expect(h.notify).toHaveBeenCalledWith(
      expect.stringContaining('编号归属记录修复失败'),
      'error',
    )
  })
})

describe('authorization belongs to one visible diagnostic preview', () => {
  it.each(['input', 'preview', 'revision'])('refuses to name a replacement object: %s', phase => {
    const d = diag('CODE_MISSING_NAME', {}, undefined, 'c1', 'block:code:0')
    const h = createHarness({ markdown: '~~~js\na\n~~~', diagnostics: [d] })
    h.controller.startDiagnostic(d.id)
    if (phase === 'input') h.state.markdown = '~~~js\nb\n~~~'
    h.ui.handlers?.onConfirm('name')
    if (phase === 'preview') h.state.markdown = '~~~js\nb\n~~~'
    if (phase === 'revision') h.state.snapshot = { ...h.state.snapshot, revision: 8, sourceRevision: 3 }
    confirmPreview(h)
    expect(h.state.captions).toEqual([])
    expect(h.state.writes).toEqual([])
    expect(h.controller.hasPendingRequest()).toBe(false)
  })

  it('ignores old input events after preview and never rechecks the next document on a late frame', async () => {
    const d = diag('CODE_MISSING_NAME', {}, undefined, 'c1', 'block:code:0')
    const recheck = vi.fn()
    const h = createHarness({ markdown: '~~~js\na\n~~~', diagnostics: [d], onRecheck: recheck })
    h.controller.startDiagnostic(d.id)
    const input = h.ui.handlers!
    input.onConfirm('approved')
    input.onInput?.('stale')
    confirmPreview(h)
    h.state.docKey = 'doc:other'
    await new Promise(resolve => setTimeout(resolve, 35))
    expect(h.state.captions.map(request => request.name)).toEqual(['approved'])
    expect(recheck).toHaveBeenCalledTimes(1)
    expect(h.controller.hasPendingRequest()).toBe(false)
  })
})

it.each(['selected', 'theme', 'stale'])('confirms only the selected live bold ranges: %s', scenario => {
  const rows = ['# **甲**', '## __乙__', '## **丙**']
  const markdown = rows.join('\r\n') + '\r\n\r\n正文 **保留**\r\n'
  const diagnostics = rows.map((boldBefore, i) => {
    const element = document.createElement(i ? 'h2' : 'h1')
    element.style.fontWeight = '700'
    element.innerHTML = '<strong>' + ['甲', '乙', '丙'][i] + '</strong>'
    document.body.append(element)
    return { ...diag('HEADING_REDUNDANT_BOLD', {
      headingLevel: i ? 2 : 1, headingLine: i, boldBefore, boldCount: 1,
    }, undefined, 'row' + i), locator: { kind: 'heading' as const, targetElement: element } }
  })
  const h = createHarness({ markdown, diagnostics, onRecheck: s => { s.snapshot = snapshot([diagnostics[1]]) } })
  const host = document.createElement('div')
  h.ui.renderFixPanel = (state, handlers) => host.replaceChildren(buildFixPanel(state, handlers))
  document.body.append(host)
  h.controller.startDiagnostic('row0')
  host.querySelector<HTMLButtonElement>('button.is-link')!.click()
  expect(h.state.writes).toEqual([])
  expect(host.querySelectorAll('input')).toHaveLength(3)
  host.querySelectorAll('input')[1].click()
  if (scenario === 'theme') diagnostics[0].locator.targetElement.style.fontWeight = '400'
  if (scenario === 'stale') h.state.markdown += 'new'
  host.querySelector<HTMLButtonElement>('button.is-primary')!.click()
  expect(h.state.writes).toEqual(scenario === 'selected' ? ['# 甲\r\n## __乙__\r\n## 丙\r\n\r\n正文 **保留**\r\n'] : [])
  host.remove()
  for (const d of diagnostics) d.locator.targetElement.remove()
})

it('requires a new explicit confirmation when the visible panel expands one fix into two', () => {
  const diagnostics = [0, 1].map(i => diag('CODE_MISSING_LANGUAGE', {}, {
    kind: 'block-node', blockKind: 'code', stableIdentity: 'block:code:' + i,
  }, 'code' + i, 'block:code:' + i))
  const h = createHarness({ markdown: '~~~\na\n~~~\n\n~~~\nb\n~~~\n', diagnostics,
    onRecheck: state => { state.snapshot = snapshot([]) } })
  // Exercise the real protection boundary: a mock setter would hide PROTECTED_SOURCE.
  h.env.applyMarkdown = (next, before, fenceLanguages) => {
    const lease = { key: h.state.docKey, renderer: 'test', editor: {}, generation: 1, revision: 1, markdown: before }
    commitSource(lease, 'diagnostic', next, {
      read: () => ({ ...lease, markdown: h.state.markdown }), authorized: () => !h.state.locked, fenceLanguages,
      write: text => { h.state.writes.push(text); h.state.markdown = text },
    })
    return { ok: true }
  }
  const host = document.createElement('div')
  h.ui.renderFixPanel = (state, handlers) => host.replaceChildren(buildFixPanel(state, handlers))
  h.ui.closeFixPanel = () => host.replaceChildren()
  h.controller.startDiagnostic('code0')
  const input = host.querySelector('input')!
  input.value = 'ts'
  input.dispatchEvent(new Event('input'))
  const confirm = () => host.querySelector<HTMLButtonElement>('button.is-primary')!
  confirm().click()
  expect(host.querySelector('[class$="__hunk-loc"]')?.textContent).toBe('L1')
  expect(Array.from(host.querySelectorAll('code'), node => node.textContent)).toEqual(['- ~~~', '+ ~~~ts'])
  const single = confirm()
  host.querySelector<HTMLButtonElement>('button.is-link')!.click()
  expect(h.state.writes).toEqual([])
  single.click()
  expect(h.state.writes).toEqual([])
  expect(Array.from(host.querySelectorAll('[class$="__hunk-loc"]'), node => node.textContent)).toEqual(['L1', 'L5'])
  expect(confirm().textContent).toBe('确认修复')
  confirm().click()
  expect(h.state.writes).toEqual(['~~~ts\na\n~~~\n\n~~~ts\nb\n~~~\n'])
})

it('keeps a formula byte-exact without blocking an unrelated safe repair in the same batch', () => {
  const formula = diag('FORMULA_SINGLE_LINE_BLOCK', { lineNumber: 0 }, { kind: 'source-range', startLine: 1, startColumn: 0 }, 'formula')
  const list = diag('LIST_EMPTY_ITEM', { lineNumber: 2 }, { kind: 'source-range', startLine: 3, startColumn: 0 }, 'list')
  const h = createHarness({ markdown: '$$  x+1  $$\r\n\r\n- \r\n- keep\r\n', diagnostics: [formula, list],
    onRecheck: state => { state.snapshot = snapshot([formula]) } })
  h.controller.startDiagnostic('formula')
  expect(h.state.writes).toEqual([])
  h.controller.startAllAuto()
  expect(h.state.writes).toEqual(['$$  x+1  $$\r\n\r\n- keep\r\n'])
})

it.each(['2:0', '1:2', null])('rejects a stale confirmation when the same bytes return under a new editor version %s', version => {
  const d = diag('CODE_MISSING_LANGUAGE', {}, { kind: 'block-node', blockKind: 'code', stableIdentity: 'block:code:0' })
  const h = createHarness({ markdown: '~~~\na\n~~~\n', diagnostics: [d] })
  let current: string | null = '1:0'
  h.env.getSourceVersion = () => current
  h.controller.startDiagnostic(d.id)
  h.ui.handlers?.onConfirm('ts')
  expect(h.ui.state?.phase).toBe('preview')
  current = version
  confirmPreview(h)
  expect(h.state.writes).toEqual([])
  expect(h.controller.hasPendingRequest()).toBe(false)
})
