import { SettingTab } from '@typora-community-plugin/core'
import { renderCheckSettings } from '../settings/check-settings'
import type { InkChapterUiSettings } from '../settings/settings-model'
import { editor } from 'typora'
import { documentBinding, documentKeyReader } from './document-context'
import type { SourceSession } from './source-session'
import type { PackageFeature } from './package-host'
import type { DocumentCheck, RepairActions } from './check-service'
import type { ObjectNumberPersistenceFacts } from '../heading-numbering/object-number-persistence'
import type { HeadingNumberPersistenceFacts } from '../document-utilities/document-diagnostics-heading-number-v1'
import { HeadingDomAdapter } from '../infrastructure/heading-dom-adapter'
import { resolveHeadingChecks } from '../settings/independent-controls'
import { DocumentDiagnosticsAuthority } from '../document-utilities/document-diagnostics-authority'
import { resolveDiagnosticProfile } from '../document-utilities/document-diagnostic-profile-v1'
import { readDocumentStructure } from '../document-utilities/document-structure-reader'
import { mapCanonicalHeadingFrameForDiagnostics } from '../document-utilities/document-h1-authority-bridge'
import { parseImageSourceOccurrences, parseLocalLinkTargets } from '../document-utilities/document-resource-scanner'
import { resolveBusinessContentRoot } from '../document-utilities/document-utilities-context'
import { extractFormulaVisibleTagTokens, imageLocalPath, resourceBaseDir, linkTargetMissing, codeLanguageOf } from '../document-utilities/diagnostic-resources'
import { diagnosticLocate, diagnosticPanel } from './diagnostic-actions'
import { CheckView } from './check-view'
import './check.scss'

export const activate: PackageFeature = ({ app, settings, home }, scope) => {
  // Snapshot identity must match repair and source-safety. Only preference lookup
  // preserves the spelling of keys imported from the full package.
  const key = documentKeyReader(app)
  const preferenceKey = documentKeyReader(app, id => !!settings.get('ui')?.headingCheckOverrides?.[id])
  class CheckPage extends SettingTab {
    get name() { return '文档检测' }
    onshow() {
      this.containerEl.replaceChildren()
      renderCheckSettings(this, {
        read: () => settings.get('ui'), documentKey: preferenceKey, refresh: () => this.onshow(),
        patch: value => {
          if (!scope.signal.aborted) settings.set('ui', { ...settings.get('ui'), ...value } as InkChapterUiSettings)
        },
      })
    }
  }
  const page = new CheckPage()
  scope.own(home.addPage({ id: 'check', title: page.name, view: page }))
  const checksForDocument = () => resolveHeadingChecks(settings.get('ui'), preferenceKey())
  const binding = () => documentBinding(app)
  const file = () => key() ? binding().editorPath : null
  const base = () => resourceBaseDir(file(), app.vault?.path ?? null)
  const active = () => !scope.signal.aborted && !!key() && !!resolveBusinessContentRoot() && !document.body.classList.contains('typora-sourceview-on')
  const headings = new HeadingDomAdapter()
  const identities = new Map<string, HTMLElement>()
  let revision = 0, current: string | null = null
  const facts = () => scope.get<() => HeadingNumberPersistenceFacts | null>('heading.facts')?.() ?? null
  const captions = (kind: string) => scope.get<{
    facts?: () => ObjectNumberPersistenceFacts | null
    semanticName?: (el: HTMLElement) => string | undefined
  }>(kind + '.captions')
  // Check can run without source-safety. Track only the editor we actually observe.
  let candidate: Node | null = null
  const isComposing = () => !!candidate?.isConnected && !!watched?.contains(candidate)
  const checks = new DocumentDiagnosticsAuthority({
    hasActiveDocument: active,
    authority: {
      getDocumentKey: key, getActiveFilePath: file, getDocumentBinding: binding,
      getMarkdown: () => active() ? editor.getMarkdown() : null,
      getStructuralMarkdown: () => readDocumentStructure(!active(), file()),
      getDiagnosticProfile: () => resolveDiagnosticProfile(settings.get('ui')?.diagnosticProfile ?? 'general'),
      getHeadingChecks: checksForDocument, isComposing,
      getCanonicalDuplicateIdentities: () => [], getCaptionDuplicateNames: () => [], vaultRoot: app.vault?.path ?? null,
    },
  }, {
    getCanonicalH1Facts() {
      const id = key(), area = resolveBusinessContentRoot()
      identities.clear()
      if (!id || !area) return mapCanonicalHeadingFrameForDiagnostics(null, id)
      headings.setEditorRoot(area)
      const entries = headings.collectHeadingBindings().map(({ key, element, level }) => {
        identities.set(key, element)
        return { stableIdentity: key, element, semanticState: { physicalLevel: level } }
      })
      headings.setEditorRoot(null)
      return mapCanonicalHeadingFrameForDiagnostics({ documentKey: id, semanticRevision: ++revision, frameGeneration: revision, entries }, id)
    },
    getHeadingIdentity: el => { for (const [id, node] of identities) if (node === el) return id; return null },
    getHeadingNumberPersistenceFacts: facts,
    getObjectNumberPersistenceFacts() {
      // The active caption modules share one persistence service and one set of collectors.
      for (const kind of ['figure', 'table', 'code']) {
        const snapshot = captions(kind)?.facts?.()
        if (snapshot) return snapshot
      }
      return null
    },
    getFormulaVisibleTagTokens: extractFormulaVisibleTagTokens,
    getFigureName: el => captions('figure')?.semanticName?.(el) ?? el.getAttribute('alt'),
    getTableName: el => captions('table')?.semanticName?.(el) ?? null,
    getCodeName: el => captions('code')?.semanticName?.(el) ?? null,
    getCodeLanguage: codeLanguageOf, resolveImageLocalPath: img => ({ localPath: imageLocalPath(img, base()) }),
    isLinkTargetMissing: target => linkTargetMissing(target, base()), parseImageSourceOccurrences, parseLocalLinkTargets,
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  let repair: RepairActions | undefined, valid = false
  const snapshot = () => valid && checksForDocument().enabled && active() && current === key() ? checks.getSnapshot() : null
  const writeControl = () => scope.get<{ session: SourceSession }>('document.source')?.session.writeControl
  const view = new CheckView(snapshot, () => repair, () => recheck(), identities, {
    state: writeControl,
    toggle: () => writeControl()?.toggle(),
    shortcut: () => app.commands.commandMap['ranzhi.inkchapter:inkchapter.document.toggle-write']?.hotkey ?? '',
    subscribe: listener => writeControl()?.subscribe(listener) ?? (() => {}),
  })
  const render = () => view.render(snapshot())
  function cancelPending() {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    valid = false
  }
  const recheck = () => {
    cancelPending()
    if (scope.signal.aborted || isComposing()) return
    if (!checksForDocument().enabled) { clear(); return }
    bindBlocks()
    if (active()) {
      current = key()
      try {
        checks.recompute('MODULE_CHECK')
        valid = checks.getSnapshot()?.documentKey === current && active() && current === key()
      } catch (error) {
        console.error('[InkChapter] 文档检查失败', error instanceof Error ? error.name : 'unknown')
        view.message('检查未完成，请稍后重新检查。')
      }
    }
    render()
  }
  const schedule = () => {
    if (scope.signal.aborted) return
    if (!checksForDocument().enabled) {
      if (current || timer !== undefined || watched) clear()
      return
    }
    cancelPending()
    if (!watched) bindBlocks()
    if (!isComposing()) timer = setTimeout(recheck, 220)
  }
  // A native reload undo can replace a fence without emitting markdownEditor.edit.
  // Watch block replacement and language metadata only, never CodeMirror keystrokes.
  let watched: HTMLElement | null = null
  const blocks = new MutationObserver(changes => {
    if (changes.some(c => c.type === 'attributes' ? (c.target as Element).matches('pre.md-fences') : c.target === watched)) schedule()
  })
  function composition(event: CompositionEvent) {
    if (event.type === 'compositionstart' && event.target instanceof Node) {
      candidate = event.target
      cancelPending()
    } else if (candidate === event.target) {
      candidate = null
      schedule()
    }
  }
  function bindBlocks(next = active() ? resolveBusinessContentRoot() : null) {
    if (watched === next) return
    watched?.removeEventListener('compositionstart', composition, true)
    watched?.removeEventListener('compositionend', composition, true)
    candidate = null
    blocks.disconnect(); watched = next
    next?.addEventListener('compositionstart', composition, true)
    next?.addEventListener('compositionend', composition, true)
    if (next) blocks.observe(next, { childList: true, subtree: true, attributes: true, attributeFilter: ['lang', 'data-lang'] })
  }
  function clear() {
    cancelPending()
    current = null
    bindBlocks(null)
    identities.clear(); view.reset()
    checks.invalidate()
  }
  const reset = () => { clear(); schedule() }
  scope.own(() => {
    cancelPending()
    bindBlocks(null)
    checks.dispose(); view.dispose(); identities.clear()
  })
  scope.own(checks.subscribe(() => { if (valid) render() }))
  scope.expose(diagnosticPanel(() => !!snapshot(),next => view.setDiagnosticPanel(next)))
  scope.expose(diagnosticLocate(() => !!snapshot(),markdown => {
    const frame = snapshot() && checks.snapshotFor(key(),markdown)
    if (frame) return { snapshot:frame, locator:view.diagnosticLocator, resolve:(item,index) => view.resolveCheckedLocation(item,frame,index) }
  }))
  scope.provide('document.check', {
    snapshot, recheck,
    planner: () => repair?.plan,
    snapshotFor: (markdown, refresh) => snapshot() ? checks.snapshotFor(key(), markdown, refresh) : null,
    register(id, rule) {
      const off = checks.rules.register(id, rule)
      schedule()
      return () => { off(); schedule() }
    },
    attach(actions) {
      if (repair) throw Error('文档纠错服务已加载')
      repair = actions; render()
      return () => { if (repair === actions) { repair = undefined; view.preview(null); render() } }
    },
    preview: panel => view.preview(panel), message: text => view.message(text),
  } satisfies DocumentCheck)
  scope.own(app.commands.register({ id: 'ranzhi.inkchapter:inkchapter.document.check', title: '墨章：检查当前文档', scope: 'global',
    callback: () => { if (checksForDocument().enabled) { recheck(); view.open() } } }))
  for (const event of ['file:open', 'active-leaf:change']) scope.own(app.workspace.on(event as never, reset as never))
  for (const k of ['ui', 'numberingPersistence', 'headingNumberingScopes', 'moduleEnabled', 'caption', 'objectNumberingPersistence'] as const) scope.own(settings.onChange(k, schedule))
  scope.own(app.features.markdownEditor.on('edit', schedule))
  let source = document.body.classList.contains('typora-sourceview-on')
  const monitor = new MutationObserver(() => {
    const next = document.body.classList.contains('typora-sourceview-on')
    if (source !== next) { source = next; reset() }
  })
  monitor.observe(document.body, { attributes: true, attributeFilter: ['class'] })
  scope.own(() => monitor.disconnect())
  schedule()
}
