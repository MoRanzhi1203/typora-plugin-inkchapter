// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { CaptionService, classifyCaptionMutationBatch, classifyEditorMutationBatch, type CaptionServiceContext } from './caption-service'
import { setCaptionVaultRootForTesting, clearCaptionVaultRootForTesting, saveCaptionStore } from './caption-store'
import { DEFAULT_CAPTION_SETTINGS, type CaptionSettings } from './caption-system'
import { readImageAlt } from './figure-alt-binding'
import { hashText } from './paragraph-layout-store'
import { buildHeadingNumberingSnapshotForRevision } from './heading-numbering-snapshot'
import { ensureMathJaxRenderInputHook, isMathJaxRenderInputHookInstalled, uninstallMathJaxRenderInputHook } from './mathjax-render-input-hook'
import { DEFAULT_SETTINGS } from '../settings/default-settings'
import { DEFAULT_OBJECT_NUMBERING_CONFIG } from './object-numbering-engine'

const TEST_VAULT = (() => {
  const dir = path.join(os.tmpdir(), `inkchapter-caption-svc-${Date.now()}`)
  fs.mkdirSync(dir, { recursive: true })
  return dir
})()

function cleanStore(): void {
  const dir = path.join(TEST_VAULT, '.typora', 'inkchapter', 'captions')
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f))
  }
}

function makeRoot(): HTMLElement {
  const root = document.createElement('div')
  root.id = 'write'
  document.body.appendChild(root)
  return root
}

function addTable(root: HTMLElement, text = 'cell'): HTMLElement {
  const t = document.createElement('table')
  const tr = document.createElement('tr')
  const td = document.createElement('td')
  td.textContent = text
  tr.appendChild(td)
  t.appendChild(tr)
  root.appendChild(t)
  return t
}

function addImage(root: HTMLElement, src = 'a.png'): HTMLElement {
  const p = document.createElement('p')
  const im = document.createElement('img')
  im.setAttribute('src', src)
  p.appendChild(im)
  root.appendChild(p)
  return im
}

function addCode(root: HTMLElement, text = 'console.log(1)'): HTMLElement {
  const pre = document.createElement('pre')
  pre.classList.add('md-fences')
  const c = document.createElement('code')
  c.textContent = text
  pre.appendChild(c)
  root.appendChild(pre)
  return pre
}

function markdownFromRoot(root: HTMLElement): string {
  const lines: string[] = []
  root.querySelectorAll('img').forEach(img => {
    const alt = img.getAttribute('alt') ?? ''
    const src = img.getAttribute('src') ?? ''
    lines.push(`![${alt}](${src})`)
  })
  return lines.join('\n\n')
}

function createMarkdownState(root: HTMLElement): { getMarkdown: () => string; reload: (md: string) => void } {
  let md = markdownFromRoot(root)
  return {
    getMarkdown: () => md,
    reload: (newMd: string) => {
      md = newMd
      // Simulate Typora re-render: sync img alt from markdown source (by occurrence).
      const seen = new Map<string, number>()
      root.querySelectorAll('img').forEach(img => {
        const src = img.getAttribute('src') ?? ''
        const occ = (seen.get(src) ?? 0) + 1
        seen.set(src, occ)
        img.setAttribute('alt', readImageAlt(md, src, occ) ?? '')
      })
    },
  }
}

function testFrame(docKey: string): import('./canonical-heading-frame').CanonicalHeadingFrame {
  return {
    documentKey: docKey,
    semanticRevision: 1,
    editorStructureEpoch: 1,
    frameGeneration: 1,
    semanticFingerprint: 'test-semantic',
    frameFingerprint: 'test-frame',
    entries: [],
    entryByIdentity: new Map(),
  }
}

function flushScheduler(svc: CaptionService): void {
  // Phase 7R.3.9R: rehydrate-empty/document-open are scheduled via the coalescing
  // scheduler (microtask). Tests assert synchronously, so flush the pending
  // reconcile before returning from createService.
  ;(svc as unknown as { reconcileScheduler: { flushNow(): boolean } }).reconcileScheduler.flushNow()
}

function createService(root: HTMLElement, docKey: string, getSourceCaptionNames?: CaptionServiceContext['getSourceCaptionNames']): CaptionService {
  const md = createMarkdownState(root)
  const ctx: CaptionServiceContext = {
    vaultRoot: TEST_VAULT,
    getSourceCaptionNames,
    getActiveFilePath: () => `/vault/${docKey}.md`,
    getDocumentKey: () => docKey,
    getEditorRoot: () => root,
    getHeadingNumberingSnapshot: () => buildHeadingNumberingSnapshotForRevision([], DEFAULT_SETTINGS.headingNumberingScopes!.globalDefault, undefined, undefined, 1, docKey),
    getCanonicalHeadingFrame: () => testFrame(docKey),
    getMarkdown: md.getMarkdown,
    reloadContent: md.reload,
  }
  const svc = new CaptionService(ctx)
  svc.start()
  flushScheduler(svc)
  return svc
}

function createServiceWithMarkdown(root: HTMLElement, docKey: string): { svc: CaptionService; getMarkdown: () => string } {
  const md = createMarkdownState(root)
  const ctx: CaptionServiceContext = {
    vaultRoot: TEST_VAULT,
    getActiveFilePath: () => `/vault/${docKey}.md`,
    getDocumentKey: () => docKey,
    getEditorRoot: () => root,
    getHeadingNumberingSnapshot: () => buildHeadingNumberingSnapshotForRevision([], DEFAULT_SETTINGS.headingNumberingScopes!.globalDefault, undefined, undefined, 1, docKey),
    getCanonicalHeadingFrame: () => testFrame(docKey),
    getMarkdown: md.getMarkdown,
    reloadContent: md.reload,
  }
  const svc = new CaptionService(ctx)
  svc.start()
  flushScheduler(svc)
  return { svc, getMarkdown: md.getMarkdown }
}

function captionEls(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('.inkchapter-caption'))
}

it.each(['', [
  '---', 'title: "$$yaml$$"', '---', '', '示例 `$$inline$$`', '\\$$escaped$$', '    $$indented$$',
  '<!--', '$$comment$$', '-->', '<pre>', '$$literal$$', '</pre>', '~~~md', '$$fenced$$', '~~~', ''
].join('\r\n')])('reopens a numbered copy without counting literal examples, duplicating numbers or hiding a sibling (%#)', prefix => {
  const root = makeRoot()
  const host = '<div class="md-math-block"><mjx-container></mjx-container></div>'
  root.innerHTML = host + '<p>（1）</p>' + host
  const svc = new CaptionService({
    vaultRoot: TEST_VAULT, getActiveFilePath: () => '/vault/copy.md', getDocumentKey: () => 'copy',
    getEditorRoot: () => root, getMarkdown: () => prefix + '$$\r\nx\r\n$$\r\n\r\n（1）\r\n\r\n$$\r\nx\r\n$$',
    getCanonicalHeadingFrame: () => testFrame('copy'),
    getHeadingNumberingSnapshot: () => buildHeadingNumberingSnapshotForRevision([], DEFAULT_SETTINGS.headingNumberingScopes!.globalDefault, undefined, undefined, 1, 'copy'),
  })
  try {
    svc.start()
    svc.applyFormulaSettings({ ...DEFAULT_OBJECT_NUMBERING_CONFIG.formula, enabled: true, formulaMode: 'inkchapter', preset: 'global' })
    flushScheduler(svc)
    expect(root.textContent).toBe('（1）(2)')
  } finally { svc.dispose(); root.remove() }
})

it('keeps an authored MathJax tag as the only label and counts the next formula after repaint', async () => {
  const root = makeRoot()
  const tex = String.raw`x+y=1\tag{T-7}`
  const markdown = ['$$', tex, '$$', '', '$$', 'x % \\tag{comment}', '$$'].join('\n')
  root.innerHTML = '<div cid="n1" class="md-math-block"><mjx-container>(T-7)</mjx-container></div>' +
    '<div cid="n2" class="md-math-block"><mjx-container></mjx-container></div>'
  const svc = new CaptionService({
    vaultRoot: TEST_VAULT, getActiveFilePath: () => '/vault/mix.md', getDocumentKey: () => 'mix',
    getEditorRoot: () => root, getMarkdown: () => markdown, getCanonicalHeadingFrame: () => testFrame('mix'),
    getHeadingNumberingSnapshot: () => buildHeadingNumberingSnapshotForRevision([], DEFAULT_SETTINGS.headingNumberingScopes!.globalDefault, undefined, undefined, 1, 'mix'),
  })
  try {
    svc.start()
    svc.applyFormulaSettings({ ...DEFAULT_OBJECT_NUMBERING_CONFIG.formula, enabled: true, formulaMode: 'inkchapter', preset: 'global' })
    flushScheduler(svc)
    expect(root.textContent).toBe('(T-7)(2)')
    expect(svc.formulaImageExportLabel('n1', tex)).toBeNull()
    root.querySelector('mjx-container')!.textContent = '(T-7)'
    await Promise.resolve()
    expect(root.textContent).toBe('(T-7)(2)')
    expect(svc.formulaDocxExportPlans()).toHaveLength(2)
  } finally { svc.dispose(); root.remove() }
})

it('restores local formula presentation after renderer loss without reusing a stale document plan', async () => {
  const root = makeRoot()
  let key = 'projection-a'
  const markdown = ['```js', 'let a', '```', '$$', 'x', '$$', '', '$$', 'x', '$$'].join('\r\n')
  root.innerHTML = '<div class="md-math-block"><mjx-container></mjx-container></div>'.repeat(2)
  const svc = new CaptionService({
    vaultRoot: TEST_VAULT, getActiveFilePath: () => `/vault/${key}.md`, getDocumentKey: () => key,
    getEditorRoot: () => root, getMarkdown: () => markdown, getCanonicalHeadingFrame: () => testFrame(key),
    getHeadingNumberingSnapshot: () => buildHeadingNumberingSnapshotForRevision([], DEFAULT_SETTINGS.headingNumberingScopes!.globalDefault, undefined, undefined, 1, key),
  })
  const labels = () => Array.from(root.querySelectorAll('[data-inkchapter-formula-number]'), el => el.textContent)
  try {
    svc.start()
    svc.applyFormulaSettings({ ...DEFAULT_OBJECT_NUMBERING_CONFIG.formula, enabled: true, formulaMode: 'inkchapter', preset: 'global' })
    flushScheduler(svc)
    expect(labels()).toEqual(['(1)', '(2)'])
    const [first, second] = Array.from(root.children)
    first.setAttribute('cid', 'n12')
    expect(svc.formulaImageExportLabel('n12', 'x')).toBe('(1)')
    expect(svc.formulaImageExportLabel('n12', 'changed')).toBeNull()
    expect(svc.formulaImageExportLabel('other', 'x')).toBeNull()
    const secondLabel = second.lastChild
    for (let i = 0; i < 20; i++) {
      first.replaceChildren(document.createElement('mjx-container'))
      await Promise.resolve()
      expect(labels()).toEqual(['(1)', '(2)'])
      expect(second.lastChild).toBe(secondLabel)
    }
    key = 'projection-b'
    expect(svc.formulaImageExportLabel('n12', 'x')).toBeNull()
    first.replaceChildren()
    await Promise.resolve()
    expect(first.querySelector('[data-inkchapter-formula-number]')).toBeNull()
  } finally { svc.dispose(); root.remove() }
  expect(labels()).toEqual([])
})

/** P0-1 — code captions live on the PRE; every caption host carries the marker. */
function captionHosts(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[data-inkchapter-caption]'))
}

function captionText(el: HTMLElement): string {
  return el.getAttribute('data-inkchapter-caption-label') ?? el.textContent ?? ''
}

let services: CaptionService[] = []

beforeEach(() => {
  document.body.innerHTML = ''
  cleanStore()
  setCaptionVaultRootForTesting(TEST_VAULT)
  services = []
})

afterEach(() => {
  for (const s of services) s.dispose()
  services = []
  clearCaptionVaultRootForTesting()
})

describe('CaptionService orchestration', () => {
  it('takes one figure name snapshot per scan, respecting repeated sources and changed captions', () => {
    const root = makeRoot()
    root.innerHTML = '<p><img src="a.png" alt="甲"></p><p><img src="a.png" alt="乙"></p>'
    const [a, b] = Array.from(root.querySelectorAll('img'))
    let reads = 0
    const svc = createService(root, 'scan', () => {
      reads++
      return [{ type: 'figure', ordinal: 1, explicit: true, title: '第二题名' }]
    })
    services.push(svc)
    reads = 0
    const first = svc.figureNameReader()
    expect([first(a), first(b)]).toEqual(['甲', '第二题名'])
    expect(reads).toBe(1)
    a.alt = '新名'
    const next = svc.figureNameReader()
    expect([next(a), next(b)]).toEqual(['新名', '第二题名'])
    expect(reads).toBe(2)
  })

  it('renders partial saved caption settings without replacing intentional empty prefixes or disabled types', () => {
    const root = makeRoot()
    addTable(root); addImage(root); addCode(root)
    const svc = createService(root, 'partial')
    try {
      const partial = { schemaVersion: 1, types: {
        table: { enabled: true }, figure: { enabled: true, prefix: '' }, code: { enabled: false },
      } } as CaptionSettings
      svc.applySettings(partial)
      flushScheduler(svc)
      expect(captionEls(root).map(el => el.textContent)).toEqual(['表 1', '1'])
      expect(svc.getSettings().types.table.position).toBe('above')
      expect(partial.types.table).toEqual({ enabled: true })
    } finally { svc.dispose(); root.remove() }
  })

  it('keeps the last figure caption above Typora’s new typing line without disturbing the caret', async () => {
    const root = makeRoot()
    const image = addImage(root)
    const svc = createService(root, 'trailing-figure')
    services.push(svc)
    // Let the initial render and its observer delivery settle before the click.
    await new Promise(resolve => setTimeout(resolve, 0))
    const [caption] = captionEls(root)
    const line = document.createElement('p')
    line.className = 'md-end-block md-p unholdable md-focus'
    line.setAttribute('contenteditable', 'true')
    caption.before(line)
    window.getSelection()!.collapse(line, 0)
    await Promise.resolve()
    expect(image.parentElement!.nextElementSibling).toBe(caption)
    expect(root.lastElementChild).toBe(line)
    expect(window.getSelection()!.anchorNode).toBe(line)
    line.textContent = '继续写作'
    await Promise.resolve()
    expect(captionEls(root)).toEqual([caption])
    expect(line.textContent).toBe('继续写作')
  })

  it('sets table/figure/code captions with independent numbering and positions', () => {
    const root = makeRoot()
    const tb = addTable(root)
    const im = addImage(root)
    const cd = addCode(root)
    const svc = createService(root, 'doc-a')
    services.push(svc)

    const tableTarget = svc.resolveTargetForElement(tb)!
    const figureTarget = svc.resolveTargetForElement(im)!
    const codeTarget = svc.resolveTargetForElement(cd)!

    svc.setCaption('table', tableTarget, '实验结果')
    svc.setCaption('figure', figureTarget, '系统架构')
    svc.setCaption('code', codeTarget, '初始化逻辑')

    const hosts = captionHosts(root)
    const text = hosts.map(captionText)
    expect(text).toContain('表 1 实验结果')
    expect(text).toContain('图 1 系统架构')
    expect(text).toContain('代码 1 初始化逻辑')

    // Position: table caption before table, figure caption after image <p>.
    const els = captionEls(root)
    const tableCaption = els.find(e => e.textContent!.startsWith('表'))!
    const figureCaption = els.find(e => e.textContent!.startsWith('图'))!
    expect(tableCaption.nextElementSibling).toBe(tb)
    expect(figureCaption.previousElementSibling).toBe(im.closest('p'))
    // Code caption is hosted ON the code block itself (no sibling DIV).
    expect(cd.getAttribute('data-inkchapter-caption')).toBe('true')
    expect(cd.getAttribute('data-inkchapter-caption-type')).toBe('code')
  })

  it('all enabled live targets participate; unnamed targets get number-only caption', () => {
    const root = makeRoot()
    const im1 = addImage(root, '1.png')
    const im2 = addImage(root, '2.png')
    const im3 = addImage(root, '3.png')
    const svc = createService(root, 'doc-a')
    services.push(svc)

    // Name only the 2nd and 3rd images; the 1st stays unnamed.
    svc.setCaption('figure', svc.resolveTargetForElement(im2)!, 'B')
    svc.setCaption('figure', svc.resolveTargetForElement(im3)!, 'C')

    const texts = captionEls(root).map(e => e.textContent)
    expect(texts).toEqual(['图 1', '图 2 B', '图 3 C'])
    void im1
  })

  it('counts objects that already carry a source caption (图 1-2, never 图 1-1)', () => {
    const root = makeRoot()
    addImage(root, '1.png')
    addImage(root, '2.png')
    addImage(root, '3.png')
    const docKey = 'doc-chapter'
    const settings = DEFAULT_SETTINGS.headingNumberingScopes!.globalDefault
    const snapshot = buildHeadingNumberingSnapshotForRevision([
      { key: 'ch1', level: 2, text: '系统设计' },
      { key: 'ch2', level: 2, text: '实验结果' },
    ], settings, undefined, undefined, 1, docKey)
    const chapterOne = snapshot.semantic[0]
    const configs = {
      figure: { ...DEFAULT_OBJECT_NUMBERING_CONFIG.figure, preset: 'chapter-dash' as const },
      table: { ...DEFAULT_OBJECT_NUMBERING_CONFIG.table, preset: 'chapter-dash' as const },
      code: { ...DEFAULT_OBJECT_NUMBERING_CONFIG.code, preset: 'chapter-dash' as const },
      formula: { ...DEFAULT_OBJECT_NUMBERING_CONFIG.formula, preset: 'chapter-dash' as const },
    }
    const ctx: CaptionServiceContext = {
      vaultRoot: TEST_VAULT,
      getActiveFilePath: () => `/vault/${docKey}.md`,
      getDocumentKey: () => docKey,
      getEditorRoot: () => root,
      getHeadingNumberingSnapshot: () => snapshot,
      getCanonicalHeadingFrame: () => testFrame(docKey),
      getMarkdown: () => markdownFromRoot(root),
      reloadContent: () => {},
      getEffectiveObjectNumberingConfigs: () => configs,
      // The FIRST image already has a source caption paragraph: it must still
      // occupy ordinal 1 so the rendered ones become 图 1-2 and 图 1-3.
      getSourceCaptionNames: () => [
        { type: 'figure', ordinal: 0, title: '系统架构图', hasCaptionLine: true },
      ],
      resolvePrecedingSemanticHeadingBatch: (targets) => targets.map(() => ({
        bound: true as const,
        documentKey: docKey,
        revision: 1,
        headingStableIdentity: chapterOne.stableIdentity,
        semanticState: chapterOne,
      })),
    }
    const svc = new CaptionService(ctx)
    svc.start()
    flushScheduler(svc)
    services.push(svc)

    expect(captionEls(root).map(e => e.textContent)).toEqual(['图 1-2', '图 1-3'])
  })

  it('styles an existing source caption paragraph instead of adding a second one', () => {
    const root = makeRoot()
    addImage(root, '1.png')
    const sourceCaption = document.createElement('p')
    sourceCaption.textContent = '图 9-9 系统架构图'
    root.appendChild(sourceCaption)
    addImage(root, '2.png')
    const docKey = 'doc-source-caption'
    const ctx: CaptionServiceContext = {
      vaultRoot: TEST_VAULT,
      getActiveFilePath: () => `/vault/${docKey}.md`,
      getDocumentKey: () => docKey,
      getEditorRoot: () => root,
      getHeadingNumberingSnapshot: () => buildHeadingNumberingSnapshotForRevision([], DEFAULT_SETTINGS.headingNumberingScopes!.globalDefault, undefined, undefined, 1, docKey),
      getCanonicalHeadingFrame: () => testFrame(docKey),
      getMarkdown: () => markdownFromRoot(root),
      reloadContent: () => {},
      getSourceCaptionNames: () => [
        { type: 'figure', ordinal: 0, title: '系统架构图', hasCaptionLine: true },
      ],
    }
    const svc = new CaptionService(ctx)
    svc.start()
    flushScheduler(svc)
    services.push(svc)

    expect(sourceCaption.classList.contains('inkchapter-source-caption')).toBe(true)
    expect(sourceCaption.classList.contains('inkchapter-source-caption-figure')).toBe(true)
    expect(sourceCaption.classList.contains('inkchapter-caption')).toBe(false)
    expect(sourceCaption.getAttribute('data-inkchapter-source-caption')).toBe('true')
    // The real source text is never rewritten or duplicated.
    expect(sourceCaption.textContent).toBe('图 9-9 系统架构图')
    expect(captionHosts(root)).toHaveLength(1)
  })

  it('edits title without changing the number (table sidecar)', () => {
    const root = makeRoot()
    const tb1 = addTable(root, '1')
    const tb2 = addTable(root, '2')
    const svc = createService(root, 'doc-a')
    services.push(svc)

    svc.setCaption('table', svc.resolveTargetForElement(tb1)!, '旧')
    svc.setCaption('table', svc.resolveTargetForElement(tb2)!, '二')
    const rec2 = svc.getCaptionForElement(tb2)!

    svc.editCaption(rec2.captionId, '新')
    expect(svc.getResolvedNumber(rec2.captionId)).toBe(2)
    expect(captionEls(root).map(e => e.textContent)).toContain('表 2 新')
  })

  it('deletes caption but preserves target and renumbers followers (table sidecar)', () => {
    const root = makeRoot()
    const tb1 = addTable(root, '1')
    const tb2 = addTable(root, '2')
    const svc = createService(root, 'doc-a')
    services.push(svc)

    svc.setCaption('table', svc.resolveTargetForElement(tb1)!, 'A')
    svc.setCaption('table', svc.resolveTargetForElement(tb2)!, 'B')
    const rec1 = svc.getCaptionForElement(tb1)!

    svc.deleteCaption(rec1.captionId)

    // Target preserved, name cleared → tb1 falls back to number-only, tb2 renumbered.
    expect(tb1.isConnected).toBe(true)
    expect(svc.getCaptionForElement(tb1)).toBeNull()
    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1', '表 2 B'])
  })

  it('cleans up caption record when its target is deleted (no orphan)', () => {
    const root = makeRoot()
    const tb1 = addTable(root, '1')
    const tb2 = addTable(root, '2')
    const svc = createService(root, 'doc-a')
    services.push(svc)

    svc.setCaption('table', svc.resolveTargetForElement(tb1)!, 'A')
    svc.setCaption('table', svc.resolveTargetForElement(tb2)!, 'B')

    // Delete tb1 target then refresh (simulate Typora removing the block).
    tb1.remove()
    svc.refresh()

    expect(svc.getCaptionCount()).toBe(1)
    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1 B'])
  })

  it('keeps caption bound when a target moves and renumbers', () => {
    const root = makeRoot()
    const im1 = addImage(root, '1.png')
    const im2 = addImage(root, '2.png')
    const svc = createService(root, 'doc-a')
    services.push(svc)

    svc.setCaption('figure', svc.resolveTargetForElement(im1)!, 'A')
    svc.setCaption('figure', svc.resolveTargetForElement(im2)!, 'B')

    // Move im2 before im1 (same DOM node moves).
    root.insertBefore(im2.closest('p')!, im1.closest('p')!)
    svc.refresh()

    const texts = captionEls(root).map(e => e.textContent)
    // Document order now: im2 (B) then im1 (A) → B becomes 图 1.
    expect(texts).toEqual(['图 1 B', '图 2 A'])
  })

  it('gives duplicate-content tables independent captions (sidecar)', () => {
    const root = makeRoot()
    const tb1 = addTable(root, 'same')
    const tb2 = addTable(root, 'same')
    const svc = createService(root, 'doc-a')
    services.push(svc)

    svc.setCaption('table', svc.resolveTargetForElement(tb1)!, '架构')
    svc.setCaption('table', svc.resolveTargetForElement(tb2)!, '细节')

    expect(svc.getCaptionForElement(tb1)!.title).toBe('架构')
    expect(svc.getCaptionForElement(tb2)!.title).toBe('细节')
    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1 架构', '表 2 细节'])
  })

  it('does not replace the name file when projecting identical captions, even without global vault injection', () => {
    clearCaptionVaultRootForTesting()
    const root = makeRoot(), table = addTable(root), svc = createService(root,'bound')
    services.push(svc)
    const dir = path.join(TEST_VAULT,'.typora','inkchapter','captions')
    expect(fs.existsSync(dir) ? fs.readdirSync(dir) : []).toEqual([])
    svc.setCaption('table',svc.resolveTargetForElement(table)!,'保留原名')
    const file = path.join(dir,fs.readdirSync(dir)[0])
    const other = fs.readFileSync(file,'utf8').replace('保留原名','另一个窗口')
    fs.writeFileSync(file,other)
    svc.refresh('projection')
    expect(fs.readFileSync(file,'utf8')).toBe(other)
  })

  it('rehydrates table captions across document close/reopen (sidecar)', () => {
    const root1 = makeRoot()
    const tb1 = addTable(root1, '1')
    const tb2 = addTable(root1, '2')
    const svc1 = createService(root1, 'doc-a')
    services.push(svc1)
    svc1.setCaption('table', svc1.resolveTargetForElement(tb1)!, '架构')
    svc1.setCaption('table', svc1.resolveTargetForElement(tb2)!, '细节')

    // Simulate document close/reopen with a fresh root + service.
    document.body.innerHTML = ''
    const root2 = makeRoot()
    const n1 = addTable(root2, '1')
    const n2 = addTable(root2, '2')
    const svc2 = createService(root2, 'doc-a')
    services.push(svc2)

    expect(captionEls(root2).map(e => e.textContent)).toEqual(['表 1 架构', '表 2 细节'])
    expect(svc2.getCaptionForElement(n1)!.title).toBe('架构')
    expect(svc2.getCaptionForElement(n2)!.title).toBe('细节')
  })

  it('isolates caption state between documents', () => {
    const rootA = makeRoot()
    addImage(rootA, 'a.png')
    const svcA = createService(rootA, 'doc-a')
    services.push(svcA)
    svcA.setCaption('figure', svcA.resolveTargetForElement(rootA.querySelector('img')!)!, 'A')

    document.body.innerHTML = ''
    const rootB = makeRoot()
    addImage(rootB, 'b.png')
    const svcB = createService(rootB, 'doc-b')
    services.push(svcB)

    expect(svcB.getCaptionCount()).toBe(0)
    // doc-b's unnamed image still auto-renders 图 1, but no name leaked from doc-a.
    expect(captionEls(rootB).map(e => e.textContent)).toEqual(['图 1'])
  })

  it('applySettings disables a type → its captions are removed, others remain', () => {
    const root = makeRoot()
    const tb = addTable(root)
    const im = addImage(root)
    const svc = createService(root, 'doc-a')
    services.push(svc)

    svc.setCaption('table', svc.resolveTargetForElement(tb)!, '表A')
    svc.setCaption('figure', svc.resolveTargetForElement(im)!, '图A')
    expect(captionEls(root)).toHaveLength(2)

    const settings: CaptionSettings = JSON.parse(JSON.stringify(DEFAULT_CAPTION_SETTINGS))
    settings.types.figure.enabled = false
    svc.applySettings(settings)

    const texts = captionEls(root).map(e => e.textContent)
    expect(texts).toEqual(['表 1 表A'])
  })

  it('applySettings changes prefix immediately', () => {
    const root = makeRoot()
    const tb = addTable(root)
    const svc = createService(root, 'doc-a')
    services.push(svc)
    svc.setCaption('table', svc.resolveTargetForElement(tb)!, '用户表')

    const settings: CaptionSettings = JSON.parse(JSON.stringify(DEFAULT_CAPTION_SETTINGS))
    settings.types.table.prefix = 'Table'
    svc.applySettings(settings)

    expect(captionEls(root).map(e => e.textContent)).toEqual(['Table 1 用户表'])
  })

  it('applySettings changes position immediately (table above → below)', () => {
    const root = makeRoot()
    const tb = addTable(root)
    const svc = createService(root, 'doc-a')
    services.push(svc)
    svc.setCaption('table', svc.resolveTargetForElement(tb)!, '数据')

    const settings: CaptionSettings = JSON.parse(JSON.stringify(DEFAULT_CAPTION_SETTINGS))
    settings.types.table.position = 'below'
    svc.applySettings(settings)

    const cap = captionEls(root)[0]
    expect(cap.previousElementSibling).toBe(tb)
  })

  it('unnamed table renders 表 1 automatically', () => {
    const root = makeRoot()
    addTable(root)
    const svc = createService(root, 'doc-a')
    services.push(svc)

    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1'])
  })

  it('two tables with only the second named → 表 1 and 表 2 实验结果', () => {
    const root = makeRoot()
    const tb1 = addTable(root, 'a')
    const tb2 = addTable(root, 'b')
    const svc = createService(root, 'doc-a')
    services.push(svc)

    svc.setCaption('table', svc.resolveTargetForElement(tb2)!, '实验结果')

    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1', '表 2 实验结果'])
    void tb1
  })

  it('unnamed image → 图 1 and named image → 图 1 架构图', () => {
    const root = makeRoot()
    addImage(root, 'a.png')
    const im2 = addImage(root, 'b.png')
    const svc = createService(root, 'doc-a')
    services.push(svc)
    svc.setCaption('figure', svc.resolveTargetForElement(im2)!, '架构图')

    expect(captionEls(root).map(e => e.textContent)).toEqual(['图 1', '图 2 架构图'])
  })

  it('unnamed code → 代码 1 and named code → 代码 1 初始化逻辑', () => {
    const root = makeRoot()
    addCode(root, 'a()')
    const cd2 = addCode(root, 'b()')
    const svc = createService(root, 'doc-a')
    services.push(svc)
    svc.setCaption('code', svc.resolveTargetForElement(cd2)!, '初始化逻辑')

    expect(captionHosts(root).map(captionText)).toEqual(['代码 1', '代码 2 初始化逻辑'])
  })

  it('adopts a caption name that already exists in the Markdown source (R61)', () => {
    const root = makeRoot()
    const pre = addCode(root, 'def load():\n    return "data"')
    const md = createMarkdownState(root)
    const ctx: CaptionServiceContext = {
      vaultRoot: TEST_VAULT,
      getActiveFilePath: () => '/vault/doc-source.md',
      getDocumentKey: () => 'doc-source',
      getEditorRoot: () => root,
      getHeadingNumberingSnapshot: () => buildHeadingNumberingSnapshotForRevision(
        [], DEFAULT_SETTINGS.headingNumberingScopes!.globalDefault, undefined, undefined, 1, 'doc-source'),
      getCanonicalHeadingFrame: () => testFrame('doc-source'),
      getMarkdown: md.getMarkdown,
      reloadContent: md.reload,
      // Exactly what the object plan adopts from `代码 2-1 数据读取`.
      getSourceCaptionNames: () => [{ type: 'code', ordinal: 0, title: '数据读取', hasCaptionLine: true }],
    }
    const svc = new CaptionService(ctx)
    svc.start()
    services.push(svc)
    flushScheduler(svc)

    // The source caption paragraph is already visible: the semantic name is
    // adopted, but the plugin must NOT paint a second caption decoration.
    expect(svc.getSemanticNameForElement(pre)).toBe('数据读取')
    expect(captionHosts(root)).toHaveLength(0)
  })

  it('enabled=false hides all captions; re-enable restores', () => {
    const root = makeRoot()
    addTable(root)
    addImage(root, 'a.png')
    const svc = createService(root, 'doc-a')
    services.push(svc)
    expect(captionEls(root)).toHaveLength(2)

    const settings: CaptionSettings = JSON.parse(JSON.stringify(DEFAULT_CAPTION_SETTINGS))
    settings.types.table.enabled = false
    svc.applySettings(settings)
    expect(captionEls(root).map(e => e.textContent)).toEqual(['图 1'])

    settings.types.table.enabled = true
    svc.applySettings(settings)
    expect(captionEls(root)).toHaveLength(2)
  })

  it('deleting a leading object renumbers but names stay with correct objects', () => {
    const root = makeRoot()
    const tb1 = addTable(root, 'a')
    const tb2 = addTable(root, 'b')
    const tb3 = addTable(root, 'c')
    const svc = createService(root, 'doc-a')
    services.push(svc)

    svc.setCaption('table', svc.resolveTargetForElement(tb2)!, '结果')

    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1', '表 2 结果', '表 3'])

    // Delete leading T1.
    tb1.remove()
    svc.refresh()

    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1 结果', '表 2'])
  })

  it('inserting a leading object renumbers while name identity stays stable', () => {
    const root = makeRoot()
    const tb1 = addTable(root, 'a')
    const tb2 = addTable(root, 'b')
    const svc = createService(root, 'doc-a')
    services.push(svc)

    svc.setCaption('table', svc.resolveTargetForElement(tb2)!, 'A')

    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1', '表 2 A'])

    // Insert new leading table T0.
    const tb0 = addTable(root, 'z')
    root.insertBefore(tb0, tb1)
    svc.refresh()

    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1', '表 2', '表 3 A'])
  })

  it('code A + math + code B renders only 代码 1 / 代码 2 (math excluded)', () => {
    const root = makeRoot()
    const codeA = addCode(root, 'A')

    const math = document.createElement('div')
    math.className = 'md-math-block'
    const mathPre = document.createElement('pre')
    mathPre.className = 'CodeMirror-line'
    mathPre.textContent = 'a+b'
    math.appendChild(mathPre)
    root.appendChild(math)

    const codeB = addCode(root, 'B')

    const svc = createService(root, 'doc-a')
    services.push(svc)

    expect(captionHosts(root).map(captionText)).toEqual(['代码 1', '代码 2'])
    // The math editor's internal PRE must never carry a code caption.
    expect(math.querySelector('[data-inkchapter-caption]')).toBeNull()
    void codeA; void codeB
  })

  it('set name then clear name for a table (caption stays number-only)', () => {
    const root = makeRoot()
    const tb = addTable(root)
    const svc = createService(root, 'doc-a')
    services.push(svc)

    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1'])

    svc.setCaption('table', svc.resolveTargetForElement(tb)!, '实验结果')
    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1 实验结果'])

    const rec = svc.getCaptionForElement(tb)!
    svc.deleteCaption(rec.captionId)
    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1'])
  })

  it('empty name in setCaption clears existing name (no placeholder record)', () => {
    const root = makeRoot()
    const tb = addTable(root)
    const svc = createService(root, 'doc-a')
    services.push(svc)

    svc.setCaption('table', svc.resolveTargetForElement(tb)!, '实验结果')
    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1 实验结果'])

    svc.setCaption('table', svc.resolveTargetForElement(tb)!, '   ')
    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1'])
    expect(svc.getCaptionCount()).toBe(0)
  })

  it('name follows object when a leading table is inserted', () => {
    const root = makeRoot()
    const tb1 = addTable(root, 'a')
    const tb2 = addTable(root, 'b')
    const svc = createService(root, 'doc-a')
    services.push(svc)

    svc.setCaption('table', svc.resolveTargetForElement(tb1)!, '用户表')
    svc.setCaption('table', svc.resolveTargetForElement(tb2)!, '订单表')
    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1 用户表', '表 2 订单表'])

    const tb0 = addTable(root, 'z')
    root.insertBefore(tb0, tb1)
    svc.refresh()

    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1', '表 2 用户表', '表 3 订单表'])
  })

  it('name does not drift when a leading object is deleted', () => {
    const root = makeRoot()
    const tb1 = addTable(root, 'a')
    const tb2 = addTable(root, 'b')
    const tb3 = addTable(root, 'c')
    const svc = createService(root, 'doc-a')
    services.push(svc)

    svc.setCaption('table', svc.resolveTargetForElement(tb2)!, 'B')
    svc.setCaption('table', svc.resolveTargetForElement(tb3)!, 'C')
    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1', '表 2 B', '表 3 C'])

    tb1.remove()
    svc.refresh()
    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1 B', '表 2 C'])
  })

  it('figure names bind to Markdown alt and survive reopen via alt', () => {
    document.body.innerHTML = ''
    const root1 = makeRoot()
    const i1 = addImage(root1, 'same.png')
    const i2 = addImage(root1, 'same.png')
    const svc1 = createService(root1, 'doc-a')
    services.push(svc1)
    svc1.setCaption('figure', svc1.resolveTargetForElement(i1)!, '前端结构')
    svc1.setCaption('figure', svc1.resolveTargetForElement(i2)!, '后端结构')
    expect(captionEls(root1).map(e => e.textContent)).toEqual(['图 1 前端结构', '图 2 后端结构'])
    expect(i1.getAttribute('alt')).toBe('前端结构')
    expect(i2.getAttribute('alt')).toBe('后端结构')

    // Reopen: new root has imgs whose alt reflects the persisted Markdown.
    document.body.innerHTML = ''
    const root2 = makeRoot()
    const n1 = addImage(root2, 'same.png')
    const n2 = addImage(root2, 'same.png')
    n1.setAttribute('alt', '前端结构')
    n2.setAttribute('alt', '后端结构')
    const svc2 = createService(root2, 'doc-a')
    services.push(svc2)

    expect(captionEls(root2).map(e => e.textContent)).toEqual(['图 1 前端结构', '图 2 后端结构'])
  })

  it('duplicate code blocks keep independent names across reopen', () => {
    document.body.innerHTML = ''
    const root1 = makeRoot()
    addCode(root1, 'console.log(1)')
    addCode(root1, 'console.log(1)')
    const svc1 = createService(root1, 'doc-a')
    services.push(svc1)
    svc1.setCaption('code', svc1.resolveTargetForElement(root1.querySelectorAll('pre')[0])!, '初始化')
    svc1.setCaption('code', svc1.resolveTargetForElement(root1.querySelectorAll('pre')[1])!, '清理')
    expect(captionHosts(root1).map(captionText)).toEqual(['代码 1 初始化', '代码 2 清理'])

    document.body.innerHTML = ''
    const root2 = makeRoot()
    addCode(root2, 'console.log(1)')
    addCode(root2, 'console.log(1)')
    const svc2 = createService(root2, 'doc-a')
    services.push(svc2)

    expect(captionHosts(root2).map(captionText)).toEqual(['代码 1 初始化', '代码 2 清理'])
  })

  it('duplicate tables keep independent names', () => {
    const root = makeRoot()
    const t1 = addTable(root, 'same')
    const t2 = addTable(root, 'same')
    const svc = createService(root, 'doc-a')
    services.push(svc)

    svc.setCaption('table', svc.resolveTargetForElement(t1)!, '输入数据')
    svc.setCaption('table', svc.resolveTargetForElement(t2)!, '输出数据')
    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1 输入数据', '表 2 输出数据'])
  })

  it('cleared name keeps target eligible and rendered', () => {
    const root = makeRoot()
    const tb = addTable(root)
    const svc = createService(root, 'doc-a')
    services.push(svc)

    svc.setCaption('table', svc.resolveTargetForElement(tb)!, '实验数据')
    const rec = svc.getCaptionForElement(tb)!
    svc.deleteCaption(rec.captionId)

    expect(captionEls(root).map(e => e.textContent)).toEqual(['表 1'])
    const eligibility = (svc.probe() as any).eligibility
    expect(eligibility.table.eligibleCount).toBe(1)
    expect(eligibility.table.renderedCount).toBe(1)
  })

  it('caption owner resolves to the same figure name (alt source, no record)', () => {
    const root = makeRoot()
    const im = addImage(root, 'a.png')
    const svc = createService(root, 'doc-a')
    services.push(svc)

    svc.setCaption('figure', svc.resolveTargetForElement(im)!, 'okok')
    expect(im.getAttribute('alt')).toBe('okok')

    const caption = root.querySelector('[data-inkchapter-caption]') as HTMLElement
    const owner = svc.resolveCaptionOwner(caption)!
    expect(owner.type).toBe('figure')
    expect(owner.currentName).toBe('okok')
    expect(owner.recordId).toBeNull()

    // Edit via caption owner → writes Markdown alt, caption updates (no new record).
    svc.setCaption('figure', owner.target, '系统架构')
    expect(svc.getCaptionCount()).toBe(0)
    expect(im.getAttribute('alt')).toBe('系统架构')
    expect(captionEls(root).map(e => e.textContent)).toEqual(['图 1 系统架构'])
  })

  it('clearing name via caption owner clears alt but keeps the numbered caption', () => {
    const root = makeRoot()
    const im = addImage(root, 'a.png')
    const svc = createService(root, 'doc-a')
    services.push(svc)

    svc.setCaption('figure', svc.resolveTargetForElement(im)!, 'okok')
    expect(captionEls(root).map(e => e.textContent)).toEqual(['图 1 okok'])
    expect(im.getAttribute('alt')).toBe('okok')

    svc.clearCaptionName('figure', svc.resolveTargetForElement(im)!)
    expect(im.getAttribute('alt')).toBe('')
    expect(captionEls(root).map(e => e.textContent)).toEqual(['图 1'])
  })

  it('caption owner BLOCKs when targetKey owner is missing', () => {
    const root = makeRoot()
    addImage(root, 'a.png')
    const svc = createService(root, 'doc-a')
    services.push(svc)

    const orphan = document.createElement('div')
    orphan.setAttribute('data-inkchapter-caption', 'true')
    orphan.setAttribute('data-inkchapter-caption-type', 'figure')
    orphan.setAttribute('data-inkchapter-caption-target-key', 'figure:anon:1')
    root.appendChild(orphan)

    expect(svc.resolveCaptionOwner(orphan)).toBeNull()
  })

  it('keeps a legacy sidecar figure name pending instead of rewriting Markdown on open', () => {
    const root = makeRoot()
    addImage(root, 'a.png')
    // Seed a legacy figure sidecar record (old SIDECAR semantics).
    saveCaptionStore('doc-a', '/vault/doc-a.md', [{
      captionId: 'legacy-fig-1',
      documentKey: 'doc-a',
      type: 'figure',
      title: '系统架构',
      targetAnchor: { type: 'figure', ordinal: 0, contentSignature: hashText('a.png'), occurrence: 1 },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }])

    const svc = createService(root, 'doc-a')
    services.push(svc)

    // Opening a document must never rewrite the user's Markdown: the legacy
    // name stays in the sidecar (PENDING) and is still rendered from there.
    const img = root.querySelector('img')!
    expect(img.getAttribute('alt')).toBeNull()
    expect(captionEls(root).map(e => e.textContent)).toEqual(['图 1 系统架构'])
    expect(svc.getCaptionCount()).toBe(1)
  })

  it('Markdown alt wins over conflicting legacy sidecar figure name (ALT_WINS)', () => {
    const root = makeRoot()
    const img = addImage(root, 'a.png')
    img.setAttribute('alt', '新名称')
    // Seed a conflicting legacy figure sidecar record.
    saveCaptionStore('doc-a', '/vault/doc-a.md', [{
      captionId: 'legacy-fig-2',
      documentKey: 'doc-a',
      type: 'figure',
      title: '旧名称',
      targetAnchor: { type: 'figure', ordinal: 0, contentSignature: hashText('a.png'), occurrence: 1 },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }])

    const svc = createService(root, 'doc-a')
    services.push(svc)

    // Markdown alt is authoritative; sidecar is not applied.
    expect(img.getAttribute('alt')).toBe('新名称')
    expect(captionEls(root).map(e => e.textContent)).toEqual(['图 1 新名称'])
    expect(svc.getCaptionCount()).toBe(0)
  })

  it('figure alt write changes the editor markdown source (not just img.alt)', () => {
    const root = makeRoot()
    const im = addImage(root, 'a.png')
    const { svc, getMarkdown } = createServiceWithMarkdown(root, 'doc-a')
    services.push(svc)

    svc.setCaption('figure', svc.resolveTargetForElement(im)!, '系统架构')

    // The Markdown source string itself is rewritten; the raw path is preserved.
    expect(getMarkdown()).toBe('![系统架构](a.png)')
    expect(readImageAlt(getMarkdown(), 'a.png', 1)).toBe('系统架构')
    expect(im.getAttribute('src')).toBe('a.png')
  })

  it('figure alt write preserves an encoded path unchanged', () => {
    const root = makeRoot()
    const im = addImage(root, '../../Downloads/a%20b.png')
    const { svc, getMarkdown } = createServiceWithMarkdown(root, 'doc-a')
    services.push(svc)

    svc.setCaption('figure', svc.resolveTargetForElement(im)!, '测试')

    // Only alt changes; the percent-encoded path stays byte-for-byte identical.
    expect(getMarkdown()).toBe('![测试](../../Downloads/a%20b.png)')
    expect(im.getAttribute('src')).toBe('../../Downloads/a%20b.png')
  })

  it('normalizeLocalImagePaths writes readable local path and leaves remote URL unchanged', () => {
    const root = makeRoot()
    const im1 = addImage(root, '../../Downloads/ChatGPT%20Image%202026%E5%B9%B4.png')
    im1.setAttribute('alt', 'tst')
    const im2 = addImage(root, 'https://example.com/a%20b.png')
    im2.setAttribute('alt', 'HTTP')
    const { svc, getMarkdown } = createServiceWithMarkdown(root, 'doc-a')
    services.push(svc)

    const result = svc.normalizeLocalImagePaths()

    expect(result.normalized).toBe(1)
    expect(getMarkdown()).toContain('![tst](<../../Downloads/ChatGPT Image 2026年.png>)')
    expect(getMarkdown()).toContain('![HTTP](https://example.com/a%20b.png)')
  })
})

describe('classifyCaptionMutationBatch', () => {
  function capture(container: HTMLElement, mutate: () => void): MutationRecord[] {
    const observer = new MutationObserver(() => {})
    observer.observe(container, { childList: true, subtree: true })
    mutate()
    const records = observer.takeRecords()
    observer.disconnect()
    return records
  }

  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('caption-decoration-only added node → SELF_ONLY', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const records = capture(container, () => {
      const caption = document.createElement('div')
      caption.setAttribute('data-inkchapter-caption', 'true')
      container.appendChild(caption)
    })
    expect(classifyCaptionMutationBatch(records)).toBe('SELF_ONLY')
  })

  it('caption text update (target=caption) → SELF_ONLY', () => {
    const container = document.createElement('div')
    const caption = document.createElement('div')
    caption.setAttribute('data-inkchapter-caption', 'true')
    caption.textContent = '图 1'
    container.appendChild(caption)
    document.body.appendChild(container)

    const records = capture(container, () => {
      caption.textContent = '图 1  A'
    })
    expect(classifyCaptionMutationBatch(records)).toBe('SELF_ONLY')
  })

  it('real content mutation → CONTENT_RELEVANT', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const records = capture(container, () => {
      const p = document.createElement('p')
      p.textContent = 'real content'
      container.appendChild(p)
    })
    expect(classifyCaptionMutationBatch(records)).toBe('CONTENT_RELEVANT')
  })

  it('caption + real content mutation → MIXED', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const records = capture(container, () => {
      const caption = document.createElement('div')
      caption.setAttribute('data-inkchapter-caption', 'true')
      container.appendChild(caption)
      const p = document.createElement('p')
      p.textContent = 'real content'
      container.appendChild(p)
    })
    expect(classifyCaptionMutationBatch(records)).toBe('MIXED')
  })
})

describe('classifyEditorMutationBatch (Phase 7R.3.4-D self/renderer boundary)', () => {
  function capture(container: HTMLElement, mutate: () => void): MutationRecord[] {
    const observer = new MutationObserver(() => {})
    observer.observe(container, { childList: true, subtree: true, characterData: true })
    mutate()
    const records = observer.takeRecords()
    observer.disconnect()
    return records
  }

  function addFormulaHost(parent: HTMLElement): HTMLElement {
    const div = document.createElement('div')
    div.className = 'mathjax-block md-end-block md-math-block md-rawblock'
    const script = document.createElement('script')
    script.type = 'math/tex'
    script.textContent = 'E = mc^2'
    div.appendChild(script)
    parent.appendChild(div)
    return div
  }

  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('LOG-PERF-1/FAST-4: caption decoration mutation → SELF_ONLY (no semantic recompute)', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const records = capture(container, () => {
      const caption = document.createElement('div')
      caption.setAttribute('data-inkchapter-caption', 'true')
      container.appendChild(caption)
    })
    expect(classifyEditorMutationBatch(records)).toBe('SELF_ONLY')
  })

  it('FAST-3: MathJax output replacement (mjx-container) → RENDERER_ONLY (not a business target)', () => {
    const container = document.createElement('div')
    const host = addFormulaHost(container)
    document.body.appendChild(container)
    const records = capture(container, () => {
      const mjx = document.createElement('mjx-container')
      mjx.className = 'MathJax'
      host.appendChild(mjx)
    })
    expect(classifyEditorMutationBatch(records)).toBe('RENDERER_ONLY')
  })

  it('7R3.9: CodeMirror initialization inside a code fence → RENDERER_ONLY (no caption reconcile loop)', () => {
    const container = document.createElement('div')
    const fence = document.createElement('pre')
    fence.className = 'md-fences md-end-block md-fences-with-lineno'
    fence.textContent = 'code placeholder'
    container.appendChild(fence)
    document.body.appendChild(container)
    const records = capture(container, () => {
      // Typora replaces the fence placeholder text with the CodeMirror editor.
      fence.textContent = ''
      const cm = document.createElement('div')
      cm.className = 'CodeMirror cm-s-inner cm-s-null-scroll'
      fence.appendChild(cm)
      const line = document.createElement('div')
      line.className = 'CodeMirror-line'
      cm.appendChild(line)
    })
    expect(classifyEditorMutationBatch(records)).toBe('RENDERER_ONLY')
  })

  it('7R3.9: whole code fence add/remove stays CONTENT_RELEVANT (structural)', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const records = capture(container, () => {
      const fence = document.createElement('pre')
      fence.className = 'md-fences'
      fence.textContent = 'def f(): pass'
      container.appendChild(fence)
    })
    expect(classifyEditorMutationBatch(records)).toBe('CONTENT_RELEVANT')
  })

  it('Formula source text change → FORMULA_SOURCE_CHANGED (must rescan Formula plans)', () => {
    const container = document.createElement('div')
    const host = addFormulaHost(container)
    document.body.appendChild(container)
    const script = host.querySelector('script')!
    const records = capture(container, () => {
      // Mutate the TeX text node directly → characterData record targeting the script's text.
      const textNode = script.firstChild
      if (textNode) (textNode as Text).data = 'F = ma'
      else script.textContent = 'F = ma'
    })
    expect(classifyEditorMutationBatch(records)).toBe('FORMULA_SOURCE_CHANGED')
  })

  it('heading/content mutation → CONTENT_RELEVANT (full semantic reconcile)', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const records = capture(container, () => {
      const h = document.createElement('h2')
      h.textContent = 'Chapter A'
      container.appendChild(h)
    })
    expect(classifyEditorMutationBatch(records)).toBe('CONTENT_RELEVANT')
  })
})

describe('Formula forensic isolation (Phase 7R.2-A1)', () => {
  function addFormulaBlock(parent: HTMLElement): HTMLElement {
    const div = document.createElement('div')
    div.className = 'mathjax-block md-end-block md-math-block md-rawblock'
    const container = document.createElement('div')
    container.className = 'md-rawblock-container md-math-container math-jax-postprocess'
    const mjx = document.createElement('mjx-container')
    mjx.className = 'MathJax'
    container.appendChild(mjx)
    div.appendChild(container)
    parent.appendChild(div)
    return div
  }

  it('FORMULA-FORENSIC-ISOLATION-1: forensic throw never blocks formula reconcile', () => {
    const root = makeRoot()
    addFormulaBlock(root)
    const svc = createService(root, 'formula-isolation')
    services.push(svc)

    // Make the forensic implementation throw intentionally BEFORE any refresh.
    const svcAny = svc as unknown as {
      formulaAdapter: { formulaVisibleProjectionForensic: () => unknown }
    }
    svcAny.formulaAdapter.formulaVisibleProjectionForensic = () => {
      throw new TypeError('intentional forensic throw')
    }

    const infos: string[] = []
    const origInfo = console.info
    console.info = (...args: unknown[]) => { infos.push(args.map(String).join(' ')) }
    try {
      // Enabling inkchapter mode triggers refresh → refreshFormulaNumbering.
      expect(() =>
        svc.applyFormulaSettings({ ...DEFAULT_OBJECT_NUMBERING_CONFIG.formula, enabled: true, formulaMode: 'inkchapter' }),
      ).not.toThrow()
    } finally {
      console.info = origInfo
    }

    // Business reconcile + arbitration still executed despite the forensic throw.
    // Phase 7R.3.6: the atomic plan-set publication marker proves arbitration ran.
    expect(infos.some(l => l.includes('FORMULA-PLAN-SET-PUBLISH'))).toBe(true)
    // The FORENSIC-ERROR marker was emitted and ignored (projection not blocked).
    expect(infos.some(l => l.includes('FORMULA-VISIBLE-PROJECTION-FORENSIC-ERROR'))).toBe(true)
    // Phase 7R.3: no custom decoration is created (native-transient owns projection).
    expect(root.querySelector('[data-inkchapter-formula-number]')).toBeNull()
  })
})

describe('PA-HOOK-01 MathJax global hook is released on dispose', () => {
  // The hook replaces globalThis.MathJax.tex2svgPromise / tex2svg. It is a
  // registered global resource and must be restored when the service that owns
  // its live context is disposed — otherwise the plugin keeps rewriting render
  // inputs after unload and retains the disposed service through a closure.
  it('dispose() restores the original MathJax functions', () => {
    const root = makeRoot()
    const svc = createService(root, 'hook-dispose-doc')
    services.push(svc)

    const origPromise = function tex2svgPromise(this: unknown) { return { kind: 'orig' } }
    ;(globalThis as unknown as { MathJax: { tex2svgPromise: unknown } }).MathJax = { tex2svgPromise: origPromise }
    try {
      const installed = ensureMathJaxRenderInputHook({
        getLiveContext: () => ({ documentKey: 'hook-dispose-doc', controller: null, headingSnapshotRevision: null }),
      })
      expect(installed).toBe(true)
      expect(isMathJaxRenderInputHookInstalled()).toBe(true)

      svc.dispose()

      expect(isMathJaxRenderInputHookInstalled()).toBe(false)
      const mj = (globalThis as unknown as { MathJax: { tex2svgPromise: unknown } }).MathJax
      expect(mj.tex2svgPromise).toBe(origPromise)
    } finally {
      uninstallMathJaxRenderInputHook()
      delete (globalThis as unknown as { MathJax?: unknown }).MathJax
    }
  })
})
