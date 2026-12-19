import { CapabilityError } from '../core/capability-registry'
import { record } from '../core/contract-schema'
import type { HeadingException } from '../core/object-rule-contract'
import { changeHeadingOverrides } from '../heading-numbering/heading-override-resolution'
import { HeadingOverrideStore } from '../heading-numbering/heading-override-store'
import type { HeadingDescriptor, HeadingNumberingScopeStore } from '../heading-numbering/heading-types'
import { HeadingDomAdapter } from '../infrastructure/heading-dom-adapter'
import { parseMarkdownHeadings } from '../infrastructure/markdown-headings'

export type HeadingFrame = { markdown: string; headings: readonly HeadingDescriptor[] }
const unavailable = (): never => { throw new CapabilityError('CAPABILITY_UNAVAILABLE') }
export function liveHeadingFrame(markdown: string): HeadingFrame {
  const root = document.getElementById('write')
  if (!root || document.body.classList.contains('typora-sourceview-on')) return unavailable()
  const adapter = new HeadingDomAdapter()
  adapter.setEditorRoot(root)
  return { markdown, headings: adapter.collectHeadings() }
}

export function planException(original: HeadingNumberingScopeStore, id: string, input: HeadingException,
  frame: () => HeadingFrame | null) {
  const local = original.documentOverrides[id]
  const raw = local?.headingOverrides ?? local?.settings?._overrides ?? {}
  if (!record(raw) || Object.entries(raw).some(([key,row]) => !row || row.headingKey !== key ||
    !['self','subtree'].includes(row.scope) || !['inherit','numbered','unnumbered'].includes(row.mode))) return unavailable()
  const store = new HeadingOverrideStore(id,{ ...raw })
  let verify = () => {}
  let affected = store.getOverrideCount()
  if ('clearOverrides' in input) store.clearAll()
  else {
    const { markdown, headings } = frame() ?? unavailable()
    if (markdown.length > 524288 || headings.length > 10000) throw new CapabilityError('LIMIT_EXCEEDED')
    const lines = parseMarkdownHeadings(markdown).headings
    const index = lines.findIndex(h => h.line === input.line && h.level === input.level)
    if (index < 0) throw new CapabilityError('INVALID_REQUEST')
    // Reject stale, incomplete or differently ordered renderings instead of targeting a nearby heading.
    const clean = (s: string) => s.trim().replace(/\s+/g,' ')
    if (lines.length !== headings.length || new Set(headings.map(h => h.key)).size !== headings.length ||
      lines.some((h,i) => h.level !== headings[i].level || clean(h.text) !== clean(headings[i].text))) return unavailable()
    const result = changeHeadingOverrides(headings,store,index,input.range,input.mode) ?? unavailable()
    affected = result.changed
    const stamp = JSON.stringify(headings.map(h => [h.key,h.level,h.text]))
    verify = () => {
      const live = frame()
      if (!live || live.markdown !== markdown || JSON.stringify(live.headings.map(h => [h.key,h.level,h.text])) !== stamp)
        throw new CapabilityError('STALE_PLAN')
    }
  }
  const documentOverrides = { ...original.documentOverrides }
  if (!store.getOverrideCount() && !local?.settings && !local?.formatSource && !local?.layoutOverrides && !local?.paragraphLayout)
    delete documentOverrides[id]
  else documentOverrides[id] = { ...local, updatedAt: Date.now(), headingOverrides: store.getAllOverrides() }
  return { changed: affected > 0, verify, next: { ...original, documentOverrides } }
}
