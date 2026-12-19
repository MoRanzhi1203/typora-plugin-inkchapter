import type { HeadingDescriptor, HeadingLevel, HeadingNumberingSettings } from './heading-types'
import { HeadingOverrideStore } from './heading-override-store'
import { resolveHeadingStructure } from './heading-structure'

/** Keep only the active ancestor chain (six levels) instead of searching the document for each parent. */
function* identities(headings: readonly HeadingDescriptor[], key: string) {
  const ancestors: { level: HeadingLevel; key: string; fingerprint: string }[] = []
  for (const h of headings) {
    while (ancestors.length && ancestors[ancestors.length - 1].level >= h.level) ancestors.pop()
    const parentLine = ancestors[ancestors.length - 1]?.key ?? null
    const fingerprint = HeadingOverrideStore.fingerprint(key, h.level, {
      parentLine, ancestorLevels: ancestors.map(node => node.level),
    }, h.text.replace(/[\s\u00A0]+/g, '').slice(0, 60))
    const parents = ancestors.map(node => node.fingerprint).reverse()
    yield { h, fingerprint, parents }
    ancestors.push({ level: h.level, key: h.key, fingerprint })
  }
}

export function resolveOverrides(headings: readonly HeadingDescriptor[], store: HeadingOverrideStore, settings: HeadingNumberingSettings) {
  const showH1 = resolveHeadingStructure(settings).includesH1
  const result = new Map<string, 'numbered' | 'unnumbered'>()
  for (const { h, fingerprint, parents } of identities(headings, store.toDocumentOverrides().documentKey)) {
    // Name-based exceptions were retired. Only explicit self/subtree ownership applies.
    const { mode } = store.resolveMode(h.level, fingerprint, parents, h.text, [], 'trim', showH1 ?? false)
    if (mode !== 'inherit') result.set(h.key, mode)
  }
  return result
}

/** A persisted key cannot distinguish identical siblings. Refuse before touching any row. */
export function changeHeadingOverrides(headings: readonly HeadingDescriptor[], store: HeadingOverrideStore,
  index: number, range: 'self' | 'following' | 'subtree', mode: 'numbered' | 'unnumbered' | 'inherit') {
  const { documentKey, overrides } = store.toDocumentOverrides()
  const rows = [...identities(headings,documentKey)]
  if (!rows[index]) return null
  const targets = range === 'following' ? rows.slice(index).filter(r => r.h.level === rows[index].h.level) : [rows[index]]
  const keys = new Set(targets.map(r => r.fingerprint))
  if (keys.size !== targets.length || rows.filter(r => keys.has(r.fingerprint)).length !== targets.length) return null
  const scope = range === 'subtree' ? 'subtree' : 'self', source = range === 'following' ? 'batch' : 'manual'
  const changes = [...keys].filter(k => {
    const old = overrides[k]
    return mode === 'inherit' ? !!old : old?.mode !== mode || old.scope !== scope || old.source !== source
  })
  if (mode === 'inherit') for (const k of changes) store.removeOverride(k)
  else if (changes.length) store.batchSetOverrides(changes,mode,scope,source)
  return { count: targets.length, changed: changes.length }
}
