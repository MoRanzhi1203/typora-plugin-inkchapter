import { describe, it, expect } from 'vitest'
import {
  createDefaultNumberingPersistenceConfig,
  getDocumentOwnership,
  isAdaptiveNumberingStyleExplicit,
  normalizeNumberingPersistenceConfig,
  resolveNumberingPersistenceSettings,
  withDocumentOwnership,
  withNumberingPersistenceSettings,
} from './numbering-persistence-settings'

describe('R08 — persistence settings store', () => {
  it('migrates only proven defaults and inherited fields, without replaying a decision', () => {
    const legacy = { storageMode: 'render', syncTiming: 'manual' }
    const unknown = normalizeNumberingPersistenceConfig({ global: legacy })
    expect(unknown.globalOrigin).toBe('UNKNOWN_ORIGIN')
    expect(unknown.global).toMatchObject(legacy)
    const explicit = withNumberingPersistenceSettings(unknown, { storageMode: 'render', syncTiming: 'manual' }, 'global', null)
    expect(normalizeNumberingPersistenceConfig(explicit).globalOrigin).toBe('EXPLICIT_USER_SETTING')
    const migrated = normalizeNumberingPersistenceConfig({
      global: legacy, globalOrigin: 'LEGACY_DEFAULT',
      documentOverrides: { a: { ...legacy, existingNumberPolicy: 'preserve' }, b: legacy, c: { syncTiming: 'manual' } },
      documentOrigins: { a: 'INHERITED_SETTING', b: 'DOCUMENT_OVERRIDE' },
    })
    expect(resolveNumberingPersistenceSettings(migrated, 'a')).toMatchObject({ storageMode: 'source', syncTiming: 'save', existingNumberPolicy: 'preserve' })
    expect(resolveNumberingPersistenceSettings(migrated, 'b')).toMatchObject(legacy)
    expect(resolveNumberingPersistenceSettings(migrated, 'c').syncTiming).toBe('manual')
    expect(normalizeNumberingPersistenceConfig(migrated)).toEqual(migrated)
  })
  it('fills defaults for an empty config', () => {
    const config = normalizeNumberingPersistenceConfig(null)
    // R06 — a new install persists numbering into standard Markdown.
    expect(config.global.storageMode).toBe('source')
    expect(config.global.existingNumberPolicy).toBe('adaptive')
    expect(config.global.syncTiming).toBe('save')
    expect(config.global.dedupeProjectedNumbers).toBe(true)
    expect(config.global.adaptiveNumberingStyle).toBe('plugin')
  })

  it('rejects invalid persisted values', () => {
    const config = normalizeNumberingPersistenceConfig({
      global: { storageMode: 'bogus', existingNumberPolicy: 'x', syncTiming: 'y', dedupeProjectedNumbers: 'yes' },
    })
    expect(config.global).toEqual(createDefaultNumberingPersistenceConfig().global)
  })

  it('resolves per-document overrides field by field', () => {
    const config = withNumberingPersistenceSettings(
      createDefaultNumberingPersistenceConfig(),
      { storageMode: 'source' },
      'document',
      'docs/a.md',
    )
    const resolved = resolveNumberingPersistenceSettings(config, 'docs/a.md')
    expect(resolved.storageMode).toBe('source')
    expect(resolved.existingNumberPolicy).toBe('adaptive')
    expect(resolveNumberingPersistenceSettings(config, 'docs/b.md').storageMode).toBe('source')
  })

  it('writes the ownership ledger immutably', () => {
    const base = createDefaultNumberingPersistenceConfig()
    const next = withDocumentOwnership(base, 'docs/a.md', {
      id: { identity: 'id', ownership: 'inkchapter', numberText: '1', updatedAt: 1 },
    })
    expect(base.ownership['docs/a.md']).toBeUndefined()
    expect(getDocumentOwnership(next, 'docs/a.md').id.numberText).toBe('1')
    expect(getDocumentOwnership(next, null)).toEqual({})
  })

  it('distinguishes a DEFAULT adaptive style from an EXPLICIT user choice', () => {
    // A normalized default is NOT an explicit choice: the document's own
    // reliable format must still win.
    const defaults = normalizeNumberingPersistenceConfig(null)
    expect(defaults.adaptiveNumberingStyleExplicit).toBeUndefined()
    expect(isAdaptiveNumberingStyleExplicit(defaults, 'docs/a.md')).toBe(false)

    // A user-driven write is explicit.
    const explicit = withNumberingPersistenceSettings(
      createDefaultNumberingPersistenceConfig(),
      { adaptiveNumberingStyle: 'plugin' },
      'global',
      null,
    )
    expect(explicit.adaptiveNumberingStyleExplicit).toBe(true)
    expect(isAdaptiveNumberingStyleExplicit(explicit, 'docs/a.md')).toBe(true)

    // A document override that carries the field is explicit for that document.
    const docScoped = withNumberingPersistenceSettings(
      createDefaultNumberingPersistenceConfig(),
      { adaptiveNumberingStyle: 'document' },
      'document',
      'docs/a.md',
    )
    expect(isAdaptiveNumberingStyleExplicit(docScoped, 'docs/a.md')).toBe(true)
    expect(isAdaptiveNumberingStyleExplicit(docScoped, 'docs/b.md')).toBe(false)
  })

  it('migrates a legacy config without a policy to adaptive but keeps an explicit one', () => {
    const legacy = normalizeNumberingPersistenceConfig({ global: { storageMode: 'source' } })
    expect(legacy.global.existingNumberPolicy).toBe('adaptive')

    for (const policy of ['adopt', 'replace', 'preserve', 'detect-only'] as const) {
      const explicit = normalizeNumberingPersistenceConfig({ global: { existingNumberPolicy: policy } })
      expect(explicit.global.existingNumberPolicy).toBe(policy)
    }
  })

  it('normalizes the adaptive display style', () => {
    expect(normalizeNumberingPersistenceConfig({ global: { adaptiveNumberingStyle: 'document' } })
      .global.adaptiveNumberingStyle).toBe('document')
    expect(normalizeNumberingPersistenceConfig({ global: { adaptiveNumberingStyle: 'bogus' } })
      .global.adaptiveNumberingStyle).toBe('plugin')
  })

  it('normalizes ownership records defensively', () => {
    const config = normalizeNumberingPersistenceConfig({
      ownership: {
        'a.md': {
          id: { identity: 'id', ownership: 'unknown', numberText: 5, updatedAt: 'x' },
        },
      },
    })
    expect(config.ownership['a.md'].id).toEqual({
      identity: 'id',
      ownership: 'unresolved',
      numberText: '',
      updatedAt: 0,
    })
  })
})
