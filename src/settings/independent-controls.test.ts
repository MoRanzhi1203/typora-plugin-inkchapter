import { describe, expect, it } from 'vitest'
import { migrateIndependentControls, resolveHeadingChecks } from './independent-controls'
import { getDefaultHeadingNumberingSettings, resolveEffectiveSettings } from '../heading-numbering/heading-numbering-scope-store'
import type { InkChapterSettings } from './settings-model'

function fixture(mode: 'strict' | 'loose', enabled = true, configured = true) {
  const { numberingStart, headingLayoutsByStart, ...settings } = getDefaultHeadingNumberingSettings()
  const old = { ...settings, enabled, headingNumberingVisible: false, headingStructureMode: mode,
    headingStructureConfigured: configured, showLevelOneNumber: mode !== 'loose',
    headingLayoutsByMode: { strict: headingLayoutsByStart!.h2, loose: headingLayoutsByStart!.h1 } }
  old.headingLayoutsByMode.loose.h1.textAlign = 'center'
  return { headingNumberingScopes: { schemaVersion: 1, globalDefault: old, documentOverrides: {} },
    moduleEnabled: { repair: false }, ui: { diagnosticsEnabled: false } } as unknown as InkChapterSettings
}

describe('independent heading and check preferences', () => {
  it.each([
    ['strict', true, true, 'h2', true], ['strict', false, true, 'h2', false],
    ['strict', true, false, 'h2', false], ['loose', true, true, 'h1', false],
  ] as const)('preserves %s, maintenance %s, explicit %s', (mode, enabled, configured, numberingStart, requireTitle) => {
    const data = fixture(mode, enabled, configured)
    expect(migrateIndependentControls(data)).toBe(true)
    const settings = resolveEffectiveSettings(data.headingNumberingScopes!, null).effectiveSettings
    expect(settings).toMatchObject({ enabled, headingNumberingVisible: false, numberingStart })
    expect(settings.headingLayoutsByStart?.h1.h1.textAlign).toBe('center')
    expect(settings.headingLayoutsByStart?.h2.h1.textAlign).toBe('left')
    expect(resolveHeadingChecks(data.ui)).toEqual({ enabled: false, requireTitle, elevateHeadingIssues: mode === 'strict' })
    expect(data.moduleEnabled?.repair).toBe(false)
    expect(JSON.stringify(data)).not.toMatch(/headingStructure|headingLayoutsByMode|showLevelOneNumber/)
    data.ui!.requireTitle = !requireTitle
    data.headingNumberingScopes!.globalDefault.enabled = !enabled
    const saved = JSON.stringify(data)
    expect(migrateIndependentControls(data)).toBe(false)
    expect(JSON.stringify(data)).toBe(saved)
  })

  it('preserves new controls and document layout overrides alongside old settings', () => {
    const data = fixture('strict')
    const store = data.headingNumberingScopes!
    store.globalDefault.numberingStart = 'h1'
    data.ui!.requireTitle = false
    data.ui!.elevateHeadingIssues = false
    store.documentOverrides.a = { settings: fixture('loose').headingNumberingScopes!.globalDefault, updatedAt: 1 }
    Object.assign(store.documentOverrides.a, { layoutOverrides: { headingLayoutsByMode: { loose: { h1: { textAlign: 'right' } } } } })
    migrateIndependentControls(data)
    expect(store.globalDefault.numberingStart).toBe('h1')
    expect(resolveHeadingChecks(data.ui, 'a')).toEqual({ enabled: false, requireTitle: false, elevateHeadingIssues: false })
    expect(store.documentOverrides.a.layoutOverrides?.headingLayoutsByStart?.h1?.h1?.textAlign).toBe('right')
  })

  it('keeps a document exception independent of later numbering switches', () => {
    const data = fixture('loose')
    const store = data.headingNumberingScopes!
    store.documentOverrides.a = { settings: fixture('strict').headingNumberingScopes!.globalDefault, updatedAt: 1 }
    migrateIndependentControls(data)
    store.globalDefault.enabled = false
    store.documentOverrides.a.settings!.numberingStart = 'h1'
    expect(resolveHeadingChecks(data.ui, 'a').requireTitle).toBe(true)
    expect(resolveHeadingChecks(data.ui, 'b').requireTitle).toBe(false)
  })

  it('migrates the flat alias and never enables checks from a disabled modular heading feature', () => {
    const data = { headingNumbering: fixture('strict').headingNumberingScopes!.globalDefault } as Partial<InkChapterSettings>
    migrateIndependentControls(data, false)
    expect(data.headingNumberingScopes!.globalDefault.numberingStart).toBe('h2')
    expect(resolveHeadingChecks(data.ui).requireTitle).toBe(false)
  })
})


it.each([[true, 'h1'], [false, 'h2'], [undefined, 'h2']] as const)(
  'imports the standalone showLevelOneNumber=%s alias from the original snake-case store', (show, expected) => {
    const store = fixture('strict', false).headingNumberingScopes!
    const legacy = { enabled: false, headingNumberingVisible: false, ...(show == null ? {} : { showLevelOneNumber: show }) }
    const data: Parameters<typeof migrateIndependentControls>[0] = {
      heading_numbering_scopes: { ...store, globalDefault: legacy as typeof store.globalDefault },
    }
    expect(migrateIndependentControls(data)).toBe(true)
    expect(data.heading_numbering_scopes).toBeUndefined()
    expect(data.headingNumberingScopes!.globalDefault).toEqual({ enabled: false, headingNumberingVisible: false, numberingStart: expected })
    expect(resolveHeadingChecks(data.ui).requireTitle).toBe(false)
    expect(migrateIndependentControls(data)).toBe(false)
  },
)
