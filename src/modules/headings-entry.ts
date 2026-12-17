import { editor } from 'typora'
import { HeadingDomAdapter } from '../infrastructure/heading-dom-adapter'
import type { TyporaUndoApi } from '../infrastructure/typora-adapter'
import { HeadingNumberingAuthority } from '../heading-numbering/heading-numbering-snapshot'
import { HeadingOverrideStore } from '../heading-numbering/heading-override-store'
import { OutlineLabelController } from '../heading-numbering/outline-label-controller'
import { NumberingPersistenceService } from '../heading-numbering/numbering-persistence-service'
import { isAdaptiveNumberingStyleExplicit } from '../heading-numbering/numbering-persistence-settings'
import { resolveDisplayPlan, resolveOverrides, sourceOverrides, hasExplicitDocumentHeadingFormat } from '../heading-numbering/heading-display-plan'
import { resolveEffectiveSettings } from '../heading-numbering/heading-numbering-scope-store'
import { buildAlignedHeadingDecorationProjections } from '../heading-numbering/heading-decoration-projection-v514-r4'
import { decimalHierarchicalFormatter } from '../heading-numbering/numbering-formatter'
import { managedHeadingPrefix, protectHeadingNumbers } from '../heading-numbering/managed-heading-edit'
import { clampMaxLevel, resolveEffectiveMaxLevel, HEADING_LEVELS, DEFAULT_HEADING_LEVEL_POSITION, type HeadingLevel, type HeadingLevelPosition } from '../heading-numbering/heading-types'
import { requireSource } from './source-safety-entry'
import { acquireToc } from './shared-toc'
import { documentKeyReader } from './document-context'
import { readHeadingStore, HeadingPage } from './heading-preferences'
import type { PackageFeature } from './package-host'
import '../heading-numbering/heading-labels.scss'
import '../heading-numbering/outline-labels.scss'

/** Minimal host for the same authority, layout, ownership and source planner as the full editor. */
export const activate: PackageFeature = (host, scope) => {
  const { app, settings, home } = host
  const source = requireSource(scope), { session } = source
  const key = documentKeyReader(app, id => {
    const saved = settings.get('numberingPersistence')
    return !!(settings.get('headingNumberingScopes')?.documentOverrides?.[id]
      || settings.get('levelRange')?.documentOverrides?.[id]
      || saved?.documentOverrides?.[id] || saved?.ownership?.[id])
  })
  const adapter = new HeadingDomAdapter(), outline = new OutlineLabelController()
  const authority = new HeadingNumberingAuthority()
  const toc = acquireToc(host, scope, 'headings')
  const current = () => !scope.signal.aborted && !session.disposed && !document.body.classList.contains('typora-sourceview-on') && !!key()
  const effective = () => {
    const id = key(), store = readHeadingStore(settings)
    const { effectiveSettings: config } = resolveEffectiveSettings(store, id, settings.get('formatLibrary'))
    const range = settings.get('levelRange')
    config.maxDepth = resolveEffectiveMaxLevel({ defaultMaxLevel: clampMaxLevel(range?.defaultMaxLevel), documentOverrides: range?.documentOverrides ?? {} }, id)
    const local = id ? store.documentOverrides[id] : undefined
    const overrides = new HeadingOverrideStore(id ?? '', local?.headingOverrides ?? local?.settings?._overrides)
    const counterPolicy = settings.get('specialNumbering')?.unnumberedCounterPolicy ?? 'skip'
    return { config, counterPolicy, overrides }
  }
  const policy = () => {
    const config = persistence.getConfig(), prefs = persistence.getSettings(), id = key()
    const adaptive = prefs.existingNumberPolicy === 'adaptive'
    const followDocument = adaptive && !hasExplicitDocumentHeadingFormat(readHeadingStore(settings), id)
      && (!isAdaptiveNumberingStyleExplicit(config, id) || prefs.adaptiveNumberingStyle === 'document')
    return { adaptive, followDocument, dedupe: prefs.dedupeProjectedNumbers }
  }
  let root: HTMLElement | null = null, bound: string | null = null
  let pending: number | undefined
  const clear = () => {
    adapter.clearNumbering(); adapter.clearHeadingNumberPositions(); adapter.setEditorRoot(null)
    outline.clearOutlineNumbering(); authority.invalidate(); toc.sync([])
    bound = root = null
  }
  const refresh = () => {
    if (scope.signal.aborted) return
    const next = document.getElementById('write'), id = key()
    if (bound !== id || root !== next || !current()) clear()
    if (!current() || !id || !next) return
    root = next; bound = id
    adapter.setEditorRoot(root)
    const { config, overrides, counterPolicy } = effective()
    if (!config.enabled) { clear(); return }
    const items = adapter.collectHeadingBindings(), elements = items.map(h => h.element)
    const headings = items.map(({ key, text, level }) => ({ key, text, level }))
    const map = resolveOverrides(headings, overrides, config)
    const { physical } = authority.commit(headings, config, map, counterPolicy, id)
    const labels = decimalHierarchicalFormatter.format([...physical], config)
    const projections = resolveDisplayPlan(headings, buildAlignedHeadingDecorationProjections(headings, [...physical], labels),
      new Map(physical.map(n => [n.key, n.label])), physical, policy())
    adapter.clearSourceNumberMasks()
    adapter.reconcileHeadingDecorations(projections, elements)
    const positions = {} as Record<HeadingLevel, HeadingLevelPosition>
    for (const level of HEADING_LEVELS) positions[level] = config.levels[level]?.position ?? DEFAULT_HEADING_LEVEL_POSITION
    adapter.applyHeadingNumberPositions(positions, elements)
    outline.syncDocumentContext(id, 'heading-module')
    outline.syncAfterRefresh(id, headings, projections.map(p => p.label), projections.map(p => p.gap), projections)
    toc.sync(elements.map((element, i) => ({ element, label: projections[i]?.label ?? '' })))
  }
  const schedule = () => {
    if (pending !== undefined || scope.signal.aborted) return
    pending = requestAnimationFrame(() => { pending = undefined; refresh() })
  }
  const write = (markdown: string) => {
    if (!current()) throw Error('SOURCE_UNBOUND')
    session.commit(markdown, 'numbering', session.lease())
  }
  const persistence: NumberingPersistenceService = new NumberingPersistenceService({
    settings, getDocumentKey: key,
    getMarkdown: () => current() ? editor.getMarkdown() : null,
    getActiveFilePath: () => current() ? session.binding().editorPath : null,
    getHeadingSettings: () => effective().config,
    shouldUseAdaptiveDocumentStyle: () => policy().followDocument,
    getSourceOverrideEntries: () => {
      if (!current()) throw Error('SOURCE_UNBOUND')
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
      if (current() && Array.isArray(undo?.commandStack) && typeof undo.index === 'number') {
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
  scope.provide('heading.facts', () => current() ? persistence.getDiagnosticsFacts() : null)
  scope.own(source.bindHeadings({ persistence, reconcile: schedule }))
  scope.own(protectHeadingNumbers(el => current() && !session.composing ? managedHeadingPrefix(el, persistence) : null))
  scope.own(() => { if (pending !== undefined) cancelAnimationFrame(pending); clear(); outline.stop() })
  outline.start()
  for (const event of ['file:open','active-leaf:change']) scope.own(app.workspace.on(event as never, (() => { clear(); observe() }) as never))
  const watch = new MutationObserver(records => {
    if (watched !== document.getElementById('write')) { observe(); return }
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
  const view = new HeadingPage(settings, key, persistence, scope.signal)
  scope.own(home.addPage({ id: 'headings', title: view.name, view }))
  observe()
}
