import { HeadingOverrideStore } from '../heading-numbering/heading-override-store'
import { clampMaxLevel, resolveEffectiveMaxLevel, type HeadingNumberingScopeStore } from '../heading-numbering/heading-types'
import { sanitizeHeadingNumberingScopeStore, migrateHeadingNumberingToScopeStore, resolveEffectiveSettings, getDefaultHeadingNumberingSettings } from '../heading-numbering/heading-numbering-scope-store'
import type { PackageHost } from './package-host'

type Prefs = PackageHost['settings']
export function readHeadingStore(prefs: Prefs): HeadingNumberingScopeStore {
  const current = sanitizeHeadingNumberingScopeStore(prefs.get('headingNumberingScopes'))
  if (current) return current
  const legacy = prefs.get('headingNumbering')
  if (legacy?.levels) return migrateHeadingNumberingToScopeStore({ headingNumbering: legacy }).store
  return { schemaVersion: 1, globalDefault: getDefaultHeadingNumberingSettings(), documentOverrides: {},
    globalParagraphLayout: { defaultIndent: 'flush', flushAfterDisplayMath: true, indentShortcutEnabled: true } }
}

/** Headings and standalone objects must resolve the same document rules, without mounting a settings page. */
export function headingScope(settings: Prefs, id: string | null) {
  const store = readHeadingStore(settings)
  const { effectiveSettings: config } = resolveEffectiveSettings(store, id, settings.get('formatLibrary'))
  const range = settings.get('levelRange')
  config.maxDepth = resolveEffectiveMaxLevel({ defaultMaxLevel: clampMaxLevel(range?.defaultMaxLevel), documentOverrides: range?.documentOverrides ?? {} }, id)
  const local = id ? store.documentOverrides[id] : undefined
  // Resolving moved headings may re-key overrides. Never mutate the persisted record on a read.
  const overrides = new HeadingOverrideStore(id ?? '', { ...(local?.headingOverrides ?? local?.settings?._overrides) })
  const counterPolicy = settings.get('specialNumbering')?.unnumberedCounterPolicy ?? 'skip'
  return { config, counterPolicy, overrides }
}
