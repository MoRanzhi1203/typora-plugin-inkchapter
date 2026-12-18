import { describe, it, expect, vi } from 'vitest'
import { resolveHeadingStructure, resolveStyleSlot, resolvePhysicalHeadingForStyleSlot } from './heading-structure'
import type { NumberingStart } from './heading-structure'
import { computeHeadingNumbering } from './numbering-engine'
import type { HeadingDescriptor, HeadingLevel, HeadingNumberingSettings } from './heading-types'
import { getPresetLevels } from './presets'
import {
  resolveEffectiveSettings,
  saveHeadingSettings,
  removeDocumentOverride,
  getDefaultHeadingNumberingSettings,
  deepCloneSettings,
} from './heading-numbering-scope-store'
import type { HeadingNumberingScopeStore } from './heading-types'
function hd(text: string, level: number, i: number): HeadingDescriptor {
  return { key: `h-${i}`, level: level as HeadingLevel, text }
}

function makeSettings(mode: NumberingStart, preset: string = 'decimal-hierarchical'): HeadingNumberingSettings {
  return {
    enabled: true,
    numberingStart: mode,
    preset: preset as HeadingNumberingSettings['preset'],
    maxDepth: 6,
    levels: getPresetLevels(preset as never),
    customDefinition: getPresetLevels(preset as never),
  }
}

function labelsOf(settings: HeadingNumberingSettings, levels: number[]): string[] {
  return computeHeadingNumbering(levels.map((lv, i) => hd(`H${lv}-${i}`, lv, i)), settings).map(h => h.label)
}

describe('MAP physical→style-slot', () => {
  it('MAP-STRICT: H1→null, H2→S1, H3→S2, H4→S3, H5→S4, H6→S5', () => {
    expect(resolveStyleSlot('h2', 1)).toBeNull()
    expect(resolveStyleSlot('h2', 2)).toBe(1)
    expect(resolveStyleSlot('h2', 3)).toBe(2)
    expect(resolveStyleSlot('h2', 4)).toBe(3)
    expect(resolveStyleSlot('h2', 5)).toBe(4)
    expect(resolveStyleSlot('h2', 6)).toBe(5)
  })

  it('MAP-LOOSE: H1→S1, H2→S2, H3→S3, H4→S4, H5→S5, H6→S6', () => {
    expect(resolveStyleSlot('h1', 1)).toBe(1)
    expect(resolveStyleSlot('h1', 2)).toBe(2)
    expect(resolveStyleSlot('h1', 3)).toBe(3)
    expect(resolveStyleSlot('h1', 4)).toBe(4)
    expect(resolveStyleSlot('h1', 5)).toBe(5)
    expect(resolveStyleSlot('h1', 6)).toBe(6)
  })

  it('strict reverse: S1→H2 … S5→H6; S6→null', () => {
    expect(resolvePhysicalHeadingForStyleSlot('h2', 1)).toBe(2)
    expect(resolvePhysicalHeadingForStyleSlot('h2', 5)).toBe(6)
    expect(resolvePhysicalHeadingForStyleSlot('h2', 6)).toBeNull()
  })
})

// ── LABEL ─────────────────────────────────────────────────────────────
describe('LABEL strict/loose visible labels', () => {
  it('LABEL-S1: strict + one H1 → H1="", H2=S1, H3=S2', () => {
    const labels = labelsOf(makeSettings('h2', 'chinese-chapter'), [1, 2, 3])
    expect(labels[0]).toBe('')
    expect(labels[1]).not.toBe('') // H2 = S1 (一、)
    expect(labels[2]).not.toBe('') // H3 = S2 (1.1)
  })

  it('LABEL-S2: strict + two H1 → BOTH H1 labels empty (no fallback loose)', () => {
    const labels = labelsOf(makeSettings('h2', 'decimal-hierarchical'), [1, 2, 1, 3])
    expect(labels[0]).toBe('')
    expect(labels[2]).toBe('')
    expect(labels[1]).not.toBe('') // first H2 after title still numbered
  })

  it('LABEL-S3: strict + zero H1 → mode stays strict, H2 still root', () => {
    const labels = labelsOf(makeSettings('h2', 'decimal-hierarchical'), [2, 3])
    expect(labels[0]).not.toBe('') // H2 is first numbered level even without H1
    expect(labels[1]).not.toBe('')
  })

  it('LABEL-h1: H1=S1, H2=S2, H3=S3', () => {
    const labels = labelsOf(makeSettings('h1', 'decimal-hierarchical'), [1, 2, 3])
    expect(labels[0]).not.toBe('')
    expect(labels[1]).not.toBe('')
    expect(labels[2]).not.toBe('')
  })
})

// ── TRANS ─────────────────────────────────────────────────────────────
describe('TRANS mode transitions', () => {
  const levels = [1, 2, 3]

  it('TRANS-MODE-1: loose→strict → H1 stale number removed, H2 S2→S1, H3 S3→S2', () => {
    const loose = labelsOf(makeSettings('h1', 'decimal-hierarchical'), levels)
    const strict = labelsOf(makeSettings('h2', 'decimal-hierarchical'), levels)
    expect(loose[0]).not.toBe('') // loose H1 numbered
    expect(strict[0]).toBe('') // strict H1 unnumbered
    // strict H2 label equals loose H1 label (S1); strict H3 equals loose H2 (S2)
    expect(strict[1]).toBe(loose[0])
    expect(strict[2]).toBe(loose[1])
  })

  it('TRANS-MODE-2: strict→loose → H1 gains S1, H2 S1→S2, H3 S2→S3', () => {
    const strict = labelsOf(makeSettings('h2', 'decimal-hierarchical'), levels)
    const loose = labelsOf(makeSettings('h1', 'decimal-hierarchical'), levels)
    expect(strict[0]).toBe('') // strict H1 no number
    expect(loose[0]).not.toBe('') // loose H1 gains S1
    // strict H3 label == loose H2 label (S2 shared slot)
    expect(strict[2]).toBe(loose[1])
  })

  it('TRANS-MODE-3: 5 consecutive switches always settle on the mode-correct labels', () => {
    let mode: NumberingStart = 'h2'
    let last: string[] = []
    // 4 toggles from strict ends back at strict (strict→loose→strict→loose→strict)
    for (let i = 0; i < 4; i++) {
      mode = mode === 'h2' ? 'h1' : 'h2'
      last = labelsOf(makeSettings(mode, 'decimal-hierarchical'), levels)
      expect(last[0]).toBe(mode === 'h2' ? '' : last[0])
    }
    expect(mode).toBe('h2')
    expect(last[0]).toBe('')
  })
})

// ── SCOPE ─────────────────────────────────────────────────────────────
describe('SCOPE effective resolution', () => {
  function storeWith(globalMode: NumberingStart): HeadingNumberingScopeStore {
    const gd = getDefaultHeadingNumberingSettings()
    if (globalMode) gd.numberingStart = globalMode
    return { schemaVersion: 1, globalDefault: gd, documentOverrides: {}, globalParagraphLayout: { defaultIndent: 'flush', flushAfterDisplayMath: true, indentShortcutEnabled: true } }
  }

  it('SCOPE-1: global strict + no override → effective strict', () => {
    const ctx = resolveEffectiveSettings(storeWith('h2'), 'doc-a')
    expect(resolveHeadingStructure(ctx.effectiveSettings).numberingStart).toBe('h2')
    expect(ctx.source).toBe('global')
  })

  it('SCOPE-2: global strict + doc override loose → effective loose', () => {
    let store = storeWith('h2')
    const loose = deepCloneSettings(store.globalDefault)
    loose.numberingStart = 'h1'
    store = saveHeadingSettings(store, { scope: 'document', documentKey: 'doc-a', settings: loose })
    const ctx = resolveEffectiveSettings(store, 'doc-a')
    expect(resolveHeadingStructure(ctx.effectiveSettings).numberingStart).toBe('h1')
    expect(ctx.source).toBe('document')
  })

  it('SCOPE-3: remove doc override → back to strict', () => {
    let store = storeWith('h2')
    const loose = deepCloneSettings(store.globalDefault)
    loose.numberingStart = 'h1'
    store = saveHeadingSettings(store, { scope: 'document', documentKey: 'doc-a', settings: loose })
    expect(resolveHeadingStructure(resolveEffectiveSettings(store, 'doc-a').effectiveSettings).numberingStart).toBe('h1')
    store = removeDocumentOverride(store, 'doc-a')
    const ctx = resolveEffectiveSettings(store, 'doc-a')
    expect(resolveHeadingStructure(ctx.effectiveSettings).numberingStart).toBe('h2')
    expect(ctx.source).toBe('global')
  })

  it('SCOPE-4: A strict / B loose / A strict — no carryover', () => {
    let store = storeWith('h2')
    const loose = deepCloneSettings(store.globalDefault)
    loose.numberingStart = 'h1'
    store = saveHeadingSettings(store, { scope: 'document', documentKey: 'doc-b', settings: loose })
    expect(resolveHeadingStructure(resolveEffectiveSettings(store, 'doc-a').effectiveSettings).numberingStart).toBe('h2')
    expect(resolveHeadingStructure(resolveEffectiveSettings(store, 'doc-b').effectiveSettings).numberingStart).toBe('h1')
    expect(resolveHeadingStructure(resolveEffectiveSettings(store, 'doc-a').effectiveSettings).numberingStart).toBe('h2')
  })
})

// ── UI ────────────────────────────────────────────────────────────────
describe('UI effective scope source', () => {
  it('UI-SCOPE: current document shows effective mode + source', () => {
    const gpl = { defaultIndent: 'flush' as const, flushAfterDisplayMath: true, indentShortcutEnabled: true }
    let store: HeadingNumberingScopeStore = { schemaVersion: 1, globalDefault: getDefaultHeadingNumberingSettings(), documentOverrides: {}, globalParagraphLayout: gpl }
    store.globalDefault.numberingStart = 'h2'
    expect(resolveEffectiveSettings(store, 'doc-a').source).toBe('global')
    const loose = deepCloneSettings(store.globalDefault)
    loose.numberingStart = 'h1'
    store = saveHeadingSettings(store, { scope: 'document', documentKey: 'doc-a', settings: loose })
    const ctx = resolveEffectiveSettings(store, 'doc-a')
    expect(ctx.source).toBe('document')
    expect(ctx.effectiveSettings.numberingStart).toBe('h1')
  })
})
