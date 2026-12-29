import { editor } from 'typora'
import { SettingTab } from '@typora-community-plugin/core'
import { CaptionProjection, type CaptionCollector, type CaptionTarget, type ReconcileItem } from '../heading-numbering/caption-projection'
import { DEFAULT_CAPTION_SETTINGS, resolveCaptionAnchor, type CaptionRecord, type CaptionTargetType as Kind } from '../heading-numbering/caption-system'
import { loadCaptionStore } from '../heading-numbering/caption-store'
import { computeProductionDesiredCaptionStates } from '../heading-numbering/caption-semantic-bridge'
import { objectPolicies } from './object-policies'
import { objectRules } from './object-rules'
import { figureBindings, firstFigureName } from '../image-management/managed-figure'
import { captionActions } from './numbering-actions'
import { HeadingNumberingAuthority } from '../heading-numbering/heading-numbering-snapshot'
import { HeadingDomAdapter } from '../infrastructure/heading-dom-adapter'
import { resolveOverrides, sourceOverrides } from '../heading-numbering/heading-display-plan'
import { captionNumberControls, migrateObjectNumberingConfig } from '../heading-numbering/object-numbering-settings'
import { getPublicPresetOptions, selectObjectPreset } from '../heading-numbering/object-numbering-presets'
import type { ObjectNumberingConfig } from '../heading-numbering/object-numbering-engine'
import { ObjectNumberPersistenceService } from '../heading-numbering/object-number-persistence-service'
import { scanMarkdownNumberedObjects, visibleCaption, type ObjectNumberingConfigs, type ParsedNumberedObjects } from '../heading-numbering/object-number-persistence'
import { headingDocumentKey, documentKeyReader } from './document-context'
import { readObjectStructure } from './structure-snapshot'
import { headingScope } from './heading-scope'
import { requireSource } from './source-safety-entry'
import type { PackageHost, PackageFeature } from './package-host'
import '../heading-numbering/caption-base.scss'
import '../heading-numbering/caption-layout.scss'

type Position = 'above' | 'below'
interface Label { caption: string | null; existing: boolean; below: boolean }
export type CaptionReader = (markdown: string) => { scan:ParsedNumberedObjects; labels:ReadonlyMap<string, readonly Label[]> } | undefined

class CaptionPage extends SettingTab {
  constructor(private kind: Kind, private title: string, private settings: PackageHost['settings'], private signal: AbortSignal,
    private runtime: ReturnType<typeof captionRuntime>) { super() }
  get name() { return this.title }
  onhide() { this.containerEl.replaceChildren() }
  onshow() {
    this.onhide()
    const { kind, settings } = this
    const read = () => migrateObjectNumberingConfig(kind, settings.get('caption')?.types?.[kind])
    const patch = (value: Partial<ObjectNumberingConfig>) => {
      if (this.signal.aborted) return
      const saved = settings.get('caption') ?? DEFAULT_CAPTION_SETTINGS
      const previous = saved.types?.[kind] ?? DEFAULT_CAPTION_SETTINGS.types[kind]
      settings.set('caption', { ...saved, types: { ...saved.types, [kind]: { ...previous, ...value } } })
    }
    const current = read()
    this.addSetting(row => {
      row.addName(this.name)
      row.addDescription('关闭时保留 Markdown 中已有的题注。')
      row.addCheckbox(input => {
        input.checked = current.enabled; input.setAttribute('aria-label', this.name)
        input.onchange = () => { patch({ enabled: input.checked }); this.onshow() }
      })
    })
    for (const { key, label, detail } of captionNumberControls) this.addSetting(row => {
      row.addName(label)
      row.addDescription(detail)
      row.addCheckbox(input => {
        input.setAttribute('aria-label', this.name + label)
        input.checked = current[key] !== false
        input.disabled = !current.enabled
        input.onchange = () => patch({ [key]: input.checked })
      })
    })
    this.addSetting(row => {
      row.addName('编号格式')
      row.addSelect(input => {
        input.setAttribute('aria-label', this.name + '格式')
        const options = getPublicPresetOptions()
        if (current.preset === 'legacy-custom') input.add(new Option('保留原有格式', 'legacy-custom'))
        for (const option of options) input.add(new Option(option.label, option.value))
        input.value = current.preset ?? 'global'
        input.onchange = () => {
          const selected = options.find(o => o.value === input.value)
          if (selected) { patch(selectObjectPreset(selected.value)); this.onshow() }
        }
      })
    })
    if (kind !== 'code') return
    const { key, persistence } = this.runtime
    const doc = key(), original = persistence.getSettings()
    const scope = JSON.stringify(original)
    this.addSetting(row => {
      row.addName('当前文档的题注保存方式')
      row.addDescription('选择保存时写入只授权代码题注；已有原文保留。仅显示不会移除已写入的题注。')
      row.addSelect(input => {
        input.setAttribute('aria-label', '当前文档的题注保存方式')
        input.disabled = !doc
        input.add(new Option('仅显示', 'render'))
        input.add(new Option('保存时写入代码题注', 'save'))
        const codeSave = original.codeOnly && original.storageMode === 'source' && original.syncTiming === 'save'
          && original.existingCaptionPolicy === 'preserve'
        if (original.storageMode !== 'render' && !codeSave) input.add(new Option('沿用已有题注策略', 'custom'))
        input.value = original.storageMode === 'render' ? 'render' : codeSave ? 'save' : 'custom'
        input.onchange = () => {
          if (this.signal.aborted) return
          if (!doc || key() !== doc || JSON.stringify(persistence.getSettings()) !== scope) { this.onshow(); return }
          if (input.value === 'save') persistence.setSettings({ codeOnly: true, storageMode: 'source',
            existingCaptionPolicy: 'preserve', syncTiming: 'save' }, 'document')
          else if (input.value === 'render') persistence.setSettings({ storageMode: 'render' }, 'document')
          this.onshow()
        }
      })
    })
  }
}

/** One source owner and one DOM pass per host, regardless of the installed combination. */
function captionRuntime(host: PackageHost, source: ReturnType<typeof requireSource>) {
  const { app, settings } = host, { session } = source
  const key = documentKeyReader(app, id => {
    const saved = settings.get('objectNumberingPersistence')
    return !!(saved?.documentOverrides?.[id] || saved?.ownership?.[id])
  })
  const chapterKey = headingDocumentKey(host)
  const collectors = new Map<Kind, CaptionCollector>()
  const cleanups: (() => void)[] = []
  const authority = new HeadingNumberingAuthority()
  let root: HTMLElement | null = null, bound: string | null = null, disposed = false
  let records: CaptionRecord[] = []
  let projectedNames = new WeakMap<HTMLElement, string>()
  let pending: number | undefined
  const adapter = new CaptionProjection(() => root, { [Symbol.iterator]: () => collectors.values() })
  const current = () => !disposed && !session.disposed && !document.body.classList.contains('typora-sourceview-on') && !!key()
  const configs = (): ObjectNumberingConfigs => {
    const raw = settings.get('caption')?.types
    const config = (kind: Kind) => {
      const value = migrateObjectNumberingConfig(kind, raw?.[kind])
      return { ...value, enabled: collectors.has(kind) && value.enabled }
    }
    return { figure: config('figure'), table: config('table'), code: config('code'),
      formula: { ...migrateObjectNumberingConfig('formula', undefined), enabled: false } }
  }
  const persistence = new ObjectNumberPersistenceService({
    settings, getDocumentKey: key, automaticWriteRevision: () => session.automaticWriteRevision,
    getMarkdown: () => current() && chapterKey() && document.getElementById('write') ? editor.getMarkdown() : null,
    getActiveFilePath: () => current() ? session.binding().editorPath : null,
    getHeadingSettings: () => headingScope(settings, chapterKey(), app.workspace.activeFile).config,
    getObjectNumberingConfigs: configs,
    getSourceOverrideEntries: () => {
      const area = document.getElementById('write'), id = chapterKey()
      if (!area || !id || !current()) throw Error('SOURCE_UNBOUND')
      const headings = new HeadingDomAdapter(); headings.setEditorRoot(area)
      const items = headings.collectHeadingBindings(), { config, overrides, counterPolicy } = headingScope(settings, id, app.workspace.activeFile)
      return sourceOverrides(items, resolveOverrides(items, overrides, config), counterPolicy)
    },
    reloadContentPreservingUndo: (next, removeOwned, permit) => {
      if (!current()) throw Error('SOURCE_UNBOUND')
      const lease = session.lease()
      if (permit) session.commitAutomatic(next, 'numbering', lease, permit)
      else session.commit(next, removeOwned ? 'remove-owned-tag' : 'numbering', lease)
    },
    onEditorEdit: listener => app.features.markdownEditor.on('edit', listener),
    onDocumentSwitch: listener => {
      const off = ['file:open', 'active-leaf:change'].map(event => app.workspace.on(event as never, listener as never))
      return () => off.forEach(fn => fn())
    },
  })
  const clear = () => {
    adapter.releaseOwnedCaptions(); authority.invalidate(); records = []; root = null; bound = null
    projectedNames = new WeakMap()
  }
  function plan(markdown: string) {
    const doc = key(), chapter = chapterKey(), area = document.getElementById('write')
    if (doc !== bound || area !== root) clear()
    if (!doc || !chapter || !area || !current()) { clear(); return }
    if (!root) {
      root = area; bound = doc
      const vault = app.vault?.path
      records = vault ? loadCaptionStore(doc, vault) ?? [] : []
    }
    const rules = configs()
    const targets = adapter.collectTargets().filter(t => rules[t.type].enabled)
    const scan = scanMarkdownNumberedObjects(markdown, rules)
    const sources = scan.objects
    const { snapshot, preceding } = readObjectStructure(settings, area, chapter, authority, targets.map(t => t.root),app.workspace.activeFile)
    const descriptors = adapter.toDescriptors(targets), names = new Map<CaptionTarget, CaptionRecord | null>()
    for (const record of records) {
      if (!collectors.has(record.type) || record.targetAnchor.type !== record.type) continue
      const match = resolveCaptionAnchor(record.targetAnchor, descriptors)
      if (match.decision !== 'STRONG') continue
      const target = targets[match.index]
      if (target) names.set(target, names.has(target) ? null : record)
    }
    const indices = new Map(targets.map((target, index) => [target, index]))
    const fixed = new Map(sources.filter(s => s.definition && s.definition.mode !== 'auto')
      .map(s => [s.kind + ':' + s.ordinal, s.caption?.numberText]))
    const entries = targets.map((target, i) => ({
      stableIdentity: target.type + ':' + target.ordinal, objectKind: target.type,
      fixedNumber: fixed.get(target.type + ':' + target.ordinal),
      precedingHeadingStableIdentity: preceding[i]?.stableIdentity ?? null,
      name: target.alt?.trim() || names.get(target)?.title || '',
    }))
    const states = computeProductionDesiredCaptionStates(snapshot, entries, rules)
    const desired: ReconcileItem[] = []
    const styled: { target: CaptionTarget; position: Position; prefix: string; explicit?: boolean; fallback?: string; showNumbering?: boolean; title?: string }[] = []
    const labels = new Map<Kind, Label[]>()
    const semanticNames = new WeakMap<HTMLElement, string>()
    for (const kind of collectors.keys()) {
      if (!rules[kind].enabled) continue
      const objects = sources.filter(s => s.kind === kind), live = targets.filter(t => t.type === kind)
      if (objects.length !== live.length) continue // Never assign a neighbouring object's caption while Typora rebuilds.
      const exported: Label[] = []
      labels.set(kind, exported)
      const rule = rules[kind]
      for (const target of live) {
        const index = indices.get(target)!, state = states[index], entry = entries[index]
        if (!state || state.stableIdentity !== entry.stableIdentity) throw Error('题注对象未能匹配')
        const obj = objects[target.ordinal], caption = obj.caption
        const embedded = !!obj.definition?.imageTitle
        const name = embedded ? caption?.title ?? '' : caption?.title?.trim() || (!caption || kind === 'figure' ? entry.name : '')
        if (name && !obj.blocked && !obj.duplicateCaptions.length) semanticNames.set(target.root, name)
        const position = caption?.placement ?? rule.position
        const side = position === 'below' ? 'below' : 'above'
        const existing = !!caption || adapter.hasHtmlTableCaption(target)
        if (embedded) desired.push({ target, title:name, label:obj.definition!.mode === 'none' ? name : obj.definition!.text,
          position:'below', showNumbering:rule.showNumbering, prefix:rule.prefix, captionId:'auto-figure-' + target.ordinal })
        else if (existing) styled.push({ target, position: side, prefix: rule.prefix, explicit: !!obj.definition, title: caption?.title, showNumbering: rule.showNumbering,
          fallback: !caption?.title ? obj.figureAlt?.trim() : undefined })
        else desired.push({ target, title: entry.name, label: state.renderedLabel, position: side,
          showNumbering: rule.showNumbering, prefix: rule.prefix,
          captionId: names.get(target)?.captionId ?? 'auto-' + kind + '-' + target.ordinal })
        exported.push({ caption: obj.duplicateCaptions.length ? null : visibleCaption(obj) ?? (existing ? null : state.renderedLabel),
          below: side === 'below', existing })
      }
    }
    if (doc !== key() || chapter !== chapterKey() || !area.isConnected || !current()) { clear(); return }
    return { scan, labels, styled, desired, semanticNames }
  }
  const refresh = () => {
    if (!current()) { clear(); return }
    const result = plan(editor.getMarkdown())
    if (!result) return
    projectedNames = result.semanticNames
    adapter.decorateSourceCaptions(result.styled)
    adapter.reconcileCaptions(result.desired)
  }
  const schedule = () => {
    if (disposed || pending != null) return
    pending = requestAnimationFrame(() => {
      pending = undefined
      try { refresh() } catch (e) { clear(); console.warn('[InkChapter] 题注刷新失败', e instanceof Error ? e.name : 'unknown') }
    })
  }
  let sourceView = false, watched: HTMLElement | null = null
  const watch = new MutationObserver(changes => {
    if (watched !== document.getElementById('write')) { bind(); return }
    if (changes.some(change => {
      if (change.target === document.body) {
        const next = document.body.classList.contains('typora-sourceview-on')
        if (next === sourceView) return false
        sourceView = next; return true
      }
      if (change.type === 'attributes') return collectors.has('figure') && change.target instanceof HTMLImageElement
      const el = change.target instanceof Element ? change.target : change.target.parentElement
      if (el?.closest('.inkchapter-caption, .CodeMirror, mjx-container, .md-math-block, .md-toc')) return false
      if (change.type === 'characterData') return !!el?.closest('p, h1, h2, h3, h4, h5, h6')
      return [...change.addedNodes, ...change.removedNodes].some(n => !(n instanceof Element && n.matches('.inkchapter-caption')))
    })) schedule()
  })
  function bind() {
    watch.disconnect(); clear()
    watched = document.getElementById('write')
    sourceView = document.body.classList.contains('typora-sourceview-on')
    watch.observe(document.body, { attributes: true, attributeFilter: ['class'] })
    if (watched) watch.observe(watched, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['alt', 'src'] })
    schedule()
  }
  function dispose() {
    disposed = true; watch.disconnect()
    if (pending != null) cancelAnimationFrame(pending)
    for (const cleanup of cleanups.reverse()) cleanup()
    persistence.dispose(); clear(); runtimes.delete(host)
  }
  try {
    cleanups.push(source.bindObjects(persistence))
    persistence.start()
    for (const event of ['file:open', 'active-leaf:change']) cleanups.push(app.workspace.on(event as never, bind as never))
    for (const setting of ['caption','headingNumberingScopes','levelRange','specialNumbering','formatLibrary'] as const) {
      cleanups.push(settings.onChange(setting, schedule))
    }
    cleanups.push(app.features.markdownEditor.on('edit', () => {
      if (watched !== document.getElementById('write')) bind()
    }))
    bind()
  } catch (e) { dispose(); throw e }
  function captionFrame(markdown: string) {
    const doc = key(), file = app.workspace.activeFile, vault = app.vault?.path
    if (!current() || !doc || !file || !vault || doc !== bound || root !== document.getElementById('write') || markdown !== editor.getMarkdown()) return
    return { key:doc,file,vault,adapter,records,publish(next: CaptionRecord[]) {
      if (!current() || key() !== doc || markdown !== editor.getMarkdown()) throw Error('STALE_PLAN')
      records = next
      refresh()
    } }
  }
  const image = (el: HTMLElement) => {
    if (!current() || !root?.contains(el)) return null
    const owner = adapter.resolveCaptionOwnerRoot(el)
    if (owner?.type !== 'figure' || !root.contains(owner.root)) return null
    return owner.root instanceof HTMLImageElement ? owner.root : owner.root.querySelector('img')
  }
  const semanticName = (el: HTMLElement) => {
    const owner = el.tagName === 'IMG' ? el.closest<HTMLElement>('p, figure') ?? el : el
    return bound && root?.contains(owner) ? projectedNames.get(owner) : undefined
  }
  return { collectors, schedule, dispose, key, persistence, captionFrame, image, semanticName, read: (markdown: string) => {
    if (!current() || markdown !== editor.getMarkdown()) return undefined
    const result = plan(markdown)
    return result && { scan:result.scan, labels:result.labels }
  } }
}

const runtimes = new WeakMap<PackageHost, ReturnType<typeof captionRuntime>>()
export function captionFeature(kind: Kind, title: string, collect: CaptionCollector, attach?: () => () => void): PackageFeature {
  return (host, scope) => {
    const runtime = runtimes.get(host) ?? captionRuntime(host, requireSource(scope))
    runtimes.set(host, runtime)
    runtime.collectors.set(kind, collect)
    scope.own(() => {
      runtime.collectors.delete(kind)
      if (runtime.collectors.size) runtime.schedule()
      else runtime.dispose()
    })
    for (const action of captionActions(kind, () => scope.signal.aborted ? undefined : runtime.persistence,runtime.captionFrame)) scope.expose(action)
    scope.provide(kind + '.rules',objectRules(kind,host.configuration))
    if (kind === 'code') scope.provide('object.rules',objectPolicies(host.configuration,runtime.key))
    const read: CaptionReader = markdown => scope.signal.aborted ? undefined : runtime.read(markdown)
    scope.provide(kind + '.captions', Object.assign(read, {
      facts: () => scope.signal.aborted ? null : runtime.persistence.getDiagnosticsFacts(),
      semanticName: runtime.semanticName,
      ...(kind === 'figure' && {
        image: runtime.image, bindings: (text: string) => figureBindings(text, runtime.persistence.getDiagnosticsFacts().configs),
        firstName: firstFigureName.bind(null,runtime.persistence),
      }),
    }))
    if (attach) scope.own(attach())
    const view = new CaptionPage(kind, title, host.settings, scope.signal, runtime)
    scope.own(host.home.addPage({ id: kind + '-caption', title, view }))
    runtime.schedule()
  }
}
