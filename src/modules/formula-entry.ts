import { objectRules } from './object-rules'
import { formulaAction } from './formula-action'
import { hashFormulaSource } from '../heading-numbering/display-formula-source'
import type { ExportEquation } from './export-plan'
import { editor } from 'typora'
import { SettingTab } from '@typora-community-plugin/core'
import { readTyporaAutoNumberingForMath } from '../infrastructure/math-host'
import { FormulaNumberingAdapter } from '../heading-numbering/formula-numbering-adapter'
import { scanDisplayFormulas, resolveEffectiveFormulaMode, normalizeTyporaAutoNumberingPolicy } from '../heading-numbering/formula-projection-controller'
import { classifyFormulaSemanticResolution } from '../heading-numbering/formula-semantic-resolution'
import { planSnapshotFormulas } from '../heading-numbering/formula-snapshot-plan'
import { formulaOwnsNumber } from '../heading-numbering/formula-source-identity'
import { migrateObjectNumberingConfig } from '../heading-numbering/object-numbering-settings'
import { getPublicPresetOptions, selectObjectPreset } from '../heading-numbering/object-numbering-presets'
import type { ObjectNumberingConfig } from '../heading-numbering/object-numbering-engine'
import { readObjectStructure } from './structure-snapshot'
import { headingDocumentKey } from './document-context'
import { HeadingNumberingAuthority } from '../heading-numbering/heading-numbering-snapshot'
import type { PackageFeature } from './package-host'
import '../heading-numbering/formula-presentation.scss'

class FormulaPage extends SettingTab {
  get name() { return '公式编号' }
  constructor(private read: () => ObjectNumberingConfig, private patch: (value: Partial<ObjectNumberingConfig>) => void) { super() }
  onshow() {
    this.containerEl.replaceChildren()
    const current = this.read()
    this.addSetting(row => {
      row.addName('独立公式编号')
      row.addDescription('按公式块编号，保留原有标签。不会改写公式源码或行内数学设置。')
      row.addCheckbox(input => {
        input.checked = current.enabled
        input.onchange = () => this.patch({ enabled: input.checked })
      })
    })
    this.addSetting(row => {
      row.addName('编号格式')
      row.addSelect(input => {
        const options = getPublicPresetOptions()
        if (current.preset === 'legacy-custom') input.add(new Option('保留原有格式', 'legacy-custom'))
        for (const item of options) input.add(new Option(item.label, item.value))
        input.value = current.preset ?? 'global'
        input.onchange = () => {
          const choice = options.find(o => o.value === input.value)
          if (choice) {
            this.patch(selectObjectPreset(choice.value))
            this.onshow()
          }
        }
      })
    })
  }
}

export const activate: PackageFeature = (host, scope) => {
  const { app, settings, home } = host
  scope.provide('formula.rules',objectRules('formula',host.configuration))
  const key = headingDocumentKey(host)
  const authority = new HeadingNumberingAuthority()
  const read = () => migrateObjectNumberingConfig('formula', settings.get('captionFormula'))
  let root: HTMLElement | null = null, current: string | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const adapter = new FormulaNumberingAdapter(() => root)
  let exported: ExportEquation[] = [], exportedSource = ''
  const invalidate = () => { exported = []; exportedSource = '' }
  const release = () => { invalidate(); authority.invalidate(); adapter.clearAll(); root = null; current = null }
  const projections = () => {
    if (!root?.isConnected || scope.signal.aborted || !current || key() !== current || !read().enabled ||
        document.body.classList.contains('typora-sourceview-on') || editor.getMarkdown() !== exportedSource) return []
    return exported
  }
  scope.provide('formula.facts', projections)
  scope.expose(formulaAction(() => key() && !document.body.classList.contains('typora-sourceview-on') ? editor.getMarkdown() : undefined, projections))
  const refresh = () => {
    if (scope.signal.aborted) return
    invalidate()
    const cfg = read(), next = document.getElementById('write'), doc = key()
    if (current !== doc || root !== next) release()
    if (!doc || !next || !cfg.enabled || document.body.classList.contains('typora-sourceview-on')) { release(); return }
    const { mode } = resolveEffectiveFormulaMode({ configuredMode: cfg.formulaMode ?? 'typora-native',
      enabled: cfg.enabled, typoraAutoNumberingPolicy: normalizeTyporaAutoNumberingPolicy(readTyporaAutoNumberingForMath()) })
    if (mode === 'typora-native') { release(); return }
    root = next
    current = doc
    const targets = adapter.collectFormulaTargets()
    if (!targets.length) { adapter.clearAll(); return }
    const markdown = editor.getMarkdown()
    const sources = scanDisplayFormulas(markdown)
    if (sources.length !== targets.length) { adapter.clearAll(); return }
    const { snapshot, preceding } = readObjectStructure(settings, root, doc, authority, targets.map(t => t.root),app.workspace.activeFile)
    const resolutions = preceding.map(state => classifyFormulaSemanticResolution(
      !!state, state ? null : 'NO_PRECEDING_HEADING', state?.stableIdentity ?? null, state))
    if (resolutions.some(r => r.decision === 'TRANSIENT_UNRESOLVED')) { adapter.clearAll(); return }
    const plans = planSnapshotFormulas(snapshot, resolutions, cfg)
    if (key() !== doc || !root.isConnected || targets.some(t => !next.contains(t.root))) { release(); return }
    adapter.reconcile(targets.map((target, i) => {
      const plan = plans[i]
      const label = formulaOwnsNumber(sources[i], plan.rawNumber) ? '' : plan.renderedNumber
      return { target, renderedNumber: label, label, mode, enabled: true }
    }))
    exported = plans.map((p, i) => ({ cid: targets[i].root.getAttribute('cid'),
      sourceHash: hashFormulaSource(sources[i].tex), sourceNumberPresent: formulaOwnsNumber(sources[i], p.rawNumber),
      renderedNumber: p.renderedNumber }))
    exportedSource = markdown
  }
  const schedule = () => {
    if (timer !== undefined || scope.signal.aborted) return
    timer = setTimeout(() => {
      timer = undefined
      try { refresh() } catch (error) {
        release()
        console.warn('[InkChapter] 公式编号暂不可用', error instanceof Error ? error.name : 'unknown')
      }
    }, 90)
  }
  let sourceView = document.body.classList.contains('typora-sourceview-on')
  const structural = '.md-math-block,h1,h2,h3,h4,h5,h6'
  const watch = new MutationObserver(records => {
    if (records.some(record => {
      if (record.type === 'attributes') {
        const next = document.body.classList.contains('typora-sourceview-on')
        if (next === sourceView) return false
        sourceView = next
        return true
      }
      if (record.type === 'characterData') return !!record.target.parentElement?.closest('h1,h2,h3,h4,h5,h6')
      const parent = record.target as Element
      if (parent.closest?.('[data-inkchapter-formula-number]')) return false
      return [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)].some(node =>
        !(node.nodeType === 1 && (node as Element).hasAttribute('data-inkchapter-formula-number')) &&
        (parent.closest?.(structural) || (node.nodeType === 1 &&
          ((node as Element).matches(structural) || (node as Element).querySelector(structural)))))
    })) schedule()
  })
  const bind = () => {
    watch.disconnect()
    release()
    if (read().enabled) {
      watch.observe(document.body, { attributes: true, attributeFilter: ['class'] })
      const write = document.getElementById('write')
      if (write) watch.observe(write, { childList: true, characterData: true, subtree: true })
      schedule()
    }
  }
  scope.own(() => { watch.disconnect(); clearTimeout(timer); release() })
  scope.own(settings.onChange('captionFormula', bind))
  for (const name of ['headingNumberingScopes', 'formatLibrary', 'levelRange', 'specialNumbering'] as const) {
    scope.own(settings.onChange(name, schedule))
  }
  for (const event of ['file:open','active-leaf:change']) scope.own(app.workspace.on(event as never, bind as never))
  const page = new FormulaPage(read, patch => {
    if (!scope.signal.aborted) settings.set('captionFormula', { ...read(), ...patch })
  })
  scope.own(home.addPage({ id: 'formula', title: page.name, view: page }))
  bind()
}
