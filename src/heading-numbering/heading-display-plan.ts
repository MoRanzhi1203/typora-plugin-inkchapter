import type { HeadingDescriptor, HeadingNumberingSettings, HeadingLevel, NumberedHeading, HeadingNumberingScopeStore, UnnumberedCounterPolicy } from './heading-types'
import type { HeadingDecorationProjection } from './heading-decoration-projection-v514-r4'
import type { HeadingOverrideMap } from './numbering-engine'
import { HeadingOverrideStore } from './heading-override-store'
import { resolveHeadingStructure } from './heading-structure'
import { isRewritableHeadingNumber, scanHeadingNumber } from './heading-number-source-scanner'
import { normalizeHeadingTitle } from './heading-number-persistence'
import { suppressProjectionsForSourceNumbers } from './heading-number-projection-suppression'
import { appendixExpectations, detectDocumentNumberStyle, documentStyleInput, formatLabelWithDocumentStyle } from './heading-number-style-detection'

/** Keep only the active ancestor chain (six levels) instead of searching the document for each parent. */
export function resolveOverrides(headings: readonly HeadingDescriptor[], store: HeadingOverrideStore, settings: HeadingNumberingSettings) {
  const key = store.toDocumentOverrides().documentKey
  const showH1 = resolveHeadingStructure(settings).showLevelOneNumber
  const ancestors: { level: HeadingLevel; key: string; fingerprint: string }[] = []
  const result = new Map<string, 'numbered' | 'unnumbered'>()
  for (const h of headings) {
    while (ancestors.length && ancestors[ancestors.length - 1].level >= h.level) ancestors.pop()
    const parentLine = ancestors[ancestors.length - 1]?.key ?? null
    const fingerprint = HeadingOverrideStore.fingerprint(key, h.level, {
      parentLine, ancestorLevels: ancestors.map(node => node.level),
    }, h.text.replace(/[\s\u00A0]+/g, '').slice(0, 60))
    const parents = ancestors.map(node => node.fingerprint).reverse()
    // Name-based exceptions were retired. Only explicit self/subtree ownership applies.
    const { mode } = store.resolveMode(h.level, fingerprint, parents, h.text, [], 'trim', showH1 ?? false)
    if (mode !== 'inherit') result.set(h.key, mode)
    ancestors.push({ level: h.level, key: h.key, fingerprint })
  }
  return result
}

export function sourceOverrides(headings: readonly HeadingDescriptor[], overrideMap: HeadingOverrideMap | undefined, counterPolicy: UnnumberedCounterPolicy) {
  if (!overrideMap || overrideMap.size === 0) return { entries: [], counterPolicy }

  const entries: import('./heading-number-persistence').SourceOverrideEntry[] = []
  const occurrences = new Map<string, number>()
  for (const h of headings) {
    const title = normalizeHeadingTitle(scanHeadingNumber(h.text).title)
    const key = `${h.level}|${title}`
    const occurrence = occurrences.get(key) ?? 0
    occurrences.set(key, occurrence + 1)
    const mode = overrideMap.get(h.key)
    if (mode === 'numbered' || mode === 'unnumbered') {
      entries.push({ level: h.level, title, occurrence, mode })
    }
  }
  return { entries, counterPolicy }
}

export function resolveDisplayPlan(
  headings: readonly { key: string; level: HeadingLevel; text: string }[],
  projections: readonly HeadingDecorationProjection[],
  expectedByKey: ReadonlyMap<string, string>,
  numbered: readonly NumberedHeading[],
  policy: { adaptive: boolean; dedupe: boolean; followDocument: boolean },
): readonly HeadingDecorationProjection[] {
  try {
    // R132 — adaptive's source takeover is INTRINSIC, never gated by the
    // independent `dedupeProjectedNumbers` compatibility switch. That switch
    // only coordinates legacy / non-adaptive sources.
    const next = policy.adaptive
      ? reconcileSourceNumberProjections(headings, projections, expectedByKey)
      : (policy.dedupe
        ? suppressProjectionsForSourceNumbers(headings, projections).projections
        : projections)
    return policy.followDocument ? applyAdaptiveDocumentStyle(headings, next, numbered) : next
  } catch {
    return projections
  }
}

/**
 * R80/R81 — adaptive display contract:
 *   - a RELIABLE source prefix (VALID or MISMATCH) → NO extra projection;
 *     the real source number stays visible in every editor state;
 *   - no reliable source prefix (none / ambiguous) → keep the projection.
 *
 * A wrong source number is reported by diagnostics and repaired only through
 * an explicit fix; it is never hidden or replaced in the render layer.
 *
 * The scan MUST carry the expected label. `4.11111` under `4.1` is a
 * confirmed sequence error (not an ambiguous version); without the expected
 * label it degrades to `weak` and the projection would stay visible next to
 * the source prefix (`4.1 4.11111`).
 */
function reconcileSourceNumberProjections(
  headings: readonly { key: string; level: HeadingLevel; text: string }[],
  projections: readonly HeadingDecorationProjection[],
  expectedByKey: ReadonlyMap<string, string>,
): readonly HeadingDecorationProjection[] {
  return projections.map((projection, index) => {
    const heading = headings[index]
    if (!heading || projection.label === '') return projection
    const expectedLabel = expectedByKey.get(heading.key) ?? ''
    const scan = scanHeadingNumber(heading.text, { expectedLabel })
    if (!isRewritableHeadingNumber(scan.first)) return projection
    return { ...projection, label: '', gap: 'none' as const }
  })
}

/**
 * Adaptive · 「跟随文档已有样式」 — complete a MISSING number with the dominant
 * grammar the document already uses. Headings that carry a confirmed source
 * number stay untouched (their single visible number is the source one), so
 * this can never introduce a second label.
 */
function applyAdaptiveDocumentStyle(
  headings: readonly { key: string; level: HeadingLevel; text: string }[],
  projections: readonly HeadingDecorationProjection[],
  numbered: readonly NumberedHeading[],
): readonly HeadingDecorationProjection[] {
  const counters = new Map(numbered.map(n => [n.key, n.counters]))
  const profile = detectDocumentNumberStyle(headings)
  const appendices = appendixExpectations(headings)
  return projections.map((projection, index) => {
    const heading = headings[index]
    if (!heading || projection.label === '') return projection
    if (appendices.has(index)) return { ...projection, label: '', gap: 'none' as const }
    if (isRewritableHeadingNumber(scanHeadingNumber(heading.text, { expectedLabel: projection.label }).first)) return projection
    const template = profile.byLevel[heading.level]
    if (!template) return projection
    const label = formatLabelWithDocumentStyle(documentStyleInput(projection.label, counters.get(heading.key)), template)
    if (label === projection.label) return projection
    return { ...projection, label, gap: template.gap }
  })
}

/** Does THIS document carry an explicit heading-format override? */
export function hasExplicitDocumentHeadingFormat(store: HeadingNumberingScopeStore, docKey: string | null): boolean {
  if (!docKey) return false
  const override = store.documentOverrides[docKey]
  if (!override) return false
  // Layout-only overrides do NOT count as a format choice.
  if (override.formatSource != null) return true
  const local = override.settings
  if (!local) return false
  const global = store.globalDefault
  if (local.preset !== global.preset) return true
  if (local.preset !== 'custom') return false
  // Older versions persisted a full settings clone on every toolbar toggle.
  // Only a changed number grammar is evidence of a custom format choice.
  const grammar = (s: HeadingNumberingSettings) => Object.values(s.levels).map(level => [
    level.levelTemplate, level.contextualFormatVariants, level.multilevelFormatVariants,
  ])
  return JSON.stringify(grammar(local)) !== JSON.stringify(grammar(global))
}
