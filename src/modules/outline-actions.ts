import { CapabilityError, type Binding } from '../core/capability-registry'
import { object } from '../core/contract-schema'
import { factPages, index } from '../core/fact-pages'
import type { OutlineNumberCache } from '../heading-numbering/outline-label-controller'
import { buildOutlineMappingSnapshot, evaluateOutlinePrecommitGate } from '../heading-numbering/outline-mapping-precommit-v514-r2'
import { collectRawNativeOutlineInventory, findOutlineRoot, findOutlineTextElements, matchHeadingsToOutline,
  pairOutlineItemsWithProjections, verifyOutlineDecorationParity, applyNumberingAttributes, syncOutlineNumberBoldStyle,
  type OutlineMatchTraceEntry } from '../heading-numbering/outline-numbering-adapter'

const flag = { type:'boolean' } as const
const summary = object({ visible:flag, headings:index, native:index, collected:index, matched:index,
  byId:index, byIndex:index, labelMismatch:index, gapMismatch:index, settled:flag })
const row = object({ ordinal:index, level:index, connected:flag, visible:flag, occurrence:index, titleLength:index,
  element:{ type:'string',maxLength:8,enum:['wrapper','anchor','other'] } })
type Frame = () => Readonly<OutlineNumberCache> | undefined
const unavailable = (): never => { throw new CapabilityError('CAPABILITY_UNAVAILABLE') }

/** No probe labels, console dumps, raw markup, paths or heading text cross this boundary. */
function inspect(frame: Frame) {
  const cache = frame()
  if (!cache || document.body.classList.contains('typora-sourceview-on')) return unavailable()
  const root = findOutlineRoot(), { headings, labels, projections, labelGaps, documentKey, revision } = cache
  const raw = root ? collectRawNativeOutlineInventory(root).items : []
  const items = root ? findOutlineTextElements(root) : []
  if (Math.max(headings.length,raw.length,items.length) > 4096) throw new CapabilityError('LIMIT_EXCEEDED')
  if (items.length > 512 && !items.some(el => el.matches('.outline-label[data-ref]'))) throw new CapabilityError('LIMIT_EXCEEDED')
  const trace: OutlineMatchTraceEntry[] = []
  const matches = items.length ? matchHeadingsToOutline(headings,labels,items,trace) : []
  const pairs = pairOutlineItemsWithProjections({ trace,items,bodyLabels:labels,projections,labelGaps })
  const snapshot = buildOutlineMappingSnapshot({ documentKey,sourceRevision:revision,
    layoutEpoch:0,outlineRootToken:null,outlineGeneration:0,
    expectedHeadingCount:headings.length,nativeOutlineItemCount:raw.length,matchedHeadingCount:matches.length,
    unmatchedHeadingCount:Math.max(0,headings.length - matches.length),unmatchedOutlineCount:Math.max(0,items.length - matches.length),
    rootConnected:!!root?.isConnected,rootVisible:!!root?.offsetParent })
  const current = () => frame() === cache && findOutlineRoot() === root
  const settled = headings.length > 0 && pairs.length === headings.length && items.length === pairs.length &&
    pairs.every((p,i) => p.element === items[i] && p.bodyIndex === i && p.element.isConnected) &&
    !matches.some(m => m.method === 'index') && evaluateOutlinePrecommitGate(snapshot,{ documentKey,sourceRevision:revision }).state === 'PASS'
  if (!current()) throw new CapabilityError('STALE_PLAN')
  return { root, raw, pairs, current, summary:{ visible:!!root?.offsetParent,headings:headings.length,native:raw.length,
    collected:items.length,matched:matches.length,byId:matches.filter(m => m.method === 'id').length,
    byIndex:matches.filter(m => m.method === 'index').length, ...verifyOutlineDecorationParity(pairs),settled } }
}

export function outlineActions(ready: () => boolean, frame: Frame,
  fold?: (key: string,root: HTMLElement,folded: boolean) => number | undefined): Binding[] {
  const base = { schemaVersion:1,target:'document',preview:false,rollback:'none',inputSchema:object(),outputSchema:summary } as const
  return [
    { contract:{ ...base,id:'outline.inspect',title:'检查大纲编号',description:'只读比对当前原生大纲和正文标题，未显示时 visible=false。',
      permissions:['document.inspect'],effect:'read',editOwnership:'none',idempotency:'read-only' },ready,
      execute: () => inspect(frame).summary },
    factPages('outline.dump','读取大纲节点结构','仅返回可见大纲的结构。序号从零开始，同名标题出现次数从一开始。',row,ready,() => {
      const { root,raw } = inspect(frame)
      if (!root) return unavailable()
      const counts = new Map<string,number>()
      return raw.map(item => {
        const occurrence = (counts.get(item.normalizedText) ?? 0) + 1
        counts.set(item.normalizedText,occurrence)
        return { ordinal:item.rawIndex,level:item.inferredDepth >= 1 && item.inferredDepth <= 6 ? item.inferredDepth : 0,
          occurrence,visible:item.nodeVisible,connected:item.nodeConnected,titleLength:item.normalizedText.length,
          element:item.className.split(/\s+/).includes('outline-item-wrapper') ? 'wrapper' : item.tagName === 'A' ? 'anchor' : 'other' }
      })
    }),
    { contract:{ ...base,id:'outline.fold',title:'折展整棵大纲',description:'设置墨章工具栏的层级过滤。多篇章保留 H1，单文档标题保留到 H2；展开不改变宿主的各分支状态。',
      permissions:['view.control'],effect:'view',editOwnership:'document-exclusive',idempotency:'none',inputSchema:object({ folded:flag }),
      outputSchema:object({ folded:flag,depth:index,total:index,visible:index,filtered:index }) },ready:() => !!fold && ready(),
      execute(input) {
        const before = inspect(frame), root = before.root, cache = frame()
        if (!fold || !cache || !before.summary.settled || !root || root !== document.getElementById('outline-content')) return unavailable()
        const rows = Array.from(root.querySelectorAll<HTMLElement>('.outline-item-wrapper'))
        if (rows.length !== cache.headings.length || rows.some((row,i) => !row.classList.contains('outline-h' + cache.headings[i].level) ||
            row !== before.pairs[i].element.closest('.outline-item-wrapper'))) return unavailable()
        const folded = input.folded === true, depth = fold(cache.documentKey,root,folded)
        if (depth === undefined) return unavailable()
        if (!before.current() || (folded ? depth !== 1 && depth !== 2 : depth !== 0) ||
            root.dataset.inkchapterCollapseDepth !== (folded ? String(depth) : undefined) ||
            [1,2].some(level => root.classList.contains('inkchapter-collapse-to-h' + level) !== (depth === level)))
          throw new CapabilityError('READBACK_FAILED')
        let visible = 0, filtered = 0
        for (const [i,row] of rows.entries()) {
          const level = cache.headings[i].level
          if (!root.contains(row) || row.dataset.inkchapterHeadingLevel !== (folded ? String(level) : undefined))
            throw new CapabilityError('READBACK_FAILED')
          if (folded && level > depth) {
            if (getComputedStyle(row).display !== 'none' || row.offsetHeight) throw new CapabilityError('READBACK_FAILED')
            filtered++
          }
          if (row.offsetHeight) visible++
        }
        return { folded,depth,total:rows.length,visible,filtered }
      } },
    { contract:{ ...base,id:'outline.sync',title:'同步大纲编号',description:'仅同步当前可见且逐项对应的大纲，回读每项编号和间距。',
      permissions:['view.control'],effect:'view',editOwnership:'document-exclusive',idempotency:'none' },ready,
      execute() {
        const before = inspect(frame)
        if (!before.summary.settled || !before.root) return unavailable()
        applyNumberingAttributes(before.pairs)
        syncOutlineNumberBoldStyle(before.root)
        const after = inspect(frame)
        if (!before.current() || !after.summary.settled || after.summary.labelMismatch || after.summary.gapMismatch ||
            before.pairs.some((p,i) => p.element !== after.pairs[i]?.element)) throw new CapabilityError('READBACK_FAILED')
        return after.summary
      } },
  ]
}
