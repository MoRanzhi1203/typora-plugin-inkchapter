import type { DiagnosticTargetProjection } from './document-diagnostic-drawer-order-v514-r1'
import { groupProjectionsByProblemType, type DiagnosticSortMode, type DiagnosticTypeFilter } from './document-diagnostic-view-order-v1'

export interface PanelOptions {
  severity: 'all' | 'error' | 'warning' | 'info'
  type: DiagnosticTypeFilter
  sort: DiagnosticSortMode
  grouped: boolean
}
export type PanelRequest = PanelOptions & { open: boolean }
export type PanelResult = PanelRequest & { total: number; rendered: number }
export const defaultPanel: Readonly<PanelOptions> = Object.freeze({ severity:'all',type:'all',sort:'document',grouped:false })

/** Compare mounted rows with the actual projections, including occurrence order. */
export function readPanelRows(state: PanelRequest, list: HTMLElement, items: readonly DiagnosticTargetProjection[], limit = items.length): PanelResult | undefined {
  const all = state.grouped ? groupProjectionsByProblemType(items).flatMap(g => g.items) : items
  const rows = list.querySelectorAll<HTMLElement>('[data-diagnostic-id][data-target-index]')
  if (!list.isConnected || rows.length !== Math.min(all.length,limit) || Array.from(rows).some((row,i) =>
    row.dataset.diagnosticId !== all[i].diagnosticId || row.dataset.targetIndex !== String(all[i].targetIndex))) return
  return { ...state,total:all.length,rendered:rows.length }
}
