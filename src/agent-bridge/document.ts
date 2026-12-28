import { CapabilityError, type Access, type CapabilityRegistry, type ImageValidation, type SourceEffect } from '../core/capability-registry'
import { randomBytes } from 'crypto'
import { Refusal } from './refusal'
import { parseMarkdownHeadings } from '../infrastructure/markdown-headings'
import type { Rotation } from '../infrastructure/section-rotation'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import type { DocumentDiagnosticsSnapshot } from '../document-utilities/diagnostics-types'
import { BufferHistory, type NativeHistory } from './history'
import type { TaskServices } from './tasks'
import { interactiveOnly, collaboration, edits, permitted, protocol, routes, structureIds, isHeadingWrite, isObjectWrite, isObjectProposal, nameOwner, imageOwner, extensionFix, supports, tasks, tools, usesResources, viewOwner } from './protocol'
import type { Args, Code, Patch, Tool, TaskTool, Permission } from './protocol'

const objectReads = new Set(['object.list','object.read','object.links'])
export const opaque = () => randomBytes(16).toString('hex')
export interface SourcePort {
  paragraph?(): import('../heading-numbering/paragraph-control').ParagraphControl | undefined
  documentLock?(): { locked:boolean;stamp:object;root:HTMLElement;set(next:boolean):boolean } | undefined
  exportLayout?(): import('../heading-numbering/export-layout').ExportLayout | undefined
  typography?(): import('../heading-numbering/typography-control').TypographyControl | undefined
  hostUpdates?(): import('../infrastructure/host-update-reminder').HostUpdateReminder | undefined
  auditScope?(): object | undefined
  recovery?(): import('../document-utilities/document-protection').DocumentProtection | undefined
  actions?: CapabilityRegistry
  modules?: import('../core/module-manager').ModuleManager
  moduleHealth?(): ReturnType<import('../core/module-manager').ModuleManager['list']>
  configuration?(): import('../settings/ui-configuration').UiConfiguration
  services?: TaskServices
  inputClear?(): Promise<boolean>
  inputRevision?(): number
  exitIsolated?(exe:string,data:string):void
  lockEditor?(lease: SourceLease, reclaim: () => void, unlockOnly?:boolean,automatic?:boolean): import('./edit-ownership').EditorBarrier
  read(): SourceLease
  planner?(): typeof import('../document-utilities/agent-fix-plan').planAgentFixes | undefined
  refresh?(): void
  captions?(): Partial<Record<'figure' | 'table' | 'code', string>> | undefined
  observeHistory?(): () => void
  feedback?(message: string, warning: boolean): void
  writer?: {
    opener?(): ((file:string) => unknown) | undefined
    savedCopyLoader?(lease:SourceLease,target:string):((file:string)=>unknown)|undefined
    history?: NativeHistory
    lockBaseline?(lease:SourceLease):string
    recoveryGate?(lease: SourceLease): void
    save?(lease: SourceLease, current: () => boolean, recovery?: { diskHash:string; candidateHash:string }): Promise<import('./save').SaveReceipt>
    identity(lease: SourceLease): [string, string]
    clean?(lease: SourceLease, releaseOnly?:boolean): boolean
    baseline(lease: SourceLease): string
    commit(lease: SourceLease, next: string, approve: (lease: SourceLease, next: string) => boolean, delegated?: () => boolean, sectionMove?: Rotation, fenceLanguages?: readonly Patch[], reviewedBody?: SourceEffect['body']): void
  }
  checking(): boolean
  checked(markdown: string, refresh?: boolean): DocumentDiagnosticsSnapshot | null
}
export function sameDocument(a: SourceLease, b: SourceLease) {
  return a.key === b.key && a.renderer === b.renderer && a.generation === b.generation && a.editor === b.editor && a.root === b.root
}
export { Refusal } from './refusal'
const fail = (code: Code): never => { throw new Refusal(code) }
export const display = (lease: SourceLease) => lease.key.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, '')
const splitPair = (s: string, i: number) => /[\uD800-\uDBFF]/.test(s.charAt(i - 1)) && /[\uDC00-\uDFFF]/.test(s.charAt(i))
// Budget for JSON escapes and the enclosing MCP text content, not string length.
export function fragment(source: string, start: number, budget = 60000) {
  if (start > source.length || splitPair(source, start)) return fail('INVALID_REQUEST')
  let end = Math.min(source.length, start + 48000)
  while (Buffer.byteLength(JSON.stringify(JSON.stringify(source.slice(start, end)))) > budget) end = start + Math.floor((end - start) / 2)
  if (splitPair(source, end)) end--
  return { markdown: source.slice(start, end), offset: start, nextOffset: end < source.length ? end : null, truncated: end < source.length }
}
function page<T>(items: readonly T[], start: number): { items: T[]; nextOffset: number | null }
function page<T,R>(items: readonly T[], start: number, project: (item: T) => R): { items: R[]; nextOffset: number | null }
function page<T,R>(items: readonly T[], start: number, project?: (item: T) => R) {
  if (start > items.length) return fail('INVALID_REQUEST')
  const result: (T | R)[] = []
  let size = 0, end = start
  while (end < items.length && end - start < 100) {
    const row = project ? project(items[end]) : items[end]
    size += Buffer.byteLength(JSON.stringify(JSON.stringify(row))) + 1
    if (size > 59000) break
    result.push(row)
    end++
  }
  if (end === start && start < items.length) return fail('LIMIT_EXCEEDED')
  return { items: result, nextOffset: end < items.length ? end : null }
}
export function outline(source: string) {
  // Bound synchronous work in the renderer. Text paging remains available above this limit.
  if (source.length > 512 * 1024) return fail('LIMIT_EXCEEDED')
  const stack: { level: number; sectionId: string }[] = []
  const lines = [0]
  for (const eol of source.matchAll(/\r\n|\r|\n/g)) lines.push(eol.index! + eol[0].length)
  return parseMarkdownHeadings(source).headings.map(({ level, text, line }) => {
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
    const parentId = stack[stack.length - 1]?.sectionId ?? null
    const node = { sectionId: opaque(), level, title: text, line, start: lines[line - 1], parentId }
    stack.push(node)
    return node
  })
}
export function capabilities(paired: boolean, inspect = false, check = false, propose = false, repair = false, access?: ReturnType<typeof permitted>, dispatch = false, inboxOnly = false, actions = false, continuous = false, canSave = false, manage = false, configRead = false, configWrite = false, workflows = false, manageWorkflows = false, replaceDocument = false, history = false, records: readonly Permission[] = [], ping = false,navigation=false,direct=false) {
  const unavailable: Record<string, Code> = {}
  const available = tools.filter(name => {
    if (name === 'inkchapter_get_capabilities') return true
    const semantic = name === 'inkchapter_get_diagnostics' || name === 'inkchapter_get_outline' || name === 'inkchapter_read_section'
    if (!paired) unavailable[name] = 'AUTH_REQUIRED'
    else if (direct && interactiveOnly[name]) unavailable[name]='INTERACTION_REQUIRED'
    else if (name in collaboration) {
      if (!dispatch) unavailable[name] = 'PERMISSION_DENIED'
    } else if (inboxOnly) unavailable[name] = 'PERMISSION_DENIED'
    else if (name.includes('_dispatch') && !records.includes('sendPeer')) unavailable[name] = 'PERMISSION_DENIED'
    else if (name.endsWith('_paragraph_indent') && (!records.includes('indentRead') ||
      name === 'inkchapter_change_paragraph_indent' && !records.includes('indentWrite'))) unavailable[name] = 'PERMISSION_DENIED'
    else if (name.endsWith('_close_tabs') || name==='inkchapter_reveal_file') {
      if (!continuous || !records.includes(name==='inkchapter_reveal_file'?'fileReveal':'closeTabs')) unavailable[name]='PERMISSION_DENIED'
      else if (!navigation) unavailable[name]='CAPABILITY_UNAVAILABLE'
    }
    else if (name.endsWith('_open_document') && !records.includes('documentOpen')) unavailable[name] = 'PERMISSION_DENIED'
    else if (name.includes('_document_file') && !records.includes('documentCreate') && !records.includes('documentSaveAs') ||
      name === 'inkchapter_create_document' && !records.includes('documentCreate') ||
      name === 'inkchapter_save_document_as' && !records.includes('documentSaveAs')) unavailable[name] = 'PERMISSION_DENIED'
    else if (name.endsWith('_document_lock') && (!records.includes('lockRead') ||
      name === 'inkchapter_set_document_lock' && !records.includes('lockControl'))) unavailable[name] = 'PERMISSION_DENIED'
    else if (name.endsWith('_export_layout') && (!records.includes('printRead') ||
      name === 'inkchapter_change_export_layout' && !records.includes('printWrite'))) unavailable[name] = 'PERMISSION_DENIED'
    else if (name.includes('_typography') && (!records.includes('typographyRead') || name === 'inkchapter_change_typography' &&
      !records.includes('typographyWrite') || name === 'inkchapter_change_typography_template' && !records.includes('typographyManage'))) unavailable[name] = 'PERMISSION_DENIED'
    else if (name.endsWith('_host_settings') && (!records.includes('hostRead') || name !== 'inkchapter_get_host_settings' &&
      !records.includes('hostWrite') && !records.includes('hostCheck'))) unavailable[name] = 'PERMISSION_DENIED'
    else if (name.startsWith('inkchapter_runtime_') && (!records.includes('runtimeRead') ||
      name === 'inkchapter_runtime_clear' && !records.includes('runtimeClear'))) unavailable[name] = 'PERMISSION_DENIED'
    else if (['inkchapter_restore_recovery','inkchapter_keep_recovery','inkchapter_merge_recovery','inkchapter_apply_recovery'].includes(name) &&
      !records.includes('recoveryResolve')) unavailable[name] = 'PERMISSION_DENIED'
    else if (name === 'inkchapter_export_recovery' && !records.includes('recoveryExport') ||
      name === 'inkchapter_delete_recovery' && !records.includes('recoveryDelete')) unavailable[name] = 'PERMISSION_DENIED'
    else if (name.endsWith('_recovery') && !records.includes('recoveryRead')) unavailable[name] = 'PERMISSION_DENIED'
    else if (name === 'inkchapter_check_connection' && !ping) unavailable[name] = 'CAPABILITY_UNAVAILABLE'
    else if ((name.endsWith('_bridge_audit') || name.endsWith('_assignment_results')) && (!records.includes('recordsRead') ||
      name.endsWith('_assignment_results') && !dispatch || name.startsWith('inkchapter_clear_') && !records.includes('recordsClear'))) unavailable[name] = 'PERMISSION_DENIED'
    else if (name.includes('_workflow') && !(name === 'inkchapter_change_workflow' ? manageWorkflows : workflows)) unavailable[name] = 'PERMISSION_DENIED'
    else if ((name === 'inkchapter_get_settings' || name === 'inkchapter_get_template') && !configRead ||
      (name === 'inkchapter_change_settings' || name === 'inkchapter_change_template') && !configWrite) unavailable[name] = 'PERMISSION_DENIED'
    else if ((name === 'inkchapter_plan_modules' || name === 'inkchapter_apply_modules') && !manage) unavailable[name] = 'PERMISSION_DENIED'
    else if ((name === 'inkchapter_save_document' || name === 'inkchapter_get_save_status') && !canSave) unavailable[name] = 'PERMISSION_DENIED'
    else if ((name === 'inkchapter_undo_document' || name === 'inkchapter_redo_document') && !history) unavailable[name] = 'PERMISSION_DENIED'
    else if (name === 'inkchapter_get_edit_state' && !propose || name === 'inkchapter_execute_operation' && !continuous) unavailable[name] = 'PERMISSION_DENIED'
    else if ((name === 'inkchapter_list_actions' || name === 'inkchapter_invoke_action') && !actions) unavailable[name] = 'CAPABILITY_UNAVAILABLE'
    else if (name in tasks && (!access || !supports(name as TaskTool, access))) unavailable[name] = 'PERMISSION_DENIED'
    else if (name === 'inkchapter_propose_replacement' && !replaceDocument) unavailable[name] = 'PERMISSION_DENIED'
    else if (name in edits && !propose) unavailable[name] = 'PERMISSION_DENIED'
    else if (name === 'inkchapter_propose_diagnostic_fixes' && (!repair || !check)) unavailable[name] = 'CAPABILITY_UNAVAILABLE'
    else if (semantic && !inspect) unavailable[name] = 'PERMISSION_DENIED'
    else if (name === 'inkchapter_get_diagnostics' && !check) unavailable[name] = 'CAPABILITY_UNAVAILABLE'
    return !unavailable[name]
  })
  const aliases = Object.fromEntries(available.map(tool => [routes[tool],tool]))
  const alternatives=direct ? Object.fromEntries(Object.entries(interactiveOnly).map(([name,candidates])=>
    [name,candidates.filter(t=>available.includes(t))])) : undefined
  return { protocol, paired, available, unavailable, aliases, ...(direct && {alternatives}),
    ...(access && {access:direct?{...access,actions:[],gallery:[],share:false}:access}) }
}

/** Tokens refer to a retained, exact lease, never a client-supplied hash. */
export class DocumentGrant {
  readonly history?: BufferHistory
  readonly docId = opaque()
  private version = opaque()
  private objectHandles = new WeakMap<object,string>()
  private nodes?: ReturnType<typeof outline>
  private diagnostics?: DocumentDiagnosticsSnapshot
  private readonly diagnosticIds = new Map<string,DocumentDiagnosticsSnapshot['diagnostics'][number]>()
  private readonly diagnosticRefs = new WeakMap<DocumentDiagnosticsSnapshot['diagnostics'][number],string>()
  constructor(private port: SourcePort, private lease: SourceLease, readonly hostInstanceId: string, readonly inspect: boolean, readonly propose = false,
    readonly permissions: readonly Permission[] = [], readonly inboxOnly = false, readonly continuous = false, readonly canSave = false, private ping = false,
    readonly checkResource?:(file:string,library?:boolean)=>void) {
    if (continuous && permissions.includes('documentHistory') && port.writer?.history) this.history = new BufferHistory(port.writer.history,opaque)
  }
  commit(...args: Parameters<NonNullable<SourcePort['writer']>['commit']>) {
    const write = () => this.port.writer!.commit(...args)
    if (!this.history || !args[3]) return write()
    this.history.capture(args[0].markdown,args[1],this.port.actions?.generation ?? 0,write)
  }
  snapshot(args: Args) {
    const live = this.current()
    if (args.docId !== this.docId) return fail('DOC_NOT_AUTHORIZED')
    if (this.lease.revision !== live.revision || this.lease.markdown !== live.markdown || this.version !== args.version) return fail('STALE_SOURCE')
    if (this.diagnostics && this.port.checked(live.markdown) !== this.diagnostics) return fail('STALE_DIAGNOSTICS')
    return live
  }
  sectionIndex(id:string) {
    if (!this.inspect) return fail('PERMISSION_DENIED')
    const index = this.nodes?.findIndex(n => n.sectionId === id) ?? -1
    return index < 0 ? fail('INVALID_REQUEST') : index
  }
  selectedDiagnostics(snapshot: DocumentDiagnosticsSnapshot, refs: NonNullable<Args['diagnostics']>) {
    if (!this.inspect || snapshot !== this.diagnostics || !snapshot.structuralVerified) return fail('STALE_DIAGNOSTICS')
    const selected = new Map(refs.map(ref => [this.diagnosticIds.get(ref.diagnosticId), ref]))
    if (selected.has(undefined) || selected.size !== refs.length) return fail('INVALID_REQUEST')
    const rows = snapshot.diagnostics.filter(d => selected.has(d))
    if (rows.length !== refs.length) return fail('STALE_DIAGNOSTICS')
    return rows.map(row => {
      const { intent, name, language } = selected.get(row)!
      return { row, intent, name, language }
    })
  }
  get name() { return display(this.lease) }
  current(live = this.port.read()) {
    if (!sameDocument(live, this.lease)) return fail('DOC_NOT_AUTHORIZED')
    return live
  }
  // A legacy document grant confers no view, configuration or write authority.
  private readonly allow: Access = action => {
    if (this.inboxOnly || action.effect !== 'read' || action.editOwnership !== 'none') return false
    if (objectReads.has(action.id)) return this.inspect && action.moduleId === 'code-caption' &&
      action.target === 'document' && action.permissions.join() === 'document.inspect'
    if (action.id === 'file.copy-path') return action.moduleId === 'navigation' && action.target === 'document' &&
      action.permissions.join() === 'document.read,file.path' && this.permissions.includes('filePath')
    if (action.id === 'file.transfer-status') return action.moduleId === 'navigation' && action.target === 'window' &&
      action.permissions.join() === 'file.transfer-status' && this.permissions.includes('fileTransferStatus')
    if (action.id === 'image.search' || action.id === 'image.validate') return (action.id !== 'image.validate' || !!this.port.services?.validateImage) &&
      action.moduleId === 'image-edit' && action.target === 'document' &&
      action.permissions.join() === 'document.inspect,resource.read' && this.inspect && this.permissions.includes('resources') && !!this.port.services
    if (action.target === 'installation') return action.moduleId === 'core' && this.permissions.includes('moduleInspect') &&
      action.permissions.length === 1 && action.permissions[0] === 'module.inspect'
    return action.target === 'document' && action.permissions.every(p => p === 'document.read' || (p === 'document.inspect' && this.inspect))
  }

  private readonly allowStructure: Access = a => !this.inboxOnly && this.inspect && this.propose &&
    a.target === 'document' && a.preview && a.editOwnership === 'document-exclusive' && (
    a.id === 'document.properties' ? this.continuous && a.moduleId === 'source-safety' && this.permissions.includes('documentProperties') &&
      a.effect === 'buffer-write' && a.permissions.join() === 'document.write,document.properties' :
    a.id === 'object.reuse-image' ? a.moduleId === 'code-caption' && this.permissions.includes('resources') &&
      a.effect === 'buffer-write' && a.permissions.join() === 'document.write,resource.read' :
    a.id === 'heading.reconcile' ? a.moduleId === 'headings' && this.permissions.includes('headingOwnership') &&
      a.effect === 'resource-write' && a.permissions.join() === 'document.write,heading.ownership' :
    a.moduleId === nameOwner(a.id) ? this.permissions.includes('captionNames') && a.effect === 'resource-write' &&
      a.permissions.join() === 'document.write,caption.names' :
    (a.moduleId === 'navigation' && structureIds.some(id => id === a.id) ||
      a.moduleId === 'headings' && isHeadingWrite(a.id) || a.moduleId === 'code-caption' && isObjectWrite(a.id) ||
      a.moduleId === imageOwner(a.id) ||
      extensionFix(a.id) && a.id === a.moduleId + '.fix') &&
    a.effect === 'buffer-write' && a.permissions.length === 1 && a.permissions[0] === 'document.write')
  private readonly allowView: Access = a => this.continuous && !this.inboxOnly && this.permissions.includes('viewControl') &&
    a.moduleId === viewOwner(a.id) && a.target === 'document' && a.effect === 'view' &&
    a.editOwnership === 'document-exclusive' && a.permissions.length === 1 && a.permissions[0] === 'view.control'
  private readonly visible: Access = action => this.allow(action) || this.allowStructure(action) || this.allowView(action)

  descriptor(id: string) {
    return this.port.actions?.discover(action => action.id === id && this.visible(action)).items[0]
  }

  view(args: Args, current: () => boolean) {
    return this.action('inkchapter_invoke_action',args,current)
  }

  // Derive all three boundaries independently from the outline issued to this connection.
  rotation(args: Args, length: number): Rotation | undefined {
    if (args.capabilityId !== 'section.move') return
    const nodes = this.nodes ?? [], input = args.input!
    const i = nodes.findIndex(n => n.sectionId === input.sectionId), j = nodes.findIndex(n => n.sectionId === input.anchorId)
    if (i < 0 || j < 0 || i === j || nodes[i].level !== nodes[j].level || nodes[i].parentId !== nodes[j].parentId) return fail('INVALID_REQUEST')
    const end = (k: number) => {
      let n = k + 1
      while (n < nodes.length && nodes[n].level > nodes[k].level) n++
      return nodes[n]?.start ?? length
    }
    const a = nodes[i].start, b = end(i), target = input.position === 'before' ? nodes[j].start : end(j)
    return target < a ? { start:target, middle:a, end:b } : { start:a, middle:b, end:target }
  }
  structure(args: Args, stage?: (effect: SourceEffect) => void) {
    const registry = this.port.actions
    if (!registry) return fail('CAPABILITY_UNAVAILABLE')
    const { markdown } = this.snapshot(args)
    try {
      const reconcile = args.capabilityId === 'heading.reconcile'
      if (reconcile && args.input?.diagnosticId !== undefined) {
        const frame = this.diagnostics, row = this.diagnosticIds.get(String(args.input.diagnosticId))
        if (!this.permissions.includes('headingOwnership')) return fail('PERMISSION_DENIED')
        if (!frame?.structuralVerified || this.port.checked(markdown) !== frame) return fail('STALE_DIAGNOSTICS')
        if (!row || row.code !== 'HEADING_NUMBER_OWNERSHIP_CONFLICT' || !frame.diagnostics.includes(row)) return fail('INVALID_REQUEST')
      }
      const missingName = (id:string,kind:'table'|'code',title:string) => {
        const frame = this.diagnostics, row = this.diagnosticIds.get(id), planner = this.port.planner?.()
        if (!planner || !this.port.checking()) return fail('CAPABILITY_UNAVAILABLE')
        if (!frame?.structuralVerified || this.port.checked(markdown) !== frame) return fail('STALE_DIAGNOSTICS')
        if (!row || row.code !== kind.toUpperCase() + '_MISSING_NAME') return fail('INVALID_REQUEST')
        const target = planner.captionTarget(markdown,frame,row,title)
        if (!target || target.kind !== kind) return fail('STALE_DIAGNOSTICS')
        return target.ordinal
      }
      const result = registry.invoke(args.capabilityId!, args.schemaVersion!, args.generation!, args.input!, this.allowStructure,
        { markdown, sections: this.nodes ?? [], ...(isObjectProposal(args.capabilityId) && { objectHandles:this.objectHandles }),
          ...(nameOwner(args.capabilityId) && { missingName }),
          ...((reconcile || args.capabilityId === 'document.properties' || isHeadingWrite(args.capabilityId) || isObjectWrite(args.capabilityId) || nameOwner(args.capabilityId)) && { stage }) })
      this.snapshot(args)
      if (registry !== this.port.actions || args.generation !== registry.generation) return fail('STALE_PLAN')
      return result as { patches: Patch[]; summary: string }
    } catch (error) {
      if (error instanceof Refusal) throw error
      return fail(error instanceof CapabilityError ? error.code : 'INTERNAL_ERROR')
    }
  }

  async validateImage(args: Args, signal: AbortSignal) {
    const registry = this.port.actions, services = this.port.services, lease = this.snapshot(args)
    if (args.capabilityId !== 'image.validate' || !registry || !services?.validateImage) return fail('CAPABILITY_UNAVAILABLE')
    try {
      registry.checkRead(args.capabilityId,args.schemaVersion!,args.generation!,args.input!,this.allow)
      const verified = await services.validateImage(lease,Number(args.input!.index),Number(args.input!.line),signal,this.checkResource)
      if (signal.aborted) return fail('CANCELLED')
      if (registry !== this.port.actions || services !== this.port.services) return fail('STALE_PLAN')
      return this.action('inkchapter_invoke_action',args,undefined,verified)
    } catch (error) {
      if (error instanceof Refusal) throw error
      return fail(error instanceof CapabilityError ? error.code : 'INTERNAL_ERROR')
    }
  }

  private action(tool: Tool, args: Args, current?: () => boolean, validatedImage?: ImageValidation) {
    const registry = this.port.actions
    if (!registry) return fail('CAPABILITY_UNAVAILABLE')
    const lease = this.snapshot(args)
    const base = { docId: this.docId, version: this.version, generation: registry.generation }
    if (tool === 'inkchapter_list_actions') {
      const start = args.offset ?? 0
      if ((start || args.generation !== undefined) && args.generation !== base.generation) return fail('STALE_PLAN')
      const { items } = registry.discover(this.visible)
      this.snapshot(args)
      if (registry.generation !== base.generation) return fail('STALE_PLAN')
      return { ...base, ...page(items,start) }
    }
    try {
      const access = current ? (action: Parameters<Access>[0]) => current() && this.allowView(action) : this.allow
      const result = registry.invoke(args.capabilityId!,args.schemaVersion!,args.generation!,args.input!,access,
        args.capabilityId === 'file.copy-path' && this.permissions.includes('filePath') ? { markdown:'',sections:[],documentKey:lease.key } :
        objectReads.has(args.capabilityId!) ? { markdown:lease.markdown, sections:[], objectHandles:this.objectHandles } :
        validatedImage ? { markdown: lease.markdown, sections: [], validatedImage } :
        (args.capabilityId === 'section.locate' || args.capabilityId === 'section.fold') && current ? { markdown:lease.markdown,sections:this.nodes ?? [] } :
        args.capabilityId === 'image.search' ? { markdown: lease.markdown, sections: [], imageFacts: () => this.port.services!.inspect(lease,this.checkResource) } :
        args.capabilityId === 'diagnostic.locate' && current ? { markdown:lease.markdown,sections:[],diagnosticIndex:(handle,snapshot) => {
          if (!current()) return fail('EDIT_OWNERSHIP_REQUIRED')
          const frame = this.diagnostics, item = this.diagnosticIds.get(handle)
          if (!frame?.structuralVerified || frame !== snapshot || this.port.checked(lease.markdown) !== frame) return fail('STALE_DIAGNOSTICS')
          if (!item || !frame.diagnostics.includes(item)) return fail('INVALID_REQUEST')
          return frame.diagnostics.indexOf(item)
        } } : args.capabilityId === 'image.locate' ? { markdown: lease.markdown, sections: [] } : undefined)
      this.snapshot(args)
      if (registry.generation !== base.generation) return fail('STALE_PLAN')
      return { ...base, capabilityId: args.capabilityId, schemaVersion: args.schemaVersion, status: current ? 'VIEW_VERIFIED' : 'read', result }
    } catch (error) {
      if (error instanceof Refusal) throw error
      return fail(error instanceof CapabilityError ? error.code : 'INTERNAL_ERROR')
    }
  }
  call(tool: Tool, args: Args, direct=false) {
    const live = this.current()
    if (tool === 'inkchapter_get_capabilities') return capabilities(true, this.inspect, this.port.checking(), this.propose, !!this.port.planner?.(),
      this.permissions.some(usesResources) && this.port.services ? permitted(this.permissions, this.port.services, !!this.checkResource) : undefined,
      this.permissions.includes('dispatch'), this.inboxOnly, !!this.port.actions?.discover(this.visible).items.some(a => a.available), this.continuous, this.canSave && !!this.port.writer?.save,
      this.continuous && this.permissions.includes('moduleManage') && !!this.port.modules && !!this.port.writer?.clean,
      !!this.port.configuration && this.permissions.includes('configRead'), this.continuous && !!this.port.configuration && this.permissions.includes('configWrite'),
      !!this.port.configuration && this.permissions.includes('workflowRun'), this.continuous && !!this.port.configuration && this.permissions.includes('workflowManage'),
      this.propose && this.permissions.includes('replaceDocument'), !!this.history, this.permissions, this.ping, (this.permissions.includes('closeTabs') || this.permissions.includes('fileReveal')) && !!this.port.services?.navigationFiles?.(),direct)
    if (this.inboxOnly) return fail('PERMISSION_DENIED')
    const changed = this.lease.revision !== live.revision || this.lease.markdown !== live.markdown
    if (tool === 'inkchapter_get_active_document') {
      if (changed || (this.diagnostics && this.port.checked(live.markdown) !== this.diagnostics)) {
        this.lease = live
        this.version = opaque()
        this.objectHandles = new WeakMap<object,string>()
        this.nodes = this.diagnostics = undefined
        this.diagnosticIds.clear()
      }
      const checked = this.inspect && this.port.checked(live.markdown)
      return { id: this.docId, displayName: display(live), hostInstanceId: this.hostInstanceId, version: this.version,
        dirty: null, sourceState: checked && checked.structuralVerified === true ? 'verified' : 'degraded' }
    }
    if (args.docId !== this.docId) return fail('DOC_NOT_AUTHORIZED')
    if (changed || args.version !== this.version) return fail('STALE_SOURCE')
    const version = this.version, markdown = live.markdown
    const start = args.offset ?? 0
    if (tool === 'inkchapter_read_document') return { version, ...fragment(markdown, start) }
    if (tool === 'inkchapter_list_actions' || tool === 'inkchapter_invoke_action') return this.action(tool,args)
    if (!this.inspect) return fail('PERMISSION_DENIED')
    if (tool === 'inkchapter_read_section') {
      const nodes = this.nodes ?? []
      const i = nodes.findIndex(h => h.sectionId === args.sectionId)
      if (i < 0) return fail('INVALID_REQUEST')
      const first = nodes[i], end = nodes.slice(i + 1).find(h => h.level <= first.level)?.start ?? markdown.length
      return { version, start: first.start, end, ...fragment(markdown.slice(first.start, end), start) }
    }
    if (tool === 'inkchapter_get_outline') return { version, ...page(this.nodes ??= outline(markdown), start) }
    if (tool !== 'inkchapter_get_diagnostics') return fail('CAPABILITY_UNAVAILABLE')
    if (!this.port.checking()) return fail('CAPABILITY_UNAVAILABLE')
    const snap = this.port.checked(markdown, !this.diagnostics)
    const after = this.current()
    if (after.markdown !== markdown || after.revision !== live.revision) return fail('STALE_SOURCE')
    if (!snap || (this.diagnostics && snap !== this.diagnostics)) return fail('STALE_DIAGNOSTICS')
    this.diagnostics = snap
    const items = args.severity ? snap.diagnostics.filter(d => d.severity === args.severity) : snap.diagnostics
    const planner = this.port.planner?.()
    const names = new Map<string,string>()
    if (planner && this.permissions.includes('captionNames')) {
      for (const kind of ['table','code']) {
        const action = kind + '.caption'
        if (this.descriptor(action)?.available) names.set(kind.toUpperCase() + '_MISSING_NAME',action)
      }
    }
    if (this.permissions.includes('headingOwnership') && this.descriptor('heading.reconcile')?.available)
      names.set('HEADING_NUMBER_OWNERSHIP_CONFLICT','heading.reconcile')
    const batch = page(items, start, d => {
      const item = { severity: d.severity, code: /^[A-Z0-9_]{1,100}$/.test(d.code) ? d.code : 'DOCUMENT_CHECK', category: d.category }
      if (snap.structuralVerified !== true) return item
      let diagnosticId = this.diagnosticRefs.get(d)
      if (!diagnosticId || !this.diagnosticIds.has(diagnosticId)) {
        diagnosticId = opaque()
        this.diagnosticRefs.set(d,diagnosticId)
        this.diagnosticIds.set(diagnosticId,d)
      }
      const line = d.location && 'startLine' in d.location ? d.location.startLine : undefined
      const targetCount = d.nonLocatableNotice || !d.location ? 0 : d.location.kind === 'multi-target' ? d.location.targets.length : 1
      const repairAction = names.get(item.code)
      return { ...item, diagnosticId, targetCount, ...(repairAction && { repairAction }), repair: repairAction === 'heading.reconcile' ? 'EXPLICIT_ONLY' : repairAction ? 'USER_INPUT_REQUIRED' : planner?.describe(item.code) ?? 'UNAVAILABLE', ...(typeof line === 'number' && Number.isSafeInteger(line) && line >= 0 && { startLine: line }) }
    })
    return { version, status: snap.structuralVerified === true ? 'verified' : 'degraded', total: items.length, ...batch }
  }
}
