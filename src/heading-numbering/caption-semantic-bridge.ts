/**
 * Caption Semantic Bridge (Phase 6A) — the production authority that computes
 * Figure/Table/Code desired numbers from the canonical HeadingNumberingSnapshot
 * (semantic ordinals) plus the current semantic preset config.
 *
 * This is the replacement for the legacy production path that parsed rendered
 * heading numbers (`data-inkchapter-heading-number`, chapterFromHeadingNumber /
 * sectionFromHeadingNumber). Chapter/Section values now come ONLY from
 * `HeadingNumberingSnapshot.semantic`.
 *
 * Formula projection remains FROZEN (Phase 7); the shared type accepts `formula`
 * but Phase 6 production must not rewrite Formula DOM.
 */

import type { HeadingNumberingSnapshot } from './heading-numbering-snapshot'
import { resolveCaptionScope } from './caption-scope-resolver'
import { formatObjectNumber, presetToScopeStyle, type NumberingPreset, type ObjectNumberingPreset } from './numbering-preset-formatter'
import { buildObjectNumberingLabel, renderNumberTemplate, type ObjectNumberingConfig } from './object-numbering-engine'
import { buildObjectSemanticScopeIdentity, objectScopeKey } from './object-semantic-scope'
import {
  displayPrefixForPreset,
  formatObjectNumberFromComponents,
  formatObjectScopeNumber,
  resolveDisplayPrefixScope,
  resolveObjectNumberScope,
} from './object-scope-config'
import type { CaptionScope } from './semantic-heading-types'
import { chapterScopeIdentityOf, sectionScopeIdentityOf } from './semantic-heading-types'
import { emitRuntimeAudit } from '../core/forensic-log-sink'

export type ProductionObjectKind = 'figure' | 'table' | 'code'

export interface CaptionObjectEntry {
  stableIdentity: string
  objectKind: ProductionObjectKind
  /** An empty fixed value means an explicitly unnumbered source title. */
  fixedNumber?: string
  /** Canonical stable identity of the nearest preceding heading (NOT a raw index). */
  precedingHeadingStableIdentity: string | null
  name?: string
  // ── Phase 7R.3.7 boundary provenance (optional; falls back to the semantic
  //    snapshot lookup by precedingHeadingStableIdentity) ────────────────
  numberingStart?: 'h2' | 'h1'
  titleBoundaryIdentity?: string | null
  structuralChapterIdentity?: string | null
  structuralSectionIdentity?: string | null
  chapterOrdinal?: number | null
  sectionOrdinal?: number | null
}

export interface ProductionDesiredCaptionState {
  documentKey: string
  revision: number
  stableIdentity: string
  objectKind: ProductionObjectKind
  requestedScope: CaptionScope
  effectiveScope: CaptionScope
  chapterOrdinal: number | null
  sectionOrdinal: number | null
  scopeKey: string
  ordinal: number
  rawNumber: string
  renderedLabel: string
  resolutionStatus: 'exact' | 'degraded'
  // ── Phase 7R.3.7 boundary provenance ──────────────────────────────────
  titleBoundaryIdentity: string | null
  structuralChapterIdentity: string | null
  structuralSectionIdentity: string | null
}

export type ProductionObjectConfigs = Record<ProductionObjectKind, ObjectNumberingConfig>

function requestedScopeForPreset(preset: ObjectNumberingPreset, legacyTemplate?: string): CaptionScope {
  if (preset === 'legacy-custom') {
    const t = legacyTemplate ?? ''
    if (t.includes('{section}')) return 'section'
    if (t.includes('{chapter}')) return 'chapter'
    return 'global'
  }
  return presetToScopeStyle(preset as NumberingPreset).requestedScope
}

/**
 * Full-logical recompute of production Figure/Table/Code desired states from
 * the current heading snapshot + ordered object snapshot + preset configs.
 *
 * Ordinals are derived from current document order (independent per object kind
 * and effective semantic scope). Formatting uses the EFFECTIVE scope (after
 * SECTION→CHAPTER→GLOBAL degradation), never the requested preset scope, so a
 * degraded SECTION never renders a fabricated zero section level.
 *
 * Phase 7R.3.7: counter grouping uses the shared boundary-aware scope identity
 * (strict mode: boundary + structural identities), so the same visible raw
 * number across two H1 boundaries belongs to two different scope keys.
 */
export function computeProductionDesiredCaptionStates(
  snapshot: HeadingNumberingSnapshot,
  objects: readonly CaptionObjectEntry[],
  configs: ProductionObjectConfigs,
): ProductionDesiredCaptionState[] {
  const semantic = snapshot.semantic
  const semanticByIdentity = new Map(semantic.map(s => [s.stableIdentity, s]))
  const counters = new Map<string, number>()
  const results: ProductionDesiredCaptionState[] = []

  const advance = (key: string, obj: CaptionObjectEntry) => {
    if (obj.fixedNumber === '') return 0
    const ordinal = (counters.get(key) ?? 0) + 1
    counters.set(key, ordinal)
    return ordinal
  }
  for (const obj of objects) {
    const config = configs[obj.objectKind]
    if (!config || !config.enabled) continue

    const preset: ObjectNumberingPreset = config.preset ?? 'global'
    const precedingHeading = obj.precedingHeadingStableIdentity
      ? semanticByIdentity.get(obj.precedingHeadingStableIdentity)
      : undefined
    // Phase 7R.3.7: explicit boundary provenance wins; otherwise fall back to
    // the canonical semantic snapshot lookup (backward-compatible shape).
    const chapterOrdinal = obj.chapterOrdinal !== undefined ? obj.chapterOrdinal : (precedingHeading?.chapterOrdinal ?? null)
    const sectionOrdinal = obj.sectionOrdinal !== undefined ? obj.sectionOrdinal : (precedingHeading?.sectionOrdinal ?? null)
    const titleBoundaryIdentity = obj.titleBoundaryIdentity !== undefined
      ? obj.titleBoundaryIdentity
      : (precedingHeading?.titleBoundaryIdentity ?? null)
    // Phase 7R.3.7: fallback uses self-or-ancestor scope identities so objects
    // under the first H2 of a boundary group by that H2 (not "no-chapter").
    const structuralChapterIdentity = obj.structuralChapterIdentity !== undefined
      ? obj.structuralChapterIdentity
      : (precedingHeading ? chapterScopeIdentityOf(precedingHeading) : null)
    const structuralSectionIdentity = obj.structuralSectionIdentity !== undefined
      ? obj.structuralSectionIdentity
      : (precedingHeading ? sectionScopeIdentityOf(precedingHeading) : null)
    const numberingStart = obj.numberingStart ?? snapshot.numberingStart

    // R12: an EXPLICIT scope uses physical heading levels and never degrades
    // silently. When absent, the legacy preset path stays byte-identical.
    const explicitScope = resolveObjectNumberScope(obj.objectKind, config, precedingHeading ?? null, semanticByIdentity)
    if (explicitScope) {
      const ordinal = advance(explicitScope.scopeKey, obj)
      const effectiveOrdinal = (config.startAt ?? 1) + ordinal - 1
      const rawNumber = obj.fixedNumber ?? formatObjectScopeNumber(explicitScope, effectiveOrdinal, config.minDigits ?? 1)
      const renderedLabel = rawNumber === '' ? obj.name ?? '' : buildObjectNumberingLabel(config.prefix, rawNumber, obj.name ?? '')
      const chapterOrdinal = explicitScope.prefixComponents[0] ?? null
      const sectionOrdinal = explicitScope.prefixComponents.length > 1
        ? explicitScope.prefixComponents[explicitScope.prefixComponents.length - 1]
        : null
      const effectiveScope: CaptionScope = explicitScope.prefixComponents.length === 0
        ? 'global'
        : explicitScope.prefixComponents.length === 1 ? 'chapter' : 'section'
      results.push({
        documentKey: snapshot.documentKey,
        revision: snapshot.revision,
        stableIdentity: obj.stableIdentity,
        objectKind: obj.objectKind,
        requestedScope: effectiveScope,
        effectiveScope,
        chapterOrdinal,
        sectionOrdinal,
        scopeKey: explicitScope.scopeKey,
        ordinal,
        rawNumber,
        renderedLabel,
        resolutionStatus: explicitScope.missingRequestedLevel ? 'degraded' : 'exact',
        titleBoundaryIdentity,
        structuralChapterIdentity,
        structuralSectionIdentity,
      })
      continue
    }

    const requestedScope = requestedScopeForPreset(preset, config.template)

    // R12 — standard presets follow the heading's VISIBLE number path (skipped
    // levels, unnumbered ancestors and custom start/restart rules included).
    const presetSpec = displayPrefixForPreset(preset)
    const displayScope = presetSpec
      ? resolveDisplayPrefixScope(obj.objectKind, presetSpec.componentCount, presetSpec.style, precedingHeading ?? null, semanticByIdentity)
      : null
    if (displayScope) {
      const ordinal = advance(displayScope.scopeKey, obj)
      const effectiveOrdinal = (config.startAt ?? 1) + ordinal - 1
      const rawNumber = obj.fixedNumber ?? formatObjectNumberFromComponents(
        displayScope.components,
        displayScope.style,
        effectiveOrdinal,
        config.minDigits ?? 1,
      )
      const renderedLabel = rawNumber === '' ? obj.name ?? '' : buildObjectNumberingLabel(config.prefix, rawNumber, obj.name ?? '')
      const componentCount = displayScope.components.length
      results.push({
        documentKey: snapshot.documentKey,
        revision: snapshot.revision,
        stableIdentity: obj.stableIdentity,
        objectKind: obj.objectKind,
        requestedScope,
        effectiveScope: componentCount === 0 ? 'global' : componentCount === 1 ? 'chapter' : 'section',
        chapterOrdinal: displayScope.components[0] ?? null,
        sectionOrdinal: componentCount > 1 ? displayScope.components[1] : null,
        scopeKey: displayScope.scopeKey,
        ordinal,
        rawNumber,
        renderedLabel,
        resolutionStatus: displayScope.degraded ? 'degraded' : 'exact',
        titleBoundaryIdentity,
        structuralChapterIdentity,
        structuralSectionIdentity,
      })
      continue
    }

    const scope = resolveCaptionScope(requestedScope, chapterOrdinal, sectionOrdinal)

    const scopeIdentity = buildObjectSemanticScopeIdentity({
      mode: numberingStart,
      titleBoundaryIdentity,
      effectiveScope: scope.effectiveScope,
      structuralChapterIdentity,
      structuralSectionIdentity,
      chapterOrdinal: scope.chapter,
      sectionOrdinal: scope.section,
    })
    const scopeKey = objectScopeKey(obj.objectKind, scopeIdentity)
    const ordinal = advance(scopeKey, obj)

    const effectiveOrdinal = (config.startAt ?? 1) + ordinal - 1
    let rawNumber: string
    if (obj.fixedNumber != null) rawNumber = obj.fixedNumber
    else if (preset === 'legacy-custom') {
      rawNumber = renderNumberTemplate(config.template ?? '{n}', {
        n: String(effectiveOrdinal).padStart(Math.max(1, config.minDigits ?? 1), '0'),
        chapter: String(scope.chapter ?? 0),
        section: String(scope.section ?? 0),
      })
    } else {
      const { style } = presetToScopeStyle(preset as NumberingPreset)
      rawNumber = formatObjectNumber(scope.effectiveScope, style, scope.chapter, scope.section, effectiveOrdinal, config.minDigits ?? 1)
    }

    const renderedLabel = rawNumber === '' ? obj.name ?? '' : buildObjectNumberingLabel(config.prefix, rawNumber, obj.name ?? '')

    emitRuntimeAudit('RUNTIME-CODEPATH', {
      site: 'CAPTION_SEMANTIC_BRIDGE',
      targetType: obj.objectKind,
      documentKey: snapshot.documentKey,
      revision: snapshot.revision,
      preset,
      requestedScope,
      effectiveScope: scope.effectiveScope,
      chapterOrdinal: scope.chapter ?? null,
      sectionOrdinal: scope.section ?? null,
      titleBoundaryIdentity,
      structuralChapterIdentity,
      structuralSectionIdentity,
      scopeKey,
      ordinal,
      rawNumber,
    })

    emitRuntimeAudit('OBJECT-SEMANTIC-SCOPE-IDENTITY', {
      objectKind: obj.objectKind,
      runtimeKey: obj.stableIdentity,
      titleBoundaryIdentity,
      effectiveScope: scope.effectiveScope,
      structuralChapterIdentity,
      structuralSectionIdentity,
      chapterOrdinal: scope.chapter,
      sectionOrdinal: scope.section,
      scopeKey,
    })

    results.push({
      documentKey: snapshot.documentKey,
      revision: snapshot.revision,
      stableIdentity: obj.stableIdentity,
      objectKind: obj.objectKind,
      requestedScope,
      effectiveScope: scope.effectiveScope,
      chapterOrdinal: scope.chapter,
      sectionOrdinal: scope.section,
      scopeKey,
      ordinal,
      rawNumber,
      renderedLabel,
      resolutionStatus: scope.degraded ? 'degraded' : 'exact',
      titleBoundaryIdentity,
      structuralChapterIdentity,
      structuralSectionIdentity,
    })
  }

  return results
}
