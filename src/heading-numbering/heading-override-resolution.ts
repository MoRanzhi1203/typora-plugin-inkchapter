import type { HeadingDescriptor, HeadingLevel, HeadingNumberingSettings } from './heading-types'
import { HeadingOverrideStore } from './heading-override-store'
import { resolveHeadingStructure } from './heading-structure'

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
