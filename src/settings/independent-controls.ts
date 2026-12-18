import type { InkChapterSettings, InkChapterUiSettings } from './settings-model'
import type { HeadingNumberingSettings, HeadingNumberingScopeStore } from '../heading-numbering/heading-types'
import type { NumberingStart } from '../heading-numbering/heading-structure'

export interface HeadingChecks {
  requireTitle: boolean
  elevateHeadingIssues: boolean
}

export function resolveHeadingChecks(ui?: Partial<InkChapterUiSettings>, key?: string | null) {
  const local = key ? ui?.headingCheckOverrides?.[key] : undefined
  return {
    enabled: ui?.diagnosticsEnabled !== false,
    requireTitle: local?.requireTitle ?? ui?.requireTitle ?? false,
    elevateHeadingIssues: local?.elevateHeadingIssues ?? ui?.elevateHeadingIssues ?? true,
  }
}

type Historical = Partial<HeadingNumberingSettings> & {
  headingStructureMode?: unknown
  headingStructureConfigured?: boolean
  showLevelOneNumber?: boolean
  headingLayoutsByMode?: { strict?: unknown; loose?: unknown }
}

export function migratedNumberingStart(s: Historical): NumberingStart {
  if (s.numberingStart === 'h1' || s.numberingStart === 'h2') return s.numberingStart
  if (s.headingStructureMode === 'strict') return 'h2'
  if (s.headingStructureMode === 'loose') return 'h1'
  return s.showLevelOneNumber === true ? 'h1' : 'h2'
}

function migrateLayouts(value: object) {
  const layout = value as Pick<Historical, 'headingLayoutsByMode' | 'headingLayoutsByStart'>
  const old = layout.headingLayoutsByMode
  if (old && typeof old === 'object') {
    layout.headingLayoutsByStart = { h1: old.loose, h2: old.strict, ...layout.headingLayoutsByStart } as HeadingNumberingSettings['headingLayoutsByStart']
  }
  delete layout.headingLayoutsByMode
}

// Called on the owned settings, before framework defaults can shadow a flat legacy store.
// Removing the old keys is the migration marker. No module activation or repair writes.
export function migrateIndependentControls(data: Partial<InkChapterSettings> & { headingNumbering?: HeadingNumberingSettings; heading_numbering_scopes?: HeadingNumberingScopeStore }, modularHeadings?: boolean): boolean {
  const flat = data.headingNumbering
  const scopes = data.headingNumberingScopes ?? data.heading_numbering_scopes
  const global: Historical | undefined = scopes?.globalDefault ?? flat
  if (!global || typeof global !== 'object') return false
  const entries = Object.entries(scopes?.documentOverrides ?? {})
  const legacy = (s?: Historical) => !!s && ['headingStructureMode', 'headingStructureConfigured', 'showLevelOneNumber', 'headingLayoutsByMode'].some(k => Object.hasOwn(s, k))
  if (!flat && !data.heading_numbering_scopes && !legacy(global)
    && !entries.some(([, d]) => legacy(d?.settings) || (d?.layoutOverrides && typeof d.layoutOverrides === 'object' && 'headingLayoutsByMode' in d.layoutOverrides))) return false

  const ui = data.ui && typeof data.ui === 'object' ? data.ui : ({} as InkChapterUiSettings)
  const localRules = { ...ui.headingCheckOverrides }
  const previous = (s: Historical, explicit: boolean): HeadingChecks => {
    const title = migratedNumberingStart({ ...s, numberingStart: undefined }) === 'h2'
    // The full build used global enabled + explicit intent for H1 checks only.
    // The modular check formerly used the effective heading service when present.
    if (modularHeadings !== undefined) {
      const active = modularHeadings && (s.enabled ?? global.enabled) === true && title
      return { requireTitle: active, elevateHeadingIssues: active }
    }
    return { requireTitle: global.enabled === true && explicit && title, elevateHeadingIssues: title }
  }
  const globalRules = previous(global, global.headingStructureConfigured === true)
  const normalize = (s: Historical) => {
    s.numberingStart = migratedNumberingStart(s)
    migrateLayouts(s)
    delete s.headingStructureMode
    delete s.headingStructureConfigured
    delete s.showLevelOneNumber
  }
  for (const [key, doc] of entries) {
    if (doc?.layoutOverrides && typeof doc.layoutOverrides === 'object') migrateLayouts(doc.layoutOverrides)
    const local: Historical | undefined = doc?.settings
    if (!local || !legacy(local)) continue
    const explicit = local.headingStructureMode === 'strict' || local.headingStructureMode === 'loose'
    if (explicit || modularHeadings !== undefined) {
      const old = previous({ ...global, ...local }, explicit || global.headingStructureConfigured === true)
      const rules = { ...localRules[key] }
      for (const rule of ['requireTitle', 'elevateHeadingIssues'] as const) {
        if (typeof ui[rule] !== 'boolean' && typeof rules[rule] !== 'boolean' && old[rule] !== globalRules[rule]) rules[rule] = old[rule]
      }
      if (Object.keys(rules).length) localRules[key] = rules
    }
    normalize(local)
  }
  if (legacy(global) || Object.keys(localRules).length) {
    ui.requireTitle ??= globalRules.requireTitle
    ui.elevateHeadingIssues ??= globalRules.elevateHeadingIssues
    if (Object.keys(localRules).length) ui.headingCheckOverrides = localRules
    data.ui = ui
  }
  normalize(global)
  if (!scopes && flat) data.headingNumberingScopes = { schemaVersion: 1, globalDefault: flat, documentOverrides: {},
    globalParagraphLayout: { defaultIndent: 'flush', flushAfterDisplayMath: true, indentShortcutEnabled: true } }
  else if (scopes) data.headingNumberingScopes = scopes
  delete data.heading_numbering_scopes
  delete data.headingNumbering
  return true
}
