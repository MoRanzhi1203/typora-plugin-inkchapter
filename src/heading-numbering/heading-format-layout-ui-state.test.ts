import { describe, it, expect } from 'vitest'
import {
  resolveHeadingLayoutsForStart,
  deepCloneSettings,
  resolveEffectiveSettings,
  saveHeadingSettings,
  saveLayoutOverrides,
} from './heading-numbering-scope-store'
import type {
  HeadingNumberingSettings,
  HeadingNumberingScopeStore,
  HeadingLayoutSettings,
  HeadingLayoutConfig,
  DocumentLayoutOverrides,
} from './heading-types'

function cfg(overrides: Partial<HeadingLayoutConfig> = {}): HeadingLayoutConfig {
  return { textAlign: 'left', firstLineIndentEm: 0, ...overrides }
}

function layouts(overrides: Partial<HeadingLayoutSettings> = {}): HeadingLayoutSettings {
  return { h1: cfg(), h2: cfg(), h3: cfg(), h4: cfg(), h5: cfg(), h6: cfg(), ...overrides }
}

function settings(overrides: Partial<HeadingNumberingSettings> = {}): HeadingNumberingSettings {
  return {
    enabled: true,
    numberingStart: 'h2',
    preset: 'decimal-hierarchical',
    maxDepth: 6,
    levels: {} as HeadingNumberingSettings['levels'],
    headingLayoutsByStart: { h1: layouts(), h2: layouts() },
    ...overrides,
  }
}

function storeWith(global: HeadingNumberingSettings): HeadingNumberingScopeStore {
  return {
    schemaVersion: 1,
    globalDefault: global,
    documentOverrides: {},
    globalParagraphLayout: { defaultIndent: 'flush', flushAfterDisplayMath: true, indentShortcutEnabled: true },
  }
}

describe('UI/state: ④ 标题排版 (per-mode, physical H1-H6)', () => {
  it('UI-STATE-1: switching h1/h2 shows each mode own layout', () => {
    const s = settings({
      headingLayoutsByStart: {
        h1: layouts({ h2: cfg({ textAlign: 'center', firstLineIndentEm: 2 }) }),
        h2: layouts({ h2: cfg({ textAlign: 'right', firstLineIndentEm: 0 }) }),
      },
    })
    expect(resolveHeadingLayoutsForStart(s, 'h1').h2.textAlign).toBe('center')
    expect(resolveHeadingLayoutsForStart(s, 'h2').h2.textAlign).toBe('right')
    // Switching mode must surface different data, not one shared object.
    expect(resolveHeadingLayoutsForStart(s, 'h1')).not.toBe(resolveHeadingLayoutsForStart(s, 'h2'))
  })

  it('UI-STATE-2: editing H2 only edits real H2 (never H1)', () => {
    const base = settings({
      headingLayoutsByStart: {
        h1: layouts({ h1: cfg({ textAlign: 'center' }), h2: cfg({ textAlign: 'left' }) }),
        h2: layouts({ h1: cfg({ textAlign: 'left' }), h2: cfg({ textAlign: 'left' }) }),
      },
    })
    const store = storeWith(base)
    const override: DocumentLayoutOverrides = {
      headingLayoutsByStart: { h2: { h2: cfg({ textAlign: 'center', firstLineIndentEm: 0 }) } },
    }
    const after = saveLayoutOverrides(store, 'doc-a', override)
    const resolved = resolveEffectiveSettings(after, 'doc-a').effectiveSettings

    const h2 = resolveHeadingLayoutsForStart(resolved, 'h2')
    expect(h2.h2.textAlign).toBe('center') // edited
    expect(h2.h1.textAlign).toBe('left') // untouched
    expect(resolveHeadingLayoutsForStart(resolved, 'h1').h1.textAlign).toBe('center') // other mode untouched
  })

  it('UI-STATE-3: cancel restores layout (full snapshot)', () => {
    const original = settings({
      headingLayoutsByStart: {
        h1: layouts({ h3: cfg({ textAlign: 'left' }) }),
        h2: layouts({ h3: cfg({ textAlign: 'left' }) }),
      },
    })
    const edited = deepCloneSettings(original)
    edited.headingLayoutsByStart!.h2.h3 = cfg({ textAlign: 'center', firstLineIndentEm: 0 })

    // Persist the edit.
    const saved = saveHeadingSettings(storeWith(original), {
      scope: 'document', documentKey: 'doc-a', settings: edited,
    })
    expect(resolveHeadingLayoutsForStart(resolveEffectiveSettings(saved, 'doc-a').effectiveSettings, 'h2').h3.textAlign).toBe('center')

    // Cancel = restore the pre-edit store.
    expect(resolveHeadingLayoutsForStart(resolveEffectiveSettings(storeWith(original), 'doc-a').effectiveSettings, 'h2').h3.textAlign).toBe('left')
  })

  it('UI-STATE-4: save then re-enter still correct', () => {
    const base = settings({
      headingLayoutsByStart: {
        h1: layouts({ h4: cfg({ textAlign: 'left' }) }),
        h2: layouts({ h4: cfg({ textAlign: 'left' }) }),
      },
    })
    const docSettings = settings({
      headingLayoutsByStart: {
        h1: layouts({ h4: cfg({ textAlign: 'left' }) }),
        h2: layouts({ h4: cfg({ textAlign: 'center', firstLineIndentEm: 2 }) }),
      },
    })
    const saved = saveHeadingSettings(storeWith(base), { scope: 'document', documentKey: 'doc-a', settings: docSettings })

    // Re-entering (re-resolving from the persisted store) must return the saved value.
    const resolved = resolveEffectiveSettings(saved, 'doc-a').effectiveSettings
    expect(resolveHeadingLayoutsForStart(resolved, 'h2').h4.textAlign).toBe('center')
    expect(resolveHeadingLayoutsForStart(resolved, 'h2').h4.firstLineIndentEm).toBe(2)
  })

  it('UI-STATE-5: batch setting does not pollute the other mode', () => {
    const base = settings({
      headingLayoutsByStart: {
        h1: layouts({ h2: cfg({ textAlign: 'left' }), h3: cfg({ textAlign: 'left' }), h4: cfg({ textAlign: 'left' }) }),
        h2: layouts({ h2: cfg({ textAlign: 'left' }), h3: cfg({ textAlign: 'left' }), h4: cfg({ textAlign: 'left' }) }),
      },
    })
    const store = storeWith(base)
    const batch: DocumentLayoutOverrides = {
      headingLayoutsByStart: {
        h2: {
          h2: cfg({ textAlign: 'center', firstLineIndentEm: 0 }),
          h3: cfg({ textAlign: 'center', firstLineIndentEm: 0 }),
          h4: cfg({ textAlign: 'center', firstLineIndentEm: 0 }),
        },
      },
    }
    const after = saveLayoutOverrides(store, 'doc-a', batch)
    const resolved = resolveEffectiveSettings(after, 'doc-a').effectiveSettings

    const h2 = resolveHeadingLayoutsForStart(resolved, 'h2')
    const h1 = resolveHeadingLayoutsForStart(resolved, 'h1')
    expect(h2.h2.textAlign).toBe('center')
    expect(h2.h4.textAlign).toBe('center')
    expect(h1.h2.textAlign).toBe('left')
    expect(h1.h3.textAlign).toBe('left')
    expect(h1.h4.textAlign).toBe('left')
  })
})
