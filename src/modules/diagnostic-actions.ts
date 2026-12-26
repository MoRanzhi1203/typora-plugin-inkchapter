import { CapabilityError, type Binding } from '../core/capability-registry'
import { object } from '../core/contract-schema'
import { defaultPanel, type PanelRequest, type PanelResult } from '../document-utilities/diagnostic-panel'
import { DIAGNOSTIC_PROBLEM_TYPES, DIAGNOSTIC_SORT_MODES } from '../document-utilities/document-diagnostic-view-order-v1'
import type { DocumentDiagnostic, DocumentDiagnosticsSnapshot } from '../document-utilities/diagnostics-types'
import type { DiagnosticLocationResolveResult } from '../document-utilities/document-diagnostic-location'
import type { DocumentDiagnosticLocator } from '../document-utilities/document-diagnostic-locator'
import { resolveBusinessContentRoot, resolveEditorScrollContainer } from '../document-utilities/document-utilities-context'

const flag = { type:'boolean' } as const
const panelFields = { open:flag, grouped:flag, severity:{ type:'string',maxLength:7,enum:['all','error','warning','info'] },
  sort:{ type:'string',maxLength:8,enum:DIAGNOSTIC_SORT_MODES },type:{ type:'string',maxLength:8,enum:['all',...DIAGNOSTIC_PROBLEM_TYPES] } } as const
const count = { type:'integer',minimum:0,maximum:2147483647 } as const
export function diagnosticPanel(ready: () => boolean, apply: (next: PanelRequest) => PanelResult | undefined): Binding {
  return { contract:{ id:'diagnostic.panel',title:'显示或筛选诊断面板',description:'open=true 时默认显示全部、按文档顺序排列且不分组；关闭只传 open=false。total 为筛选后条目数，rendered 为已加载条目数。',
    schemaVersion:1,permissions:['view.control'],target:'document',effect:'view',editOwnership:'document-exclusive',idempotency:'none',preview:false,rollback:'none',
    inputSchema:object(panelFields,['open']),outputSchema:object({ ...panelFields,total:count,rendered:count }) },ready,
    execute(input) {
      if (!input.open && Object.keys(input).length !== 1) throw new CapabilityError('INVALID_REQUEST')
      const next = { ...defaultPanel,...input } as PanelRequest
      const state = apply(next)
      if (!state) return unavailable()
      if (state.open !== next.open || state.open && (state.sort !== next.sort || state.type !== next.type ||
          state.severity !== next.severity || state.grouped !== next.grouped) || state.rendered > state.total) return failed()
      return { ...state }
    } }
}

interface DiagnosticHost {
  snapshot: DocumentDiagnosticsSnapshot
  locator: DocumentDiagnosticLocator
  resolve(item: DocumentDiagnostic, index: number): DiagnosticLocationResolveResult | undefined
}
const targetIndex = { type:'integer',minimum:0,maximum:524287 } as const
const handle = { type:'string',minLength:32,maxLength:32 } as const
const unavailable = (): never => { throw new CapabilityError('CAPABILITY_UNAVAILABLE') }
const failed = (): never => { throw new CapabilityError('READBACK_FAILED') }
export function diagnosticLocate(ready: () => boolean, host: (markdown: string) => DiagnosticHost | undefined): Binding {
  return { contract: { id:'diagnostic.locate',title:'定位诊断',description:'使用本次检查返回的 diagnosticId 和从 0 起的 targetIndex。多目标逐项定位，分组定位到共同锚点。',
    schemaVersion:1,permissions:['view.control'],target:'document',effect:'view',editOwnership:'document-exclusive',idempotency:'none',preview:false,rollback:'none',
    inputSchema:object({ diagnosticId:handle,targetIndex }),outputSchema:object({ targetIndex,visible:{ type:'boolean' },
      target:{ type:'string',maxLength:10,enum:['element','top','bottom'] } }) },ready,
    execute(input,source) {
      if (!source?.diagnosticIndex) return unavailable()
      const view = host(source.markdown), root = resolveBusinessContentRoot(), container = resolveEditorScrollContainer()
      if (!view || !root || !container || !view.snapshot.structuralVerified || !view.snapshot.documentKey || document.body.classList.contains('typora-sourceview-on')) return unavailable()
      const index = Number(input.targetIndex), id = String(input.diagnosticId)
      const row = source.diagnosticIndex(id,view.snapshot), item = view.snapshot.diagnostics[row]
      if (!item?.location || item.nonLocatableNotice || item.documentKey !== view.snapshot.documentKey) return unavailable()
      const count = item.location.kind === 'multi-target' ? item.location.targets.length : 1
      if (index >= count) throw new CapabilityError('INVALID_REQUEST')
      const hit = view.resolve(item,index)
      if (!hit || hit.decision !== 'RESOLVED' || hit.targetIndex !== index) return unavailable()
      const current = () => root.isConnected && root === resolveBusinessContentRoot() && container === resolveEditorScrollContainer() &&
        view.snapshot === host(source.markdown)?.snapshot && source.diagnosticIndex!(id,view.snapshot) === row
      if (!current()) throw new CapabilityError('STALE_PLAN')
      const el = hit.element, scroll = hit.scrollAction
      if (scroll) {
        if (!container.clientHeight) return unavailable()
        const top = () => scroll === 'GO_TOP' ? 0 : Math.max(0,container.scrollHeight - container.clientHeight)
        container.scrollTop = top()
        if (!current() || Math.abs(container.scrollTop - top()) > 1) return failed()
        return { targetIndex:index,visible:true,target:scroll === 'GO_TOP' ? 'top' : 'bottom' }
      }
      if (!el?.isConnected || !root.contains(el) || !el.getClientRects().length || !view.locator.locate(el,true).located) return unavailable()
      const rect = el.getBoundingClientRect(), area = container.getBoundingClientRect(), after = view.resolve(item,index)
      if (!current() || !root.contains(el) || after?.decision !== 'RESOLVED' || after.element !== el || after.targetIndex !== index ||
          rect.width <= 0 || rect.height <= 0 || rect.bottom <= Math.max(area.top,0) || rect.top >= Math.min(area.bottom,innerHeight) ||
          rect.right <= Math.max(area.left,0) || rect.left >= Math.min(area.right,innerWidth)) return failed()
      return { targetIndex:index,visible:true,target:'element' }
    } }
}
