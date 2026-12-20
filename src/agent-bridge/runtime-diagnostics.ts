import { AUDIT_ENABLED, clearScopedAudit, scopedAudit, type RuntimeAuditEvent } from '../heading-numbering/runtime-audit'
import { fragment, opaque, Refusal, type DocumentGrant, type SourcePort } from './document'
import { connectorVersion, protocol, type Args, type Tool } from './protocol'

const events = new Set(['doRefresh:start','doRefresh:end','doRefresh:error','editor:load','file:open:received','active-leaf:change',
  'headings:collected','numbering:engine-input','numbering:engine-output','diff:results','outline:dom-snapshot','outline:tab-button',
  'dom:h2-state','sidebar-tab-scan','outline:reinitialize','outline:cache-updated','outline:host-observer-bind',
  'outline:host-mutation-childlist','outline:host-mutation-attributes','outline:tab-click','outline:observer-bind'])
const counts = ['renderVersion','headingCount','h1Count','h2Count','h3Count','h4Count','h5Count','h6Count',
  'labelCount','outlineItemCount','matchedCount','appliedCount'] as const
const flags = ['outlineRootExists','outlineVisible','outlineCacheHit'] as const
/** Event details can include source previews, settings, HTML, credentials or host errors. Never serialize them. */
function project(row: RuntimeAuditEvent, index: number) {
  const data: Record<string,number | boolean | string> = { ordinal:index + 1, event:events.has(row.event) ? row.event : 'other' }
  for (const key of counts) {
    const n = row[key]
    if (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0) data[key] = n
  }
  for (const key of flags) if (typeof row[key] === 'boolean') data[key] = row[key]
  return data
}
export class RuntimeDiagnostics {
  private snapshot?: { id:string; expires:number; generation:number; version:string; rows:RuntimeAuditEvent[]; json:string; seen:boolean; through:number }
  constructor(private port: SourcePort, private grant: DocumentGrant, private scope: object, private now: () => number) {}
  call(tool: Tool, args: Args) {
    if (!this.grant.permissions.includes('runtimeRead') || this.grant.inboxOnly) throw new Refusal('PERMISSION_DENIED')
    this.grant.snapshot(args)
    if (this.port.auditScope?.() !== this.scope) throw new Refusal('DOC_NOT_AUTHORIZED')
    const generation = this.port.actions?.generation ?? 0, rows = scopedAudit(this.scope)
    if (tool === 'inkchapter_runtime_status') {
      const protection = this.port.recovery?.()
      return { status:'LOADED',protocol,connectorVersion,generation,recording:AUDIT_ENABLED,count:rows.length,
        checking:this.port.checking(),protection:protection?.status ?? 'unavailable',watcherFailed:protection?.watcherFailed ?? null }
    }
    const offset = args.offset ?? 0, clear = tool === 'inkchapter_runtime_clear'
    if (clear && !this.grant.permissions.includes('runtimeClear')) throw new Refusal('PERMISSION_DENIED')
    if (!args.recordsVersion && !offset && !clear) this.snapshot = { id:opaque(),expires:this.now() + 60000,generation,
      version:args.version!,rows,json:JSON.stringify(rows.map(project)),seen:false,through:0 }
    const snapshot = this.snapshot
    if (!snapshot || snapshot.expires <= this.now() || snapshot.version !== args.version || snapshot.generation !== generation ||
        (offset || clear || args.recordsVersion) && snapshot.id !== args.recordsVersion || snapshot.rows.length !== rows.length ||
        rows.some((row,i) => row !== snapshot.rows[i])) throw new Refusal('STALE_PLAN')
    const common = { recordsVersion:snapshot.id,recording:AUDIT_ENABLED,count:rows.length }
    if (clear) {
      if (!snapshot.seen) throw new Refusal('APPROVAL_REQUIRED')
      this.snapshot = undefined
      if (!clearScopedAudit(this.scope,rows)) throw new Refusal('RESOURCE_CHANGED')
      return { status:'CLEARED',removed:rows.length }
    }
    if (tool === 'inkchapter_runtime_copy') {
      const part = fragment(snapshot.json,offset,52000)
      return { ...common,status:'TEXT',text:part.markdown,offset,nextOffset:part.nextOffset }
    }
    if (offset > rows.length) throw new Refusal('INVALID_REQUEST')
    const items = rows.slice(offset,offset + 60).map((row,i) => project(row,offset + i))
    const nextOffset = offset + items.length < rows.length ? offset + items.length : null
    if (offset === snapshot.through) snapshot.through += items.length
    if (snapshot.through === rows.length) snapshot.seen = true
    return { ...common,status:'SNAPSHOT',items,nextOffset }
  }
}
