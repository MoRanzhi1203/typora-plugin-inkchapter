// @vitest-environment jsdom
/**
 * PA-FENCE-01 — HeadingLevelRangeEnforcer must never rewrite heading-looking
 * lines that live inside fenced code blocks.
 *
 * Typora renders ``` ~~~ ``` fenced blocks exactly like ``` ``` ``` blocks, but
 * the enforcer only recognized backtick fences, so a `##### x` line inside a
 * `~~~` block was escaped to `\#\#\#\#\# x` and the user's Markdown was
 * silently corrupted when a max heading level (< 6) was configured.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { HeadingNumberingService } from './heading-numbering-service'
vi.mock('@typora-community-plugin/core', () => ({ Notice: vi.fn() }))
import { HeadingLevelRangeEnforcer, preserveBlockedAtxHeadingAsText } from './heading-level-range-enforcer'

function makeWriteWithH5(): HTMLElement {
  const write = document.createElement('div')
  write.id = 'write'
  const h5 = document.createElement('h5')
  h5.textContent = '真标题'
  write.appendChild(h5)
  document.body.appendChild(write)
  return write
}

interface Harness {
  enforcer: HeadingLevelRangeEnforcer
  reloaded: string[]
  notices: string[]
  setMarkdown: (markdown: string) => void
  setMaxLevel: (level: 4 | 5 | 6) => void
  advanceDocumentEpoch: () => void
}

function makeHarness(markdown: string): Harness {
  const reloaded: string[] = []
  const notices: string[] = []
  let currentMarkdown = markdown
  let maxLevel: 4 | 5 | 6 = 4
  let documentEpoch = 1
  const enforcer = new HeadingLevelRangeEnforcer({
    getEffectiveMaxLevel: () => maxLevel,
    getDocumentEpoch: () => documentEpoch,
    getMarkdown: () => currentMarkdown,
    reloadContent: (md: string) => { reloaded.push(md) },
    showNotice: (m: string) => { notices.push(m) },
  })
  return {
    enforcer,
    reloaded,
    notices,
    setMarkdown: markdown => { currentMarkdown = markdown },
    setMaxLevel: level => { maxLevel = level },
    advanceDocumentEpoch: () => { documentEpoch++ },
  }
}

beforeEach(() => {
  document.body.innerHTML = ''
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('PA-FENCE-01 fenced code is never rewritten', () => {
  it('keeps heading-looking lines inside a ~~~ fence intact', () => {
    makeWriteWithH5()
    const md = [
      '# 第一章',
      '',
      '~~~',
      '##### 代码块里的内容',
      '~~~',
      '',
      '正文段落',
    ].join('\n')
    const h = makeHarness(md)
    h.enforcer.enforceAfterMutation('', [document.querySelector('h5')!])
    vi.advanceTimersByTime(500)
    // Nothing outside a fence needs fixing → the document is never rewritten.
    expect(h.reloaded).toHaveLength(0)
  })

  it('keeps heading-looking lines inside a ``` fence intact', () => {
    makeWriteWithH5()
    const md = ['# 第一章', '```md', '##### 示例标题', '```', ''].join('\n')
    const h = makeHarness(md)
    h.enforcer.enforceAfterMutation('', [document.querySelector('h5')!])
    vi.advanceTimersByTime(500)
    expect(h.reloaded).toHaveLength(0)
  })

  it('still escapes a REAL out-of-range heading outside the fence', () => {
    makeWriteWithH5()
    const md = ['# 第一章', '', '~~~', '##### 代码里的', '~~~', '', '##### 真标题', ''].join('\n')
    const h = makeHarness(md)
    h.enforcer.enforceAfterMutation('', [document.querySelector('h5')!])
    vi.advanceTimersByTime(500)
    const out = h.reloaded[0]
    expect(out).toContain('##### 代码里的')
    expect(out).toContain('\\#\\#\\#\\#\\# 真标题')
  })

  it('treats an unclosed fence as protected to the end of the document', () => {
    makeWriteWithH5()
    const md = ['# 第一章', '', '~~~', '##### 未闭合', '##### 后续内容'].join('\n')
    const h = makeHarness(md)
    h.enforcer.enforceAfterMutation('', [document.querySelector('h5')!])
    vi.advanceTimersByTime(500)
    expect(h.reloaded).toHaveLength(0)
  })

  it('keeps heading-looking lines inside an HTML block intact', () => {
    makeWriteWithH5()
    const md = ['# 第一章', '', '<div>', '##### html 内', '</div>', '', '##### 真标题', ''].join('\n')
    const h = makeHarness(md)
    h.enforcer.enforceAfterMutation('', [document.querySelector('h5')!])
    vi.advanceTimersByTime(500)
    const out = h.reloaded[0]
    expect(out).toContain('##### html 内')
    expect(out).toContain('\\#\\#\\#\\#\\# 真标题')
  })

  it('keeps heading-looking lines inside a $$ display-math block intact', () => {
    makeWriteWithH5()
    const md = ['# 第一章', '', '$$', '##### 公式内', '$$', '', '##### 真标题', ''].join('\n')
    const h = makeHarness(md)
    h.enforcer.enforceAfterMutation('', [document.querySelector('h5')!])
    vi.advanceTimersByTime(500)
    const out = h.reloaded[0]
    expect(out).toContain('##### 公式内')
    expect(out).toContain('\\#\\#\\#\\#\\# 真标题')
  })

  it('keeps single-line HTML comments and single-line $$ math intact', () => {
    makeWriteWithH5()
    const md = ['# 第一章', '<!-- ##### 注释 -->', '$$ ##### 单行公式 $$', ''].join('\n')
    const h = makeHarness(md)
    h.enforcer.enforceAfterMutation('', [document.querySelector('h5')!])
    vi.advanceTimersByTime(500)
    expect(h.reloaded).toHaveLength(0)
  })
})

describe('PA-FENCE-02 paste path shares the same fence recognition', () => {
  it('does not rewrite ~~~ fenced content after paste', () => {
    makeWriteWithH5()
    const md = ['~~~', '##### 粘贴进来的代码', '~~~', '##### 粘贴进来的标题'].join('\n')
    const h = makeHarness(md)
    h.enforcer.enforceAfterPaste('')
    vi.advanceTimersByTime(500)
    const out = h.reloaded[0]
    expect(out).toContain('##### 粘贴进来的代码')
    expect(out).toContain('\\#\\#\\#\\#\\# 粘贴进来的标题')
    expect(h.notices).toHaveLength(1)
  })
})

describe('P0 delayed heading writes stay bound to the scheduling document', () => {
  it('cancels a pending mutation correction after the active document changes', () => {
    makeWriteWithH5()
    const h = makeHarness(['# old document', '##### old title'].join('\n'))
    h.enforcer.enforceAfterMutation('', [document.querySelector('h5')!])

    h.advanceDocumentEpoch()
    h.setMaxLevel(6)
    h.setMarkdown(['# new document', '##### valid H5 title'].join('\n'))
    vi.advanceTimersByTime(100)

    expect(h.reloaded).toHaveLength(0)
  })

  it('cancels a pending paste correction after the active document changes', () => {
    makeWriteWithH5()
    const h = makeHarness(['# old document', '##### pasted title'].join('\n'))
    h.enforcer.enforceAfterPaste('')

    h.advanceDocumentEpoch()
    h.setMaxLevel(6)
    h.setMarkdown(['# new document', '##### valid H5 title'].join('\n'))
    vi.advanceTimersByTime(120)

    expect(h.reloaded).toHaveLength(0)
  })

  it('uses the current heading range when settings change before correction runs', () => {
    makeWriteWithH5()
    const h = makeHarness(['# document', '##### valid H5 title'].join('\n'))
    h.enforcer.enforceAfterMutation('', [document.querySelector('h5')!])

    h.setMaxLevel(6)
    vi.advanceTimersByTime(100)

    expect(h.reloaded).toHaveLength(0)
  })
})

describe('preserveBlockedAtxHeadingAsText contract', () => {
  it('escapes the exact hash count and preserves the text', () => {
    expect(preserveBlockedAtxHeadingAsText('##### H5 标题', 5)).toBe('\\#\\#\\#\\#\\# H5 标题')
  })

  it('is idempotent for already escaped lines', () => {
    const once = preserveBlockedAtxHeadingAsText('##### H5 标题', 5)
    expect(preserveBlockedAtxHeadingAsText(once, 5)).toBe(once)
  })

  it('leaves non-matching levels alone', () => {
    expect(preserveBlockedAtxHeadingAsText('### H3 标题', 5)).toBe('### H3 标题')
  })
})

describe('paste listener through delayed heading correction', () => {
  it.each(['switch-before-timer','same-path-reopen','switch-without-event','edit-undo','refused','mixed-eol','cr-only','native-paste'])(
    'only corrects the post-paste document: %s', scenario => {
      const root = makeWriteWithH5()
      let epoch = 1, revision = 0, key = 'a.md'
      let text = '# initial'
      const writes: string[] = []
      const ctx = {
        getDocumentEpoch: () => epoch,
        getDocumentBinding: () => ({ editorPath: key, activePath: key, mismatch: false }),
        getSourceRevision: () => revision,
      }
      const enforcer = new HeadingLevelRangeEnforcer({
        ...ctx, getEffectiveMaxLevel: () => 4, getMarkdown: () => text,
        reloadContent: next => {
          if (scenario === 'refused') throw Error('SOURCE_DISK_CONFLICT')
          writes.push(next)
        }, showNotice: vi.fn(),
      })
      const service = Object.assign(Object.create(HeadingNumberingService.prototype), {
        ctx, levelRangeEnforcer: enforcer, store: { add: vi.fn() }, pasteListenerTimer: null, requestRefresh: vi.fn(),
      })
      service.attachPasteListener(root)
      root.dispatchEvent(new Event('paste'))
      revision++
      text = '# Title\r\n~~~~\r##### literal\r~~~~\n##### live\r'
      if (scenario === 'cr-only') text = text.replace(/\r\n|\n/g, '\r')
      if (scenario === 'native-paste' || scenario === 'refused' || scenario === 'edit-undo') text = text.replace(/\r\n|\r/g, '\n')
      if (scenario === 'switch-before-timer') { key = 'b.md'; epoch++; text = '##### other' }
      if (scenario === 'same-path-reopen') { epoch++; text = '##### reopened' }
      if (scenario === 'switch-without-event') { key = 'b.md'; text = '##### other' }
      vi.advanceTimersByTime(55)
      if (scenario === 'edit-undo') revision += 2
      vi.advanceTimersByTime(150)
      const live = ['mixed-eol','cr-only','native-paste'].includes(scenario)
      expect(writes).toEqual(live ? [text.replace('##### live', '\\#\\#\\#\\#\\# live')] : [])
      enforcer.dispose()
    },
  )
})

describe('post-hoc enforcement owns only the newly created headings', () => {
  it.each(['plain', 'no-op', 'title-edit', 'fenced', 'duplicate', 'normal', 'stale', 'release'])('guards the paste delta: %s', scenario => {
    const root = makeWriteWithH5()
    const before = '##### existing\r\n\r\nbody\r\n'
    const h = makeHarness(before)
    let release = () => {}
    const service = Object.assign(Object.create(HeadingNumberingService.prototype), {
      levelRangeEnforcer: h.enforcer, pasteListenerTimer: null, requestRefresh: vi.fn(),
      editorRootDisposables: { add(fn: () => void) { release = fn } },
    })
    service.attachPasteListener(root)
    root.dispatchEvent(new Event('paste'))
    const after = scenario === 'title-edit' ? before.replace('existing', 'existing more') : before + (
      scenario === 'plain' ? 'ordinary' : scenario === 'no-op' ? '' : scenario === 'fenced' ? '~~~\n##### literal\n~~~' :
      scenario === 'duplicate' ? '##### existing' : '##### new')
    h.setMarkdown(after)
    vi.advanceTimersByTime(55)
    if (scenario === 'stale') h.setMarkdown(after + '\n##### later')
    if (scenario === 'release') release()
    vi.advanceTimersByTime(180)
    expect(h.reloaded).toEqual(scenario === 'normal' ? [before + '\\#\\#\\#\\#\\# new'] : [])
    expect(h.notices).toHaveLength(scenario === 'normal' ? 1 : 0)
    release()
  })

  it('only corrects a live added node with matching level and text', () => {
    const root = makeWriteWithH5()
    const old = '##### 真标题\n'
    const h = makeHarness(old + '##### fresh')
    const added = document.createElement('h5')
    added.textContent = 'fresh'
    root.append(added)
    h.enforcer.enforceAfterMutation(old, [added])
    added.remove()
    vi.advanceTimersByTime(100)
    expect(h.reloaded).toEqual([])
    root.append(added)
    h.enforcer.enforceAfterMutation(old, [added])
    vi.advanceTimersByTime(100)
    expect(h.reloaded).toEqual([old + '\\#\\#\\#\\#\\# fresh'])
  })
})
