import { describe, it, expect } from 'vitest'
import {
  resolveHeadingLayoutsForStart,
  normalizeHeadingLayoutsByStart,
  deepMergeSettings,
  deepCloneSettings,
  resolveEffectiveSettings,
  saveHeadingSettings,
  saveLayoutOverrides,
  getDefaultHeadingNumberingSettings,
  DEFAULT_HEADING_LAYOUTS,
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
  return {
    h1: cfg(), h2: cfg(), h3: cfg(), h4: cfg(), h5: cfg(), h6: cfg(),
    ...overrides,
  }
}

function settings(overrides: Partial<HeadingNumberingSettings> = {}): HeadingNumberingSettings {
  return {
    enabled: true,
    numberingStart: 'h2',
    preset: 'decimal-hierarchical',
    maxDepth: 6,
    levels: {} as HeadingNumberingSettings['levels'],
    headingLayoutsByStart: {
      h1: layouts(),
      h2: layouts(),
    },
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

describe('HF-LAYOUT: heading layout isolation (per-mode, physical H1-H6)', () => {
  it('HF-LAYOUT-1: h1/h2 layout are independent', () => {
    const s = settings({
      headingLayoutsByStart: {
        h1: layouts({ h2: cfg({ textAlign: 'center', firstLineIndentEm: 2 }) }),
        h2: layouts({ h2: cfg({ textAlign: 'left', firstLineIndentEm: 0 }) }),
      },
    })
    const h1 = resolveHeadingLayoutsForStart(s, 'h1')
    const h2 = resolveHeadingLayoutsForStart(s, 'h2')
    expect(h1.h2.textAlign).toBe('center')
    expect(h2.h2.textAlign).toBe('left')
    expect(h1).not.toBe(h2)
  })

  it('HF-LAYOUT-2: modifying h2.H2 does not affect h1.H2', () => {
    const s = settings({
      headingLayoutsByStart: {
        h1: layouts({ h2: cfg({ textAlign: 'center', firstLineIndentEm: 2 }) }),
        h2: layouts({ h2: cfg({ textAlign: 'left', firstLineIndentEm: 0 }) }),
      },
    })
    const clone = deepCloneSettings(s)
    clone.headingLayoutsByStart!.h2.h2 = cfg({ textAlign: 'right', firstLineIndentEm: 0 })
    expect(clone.headingLayoutsByStart!.h2.h2.textAlign).toBe('right')
    expect(s.headingLayoutsByStart!.h2.h2.textAlign).toBe('left') // original unchanged
    expect(s.headingLayoutsByStart!.h1.h2.textAlign).toBe('center') // h1 unaffected
    expect(clone.headingLayoutsByStart!.h1.h2.textAlign).toBe('center')
  })

  it('HF-LAYOUT-3: modifying h2.H2 does not affect h1.H1', () => {
    const s = settings({
      headingLayoutsByStart: {
        h1: layouts({ h1: cfg({ textAlign: 'center' }), h2: cfg({ textAlign: 'left' }) }),
        h2: layouts({ h1: cfg({ textAlign: 'left' }), h2: cfg({ textAlign: 'left' }) }),
      },
    })
    const clone = deepCloneSettings(s)
    clone.headingLayoutsByStart!.h2.h2 = cfg({ textAlign: 'right', firstLineIndentEm: 0 })
    expect(s.headingLayoutsByStart!.h1.h1.textAlign).toBe('center') // unchanged
    expect(clone.headingLayoutsByStart!.h1.h1.textAlign).toBe('center')
  })

  it('HF-LAYOUT-4: real Hn resolver does NOT level shift (h2 H2 != h1 H1)', () => {
    const s = settings({
      headingLayoutsByStart: {
        h1: layouts({ h1: cfg({ textAlign: 'center' }), h2: cfg({ textAlign: 'left' }) }),
        h2: layouts({ h2: cfg({ textAlign: 'right', firstLineIndentEm: 2 }) }),
      },
    })
    const h2 = resolveHeadingLayoutsForStart(s, 'h2')
    // h2 physical H2 must use h2.h2, NOT h1.h1
    expect(h2.h2.textAlign).toBe('right')
    expect(h2.h2.firstLineIndentEm).toBe(2)
    expect(h2.h2).not.toEqual(s.headingLayoutsByStart!.h1.h1)
  })

  it('HF-LAYOUT-5: document effective range does not change layout key', () => {
    // The layout resolver is indexed by physical H1-H6 only. Even in h2
    // mode (numbering starts at H2), physical H2 resolves to layout.h2.
    const s = settings({
      numberingStart: 'h2',
      headingLayoutsByStart: {
        h1: layouts({ h1: cfg({ textAlign: 'center' }), h2: cfg({ textAlign: 'left' }) }),
        h2: layouts({ h2: cfg({ textAlign: 'right', firstLineIndentEm: 2 }) }),
      },
    })
    const h2 = resolveHeadingLayoutsForStart(s, 'h2')
    expect(h2.h2).toEqual(s.headingLayoutsByStart!.h2.h2)
    expect(h2.h2).not.toEqual(s.headingLayoutsByStart!.h2.h1)
  })

  it('HF-LAYOUT-6: save/cancel fully includes per-mode layout', () => {
    const base = settings({
      headingLayoutsByStart: {
        h1: layouts({ h3: cfg({ textAlign: 'left' }) }),
        h2: layouts({ h3: cfg({ textAlign: 'left' }) }),
      },
    })
    const store = storeWith(base)

    // Save a document override with a per-mode layout change (h2 H3 → center).
    const docSettings = settings({
      numberingStart: 'h2',
      headingLayoutsByStart: {
        h1: layouts({ h3: cfg({ textAlign: 'left' }) }),
        h2: layouts({ h3: cfg({ textAlign: 'center', firstLineIndentEm: 0 }) }),
      },
    })
    const saved = saveHeadingSettings(store, { scope: 'document', documentKey: 'doc-a', settings: docSettings })

    const resolved = resolveEffectiveSettings(saved, 'doc-a').effectiveSettings
    expect(resolveHeadingLayoutsForStart(resolved, 'h2').h3.textAlign).toBe('center')

    // "Cancel": restore a deep clone of the pre-edit store — layout must revert.
    const restored = resolveEffectiveSettings(store, 'doc-a').effectiveSettings
    expect(resolveHeadingLayoutsForStart(restored, 'h2').h3.textAlign).toBe('left')
  })

  it('HF-LAYOUT-7: save-as / deep clone keeps layout fully independent', () => {
    const s = settings({
      headingLayoutsByStart: {
        h1: layouts({ h4: cfg({ textAlign: 'left' }) }),
        h2: layouts({ h4: cfg({ textAlign: 'left' }) }),
      },
    })
    const clone = deepCloneSettings(s)
    clone.headingLayoutsByStart!.h2.h4 = cfg({ textAlign: 'center', firstLineIndentEm: 0 })
    expect(clone.headingLayoutsByStart!.h2.h4.textAlign).toBe('center')
    expect(s.headingLayoutsByStart!.h2.h4.textAlign).toBe('left')
    expect(clone.headingLayoutsByStart).not.toBe(s.headingLayoutsByStart)
    expect(clone.headingLayoutsByStart!.h2).not.toBe(s.headingLayoutsByStart!.h2)
  })

  it('HF-LAYOUT-8: legacy shared layout migrates to deep-cloned per-mode layouts', () => {
    const legacy = settings({
      headingLayouts: layouts({ h2: cfg({ textAlign: 'center', firstLineIndentEm: 2 }) }),
      headingLayoutsByStart: undefined,
    })
    const store = normalizeHeadingLayoutsByStart(storeWith(legacy))
    const normalized = store.globalDefault.headingLayoutsByStart!
    expect(normalized.h1.h2.textAlign).toBe('center')
    expect(normalized.h2.h2.textAlign).toBe('center')
    expect(normalized.h1).not.toBe(normalized.h2)
    expect(normalized.h1.h2).not.toBe(normalized.h2.h2)

    // Mutating one mode must not affect the other.
    normalized.h1.h2 = cfg({ textAlign: 'right' })
    expect(normalized.h2.h2.textAlign).toBe('center')
  })

  it('HF-LAYOUT-9: preview and editor resolver share identical semantics', () => {
    const s = settings({
      headingLayoutsByStart: {
        h1: layouts({ h5: cfg({ textAlign: 'center' }) }),
        h2: layouts({ h5: cfg({ textAlign: 'right', firstLineIndentEm: 2 }) }),
      },
    })
    const preview = resolveHeadingLayoutsForStart(s, 'h2')
    const editor = resolveHeadingLayoutsForStart(s, 'h2')
    expect(preview).toEqual(editor)
    expect(preview.h5).toEqual(s.headingLayoutsByStart!.h2.h5)
  })

  it('HF-LAYOUT-10: batch setting only affects current mode + target levels', () => {
    const base = settings({
      headingLayoutsByStart: {
        h1: layouts({ h2: cfg({ textAlign: 'left' }), h3: cfg({ textAlign: 'left' }), h4: cfg({ textAlign: 'left' }) }),
        h2: layouts({ h2: cfg({ textAlign: 'left' }), h3: cfg({ textAlign: 'left' }), h4: cfg({ textAlign: 'left' }) }),
      },
    })
    const store = storeWith(base)

    // Batch: h2 H2-H4 → center (per-mode partial override).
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

    expect(resolveHeadingLayoutsForStart(resolved, 'h2').h2.textAlign).toBe('center')
    expect(resolveHeadingLayoutsForStart(resolved, 'h2').h3.textAlign).toBe('center')
    expect(resolveHeadingLayoutsForStart(resolved, 'h2').h4.textAlign).toBe('center')
    // Loose mode is unaffected.
    expect(resolveHeadingLayoutsForStart(resolved, 'h1').h2.textAlign).toBe('left')
    expect(resolveHeadingLayoutsForStart(resolved, 'h1').h4.textAlign).toBe('left')
  })

  it('HF-LAYOUT: default settings expose independent h1/h2 layouts', () => {
    const d = getDefaultHeadingNumberingSettings()
    expect(d.headingLayoutsByStart).toBeDefined()
    expect(d.headingLayoutsByStart!.h1).not.toBe(d.headingLayoutsByStart!.h2)
    expect(d.headingLayoutsByStart!.h1.h1).toEqual(DEFAULT_HEADING_LAYOUTS.h1)
  })
})
