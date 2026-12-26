import { HeadingDomAdapter } from '../infrastructure/heading-dom-adapter'
import type { HeadingNumberingAuthority } from '../heading-numbering/heading-numbering-snapshot'
import { resolveOverrides } from '../heading-numbering/heading-override-resolution'
import { headingScope } from './heading-scope'
import type { PackageHost } from './package-host'

/** Read the native structure without starting heading UI, projection or persistence.
 * A single ordered sweep resolves all object anchors against one revision. */
export function readObjectStructure(
  settings: PackageHost['settings'], root: HTMLElement, documentKey: string, authority: HeadingNumberingAuthority,
  targets: readonly HTMLElement[], path?: string | null,
) {
  const adapter = new HeadingDomAdapter()
  adapter.setEditorRoot(root)
  const headings = adapter.collectHeadingBindings()
  const { config, overrides, counterPolicy } = headingScope(settings, documentKey, path)
  const descriptors = headings.map(({ key, level, text }) => ({ key, level, text }))
  const snapshot = authority.commit(descriptors, config, resolveOverrides(descriptors, overrides, config), counterPolicy, documentKey)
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
