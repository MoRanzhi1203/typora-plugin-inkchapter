import { DocumentPropertiesSession } from './document-properties-session'
import { TypographyControl, isDocumentTitle } from '../heading-numbering/typography-control'
import '../heading-numbering/layout-dialog.scss'
import { reconcileNativeHeadings } from '../infrastructure/native-heading-history'
import { headingNumberingState } from '../heading-numbering/heading-numbering-state'
import { bindOutlineMenu } from '../infrastructure/outline-toolbar-controller'
import { saveHeadingSwitches } from '../heading-numbering/heading-numbering-scope-store'
import { editor } from 'typora'
import { HeadingDomAdapter } from '../infrastructure/heading-dom-adapter'
import type { TyporaUndoApi } from '../infrastructure/typora-adapter'
import { OutlineLabelController } from '../heading-numbering/outline-label-controller'
import { numberedCopy, numberedCopyAction } from './numbered-copy'
import { headingRules } from './heading-rules'
import { liveHeadingFrame } from './heading-exceptions'
import { outlineActions } from './outline-actions'
import { headingActions } from './heading-source-actions'
import { NumberingPersistenceService } from '../heading-numbering/numbering-persistence-service'
import { isAdaptiveNumberingStyleExplicit } from '../heading-numbering/numbering-persistence-settings'
import { resolveOverrides, sourceOverrides, hasExplicitDocumentHeadingFormat } from '../heading-numbering/heading-display-plan'
import { readHeadingStore, headingScope } from './heading-scope'
import { managedHeadingPrefix, protectHeadingNumbers, protectSourceHeadings } from '../heading-numbering/managed-heading-edit'
import { HEADING_LEVELS, DEFAULT_HEADING_LEVEL_POSITION, type HeadingLevel, type HeadingLevelPosition } from '../heading-numbering/heading-types'
import { requireSource } from './source-safety-entry'
import { acquireToc } from './shared-toc'
import { headingDocumentKey } from './document-context'
import { HeadingPage } from './heading-preferences'
import type { PackageFeature } from './package-host'
import '../heading-numbering/heading-labels.scss'
import '../heading-numbering/outline-labels.scss'

/** Minimal host for the same authority, layout, ownership and source planner as the full editor. */
export const activate: PackageFeature = (host, scope) => {
  const { app, settings, home } = host
  const source = requireSource(scope), { session } = source
  const properties = new DocumentPropertiesSession(session)
  const typography = new TypographyControl(() => session.binding().editorPath ?? '',isDocumentTitle,properties)
  scope.own(() => typography.dispose())
  const refreshMetadata = () => {
    typography.refresh()
    typography.syncMetadata(document.querySelector('#write > .md-meta-block'))
  }
  refreshMetadata()
  scope.own(app.commands.register({ id:'ranzhi.inkchapter:inkchapter.document.show-properties',title:'墨章：显示文档属性',scope:'editor',callback:() => typography.showProperties() }))
  scope.own(app.commands.register({ id:'ranzhi.inkchapter:inkchapter.document.typography',title:'墨章：文档排版',scope:'editor',callback:() => typography.show() }))
  scope.provide('heading.typography',typography)
  const key = headingDocumentKey(host)
  const adapter = new HeadingDomAdapter(), outline = new OutlineLabelController()
  const toc = acquireToc(host, scope, 'headings')
  const boundDocument = () => !scope.signal.aborted && !session.disposed && !session.binding().mismatch && !!key()
  const current = () => boundDocument() && !document.body.classList.contains('typora-sourceview-on')
  const effective = () => headingScope(settings, key(),app.workspace.activeFile)
  const followDocument = () => {
    const config = persistence.getConfig(), prefs = persistence.getSettings(), id = key()
    const adaptive = prefs.existingNumberPolicy === 'adaptive'
    return adaptive && !hasExplicitDocumentHeadingFormat(readHeadingStore(settings), id)
      && (!isAdaptiveNumberingStyleExplicit(config, id) || prefs.adaptiveNumberingStyle === 'document')
  }
  let root: HTMLElement | null = null, bound: string | null = null
  let pending: number | undefined
  const clear = () => {
    adapter.clearNumbering(); adapter.clearHeadingNumberPositions(); adapter.setEditorRoot(null)
    outline.clearOutlineNumbering(); toc.sync([])
    bound = root = null
  }
  const refresh = () => {
    if (scope.signal.aborted) return
    const next = document.getElementById('write'), id = key()
    if (bound !== id || root !== next || !current()) clear()
    toolbar.refresh()
    if (!current() || !id || !next) return
    root = next; bound = id
    adapter.setEditorRoot(root)
    const { config } = effective()
    const items = adapter.collectHeadingBindings(), elements = items.map(h => h.element)
    persistence.refreshStructure(items)
    const headings = items.map(({ key, text, level }) => ({ key, text, level }))
    adapter.clearSourceNumberMasks()
    const labels = headings.map(() => '')
    adapter.clearNumbering('labels', elements)
    const positions = {} as Record<HeadingLevel, HeadingLevelPosition>
    for (const level of HEADING_LEVELS) positions[level] = config.levels[level]?.position ?? DEFAULT_HEADING_LEVEL_POSITION
    adapter.applyHeadingNumberPositions(positions, elements)
    outline.syncDocumentContext(id, 'heading-module')
    outline.syncAfterRefresh(id, headings, labels)
    toc.sync(elements.map(element => ({ element, label: '' })))
  }
  const schedule = () => {
    if (pending !== undefined || scope.signal.aborted) return
    pending = requestAnimationFrame(() => { pending = undefined; refresh() })
  }
  const write = (markdown: string, permit?: () => boolean) => {
    if (!current()) throw Error('SOURCE_UNBOUND')
    const lease = session.lease()
    if (permit) session.commitAutomatic(markdown, 'numbering', lease, permit)
    else session.commit(markdown, 'numbering', lease)
  }
  const persistence: NumberingPersistenceService = new NumberingPersistenceService({
    editorRevision: () => !current() || session.composing ? null : session.revision,
    settings, getDocumentKey: key, automaticWriteRevision: () => session.automaticWriteRevision,
    getMarkdown: () => current() ? editor.getMarkdown() : null,
    getActiveFilePath: () => boundDocument() ? session.binding().editorPath : null,
    getHeadingSettings: () => effective().config,
    shouldUseAdaptiveDocumentStyle: followDocument,
    getSourceOverrideEntries: () => {
      if (!boundDocument()) throw Error('SOURCE_UNBOUND')
      const { config, overrides, counterPolicy } = effective()
      const area = document.getElementById('write')
      if (!area) throw Error('SOURCE_UNBOUND')
      const live = new HeadingDomAdapter()
      live.setEditorRoot(area)
      const headings = live.collectHeadingBindings()
      return sourceOverrides(headings, resolveOverrides(headings, overrides, config), counterPolicy)
    },
    history: () => {
      const undo = (editor as unknown as TyporaUndoApi).undo
      if (boundDocument() && Array.isArray(undo?.commandStack) && typeof undo.index === 'number') {
        return { generation: session.generation, index: undo.index, commandStack: undo.commandStack }
      }
    },
    reloadContent: write, reloadContentPreservingUndo: write, onSourceNumberWritten: schedule,
    notify: (kind, message) => session.tasks[kind](message),
    onEditorEdit: listener => app.features.markdownEditor.on('edit', listener),
    onDocumentSwitch: listener => {
      const off = ['file:open','active-leaf:change'].map(event => app.workspace.on(event as never, listener as never))
      return () => off.forEach(fn => fn())
    },
  })
  scope.own(() => persistence.dispose())
  persistence.start()
  for (const action of headingActions(() => current() ? persistence : undefined)) scope.expose(action)
  for (const action of outlineActions(current,() => current() && bound === key() && root === document.getElementById('write')
    ? outline.currentFrame(bound,adapter.collectHeadingBindings()) : undefined)) scope.expose(action)
  scope.expose(numberedCopyAction(current, target => numberedCopy(document,editor,() => {
    const markdown = session.lease().markdown
    return source.numberedCopy(markdown) ?? persistence.materializeHeadingCopy(markdown).nextMarkdown
  },target)))
  scope.provide('heading.rules',headingRules(host.configuration,() => boundDocument() ? key() : null,undefined,
    () => app.workspace.activeFile ?? null,() => current() ? liveHeadingFrame(session.lease().markdown) : null))
  scope.provide('heading.facts', () => current() ? persistence.getDiagnosticsFacts() : null)
  scope.own(source.bindHeadings({ persistence, reconcile: schedule, allowProperties:(before,after)=>properties.allows(before,after) }))
  scope.own(protectSourceHeadings(persistence, () => !session.composing && !session.disposed && !session.binding().mismatch && !!key()))
  scope.own(protectHeadingNumbers(el => current() && !session.composing ? managedHeadingPrefix(el, persistence) : null))
  scope.own(() => { if (pending !== undefined) cancelAnimationFrame(pending); clear(); outline.stop() })
  const toggle = (field: 'enabled' | 'headingNumberingVisible') => {
    const documentKey = key()
    if (!boundDocument() || !documentKey) return
    const store = readHeadingStore(settings)
    const config = effective().config
    try {
      host.configuration.commitNumbering('headingNumberingScopes', saveHeadingSwitches(store, documentKey, { [field]: config[field] === false }), () => {
        if (!boundDocument() || key() !== documentKey) throw Error('SOURCE_UNBOUND')
      })
    } catch { session.tasks.warning('无法保存当前文档的标题编号设置，请检查文档和配置状态。') }
  }
  const toolbar = bindOutlineMenu(document, 'numbering', {
    ready: boundDocument,
    state: () => headingNumberingState(effective().config),
    refreshNumbering: () => persistence.refreshNumbering(),
    toggleNumbering: () => toggle('enabled'),
    toggleNumberingVisibility: () => toggle('headingNumberingVisible'),
  })
  scope.own(toolbar.dispose)
  scope.own(app.commands.register({ id: 'ranzhi.inkchapter:inkchapter.heading.renumber', title: '刷新标题编号',
    scope: 'editor', callback: () => { if (current()) persistence.refreshNumbering() } }))
  scope.own(settings.onChange('headingNumberingScopes', () => {
    toolbar.refresh()
    persistence.refreshEditor()
  }))
  outline.start()
  for (const event of ['file:open','active-leaf:change']) scope.own(app.workspace.on(event as never, (() => { clear(); toolbar.documentChanged(); observe(); refreshMetadata() }) as never))
  const watch = new MutationObserver(records => {
    if (watched !== document.getElementById('write')) { observe(); refreshMetadata(); return }
    if (records.some(r=>r.target===document.body || r.target===watched &&
        [...r.addedNodes,...r.removedNodes].some(n=>n instanceof Element && n.matches('.md-meta-block')) ||
        (r.target instanceof Element ? r.target : r.target.parentElement)?.matches('.md-meta-block'))) refreshMetadata()
    else if (records.some(r=>r.target===watched)) typography.refresh()
    // A native reload can skip markdownEditor.edit, especially on redo.
    if (watched && current() && records.some(r => r.type === 'childList' && r.target === watched)) {
      persistence.reconcileClearHistory()
      if (!session.composing && key() === bound) reconcileNativeHeadings(editor, watched, records)
    }
    if (records.some(r => r.target === document.body || r.target === root || r.target instanceof Element && r.target.closest('h1,h2,h3,h4,h5,h6') || r.target.parentElement?.closest('h1,h2,h3,h4,h5,h6'))) schedule()
  })
  let watched: HTMLElement | null = null
  const observe = () => {
    watch.disconnect()
    watch.observe(document.body, { attributes: true, attributeFilter: ['class'] })
    const area = document.getElementById('write')
    watched = area
    if (area) watch.observe(area, { childList: true, characterData: true, subtree: true })
    schedule()
  }
  scope.own(() => watch.disconnect())
  for (const k of ['headingNumberingScopes','numberingPersistence','levelRange','specialNumbering','formatLibrary'] as const) scope.own(settings.onChange(k, schedule))
  scope.own(app.features.markdownEditor.on('edit', () => {
    if (watched !== document.getElementById('write')) observe()
    persistence.reconcileClearHistory()
  }))
  scope.own(app.commands.register({ id: 'ranzhi.inkchapter:inkchapter.heading.write', title: '墨章：将缺失标题编号写入正文', scope: 'editor', callback: () => {
    if (!current() || session.composing || session.isSourceWriteBlocked()) return session.tasks.warning('当前文档暂不可写。')
    const result = persistence.runSync('command-fill-missing', 'source', 'preserve')
    if (!result.ok) session.tasks.warning('未能写入标题编号，请检查文档状态。')
  } }))
  const view = new HeadingPage(settings, key, persistence, scope.signal, session, listener => {
    const off = ['file:open', 'active-leaf:change'].map(event =>
      app.workspace.on(event as never, listener as never))
    return () => off.forEach(dispose => dispose())
  }, (next, check) => host.configuration.commitNumbering('headingNumberingScopes', next, check))
  scope.own(home.addPage({ id: 'headings', title: view.name, view }))
  observe()
}
