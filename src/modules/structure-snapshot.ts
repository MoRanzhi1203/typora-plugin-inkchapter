import { HeadingDomAdapter } from '../infrastructure/heading-dom-adapter'
import { buildHeadingNumberingSnapshotForRevision } from '../heading-numbering/heading-numbering-snapshot'
import {
  sanitizeHeadingNumberingScopeStore, resolveEffectiveSettings, getDefaultHeadingNumberingSettings,
} from '../heading-numbering/heading-numbering-scope-store'
import type { PackageHost } from './package-host'

/** Read the native structure without starting heading UI, projection or persistence.
 * A single ordered sweep resolves all object anchors against one revision. */
export function readObjectStructure(
  settings: PackageHost['settings'], root: HTMLElement, documentKey: string, revision: number,
  targets: readonly HTMLElement[],
) {
  const adapter = new HeadingDomAdapter()
  adapter.setEditorRoot(root)
  const headings = adapter.collectHeadingBindings()
  const store = sanitizeHeadingNumberingScopeStore(settings.get('headingNumberingScopes'))
  const config = store ? resolveEffectiveSettings(store, documentKey, settings.get('formatLibrary')).effectiveSettings
    : getDefaultHeadingNumberingSettings()
  const snapshot = buildHeadingNumberingSnapshotForRevision(headings, config, undefined, undefined, revision, documentKey)
  let cursor = 0
  const preceding = targets.map((target, index) => {
    if (!root.contains(target) || (index && !(targets[index - 1].compareDocumentPosition(target) & 4))) {
      throw Error('对象与文档顺序不一致')
    }
    while (cursor < headings.length && (headings[cursor].element.compareDocumentPosition(target) & 4)) cursor++
    return snapshot.semantic[cursor - 1] ?? null
  })
  return { snapshot, preceding }
}
