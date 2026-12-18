import type { HeadingDescriptor, HeadingNumberingSettings, HeadingNumberingScopeStore, UnnumberedCounterPolicy } from './heading-types'
import type { HeadingOverrideMap } from './numbering-engine'
export { resolveOverrides } from './heading-override-resolution'
import { scanHeadingNumber } from './heading-number-source-scanner'
import { normalizeHeadingTitle } from './heading-number-persistence'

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
