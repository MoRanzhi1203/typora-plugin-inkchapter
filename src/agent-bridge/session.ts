import { capabilities, display, DocumentGrant, opaque, Refusal, sameDocument } from './document'
import type { SourcePort } from './document'
import { resolutionTool } from './recovery-resolution'
import { RecoveryReader } from './recovery'
import { HostSettings } from './host-settings'
import { RuntimeDiagnostics } from './runtime-diagnostics'
import { SessionRecords, type Audit } from './session-records'
import { Workflows } from './workflows'
import { WorkflowLibrary } from '../settings/workflow-library'
import { SettingTemplates } from '../settings/setting-templates'
import { ConfigurationError, type UiConfiguration } from '../settings/ui-configuration'
import { LocalGrant,type Preset } from './authority'
import { effectivePermissions, missingPermissions, resolvePreset } from './access-presets'
import { CapabilityError } from '../core/capability-registry'
import type { ModuleManager } from '../core/module-manager'
import { EditOwnership, type EditTarget } from './edit-ownership'
import { Operations } from './operations'
import { projectMethod } from './project-images'
import { placementTool } from './image-placement'
import { sourceTool } from './image-sources'
import { ProfileTasks } from './repository-profiles'
import { Repositories,repositoryTool } from './repositories'
import type { RepositoryChoice } from '../image-management/repository-access'
import { bindDirectories } from './image-directories'
import type { DirectoryChoices } from './image-directories'
import { ResourceTasks,type ResourceControl } from './tasks'
import { identify,type AgentId } from './agents'
import { invitation,acceptInvitation,type Collaboration,type Invitation } from './quick-access'
import { OpenDocument,verifyOpen } from './open-document'
import type { ClientTrust,TrustReceipt } from './client-trust'
import { TaskGrant,type TaskBoundary } from './task-grant'
import { verifyInstance,type InstanceHello } from './instance-proof'
import { projectContext,projectCheckpoint } from './project-context'
import type { ProjectContext } from './project-context'
import { planDocumentTabs } from './document-tabs'
import { DocumentFiles,documentFolder } from './document-files'
import { identity } from './local-target'
import { Outbox } from './outbox'
import { Inbox, prepare } from './assignments'
import type { Draft, Purpose, Receipt } from './assignments'
import { decision, leaseRetryMs, interactiveOnly, route, exact, failure, idPattern, isObject, protocol, structural, valid, controlsView, usesResources } from './protocol'
import type { Args, Code, CollaborationTool, Tool, Permission, TaskTool } from './protocol'
import type { SourceLease } from '../infrastructure/document-source-transaction'

export type { Audit } from './session-records'
export interface Transport {
  trust?:ClientTrust
  send(id: string, body: object): void
  close(id: string): void
  ping?(reply: () => void): boolean
  update(): void
  release?(id: string): void
  reserve?(id: string, keys: [string, string], result: (ok: boolean) => void): void
}
import type { SaveReceipt } from './save'
type Saved = SaveReceipt & { clientId: string; docId: string; version: string }
type LayoutControl<K extends 'typography'|'exportLayout'|'paragraph'> = NonNullable<ReturnType<NonNullable<SourcePort[K]>>>
type LayoutPair<K extends 'typography'|'exportLayout'|'paragraph'> = { control:LayoutControl<K>; preferences:ReturnType<LayoutControl<K>['preferences']>; busy:boolean }
interface Peer {
  project?:ProjectContext
  preset?:Preset
  taskGrant?:TaskGrant
  taskFile?:ReturnType<TaskGrant['bind']>
  direct?:boolean
  renewalLimit?:number
  leaseUntil?:number
  proofRequest?:InstanceHello
  fingerprint?:string
  tabs?:ReturnType<typeof planDocumentTabs> & {exit:boolean}
  open?: OpenDocument
  files?: DocumentFiles
  outbox?: Outbox
  recovery?: RecoveryReader
  pendingResolution?: { version:string; diskHash:string; candidateHash:string }
  lockState?: { stamp:object;generation:number;version:string;token:string }
  indent?: LayoutPair<'paragraph'>
  print?: LayoutPair<'exportLayout'>
  typography?: LayoutPair<'typography'>
  host?: HostSettings
  hostBusy?: boolean
  runtime?: RuntimeDiagnostics
  records?: SessionRecords
  pingPending?: boolean
  imageCheck?: AbortController
  workflows?: Workflows
  configuration?: UiConfiguration
  modulePlan?: { manager: ModuleManager; plan: ReturnType<ModuleManager['plan']>; id: string; version: string;
    grant: string; expires: number; receipt?: { id:string; epoch:string; baseline:string } }
  saves: Map<string,Saved>
  client: ReturnType<typeof identify>; inbox?: Inbox
  label: string; session: string; started: number; expires: number; challenge?: string
  pending?: { lease: SourceLease; requestId: string; inbox: boolean }
  authority?: LocalGrant; reserving?: boolean; operations?: Operations; tasks?: ResourceTasks
  held?: boolean; saveUnknown?: boolean; waitingUntil?: number
  token?: string; grant?: DocumentGrant; next: number; requests: Set<string>
}
const key = (s: unknown): s is string => typeof s === 'string' && idPattern.test(s)
const sessionTtl = 15*60000
export class Sessions {
  private peers = new Map<string, Peer>()
  readonly editing = new EditOwnership(() => this.io.update(), session => {
    for (const [id, peer] of this.peers) if (peer.session === session) {
      peer.leaseUntil=undefined
      peer.modulePlan = undefined
      peer.tasks?.reclaim()
      peer.open?.release()
      peer.files?.release()
      peer.host?.release()
      peer.grant?.history?.clear()
      peer.pendingResolution = undefined
      peer.recovery?.release()
      peer.operations?.cancelPending()
      this.releaseClean(id,peer)
    }
  })
  // A disconnected peer is handled by the broker. For a live peer, only release a
  // clean, verified file. A dirty buffer or unsettled native save still needs exclusion.
  private releaseClean(id: string, peer: Peer) {
    if (this.editing.phase === 'RECOVERY_REQUIRED' || !peer.held || !this.io.release || this.peers.get(id) !== peer || this.editing.holder === peer.session ||
        this.saving || peer.saveUnknown || peer.reserving || peer.tasks?.busy || !peer.grant) return
    try {
      if (!this.source.writer?.clean?.(peer.grant.current(),true)) return
      this.io.release(id)
      peer.held = false
      this.io.update()
    } catch { /* Unknown identity or disk state: keep the reservation. */ }
  }
  private subject(p: Peer) { return { session: p.session, host: this.host, docId: p.grant!.docId,task:p.taskGrant?.id } }
  private automatic(p:Peer) {
    const task=p.taskGrant,receipt=task?.receipt
    return !!(p.direct && receipt && task.automation && task.automation!=='manual' && this.io.trust &&
      !this.io.trust.paused(receipt) && task.valid(this.now()))
  }
  private target(p: Peer): EditTarget {
    if (p.leaseUntil!==undefined && (this.now()>=p.leaseUntil || !this.automatic(p))) throw new Refusal('EDIT_OWNERSHIP_REQUIRED')
    if (!p.grant?.continuous || !p.authority?.permits(this.subject(p),'document.write',this.now()) ||
        p.authority.policy === 'perOperation' || !this.source.writer || !this.checkTask(p)) throw new Refusal('PERMISSION_DENIED')
    const lease = p.grant.current()
    return { ...this.subject(p), grant: p.authority.generation, generation: this.source.actions?.generation ?? 0,
      lease, identity: this.source.writer.identity(lease) }
  }
  async handoff(id: string, unlockOnly = false, automatic=false) {
    const peer = this.peers.get(id), source = this.source
    if (peer?.direct && peer.taskGrant?.automation && peer.taskGrant.automation!=='manual' && !automatic) return false
    if (this.opening || !peer?.grant?.continuous || !source.lockEditor || !source.inputClear || !this.io.reserve || !source.writer ||
        this.editing.busy || peer.saveUnknown || peer.reserving || peer.inbox?.receipt) return false
    const input=source.inputRevision?.()
    if (automatic && !this.automatic(peer)) throw new Refusal('PERMISSION_DENIED')
    if (automatic && (input===undefined || input<0)) throw new Refusal('EDIT_BUSY')
    let ticket: string | undefined
    try {
      if (this.saving || [...this.peers.values()].some(p => p.tasks?.busy || p.operations?.reviewing)) {
        if (automatic) throw new Refusal('TASK_BUSY')
        return false
      }
      const target = this.target(peer)
      const lock = source.documentLock?.()
      if (unlockOnly && (!lock?.locked || lock.root !== target.lease.root || !source.writer.lockBaseline ||
          !peer.authority?.permits(this.subject(peer),'document.lock',this.now()))) return false
      if (source.documentLock && (!lock || lock.root !== target.lease.root || lock.locked !== unlockOnly)) return false
      ticket = this.editing.request(target)
      if (!this.editing.validating(ticket)) return false
      peer.reserving = true
      const reserved = await new Promise<boolean>(resolve => {
        const timeout = setTimeout(() => { this.drop(id,'TIMEOUT'); resolve(false) }, 2500)
        try {
          this.io.reserve!(id, [...target.identity], ok => { clearTimeout(timeout); resolve(ok) })
        } catch { clearTimeout(timeout); resolve(false) }
      })
      if (reserved) peer.held = true
      else this.record(peer,'handoff','HOST_AMBIGUOUS')
      if (!reserved && automatic) throw new Refusal('HOST_AMBIGUOUS')
      if (!reserved || !this.editing.pending(ticket)) return false
      if (!await source.inputClear()) {
        if (automatic) throw new Refusal('IME_ACTIVE')
        return false
      }
      if (!this.editing.pending(ticket) ||
          this.peers.get(id) !== peer || peer.operations?.reviewing || peer.tasks?.busy || peer.inbox?.receipt) return false
      if (automatic && !this.automatic(peer)) throw new Refusal('PERMISSION_DENIED')
      if (automatic && source.inputRevision?.()!==input) throw new Refusal('EDIT_BUSY')
      const now = this.target(peer)
      if (lock && source.documentLock?.()?.stamp !== lock.stamp) return false
      if (unlockOnly) {
        if (!peer.authority?.permits(this.subject(peer),'document.lock',this.now())) return false
        source.writer.lockBaseline!(now.lease)
      } else if (peer.recovery?.pending(now.generation) && peer.authority?.permits(this.subject(peer),'recovery.resolve',this.now()) &&
          source.writer.recoveryGate) source.writer.recoveryGate(now.lease)
      else source.writer.baseline(now.lease)
      const accepted = this.editing.accept(ticket, now, () => {
        const barrier = source.lockEditor!(now.lease,() => this.editing.release(true),unlockOnly,automatic)
        if (unlockOnly && !barrier.unlockOnly) { barrier.release(); throw new Refusal('DOCUMENT_LOCKED') }
        return lock ? { unlockOnly,release:() => barrier.release(),
          current:() => barrier.current() && source.documentLock?.()?.stamp === lock.stamp } : barrier
      })
      if (accepted && automatic) peer.leaseUntil=Math.min(peer.expires,this.now()+30000)
      this.record(peer,automatic?'auto-lease':'handoff',accepted ? 'OK' : 'EDIT_OWNERSHIP_REQUIRED')
      return accepted
    } catch (error) {
      if (automatic && error instanceof Refusal) throw error
      return false
    }
    finally {
      if (ticket) {
        peer.reserving = false
        if (this.editing.pending(ticket)) this.editing.release(true)
        this.releaseClean(id,peer)
      }
    }
  }
  pause(session:string) {
    for (const peer of this.peers.values()) if (peer.session===session && this.automatic(peer)) {
      const receipt=peer.taskGrant!.receipt!
      try {this.io.trust!.pause(receipt)} catch {this.forget(receipt)}
    }
    if (session===this.editing.holder) this.editing.release()
    for (const peer of this.peers.values()) if (peer.session===session) peer.waitingUntil=undefined
    this.io.update()
  }
  reclaim() {
    const session = this.editing.holder
    // Between two refused reservations there is no holder to reclaim. A user
    // return must also stop the same window's pending automatic attempts.
    for (const peer of this.peers.values()) if (peer.waitingUntil && peer.waitingUntil>this.now()) this.pause(peer.session)
    if (session) this.pause(session)
    else this.editing.release()
    for (const peer of this.peers.values()) if (peer.session === session) this.record(peer,'reclaim','OK')
  }
  private async lease(id:string,p:Peer,requestId:string,args:Args) {
    const reply=(code?:Code)=>{
      if (this.peers.get(id)!==p) return
      if (args.method==='acquire') p.waitingUntil=decision(code)==='WAIT'?this.now()+leaseRetryMs:undefined
      this.record(p,'auto-'+args.method,code ?? 'OK')
      this.io.send(id,code?failure(requestId,code):{ok:true,requestId,data:{...this.editing.status(p.session),leaseUntil:p.leaseUntil}})
    }
    try {
      if (!this.automatic(p) || !p.grant?.continuous || !this.checkTask(p)) return reply('PERMISSION_DENIED')
      if (args.method==='release') {
        if (!p.leaseUntil || this.editing.status(p.session).ownerEpoch!==args.ownerEpoch) return reply('EDIT_OWNERSHIP_REQUIRED')
        this.editing.release()
        return reply()
      }
      if (this.editing.busy) return reply('TASK_BUSY')
      p.grant.snapshot(args)
      if (!await this.handoff(id,false,true)) return reply('EDIT_OWNERSHIP_REQUIRED')
      try {
        p.grant.snapshot(args)
        this.editing.check(this.target(p))
        if (!this.editing.status(p.session).ownerEpoch) return reply('EDIT_OWNERSHIP_REQUIRED')
      } catch (error) {
        if (this.editing.holder===p.session) this.editing.release(true)
        throw error
      }
      reply()
    } catch (error) {reply(error instanceof Refusal ? error.code : 'DOCUMENT_UNBOUND')}
  }
  // Some native candidate windows never reach the DOM. Poll only while delegated;
  // every individual mutation still requires a separate, fresh native result.
  private watching?: string
  private async monitorInput() {
    const owner = this.editing.holder
    if (!owner) return
    const epoch = this.editing.status(owner).ownerEpoch
    if (!epoch || this.watching === epoch) return
    this.watching = epoch
    let clear = false
    try { clear = await this.source.inputClear?.() === true } catch { /* unknown input state */ }
    finally { if (this.watching === epoch) this.watching = undefined }
    if (!clear && this.editing.status(owner).ownerEpoch === epoch) this.editing.release(true)
  }
  private configure(peer: Peer, args: Args, write: boolean, section: 'settings' | 'template' | 'workflow' = 'settings') {
    const { grant, authority, configuration } = peer
    const library = section === 'workflow'
    const format = args.operation === 'format'
    const deleting = format && (args.settings?.action === 'delete' || args.settings?.action === 'reset')
    const scope = library ? 'workflow.manage' : deleting ? 'config.delete-format' : 'config.write'
    if (!configuration || !grant?.permissions.includes(library ? 'workflowManage' : 'configRead') || peer.inbox?.receipt || !this.checkTask(peer)) throw new Refusal('PERMISSION_DENIED')
    const lease = grant.snapshot(args)
    const templates = section === 'template' ? new SettingTemplates(configuration) : undefined
    if (!write) {
      if ((args.configVersion !== undefined || args.formatId !== undefined) && args.formatOffset === undefined ||
          (args.formatId !== undefined) !== (args.slot !== undefined)) throw new Refusal('INVALID_REQUEST')
      try {
        if (args.formatOffset !== undefined) return configuration.formatPage(args.formatOffset,args.configVersion,args.formatId,args.slot)
        return templates ? templates.read(args.method!,args.name) : configuration.inspect()
      } catch (error) { throw new Refusal(error instanceof ConfigurationError || error instanceof CapabilityError ? error.code : 'TASK_FAILED') }
    }
    if (!authority?.permits(this.subject(peer),scope,this.now())) throw new Refusal('PERMISSION_DENIED')
    if (this.saving || [...this.peers.values()].some(p => p.tasks?.busy || p.operations?.reviewing || p.inbox?.receipt)) throw new Refusal('TASK_BUSY')
    const fields = args.operation === 'batch' ? ['changes'] : args.operation === 'numbering' ? ['kind','patch'] : null
    if (format ? !args.settings : fields ? !args.settings || !exact(args.settings,fields) : args.settings !== undefined) throw new Refusal('INVALID_REQUEST')
    const target = this.target(peer)
    try {
      return this.editing.transact(args.ownerEpoch!,target,current => {
        const baseline = this.source.writer!.baseline(lease)
        const check = () => {
          if (!current() || !this.checkTask(peer) || !authority.permits(this.subject(peer),scope,this.now())) throw new Refusal('EDIT_OWNERSHIP_REQUIRED')
          grant.snapshot(args)
          if (this.source.writer!.baseline(lease) !== baseline) throw new Refusal('SOURCE_DISK_CONFLICT')
        }
        const result = library ? new WorkflowLibrary(configuration).write(args.method!,args.name!,args.configVersion!,args.definition,check)
          : templates ? templates.write(args.method!,args.name!,args.configVersion!,args.definition,check)
          : configuration.apply(args.configVersion!,args.settings?.changes,args.operation === 'undo',check,args.operation === 'numbering' ? args.settings : undefined,format ? args.settings : undefined)
        if (result.status !== 'UNCHANGED') for (const other of this.peers.values()) {
          other.modulePlan = undefined
          other.operations?.cancelPending()
        }
        return result
      },() => ({ target: this.target(peer), expected: lease.markdown }))
    } catch (error) {
      if (error instanceof Refusal) throw error
      throw new Refusal(error instanceof ConfigurationError || error instanceof CapabilityError ? error.code : 'TASK_FAILED')
    }
  }
  private view(peer: Peer, args: Args) {
    const { authority, grant } = peer
    if (!grant || !authority?.permits(this.subject(peer),'view.control',this.now()) || peer.inbox?.receipt) throw new Refusal('PERMISSION_DENIED')
    if (this.saving || peer.operations?.reviewing || peer.tasks?.busy) throw new Refusal('TASK_BUSY')
    const target = this.target(peer), lease = grant.snapshot(args)
    if (target.generation !== args.generation) throw new Refusal('STALE_PLAN')
    return this.editing.transact(args.ownerEpoch ?? '',target,current => {
      this.source.writer!.baseline(lease)
      return grant.view(args,() => current() && authority.permits(this.subject(peer),'view.control',this.now()))
    },() => ({ target: this.target(peer), expected: lease.markdown }))
  }
  private disconnecting = false
  // Transport teardown is immediate; keep the transaction guard until the synchronous
  // settings write and readback have returned. This cannot accept another frame.
  transportClosed() {
    if (this.disconnecting) queueMicrotask(() => this.reset())
    else this.reset()
  }
  private modules(id: string, peer: Peer, args: Args, apply: boolean) {
    const { modules: manager, writer, actions } = this.source, { grant, authority } = peer
    if (!manager || !writer?.clean || !actions || !grant?.continuous || !authority || !grant.permissions.includes('moduleManage') ||
        !authority.permits(this.subject(peer),'module.inspect',this.now())) throw new Refusal('PERMISSION_DENIED')
    if (peer.inbox?.receipt) throw new Refusal('PERMISSION_DENIED')
    const lease = grant.snapshot(args)
    const mayDisconnect = () => grant.permissions.includes('moduleDisconnect') &&
      authority.permits(this.subject(peer),'module.disconnect',this.now())
    const allowed = (enable: boolean, steps: readonly string[]) => {
      if (this.peers.get(id) !== peer || peer.authority !== authority || this.source.modules !== manager ||
          !authority.permits(this.subject(peer),enable ? 'module.enable' : 'module.disable',this.now()) ||
          steps.some(key => key === 'source-safety' || key === 'agent-bridge' && (enable || steps.length !== 1 || !mayDisconnect()))) throw new Refusal('PERMISSION_DENIED')
    }
    try {
      if (!apply) {
        if (args.generation !== actions.generation) throw new Refusal('STALE_PLAN')
        const plan = manager.plan(args.moduleId!,args.intent === 'reload' ? 'reload' : args.intent === 'enable')
        allowed(plan.enable,plan.steps)
        if (plan.reload) allowed(true,plan.steps)
        if (plan.reason === 'BUSY') throw new Refusal('TASK_BUSY')
        if (plan.reason !== 'NONE' && !(plan.id === 'agent-bridge' && plan.reason === 'DISCONNECT' && mayDisconnect())) throw new Refusal('CAPABILITY_UNAVAILABLE')
        const planId = opaque(), expiresAt = Math.min(peer.expires,this.now() + 60000)
        peer.modulePlan = { manager, plan, id: planId, expires: expiresAt, version: args.version!, grant: authority.generation }
        return { ...plan, planId, expiresAt }
      }
      const held = peer.modulePlan
      if (!held || held.id !== args.planId || held.manager !== manager || held.version !== args.version || held.grant !== authority.generation ||
          held.plan.generation !== actions.generation || held.expires <= this.now()) throw new Refusal('STALE_PLAN')
      const disconnect = held.plan.reason === 'DISCONNECT'
      if (held.receipt?.id !== args.receiptId || held.receipt && held.receipt.epoch !== args.ownerEpoch) throw new Refusal('STALE_PLAN')
      if (disconnect && (this.peers.size !== 1 || this.savingTrust.size || [...this.taskGrants.values()].some(t => t !== peer.taskGrant)) ||
          this.saving || [...this.peers.values()].some(p => p.inbox?.receipt || p.tasks?.busy || p.operations?.reviewing || p.reserving ||
            p.workflows?.busy || p.hostBusy || p.saveUnknown || p.outbox?.busy || p.imageCheck || p.print?.busy || p.typography?.busy ||
            p.indent?.busy || p.pending)) throw new Refusal('TASK_BUSY')
      const target = this.target(peer)
      const result = this.editing.transact(args.ownerEpoch!,target,current => {
        peer.modulePlan = undefined
        const check = (steps: readonly string[]) => {
          allowed(held.plan.enable,steps)
          if (held.plan.reload) allowed(true,steps)
          if (!current() || !this.checkTask(peer) || held.expires <= this.now()) throw new Refusal('EDIT_OWNERSHIP_REQUIRED')
          const live = grant.current()
          if (live.revision !== lease.revision || live.markdown !== lease.markdown) throw new Refusal('STALE_SOURCE')
        }
        check(held.plan.steps)
        if (!writer.clean!(lease)) throw new Refusal('SOURCE_DISK_CONFLICT')
        const baseline = writer.baseline(lease)
        if (disconnect && !held.receipt) {
          const receiptId = opaque()
          held.expires = Math.min(held.expires,this.now()+5000)
          held.receipt = { id:receiptId, epoch:args.ownerEpoch!, baseline }
          peer.modulePlan = held
          return { receiptId, changed:[] as string[], generation:actions.generation }
        }
        if (held.receipt && held.receipt.baseline !== baseline) throw new Refusal('SOURCE_DISK_CONFLICT')
        this.disconnecting = disconnect
        let applied
        try {
          applied = manager.apply(held.plan,{ local:false, disconnect, check: steps => {
            check(steps)
            if (writer.baseline(lease) !== baseline) throw new Refusal('SOURCE_DISK_CONFLICT')
          } })
        } finally { this.disconnecting = false }
        if (applied.changed.length) for (const other of this.peers.values()) {
          other.modulePlan = undefined
          other.operations?.cancelPending()
        }
        return applied
      },value => ({ target: this.target(peer), expected: lease.markdown, moduleGeneration: value.generation }))
      if ('receiptId' in result) return { ...result, planId:held.id, status:'ACCEPTED_DISCONNECT' }
      return { ...result, planId: held.id, status: held.plan.reload ? 'RUNTIME_VERIFIED' : result.changed.length ? 'SETTINGS_VERIFIED' : 'UNCHANGED' }
    } catch (error) {
      if (error instanceof Refusal) throw error
      if (error instanceof CapabilityError) throw new Refusal(error.code)
      if (error instanceof Error && error.message === 'MODULE_RECOVERY_REQUIRED') throw new Refusal('RECOVERY_REQUIRED')
      if (error instanceof Error && error.message === 'CONFIG_CONFLICT') throw new Refusal('RESOURCE_CHANGED')
      throw new Refusal('TASK_FAILED')
    }
  }
  private saving?: object
  private save(peer: Peer, args: Args, lookup: boolean) {
    const clientId = args.clientId!, writer = this.source.writer
    if (!peer.grant?.canSave || !peer.authority?.permits(this.subject(peer),'document.save',this.now()) || !writer?.save) {
      throw new Refusal('PERMISSION_DENIED')
    }
    const saved = peer.saves.get(clientId)
    if (lookup || saved) {
      if (!saved || !lookup && (saved.docId !== args.docId || saved.version !== args.version)) throw new Refusal('INVALID_REQUEST')
      return { ...saved }
    }
    if (peer.saves.size >= 128) throw new Refusal('LIMIT_EXCEEDED')
    if (this.saving || peer.tasks?.busy || peer.operations?.reviewing || peer.inbox?.receipt) throw new Refusal('TASK_BUSY')
    const lease = peer.grant.snapshot(args), target = this.target(peer)
    const receipt: Saved = { docId: target.docId, version: args.version!, clientId, status: 'SAVE_PENDING' }
    const save = writer.save.bind(writer)
    const result = this.editing.transact(args.ownerEpoch!,target, current => {
      const valid = () => current() && peer.authority?.generation === target.grant &&
        peer.authority.permits(this.subject(peer),'document.save',this.now()) && (this.source.actions?.generation ?? 0) === target.generation
      if (!valid()) throw new Refusal('PERMISSION_DENIED')
      const recovery = peer.pendingResolution?.version === args.version && peer.pendingResolution &&
        peer.authority?.permits(this.subject(peer),'recovery.resolve',this.now()) ? peer.pendingResolution : undefined
      const pending = save(lease,valid,recovery)
      peer.pendingResolution = undefined
      this.saving = receipt
      peer.saves.set(clientId,receipt)
      const settle = (value: SaveReceipt) => {
        Object.assign(receipt,value)
        if (value.status !== 'DISK_VERIFIED') peer.saveUnknown = true
        if (this.saving === receipt) this.saving = undefined
        for (const [id, active] of this.peers) if (peer === active) this.releaseClean(id,peer)
        if (this.editing.holder === peer.session && value.status !== 'DISK_VERIFIED') this.editing.release(true)
        this.record(peer,'save',value.status === 'DISK_VERIFIED' ? 'OK' : 'DISK_UNCONFIRMED')
        this.io.update()
      }
      void pending.then(settle,() => settle({ status: 'OUTCOME_UNKNOWN' }))
      return receipt
    }, () => ({ target: this.target(peer), expected: lease.markdown }))
    return { ...result }
  }
  private resolveRecovery(id: string, peer: Peer, args: Args) {
    const reader = peer.recovery, grant = peer.grant, gate = this.source.writer?.recoveryGate
    if (!reader || !grant || !gate || !peer.authority?.permits(this.subject(peer),'recovery.resolve',this.now())) throw new Refusal('PERMISSION_DENIED')
    const target = this.target(peer), lease = grant.snapshot(args)
    if (peer.operations?.reviewing || peer.inbox?.receipt || peer.saveUnknown || this.saving) throw new Refusal('TASK_BUSY')
    const receipt = this.editing.transact(args.ownerEpoch!,target,current => {
      const authorized = () => current() && this.peers.get(id) === peer && peer.authority?.generation === target.grant &&
        peer.authority.permits(this.subject(peer),'recovery.resolve',this.now()) && peer.authority.permits(this.subject(peer),'document.write',this.now()) &&
        this.source.recovery?.() === reader.service && (this.source.actions?.generation ?? 0) === target.generation
      gate(lease)
      const result = reader.call(args,'inkchapter_apply_recovery',authorized,target.generation,authorized)
      if (!('expected' in result) || !authorized()) throw new Refusal('READBACK_FAILED')
      return result
    },result => ({ target:this.target(peer),expected:result.expected }))
    grant.history?.clear()
    peer.operations?.cancelPending()
    const { version } = grant.call('inkchapter_get_active_document',{}) as { version:string }
    peer.pendingResolution = receipt.resolution === 'pending-save' ? { version,diskHash:receipt.diskHash,candidateHash:receipt.candidateHash } : undefined
    const { expected: _text, ...data } = receipt
    return { ...data,docId:grant.docId,version }
  }
  private traverse(id: string, peer: Peer, args: Args, direction: 'undo' | 'redo') {
    if (this.saving || peer.saveUnknown || peer.tasks?.busy || peer.operations?.reviewing) throw new Refusal('TASK_BUSY')
    const grant = peer.grant, history = grant?.history
    if (!grant || !history || peer.inbox?.receipt || !peer.authority?.permits(this.subject(peer),'document.history',this.now())) {
      throw new Refusal('PERMISSION_DENIED')
    }
    const target = this.target(peer), lease = grant.snapshot(args)
    this.editing.transact(args.ownerEpoch!,target,current => {
      const authorized = () => current() && this.peers.get(id) === peer && peer.authority?.generation === target.grant &&
        peer.authority.permits(this.subject(peer),'document.history',this.now()) &&
        peer.authority.permits(this.subject(peer),'document.write',this.now()) && (this.source.actions?.generation ?? 0) === target.generation
      const expected = history.apply(lease,target.generation,direction,args.commandId!,authorized)
      if (expected === undefined) throw new Refusal('STALE_PLAN')
      return expected
    },expected => ({ target: this.target(peer), expected }))
    const { version } = grant.call('inkchapter_get_active_document',{}) as { version: string }
    return { status: 'BUFFER_VERIFIED', bufferVerified: true, disk: 'DISK_UNCONFIRMED', docId: grant.docId, version, direction }
  }
  private execute(id: string, peer: Peer, args: Args) {
    if (this.saving) throw new Refusal('TASK_BUSY')
    if (!peer.operations || !peer.grant?.continuous || peer.tasks?.busy || peer.inbox?.receipt) throw new Refusal('PERMISSION_DENIED')
    const target = this.target(peer)
    peer.grant.snapshot(args)
    const result = this.editing.transact(args.ownerEpoch!,target, current => peer.operations!.execute(args, () =>
      current() && this.peers.get(id) === peer && peer.authority?.generation === target.grant &&
      peer.authority.permits(this.subject(peer),'document.write',this.now()) &&
      (this.source.actions?.generation ?? 0) === target.generation), response => {
        if (response.expected === undefined) throw new Refusal('READBACK_FAILED')
        return { target: this.target(peer), expected: response.expected }
      })
    const document = peer.grant.call('inkchapter_get_active_document', {}) as { version: string }
    return { ...result.receipt, docId: target.docId, version: document.version, generation: target.generation }
  }
  readonly audit: Audit[] = []
  readonly history: Receipt[] = []
  private previews = new Map<string, { draft: Draft; worker: string; listener:number; revision: string }>()
  prepare(id: string, purpose: Purpose, lease: SourceLease, note: string, selection: string, section: number) {
    const peer = this.peers.get(id), worker = peer?.inbox?.waiting
    if (!peer?.grant || !worker || peer.expires <= this.now()) throw new Refusal('HOST_OFFLINE')
    const draft = prepare(this.source,peer.grant,lease,purpose,note,selection,section)
    const revision = opaque()
    this.previews.set(id,{ draft, worker, listener:peer.inbox!.listener!, revision })
    return { revision, payload: draft.payload, note: draft.note }
  }
  cancel(id: string, assignmentId: string) {
    const inbox = this.peers.get(id)?.inbox
    if (inbox?.receipt?.id === assignmentId) inbox.cancel()
  }
  // These controls are intentionally absent from the protocol dispatch table.
  activity(id:string) {
    const peer = this.peers.get(id)
    return peer?.grant ? [peer.tasks?.activity(),peer.workflows?.activity()].filter(item => !!item) : []
  }
  cancelActivity(id:string,session:string,kind:'resource'|'workflow',job:string) {
    const peer = this.peers.get(id)
    if (!peer?.grant || peer.session !== session) return false
    const cancelled = (kind === 'workflow' ? peer.workflows : peer.tasks)?.cancelLocal(job)
    if (!cancelled) return false
    this.pause(session)
    this.record(peer,'local.cancel.' + kind,'OK')
    this.io.update()
    return true
  }
  discardPreview(id: string) { this.previews.delete(id) }
  dispatch(id: string, revision: string) {
    if (this.editing.busy) throw new Refusal('TASK_BUSY')
    const peer = this.peers.get(id), preview = this.previews.get(id)
    if (!peer?.inbox || !preview || preview.revision !== revision || peer.inbox.listener !== preview.listener || peer.expires <= this.now()) throw new Refusal('APPROVAL_REQUIRED')
    this.previews.delete(id)
    return peer.inbox.dispatch(preview.draft,preview.worker)
  }
  constructor(private source: SourcePort, private io: Transport, private host: string, private now = Date.now) {}
  list() {
    return [...this.peers].map(([id, p]) => ({ id, label: p.label, client: p.client, preset:p.preset, direct:p.direct,automation:p.taskGrant?.automation,canAcquire:this.automatic(p), fingerprint:p.fingerprint,taskId:p.taskGrant?.id, inboxRequested: p.pending?.inbox, inboxOnly: p.grant?.inboxOnly,
      session: p.session, expires: p.expires, held: !!p.held, saveUnknown: !!p.saveUnknown, canSave: p.grant?.canSave, continuous: p.grant?.continuous, listening: !!p.inbox?.waiting, assignment: p.inbox?.receipt, started: p.started, inspect: p.grant?.inspect, propose: p.grant?.propose, review: p.operations?.review(),
      permissions: p.grant?.permissions, task: p.tasks?.review(),
      document: p.pending ? display(p.pending.lease) : p.grant ? p.grant.name : '', pending: !!p.pending && !p.reserving && !p.direct, connected: !!p.grant }))
  }
  private record(p: Peer, action: string, result: Audit['result'], start = this.now()) {
    this.audit.push({ time: this.now(), session: p.session, action, result, ms: this.now() - start })
    if (this.audit.length > 100) this.audit.shift()
  }
  drop(id: string, reason: Code = 'CANCELLED', remote = false) {
    const peer = this.peers.get(id)
    if (peer) {
      if (this.opening === peer) this.opening = undefined
      peer.authority?.revoke()
      peer.outbox?.close()
      peer.grant?.history?.clear()
      peer.workflows?.stop()
      peer.imageCheck?.abort()
      this.peers.delete(id)
      if (peer.taskGrant?.dynamic) {
        peer.taskGrant.revoke()
        this.taskGrants.delete(peer.taskGrant.id)
      }
      if (this.editing.holder === peer.session) this.editing.release(true)
      peer.operations?.cancelPending()
      this.previews.delete(id)
      peer.inbox?.cancel(remote ? 'HOST_OFFLINE' : reason)
      peer.tasks?.dispose()
      for (const r of this.history) if (r.session === peer.session) delete r.result
      this.record(peer, 'disconnect', reason)
      this.io.update()
    }
    if (!remote) this.io.close(id)
  }
  private savingTrust=new Set<string>()
  trustNotice=''
  savedGrants() {
    try { return this.io.trust?.list() ?? [] }
    catch { this.trustNotice='无法核实本机信任记录，请检查本机存储。';return [] }
  }
  get trustAvailable() {return !!this.io.trust}
  async remember(taskId:string) {
    const store=this.io.trust,task=[...this.taskGrants.values()].find(t=>t.id===taskId)
    if (!store || !task || task.receipt || this.savingTrust.has(taskId)) return false
    const owner=[...this.peers.values()].find(p=>p.taskGrant===task)
    const current=()=>{
      try {return !!owner && owner.expires>this.now() && [...this.peers.values()].includes(owner) &&
        this.taskGrants.get(task.fingerprint)===task && this.checkTask(owner) && !task.receipt}
      catch {return false}
    }
    if (!current()) return false
    this.savingTrust.add(taskId)
    this.trustNotice='正在保护并核对本机授权…'
    this.io.update()
    try {
      const receipt=await store.save(task.fingerprint,task.serialize(this.now()),current)
      if (!current()) {store.revoke(receipt);return false}
      task.attach(store,receipt)
      this.trustNotice='已在本机保留 24 小时，不含编辑权。'
      return true
    } catch { this.trustNotice='未保存新的授权，请检查已有记录和本机保护。';return false }
    finally {this.savingTrust.delete(taskId);this.io.update()}
  }
  forget(receipt:TrustReceipt) {
    let removed=false
    try { removed=this.io.trust?.revoke(receipt)===true } catch { /* never claim revocation without readback */ }
    for (const task of this.taskGrants.values()) if (task.fingerprint===receipt.fingerprint &&
        task.receipt?.revision===receipt.revision) this.endTask(task.id,false)
    this.trustNotice=removed?'已撤销本机授权。':'未能核实撤销，请检查当前记录。'
    this.io.update()
    return removed
  }
  private restoreSaved(id:string,p:Peer) {
    const store=this.io.trust,fp=p.fingerprint,pending=p.pending
    if (!store || !fp || !pending || pending.inbox || this.taskGrants.has(fp) || this.invitations.has(fp) || this.taskGrants.size+this.invitations.size>=8) return false
    if (!this.savedGrants().some(row=>row.fingerprint===fp)) return false
    p.reserving=true
    const live=()=>this.peers.get(id)===p && p.pending===pending && p.expires>this.now()
    void store.document(fp).then(saved=>{
      if (!saved || !live() || this.taskGrants.has(fp) || this.invitations.has(fp) || this.taskGrants.size+this.invitations.size>=8 || !sameDocument(pending.lease,this.source.read())) return
      const task=TaskGrant.reopen(saved.payload,p,pending.lease,this.now(),()=>this.source.services?.repositories?.()?.choices() ?? [])
      if (task.automation && !p.direct) {this.complete(id,'deny','AUTH_REQUIRED');return}
      if (task.automation==='unattended-test' && (!task.launch || process.env.INKCHAPTER_QA_VAULT!==documentFolder(pending.lease).folder)) return
      task.attach(store,saved.receipt)
      if (p.project?.checkpoint && p.project.checkpoint!==projectCheckpoint(p.project,this.source.read(),task.checkpointBinding))
        return this.complete(id,'deny','DOC_NOT_AUTHORIZED')
      const access=task.restore(p,pending.lease,this.now())
      if (!access || !live()) return
      this.complete(id,access.choice,'PERMISSION_DENIED',access.permissions,access.directories,access.selected,task,access.preset)
    }).catch(()=>{ if (live()) this.trustNotice='已存授权与本次请求不匹配或已失效，请核对后另行决定。' })
      .finally(()=>{if (live()) {
        p.reserving=false
        if (p.direct) this.complete(id,'deny','AUTH_REQUIRED')
        else this.io.update()
      }})
    return true
  }
  private invitations=new Map<string,Invitation>()
  prepareAccess(client:AgentId,options:Collaboration) {
    if (!this.io.reserve || !this.source.writer || !this.source.lockEditor || !this.source.inputClear ||
        options.history && !this.source.writer.history || options.exports && (!this.source.services || !this.source.configuration) ||
        options.management && (!this.source.modules || !this.source.configuration || !this.source.writer.clean)) throw new Refusal('CAPABILITY_UNAVAILABLE')
    return invitation(this.source.read(),client,options,this.now())
  }
  localInvitations() {
    return [...this.invitations].map(([fingerprint,t])=>({fingerprint,id:t.id,client:t.client,root:t.root,fromRead:!!t.previous,
      expires:t.expires,permissions:[...t.access.permissions]}))
  }
  cancelInvitation(id:string) {
    for (const [fp,t] of this.invitations) if (t.id===id) {this.invitations.delete(fp);this.io.update();return}
  }
  registerAccess(invite:Invitation,fingerprint:string) {
    // A second clipboard copy supersedes only an unused setup for this client.
    // Do not invalidate a live task or a read connection awaiting its signed reconnect.
    const previous=!invite.previous && [...this.invitations].find(([,t])=>!t.previous && t.client===invite.client)
    if (!/^[a-f0-9]{64}$/.test(fingerprint) || this.invitations.has(fingerprint) || this.taskGrants.has(fingerprint) ||
        !previous && this.invitations.size+this.taskGrants.size>=8 || this.savedGrants().some(t=>t.fingerprint===fingerprint) ||
        !invite.valid(this.source.read(),this.now())) return false
    if (previous) this.invitations.delete(previous[0])
    this.invitations.set(fingerprint,invite)
    this.io.update()
    return true
  }
  // Only the local UI may replace a bare read connection. Never add rights to its session token.
  replaceRead(id:string,session:string,invite:Invitation) {
    const p=this.peers.get(id)
    if (!p?.fingerprint || p.session!==session || p.client.id!==invite.client || p.expires<=this.now() ||
        p.preset!=='read' || !p.grant || p.grant.inboxOnly || p.taskGrant || p.grant.permissions.length ||
        p.held || p.saveUnknown || p.reserving || this.opening || this.saving || this.editing.busy ||
        !invite.valid(p.grant.current(),this.now())) return false
    if (!this.registerAccess({...invite,previous:p.client},p.fingerprint)) return false
    this.drop(id)
    return true
  }
  private restoreInvitation(id:string,p:Peer) {
    const fp=p.fingerprint,pending=p.pending
    if (!fp || !pending || pending.inbox || this.taskGrants.has(fp) || this.taskGrants.size>=8) return false
    const invite=this.invitations.get(fp)
    if (!invite || invite.client!==p.client.id) return false
    this.invitations.delete(fp)
    try {
      const task=acceptInvitation(invite,p,pending.lease,this.now())
      if (!task) return false
      const a=invite.access
      this.complete(id,a.choice,'PERMISSION_DENIED',a.permissions,a.directories,a.selected,task,a.preset)
      return true
    } catch {return false}
  }
  private readonly taskGrants = new Map<string,TaskGrant>()
  trustedTasks() {
    return [...this.taskGrants.values()].filter(task=>task.valid(this.now())).map(task=>task.describe())
  }
  endTask(taskId:string,forget=true) {
    for (const [fingerprint,task] of this.taskGrants) if (task.id===taskId) {
      if (forget && task.receipt) {this.forget(task.receipt);return}
      task.revoke()
      this.taskGrants.delete(fingerprint)
      for (const [id,p] of this.peers) if (p.taskGrant===task) this.drop(id)
      this.io.update()
    }
  }
  revoke(id:string) {
    const task=this.peers.get(id)?.taskGrant
    if (task) this.endTask(task.id)
    else this.drop(id)
  }
  private restoreTask(id:string,p:Peer) {
    if (!p.fingerprint || !p.pending || p.pending.inbox || p.project) return false
    const task=this.taskGrants.get(p.fingerprint)
    if (!task || task.automation && !p.direct || [...this.peers.values()].some(other=>other!==p && other.taskGrant===task)) return false
    const access=task.restore(p,p.pending.lease,this.now())
    if (!access) return false
    const {choice,permissions,directories,selected,preset}=access
    this.complete(id,choice,'PERMISSION_DENIED',permissions,directories,selected,task,preset)
    return true
  }
  private checkTask(p:Peer) {
    try {return !p.taskGrant || !!p.grant && p.taskFile?.(p.grant.current(),this.now())===true}
    catch {return false}
  }
  reset() {
    this.invitations.clear()
    for (const task of this.taskGrants.values()) task.revoke()
    this.taskGrants.clear()
    for (const id of this.peers.keys()) this.drop(id)
  }
  tick() {
    for (const [fp,t] of this.invitations) {
      try { if (t.valid(this.source.read(),this.now())) continue } catch { /* file unavailable */ }
      this.invitations.delete(fp)
      this.io.update()
    }
    for (const task of this.taskGrants.values()) if (!task.valid(this.now())) this.endTask(task.id,false)
    if (this.editing.phase === 'AGENT_OWNED') void this.monitorInput()
    // Read once per window, not once per session.
    let lease: SourceLease | undefined
    for (const [id, p] of this.peers) {
      if (p.leaseUntil!==undefined && this.editing.holder===p.session && (p.leaseUntil<=this.now() || !this.automatic(p))) this.editing.release(true)
      if (p.expires <= this.now()) {
        if (p.pending) this.io.send(id,failure(p.pending.requestId,'TIMEOUT'))
        this.drop(id,'TIMEOUT')
        continue
      }
      if (this.opening === p) continue
      if (p.pending || p.grant) {
        try {
          lease ??= this.source.read()
          if (p.pending && !sameDocument(p.pending.lease, lease)) throw new Error()
          p.grant?.current(lease)
          if (p.taskGrant && !p.taskFile?.(lease,this.now())) throw new Refusal('DOC_NOT_AUTHORIZED')
          if (this.editing.holder === p.session) this.editing.check(this.target(p))
          p.inbox?.tick()
          if (!p.inbox?.waiting) this.previews.delete(id)
          p.operations?.tick()
          p.tasks?.tick()
          this.releaseClean(id,p)
        } catch {
          if (p.pending) this.io.send(id,failure(p.pending.requestId,'DOC_NOT_AUTHORIZED'))
          this.drop(id,'DOC_NOT_AUTHORIZED')
        }
      }
    }
  }
  task(id: string, revision: string, option: Parameters<ResourceTasks['decide']>[1], index?: number) {
    const peer = this.peers.get(id)
    if (!peer?.tasks || peer.reserving) return
    const decide = () => { void peer.tasks?.decide(revision, option, index) }
    if (option !== 'accept') return decide()
    if (this.editing.busy || this.saving || peer.saveUnknown || !this.io.reserve || !peer.grant || !this.source.writer || peer.tasks.review()?.revision !== revision) return
    try {
      const keys = this.source.writer.identity(peer.grant.current())
      peer.reserving = true
      this.io.reserve(id, keys, ok => {
        peer.reserving = false
        if (this.peers.get(id) !== peer || peer.expires <= this.now()) return
        if (!this.checkTask(peer)) return this.drop(id,'DOC_NOT_AUTHORIZED')
        try { peer.inbox?.tick() } catch { return this.drop(id, 'DOC_NOT_AUTHORIZED') }
        if (!ok) return this.source.feedback?.('其他窗口或连接正在编辑，暂不能执行此任务。',true)
        peer.held = true
        if (this.editing.busy || this.saving) return this.releaseClean(id,peer)
        void peer.tasks!.decide(revision,option,index).finally(() => this.releaseClean(id,peer))
      })
    } catch { this.drop(id, 'DOC_NOT_AUTHORIZED') }
  }
  select(id: string, revision: string, index: number) {
    this.peers.get(id)?.operations?.select(revision, index)
  }
  approve(id: string, revision: string, accept: boolean) {
    const peer = this.peers.get(id)
    if (!peer) return
    const alive = () => this.peers.get(id) === peer && peer.expires > this.now() && this.checkTask(peer)
    if (!accept) return peer.operations?.decide(revision, false, alive)
    if (this.editing.busy || this.saving || peer.saveUnknown || !this.io.reserve || !peer.grant || !this.source.writer || peer.reserving) return
    const review = peer.operations?.review()
    if (!review || review.revision !== revision) return
    try {
      const keys = this.source.writer.identity(peer.grant.current())
      peer.reserving = true
      this.io.reserve(id, keys, ok => {
        peer.reserving = false
        if (!alive()) return
        try { peer.inbox?.tick() } catch { return this.drop(id, 'DOC_NOT_AUTHORIZED') }
        if (!ok) return this.source.feedback?.('其他窗口或连接正在编辑，暂不能应用此预案。',true)
        peer.held = true
        try { if (!this.editing.busy && !this.saving) peer.operations?.decide(revision, true, alive) }
        finally { this.releaseClean(id,peer) }
      })
    } catch { this.drop(id, 'DOC_NOT_AUTHORIZED') }
  }
  decide(id: string, choice: 'deny' | 'read' | 'inspect' | 'propose' | 'operate' | 'save' | 'inbox', permissions: Permission[] = [], directories:DirectoryChoices = {}, selected:RepositoryChoice[] = [],boundary?:TaskBoundary,preset?:Preset) {
    const peer = this.peers.get(id)
    if (!peer?.pending || peer.reserving) return
    if (choice!=='deny' && (!resolvePreset(choice,permissions,preset) || preset==='develop' && !peer.fingerprint))
      return this.complete(id,'deny')
    if (choice === 'inbox') return this.complete(id, choice, 'PERMISSION_DENIED', ['dispatch'])
    const writable = ['operate','save','propose'].includes(choice) || permissions.some(usesResources)
    if (writable && (!this.io.reserve || !this.source.writer)) return this.complete(id, 'deny')
    // Authentication grants the right to plan. Reserve only at a local handoff or approval.
    let task:TaskGrant|undefined
    if (boundary && choice!=='deny') {
      if (!peer.fingerprint || peer.pending.inbox || this.taskGrants.has(peer.fingerprint) || this.invitations.has(peer.fingerprint) || this.taskGrants.size+this.invitations.size>=8)
        return this.complete(id,'deny')
      try { task = new TaskGrant(peer,peer.pending.lease,boundary,{preset,choice,permissions,directories,selected},this.now()+15*60000) }
      catch { return this.complete(id,'deny','TARGET_UNSAFE') }
    }
    this.complete(id,choice,'PERMISSION_DENIED',permissions,directories,selected,task,preset)
  }
  private complete(id: string, choice: 'deny' | 'read' | 'inspect' | 'propose' | 'operate' | 'save' | 'inbox', denied: Code = 'PERMISSION_DENIED', permissions: Permission[] = [], directories:DirectoryChoices = {}, selected:RepositoryChoice[] = [],task?:TaskGrant,preset?:Preset) {
    const p = this.peers.get(id)
    if (!p?.pending) return
    const { lease, requestId } = p.pending
    p.pending = undefined
    p.reserving = false
    let refusal: Code = denied
    try {
      if (p.expires <= this.now()) refusal = 'TIMEOUT'
      else if (!sameDocument(lease, this.source.read())) refusal = 'DOC_NOT_AUTHORIZED'
      else if (choice !== 'deny') {
        p.preset=resolvePreset(choice,permissions,preset)
        permissions=effectivePermissions(permissions)
        if (!p.preset || p.preset==='develop' && !p.fingerprint) throw new Refusal('PERMISSION_DENIED')
        p.taskFile=task?.bind(p,lease,this.now())
        p.taskGrant=task
        const expires=Math.min(this.now()+sessionTtl,task?.expires ?? Infinity)
        const renewalLimit = p.direct && p.fingerprint && task?.receipt ? task.expires : undefined
        const canSave = choice === 'save', continuous = canSave || choice === 'operate', propose = continuous || choice === 'propose'
        if (continuous && (!this.source.lockEditor || !this.source.inputClear)) throw new Refusal('CAPABILITY_UNAVAILABLE')
        if (permissions.includes('receivePeer') && !permissions.includes('dispatch')) throw new Refusal('PERMISSION_DENIED')
        const tabs = permissions.includes('closeTabs')
        if (tabs && !continuous) throw new Refusal('PERMISSION_DENIED')
        if (tabs && (!this.source.writer?.clean || !this.source.services?.navigationFiles?.()?.tabs || !this.source.services.protectedDocument))
          throw new Refusal('CAPABILITY_UNAVAILABLE')
        const reveal = permissions.includes('fileReveal')
        if (reveal && !continuous) throw new Refusal('PERMISSION_DENIED')
        if (reveal && !this.source.services?.navigationFiles?.()?.reveal) throw new Refusal('CAPABILITY_UNAVAILABLE')
        if (permissions.includes('documentOpen')) {
          if (!continuous) throw new Refusal('PERMISSION_DENIED')
          if (!this.source.writer?.opener?.() || !this.source.writer.clean) throw new Refusal('CAPABILITY_UNAVAILABLE')
          p.open = new OpenDocument(this.now,task?.dynamic ? file => task.allowsOutput(file) : undefined)
        }
        const create = permissions.includes('documentCreate'), saveAs = permissions.includes('documentSaveAs')
        if (create || saveAs) {
          if (!continuous) throw new Refusal('PERMISSION_DENIED')
          p.files = new DocumentFiles(this.now,task?.dynamic?file=>task.allowsOutput(file):undefined)
        }
        if (permissions.includes('lockControl')) {
          if (!continuous || !this.source.writer?.lockBaseline) throw new Refusal('PERMISSION_DENIED')
        }
        if (permissions.includes('lockRead') && !this.source.documentLock?.()) throw new Refusal('CAPABILITY_UNAVAILABLE')
        const indentWrite = permissions.includes('indentWrite')
        if (indentWrite && !continuous) throw new Refusal('PERMISSION_DENIED')
        const globalPrint = permissions.includes('printManage'), printWrite = permissions.includes('printWrite')
        if (printWrite && !continuous) throw new Refusal('PERMISSION_DENIED')
        const layout = permissions.includes('typographyManage'), typeWrite = permissions.includes('typographyWrite')
        if (typeWrite && !continuous) throw new Refusal('PERMISSION_DENIED')
        const hostEffects = permissions.includes('hostWrite') || permissions.includes('hostCheck')
        if (hostEffects && !continuous) throw new Refusal('PERMISSION_DENIED')
        const recoveryEffects = permissions.includes('recoveryExport') || permissions.includes('recoveryDelete') || permissions.includes('recoveryResolve')
        if (!continuous && recoveryEffects) throw new Refusal('PERMISSION_DENIED')
        if (permissions.includes('recoveryResolve') && !this.source.writer?.recoveryGate) throw new Refusal('CAPABILITY_UNAVAILABLE')
        if (permissions.includes('recordsRead')) p.records = new SessionRecords(p.session,permissions,this.audit,this.history,this.now)
        const configWrite = permissions.includes('configWrite')
        if (permissions.includes('formatDelete') && !configWrite) throw new Refusal('PERMISSION_DENIED')
        if ((configWrite || permissions.includes('documentProperties')) && !continuous) throw new Refusal('PERMISSION_DENIED')
        const editFlows = permissions.includes('workflowManage')
        if (permissions.includes('libraryStats') && !this.source.services?.storage?.()) throw new Refusal('CAPABILITY_UNAVAILABLE')
        const publish = permissions.includes('repositoryShare'), upload = permissions.includes('imageUpload')
        if (upload && (!continuous || !selected.some(c=>c.upload) || !permissions.includes('sourceImages') || !this.source.services?.policy?.()))
          throw new Refusal('PERMISSION_DENIED')
        const remoteCreate = permissions.includes('repositoryCreate'), update = permissions.includes('repositoryUpdate')
        if ((publish || remoteCreate || update) && !continuous || publish && !selected.some(c => c.share) ||
          remoteCreate && !selected.some(c => c.create) || update && !selected.some(c => c.update)) throw new Refusal('PERMISSION_DENIED')
        const repositories = permissions.includes('repositoryCheck') ? new Repositories(() => this.source.services?.repositories?.(),
          selected.map(c => ({ slot:c.slot,binding:c.binding,cli:c.cli,...(publish && { share:c.share }),...(upload && { upload:c.upload }),
            ...(remoteCreate && { create:c.create }),...(update && { update:c.update }) })),this.now,task?.automation==='unattended-test') : undefined
        const globalImages = permissions.includes('imageGlobal'), locations = permissions.includes('imageLocations')
        const initialize = permissions.includes('imageInitialize'), adopt = permissions.includes('imageAdopt')
        if (adopt && !initialize || initialize && (!locations || !permissions.includes('imageAutomation'))) throw new Refusal('PERMISSION_DENIED')
        if (locations && !globalImages) throw new Refusal('PERMISSION_DENIED')
        if (globalImages && !this.source.services?.policy?.()?.global) throw new Refusal('CAPABILITY_UNAVAILABLE')
        const sourceImages = permissions.includes('sourceImages'), download = permissions.includes('imageDownload')
        const localize = permissions.includes('imageLocalize')
        const web = permissions.includes('webDownload'), webLocal = permissions.includes('webLocalize')
        if (webLocal && !web || web && (!continuous || !this.source.services?.policy?.())) throw new Refusal('PERMISSION_DENIED')
        if (webLocal && !this.source.services?.placement?.()) throw new Refusal('CAPABILITY_UNAVAILABLE')
        let webGrant:((raw:string)=>string)|undefined
        if (web) {
          try { webGrant = this.source.services?.repositories?.()?.webGrant(directories.webOrigins ?? '') }
          catch { throw new Refusal('TARGET_UNSAFE') }
          if (!webGrant) throw new Refusal('CAPABILITY_UNAVAILABLE')
        }
        if (localize && !download) throw new Refusal('PERMISSION_DENIED')
        if (localize && !this.source.services?.placement?.()) throw new Refusal('CAPABILITY_UNAVAILABLE')
        if (download && (!continuous || !permissions.includes('repositoryRead') || !this.source.services?.policy?.())) throw new Refusal('PERMISSION_DENIED')
        const offline = permissions.includes('offlinePin') || permissions.includes('offlineCopy'), refreshPins = permissions.includes('offlineRefresh')
        if (refreshPins && !permissions.includes('offlinePin') || offline && !continuous) throw new Refusal('PERMISSION_DENIED')
        if (offline && (!this.source.services?.repositories?.()?.offline || !this.source.services?.policy?.())) throw new Refusal('CAPABILITY_UNAVAILABLE')
        const packages = permissions.includes('packageExport') || permissions.includes('packageReceive')
        if (packages && !continuous) throw new Refusal('PERMISSION_DENIED')
        if (packages && (!this.source.services?.repositories?.()?.packages || !this.source.services?.policy?.())) throw new Refusal('CAPABILITY_UNAVAILABLE')
        const copyMarkdown = permissions.includes('markdownCopy')
        if (copyMarkdown && !continuous) throw new Refusal('PERMISSION_DENIED')
        if (copyMarkdown && (!this.source.services?.navigationFiles?.() || !this.source.services.protectedDocument)) throw new Refusal('CAPABILITY_UNAVAILABLE')
        const managingProfiles = permissions.includes('profileManage'), clearing = permissions.includes('profileClear')
        if (managingProfiles && !continuous || clearing && !managingProfiles) throw new Refusal('PERMISSION_DENIED')
        const profiles = managingProfiles ? this.source.services?.profiles?.() : undefined
        if (managingProfiles && !profiles) throw new Refusal('CAPABILITY_UNAVAILABLE')
        const profileTasks = profiles ? new ProfileTasks(profiles,directories.profileTargets ?? '',clearing,this.now) : undefined
        const uploader = permissions.includes('uploaderSwitch')
        if (uploader && !continuous) throw new Refusal('PERMISSION_DENIED')
        if (uploader && !this.source.services?.uploader?.()) throw new Refusal('CAPABILITY_UNAVAILABLE')
        const projects = permissions.includes('projectMigrate'), rollback = permissions.includes('projectRollback'), cleanup = permissions.includes('projectCleanup')
        if ((rollback || cleanup) && !projects || projects && !continuous) throw new Refusal('PERMISSION_DENIED')
        if (projects && (!this.source.services?.project?.() || !this.source.services.protectedDocument)) throw new Refusal('CAPABILITY_UNAVAILABLE')
        const directory = copyMarkdown || projects || packages || offline || locations || sourceImages || web || download ? bindDirectories({ ...(locations && directories),
          ...(copyMarkdown && { markdownSource:directories.markdownSource,markdownTarget:directories.markdownTarget }),
          ...(projects && { migrationProject:directories.migrationProject,migrationSource:directories.migrationSource,migrationTarget:directories.migrationTarget }),
          packageSource:packages ? directories.packageSource : undefined,packageTarget:packages ? directories.packageTarget : undefined,
          offlineRoot:offline || locations ? directories.offlineRoot : undefined,
          sourceRoot:sourceImages ? directories.sourceRoot : undefined,downloadRoot:web || download ? directories.downloadRoot : undefined }) : undefined
        if (copyMarkdown) { directory!('markdownSource'); directory!('markdownTarget') }
        if (projects) { directory!('migrationProject'); directory!('migrationSource'); directory!('migrationTarget') }
        if (packages) { directory!('packageSource'); directory!('packageTarget') }
        if (offline) directory!('offlineRoot')
        if (web || download) directory!('downloadRoot')
        if (sourceImages) directory!('sourceRoot')
        const policy = globalImages || permissions.includes('imageDocument') || permissions.includes('imageFolder')
        if (policy && !this.source.services?.policy?.()) throw new Refusal('CAPABILITY_UNAVAILABLE')
        if (policy && !continuous || permissions.includes('imageAutomation') && !policy) throw new Refusal('PERMISSION_DENIED')
        const libraryIndex = permissions.includes('libraryIndex')
        if (libraryIndex && !continuous) throw new Refusal('PERMISSION_DENIED')
        if (permissions.includes('libraryRead') && !this.source.services?.library?.()) throw new Refusal('CAPABILITY_UNAVAILABLE')
        const imageCancel = permissions.includes('imageCancel')
        if (imageCancel && !continuous) throw new Refusal('PERMISSION_DENIED')
        if (imageCancel && !this.source.services?.windowImages) throw new Refusal('CAPABILITY_UNAVAILABLE')
        const inlineShare = permissions.includes('imageShare')
        if (inlineShare && !continuous) throw new Refusal('PERMISSION_DENIED')
        if (inlineShare && !this.source.services?.inlineShare?.()) throw new Refusal('CAPABILITY_UNAVAILABLE')
        const directImages = permissions.includes('imageConvert'), placing = permissions.includes('imagePlace')
        if (placing && !sourceImages || (placing || directImages) && !continuous) throw new Refusal('PERMISSION_DENIED')
        if (placing && !this.source.services?.placement?.() || directImages && !this.source.services?.actions().includes('embed')) throw new Refusal('CAPABILITY_UNAVAILABLE')
        const images = permissions.includes('workflowImages'), exports = permissions.includes('workflowExport')
        if ((images || exports) && (!continuous || !this.source.services || !permissions.includes('workflowRun'))) throw new Refusal('PERMISSION_DENIED')
        if (editFlows && !continuous) throw new Refusal('PERMISSION_DENIED')
        if (permissions.includes('configRead') || permissions.includes('workflowRun')) {
          p.configuration = this.source.configuration?.()
          if (!p.configuration) throw new Refusal('CAPABILITY_UNAVAILABLE')
        }
        const history = permissions.includes('documentHistory')
        if (history && !continuous) throw new Refusal('PERMISSION_DENIED')
        if (history && !this.source.writer?.history) throw new Refusal('CAPABILITY_UNAVAILABLE')
        const view = permissions.includes('viewControl')
        if (view && !continuous) throw new Refusal('PERMISSION_DENIED')
        const manage = continuous && permissions.includes('moduleManage')
        if (permissions.includes('moduleManage') && (!manage || !this.source.modules || !this.source.writer?.clean)) throw new Refusal('PERMISSION_DENIED')
        if (permissions.includes('moduleDisconnect') && !manage) throw new Refusal('PERMISSION_DENIED')
        const guard=task?.checkResource
        const checkResource=guard?(file:string,library?:boolean)=>{
          if (this.peers.get(id)!==p || p.expires<=this.now() || !this.checkTask(p)) throw new Refusal('DOC_NOT_AUTHORIZED')
          guard(file,library)
        }:undefined
        p.grant = new DocumentGrant(this.source, lease, this.host, choice === 'inspect' || propose, propose, permissions, choice === 'inbox', continuous, canSave, !!this.io.ping,checkResource)
        if (permissions.includes('indentRead')) {
          const control = this.source.paragraph?.()
          if (!control) throw new Refusal('CAPABILITY_UNAVAILABLE')
          p.indent = { control,preferences:control.preferences(),busy:false }
        }
        if (permissions.includes('printRead')) {
          const control = this.source.exportLayout?.()
          if (!control?.available()) throw new Refusal('CAPABILITY_UNAVAILABLE')
          p.print = { control,preferences:control.preferences(),busy:false }
        }
        if (permissions.includes('typographyRead')) {
          const control = this.source.typography?.()
          if (!control) throw new Refusal('CAPABILITY_UNAVAILABLE')
          p.typography = { control,preferences:control.preferences(),busy:false }
        }
        if (permissions.includes('hostRead')) {
          const service = this.source.hostUpdates?.()
          if (!service) throw new Refusal('CAPABILITY_UNAVAILABLE')
          p.host = new HostSettings(this.source,p.grant,service,this.now)
        }
        if (permissions.includes('runtimeRead')) {
          const scope = this.source.auditScope?.()
          if (!scope) throw new Refusal('CAPABILITY_UNAVAILABLE')
          p.runtime = new RuntimeDiagnostics(this.source,p.grant,scope,this.now)
        }
        if (permissions.includes('recoveryRead')) {
          const protection = this.source.recovery?.()
          if (!protection) throw new Refusal('CAPABILITY_UNAVAILABLE')
          p.recovery = new RecoveryReader(p.grant,protection,this.now)
        }
        if (!resolvePreset(choice,permissions,p.preset)) throw new Refusal('PERMISSION_DENIED')
        if (continuous) p.authority = new LocalGrant(this.subject(p),p.preset,task && !task.receipt ? 'perTask' : 'preAuthorized',
          ['document.read','document.inspect','document.write',...(canSave ? ['document.save' as const] : []),
            ...(tabs ? ['tabs.close'] as const : []),
            ...(reveal ? ['file.reveal'] as const : []),
            ...(p.open ? ['document.open'] as const : []),
            ...(create ? ['document.create'] as const : []), ...(saveAs ? ['document.save-as'] as const : []),
            ...(permissions.includes('lockControl') ? ['document.lock'] as const : []),
            ...(indentWrite ? ['paragraph.write'] as const : []),
            ...(printWrite ? ['print.write'] as const : []), ...(globalPrint ? ['print.manage'] as const : []),
            ...(typeWrite ? ['typography.write'] as const : []), ...(layout ? ['typography.manage'] as const : []),
            ...(managingProfiles ? ['remote.profiles'] as const : []),
            ...(uploader ? ['host.uploader'] as const : []),
            ...(permissions.includes('hostWrite') ? ['host.write'] as const : []),
            ...(permissions.includes('hostCheck') ? ['host.check'] as const : []),
            ...(history ? ['document.history'] as const : []),
            ...(permissions.includes('recoveryResolve') ? ['recovery.resolve'] as const : []),
            ...(permissions.includes('recoveryDelete') ? ['recovery.delete'] as const : []),
            ...(permissions.includes('recoveryExport') ? ['recovery.export'] as const : []),
            ...(initialize ? ['image.initialize'] as const : []), ...(adopt ? ['image.adopt'] as const : []),
            ...(globalImages ? ['image.global'] as const : []), ...(locations ? ['image.locations'] as const : []),
            ...(permissions.includes('imageDocument') ? ['image.document'] as const : []),
            ...(permissions.includes('imageFolder') ? ['image.folder'] as const : []),
            ...(permissions.includes('imageAutomation') ? ['image.automation'] as const : []),
            ...(publish ? ['resource.share'] as const : []), ...(upload ? ['resource.upload'] as const : []),
            ...(imageCancel ? ['resource.cancel'] as const : []),
            ...(web || download ? ['resource.download'] as const : []),
            ...(remoteCreate ? ['resource.create'] as const : []), ...(update ? ['resource.overwrite'] as const : []),
            ...(libraryIndex ? ['gallery.index'] as const : []),
            ...(rollback || cleanup ? ['resource.delete'] as const : []),
            ...(copyMarkdown || projects || images || directImages || placing || webLocal || localize ? ['resource.read','resource.transfer'] as const : []), ...(refreshPins ? ['export.overwrite'] as const : []), ...(exports || permissions.includes('export') || packages || offline || inlineShare ? ['export.create'] as const : []),
            ...(editFlows ? ['workflow.manage'] as const : []), ...(permissions.includes('workflowRun') ? ['workflow.run'] as const : []),
            ...(configWrite ? ['config.read','config.write'] as const : []),
            ...(permissions.includes('formatDelete') ? ['config.delete-format'] as const : []),
            ...(view ? ['view.control'] as const : []), ...(manage ? ['module.inspect','module.enable','module.disable'] as const : []),
            ...(permissions.includes('moduleDisconnect') ? ['module.disconnect'] as const : [])],renewalLimit ?? expires,
          () => p.expires > this.now() && (!task || task.valid(this.now())))
        if (task && !task.receipt && p.authority) p.authority.bindTask(task.id)
        if (permissions.includes('sendPeer')) p.outbox = new Outbox(this.source,p.grant,this.now,
          () => this.peers.get(id) === p && p.expires > this.now() && this.checkTask(p), () => this.dispatchTargets(p))
        if (permissions.includes('dispatch')) p.inbox = new Inbox(p.grant, p.session, p.client.name, this.now,
          () => this.io.update(), receipt => {
            this.history.unshift(receipt)
            if (this.history.length > 20) this.history.pop()
            this.record(p,'assignment:' + receipt.status,receipt.reason ?? 'OK')
          }, (key, reason) => !!(p.operations?.cancelLinked(key,reason) || p.tasks?.cancelLinked(key,reason)))
        const record = (action: string, result: Code | 'OK', key?: string) => {
          this.record(p, action, result)
          if (key) p.inbox?.settled(key,action,result)
        }
        const control:ResourceControl = {
          check:(epoch,generation,scope = 'resource.transfer') => {
            if (this.peers.get(id) !== p || p.inbox?.receipt || p.expires <= this.now() || !p.authority?.permits(this.subject(p),scope,this.now()))
              throw new Refusal('PERMISSION_DENIED')
            if (this.saving || p.saveUnknown || p.reserving || p.operations?.reviewing || p.workflows?.busy || p.hostBusy ||
              p.print?.busy || p.typography?.busy || p.indent?.busy) throw new Refusal('TASK_BUSY')
            const target = this.target(p)
            this.editing.check(target)
            if (!epoch || target.generation !== generation || this.editing.status(p.session).ownerEpoch !== epoch || this.editing.unlockOnly)
              throw new Refusal('EDIT_OWNERSHIP_REQUIRED')
          },
          clear: async () => {
            const epoch = this.editing.status(p.session).ownerEpoch
            if (!epoch) return false
            let clear = false
            try { clear = await this.source.inputClear?.() === true } catch { /* native status unknown */ }
            if (!clear && this.editing.status(p.session).ownerEpoch === epoch) this.editing.release(true)
            return clear
          },
          commit: (epoch,lease,baseline,next,verify,dispatch = () => {}) => {
            const target = this.target(p), writer = this.source.writer!
            this.editing.transact(epoch,target,current => {
              let used = false
              const authorized = () => current() && this.peers.get(id) === p && p.authority?.generation === target.grant &&
                p.authority.permits(this.subject(p),'resource.transfer',this.now()) && p.authority.permits(this.subject(p),'document.write',this.now()) &&
                (this.source.actions?.generation ?? 0) === target.generation
              p.grant!.commit(lease,next,(original,candidate) => {
                if (used || original !== lease || candidate !== next || !authorized()) return false
                verify()
                if (writer.baseline(lease) !== baseline) throw new Refusal('SOURCE_DISK_CONFLICT')
                if (!authorized()) return false
                used = true
                dispatch()
                return true
              },authorized)
              if (!used) throw new Refusal('APPROVAL_REQUIRED')
            },() => ({ target: this.target(p), expected: next }))
            const active = p.grant!.call('inkchapter_get_active_document',{}) as { version: string }
            return active.version
          },
        }
        if (permissions.some(usesResources) && this.source.services) p.tasks = new ResourceTasks(this.source, p.grant, this.now,
          () => this.io.update(), () => this.peers.get(id) === p && p.expires > this.now() && this.checkTask(p),
          record,permissions.includes('export') || copyMarkdown || managingProfiles || uploader || projects || packages || offline || imageCancel || inlineShare || placing || directImages || web || download || upload || publish || remoteCreate || update || policy || libraryIndex ? control : undefined,directory,repositories,webGrant,profileTasks)
        if (p.grant.propose) p.operations = new Operations(this.source, p.grant, this.now,
          record, () => this.io.update())
        if (permissions.includes('workflowRun') && p.configuration) p.workflows = new Workflows({
          grant: p.grant, config: p.configuration, operations: p.operations, source: this.source, now: this.now,
          check: epoch => {
            if (this.peers.get(id) !== p || p.expires <= this.now() || !this.checkTask(p) || p.inbox?.receipt ||
                p.authority && !p.authority.permits(this.subject(p),'workflow.run',this.now())) throw new Refusal('PERMISSION_DENIED')
            if (epoch) this.editing.check(this.target(p))
            if (epoch && this.editing.status(p.session).ownerEpoch !== epoch) throw new Refusal('EDIT_OWNERSHIP_REQUIRED')
            if (p.tasks?.busy || p.operations?.reviewing || this.saving) throw new Refusal('TASK_BUSY')
          },
          clear: control.clear,
          authorize: scope => {
            if (!p.authority?.permits(this.subject(p),scope,this.now())) throw new Refusal('PERMISSION_DENIED')
          },
          commitImage: control.commit,
          view: args => this.view(p,args), configure: args => {
            const result = this.configure(p,args,true,args.operation ? 'settings' : 'template')
            if (!('status' in result) || typeof result.status !== 'string') throw new Refusal('READBACK_FAILED')
            return { status: result.status, configVersion: result.configVersion }
          },
          save: (args,query) => this.save(p,args,query), execute: args => this.execute(id,p,args),
          record: (action,code) => this.record(p,'workflow:' + action,code),
        })
        if (task) {
          if (!p.taskFile?.(p.grant.current(),this.now())) throw new Refusal('DOC_NOT_AUTHORIZED')
          this.taskGrants.set(task.dynamic?task.id:task.fingerprint,task)
        }
        p.expires = expires
        p.renewalLimit = renewalLimit
        p.token = opaque() + opaque()
        this.record(p, choice, 'OK')
        this.io.send(id, { requestId, token: p.token, ...(p.direct && { expiresAt:expires, ...(renewalLimit !== undefined && renewalLimit > expires && { renewable:true }) }) })
        this.io.update()
        return
      }
    } catch (error) { refusal = error instanceof Refusal ? error.code : 'DOCUMENT_UNBOUND' }
    this.io.send(id, failure(requestId, refusal))
    this.drop(id, refusal)
  }
  private dispatchTargets(sender:Peer) {
    const busy = (p:Peer) => p.saveUnknown || p.reserving || p.hostBusy || p.tasks?.busy || p.operations?.reviewing ||
      p.workflows?.busy || p.inbox?.receipt || p.outbox?.busy || p.indent?.busy || p.print?.busy || p.typography?.busy
    if (this.editing.busy || this.saving || busy(sender)) throw new Refusal('TASK_BUSY')
    return [...this.peers.values()].flatMap(p => {
      const listener = p.inbox?.listener
      if (p === sender || !listener || !p.inbox || !p.grant || p.grant.inboxOnly || !p.grant.permissions.includes('receivePeer') ||
          p.expires <= this.now() || busy(p)) return []
      return [{ inbox:p.inbox,listener,grant:p.grant,name:p.client.name,expires:p.expires }]
    })
  }
  private opening?: Peer
  private closeTabs(id:string,p:Peer,tool:Tool,requestId:string,args:Args,start:number) {
    const {grant,authority} = p, writer = this.source.writer
    const check = () => {
      if (!grant || !authority || p.authority!==authority || this.peers.get(id)!==p || p.inbox?.receipt ||
          !authority.permits(this.subject(p),'tabs.close',this.now()) || p.expires<=this.now()) throw new Refusal('PERMISSION_DENIED')
      if (this.saving || p.hostBusy || p.operations?.reviewing || p.reserving || p.workflows?.busy || p.tasks?.busy || p.outbox?.busy ||
          p.imageCheck || p.saveUnknown || p.print?.busy || p.typography?.busy || p.indent?.busy ||
          [...this.peers.values()].some(other=>other!==p && (other.grant || other.pending))) throw new Refusal('TASK_BUSY')
      const lease = grant.snapshot(args), target = this.target(p)
      if (target.generation!==args.generation) throw new Refusal('STALE_PLAN')
      if (!writer?.clean?.(lease)) throw new Refusal('SOURCE_DISK_CONFLICT')
      return {lease,target}
    }
    const {lease,target} = check()
    const plan = p.tabs
    p.tabs = undefined
    if (tool==='inkchapter_plan_close_tabs') {
      const preview=planDocumentTabs(this.source,lease,args.version!,target.generation,this.now())
      const exit=args.target==='isolated-exit'
      if (p.direct && preview.data.count!==1) throw new Refusal('TARGET_UNSAFE')
      if (exit && (!this.automatic(p) || p.taskGrant?.automation!=='unattended-test' ||
          p.taskGrant.launch?.document!==documentFolder(lease).original || !this.source.exitIsolated)) throw new Refusal('PERMISSION_DENIED')
      p.tabs={...preview,exit}
      this.record(p,tool,'OK',start)
      return this.io.send(id,{ok:true,requestId,data:p.tabs.data})
    }
    if (!plan || plan.data.planId!==args.planId || plan.data.expiresAt<=this.now() || plan.version!==args.version ||
        plan.generation!==target.generation) throw new Refusal('STALE_PLAN')
    plan.check()
    const gate = (file?:string) => {
      const {target:live} = check()
      this.editing.transact(args.ownerEpoch!,live,current=>{
        if (file) plan.check(file)
        if (!current() || plan.data.expiresAt<=this.now()) throw new Refusal('STALE_PLAN')
      },()=>({target:this.target(p),expected:lease.markdown}))
      if (this.editing.status(p.session).ownerEpoch!==args.ownerEpoch) throw new Refusal('EDIT_OWNERSHIP_REQUIRED')
    }
    gate()
    this.opening = p
    const finish = (data?:{status:string;closed:number},reason?:Code) => {
      if (this.opening!==p || this.peers.get(id)!==p) return
      this.opening = undefined
      this.record(p,tool,reason ?? (data?.status==='TABS_CLOSED_VERIFIED' ? 'OK' : 'OUTCOME_UNKNOWN'),start)
      try { this.io.send(id,reason ? failure(requestId,reason) : {ok:true,requestId,data:{...data,reconnect:true}}) }
      finally { this.drop(id) }
    }
    if (plan.exit) {
      // Request an ordinary close, never dismiss a prompt or claim the process has exited.
      const input=this.source.inputRevision?.()
      void Promise.resolve().then(()=>this.source.inputClear?.()).then(clear=>{
        const launch=p.taskGrant?.launch
        if (!clear || input===undefined || input<0 || this.source.inputRevision?.()!==input) throw new Refusal('IME_ACTIVE')
        if (!launch || !this.automatic(p) || p.taskGrant?.automation!=='unattended-test' || !this.source.exitIsolated ||
            process.env.INKCHAPTER_QA_VAULT!==documentFolder(lease).folder || launch.document!==documentFolder(lease).original)
          throw new Refusal('PERMISSION_DENIED')
        plan.check();gate()
        this.source.exitIsolated(launch.exe,launch.data)
        finish({status:'EXIT_REQUESTED',closed:0})
      }).catch(error=>finish(undefined,error instanceof Refusal?error.code:'OUTCOME_UNKNOWN'))
      return
    }
    void plan.close(async file=>{
      let clear = false
      try { clear = await this.source.inputClear?.()===true } catch { /* unknown is unsafe */ }
      if (!clear) throw new Refusal('IME_ACTIVE')
      return ()=>gate(file)
    }).then(result=>finish(result),error=>finish(undefined,error instanceof Refusal ? error.code : 'STALE_PLAN'))
  }
  private revealFile(id:string,p:Peer,tool:Tool,requestId:string,args:Args,start:number) {
    const { grant,authority } = p, api = this.source.services?.navigationFiles?.()
    const allowed = () => this.peers.get(id)===p && p.authority===authority && p.expires>this.now() && !p.inbox?.receipt &&
      authority?.permits(this.subject(p),'file.reveal',this.now())===true
    if (!grant || !allowed()) throw new Refusal('PERMISSION_DENIED')
    if (!api?.reveal) throw new Refusal('CAPABILITY_UNAVAILABLE')
    if (this.saving || [...this.peers.values()].some(row=>row.hostBusy || row.reserving || row.tasks?.busy || row.operations?.reviewing ||
        row.workflows?.busy || row.saveUnknown || row.inbox?.receipt)) throw new Refusal('TASK_BUSY')
    const lease = grant.snapshot(args), target = this.target(p)
    if (target.generation!==args.generation) throw new Refusal('STALE_PLAN')
    const { original } = documentFolder(lease), key = identity(original)
    this.editing.transact(args.ownerEpoch!,target,current=>{
      this.source.writer!.baseline(lease)
      if (!current() || !allowed()) throw new Refusal('EDIT_OWNERSHIP_REQUIRED')
    },()=>({ target:this.target(p),expected:lease.markdown }))
    const unchanged = () => allowed() && api===this.source.services?.navigationFiles?.() && this.target(p).generation===args.generation &&
      grant.snapshot(args).markdown===lease.markdown && identity(original)===key
    if (!unchanged() || this.editing.status(p.session).ownerEpoch!==args.ownerEpoch) throw new Refusal('STALE_PLAN')
    p.hostBusy = true
    let done = false
    const finish = (selected:boolean) => {
      if (done) return
      done = true
      clearTimeout(timer)
      p.hostBusy = false
      if (this.peers.get(id)!==p) return
      let verified = false
      try { verified = selected && unchanged() } catch { /* result cannot be verified */ }
      const status = verified ? 'SELECTION_VERIFIED' : 'OUTCOME_UNKNOWN'
      this.record(p,tool,verified ? 'OK' : 'OUTCOME_UNKNOWN',start)
      this.io.send(id,{ok:true,requestId,data:{status,target:args.target}})
    }
    const timer = setTimeout(()=>finish(false),5200)
    let result:Promise<boolean>|undefined
    try { result = api.reveal(original,args.target as 'tree'|'explorer') } catch { return finish(false) }
    if (!result) {
      clearTimeout(timer)
      p.hostBusy = false
      throw new Refusal('CAPABILITY_UNAVAILABLE')
    }
    void result.then(finish,()=>finish(false))
  }
  private openDocument(id:string,p:Peer,tool:Tool,requestId:string,args:Args,start:number) {
    const { grant,authority,open } = p, writer = this.source.writer
    const allowed = () => this.peers.get(id) === p && p.expires > this.now() && p.authority === authority &&
      authority?.permits(this.subject(p),'document.open',this.now()) && !p.inbox?.receipt && this.checkTask(p)
    if (!grant || !open || !authority || !allowed()) throw new Refusal('PERMISSION_DENIED')
    const dispatch = writer?.opener?.()
    if (!dispatch || !writer?.clean) throw new Refusal('CAPABILITY_UNAVAILABLE')
    if (this.saving || [...this.peers.values()].some(row => row.reserving || row.tasks?.busy || row.operations?.reviewing ||
        row.workflows?.busy || row.hostBusy || row.saveUnknown || row.inbox?.receipt || row.outbox?.busy || row.imageCheck ||
        row.print?.busy || row.typography?.busy || row.indent?.busy || row.pending)) throw new Refusal('TASK_BUSY')
    const lease = grant.snapshot(args), target = this.target(p)
    const validate = (copyPlanId:string|undefined,name:string)=>{
      const current = grant.snapshot(args)
      if (!copyPlanId) {
        if (!writer.clean!(current)) throw new Refusal('SOURCE_DISK_CONFLICT')
        return
      }
      if (!p.files || !authority.permits(this.subject(p),'document.save-as',this.now())) throw new Refusal('PERMISSION_DENIED')
      if (!writer.savedCopyLoader) throw new Refusal('CAPABILITY_UNAVAILABLE')
      p.files.verifyCopy(current,copyPlanId,name,args.version!,target.generation,writer.baseline(current))
    }
    if (tool === 'inkchapter_plan_open_document') {
      validate(args.copyPlanId,args.name!)
      const data = open.preview(lease,args,target.generation)
      this.record(p,tool,'OK',start)
      return this.io.send(id,{ ok:true,requestId,data })
    }
    const plan = this.editing.transact(args.ownerEpoch!,target,current => {
      const next = open.take(args,target.generation)
      validate(next.copyPlanId,next.name)
      if (!current() || !allowed()) throw new Refusal('EDIT_OWNERSHIP_REQUIRED')
      return next
    },() => ({ target:this.target(p),expected:lease.markdown }))
    this.editing.check(this.target(p))
    if (!allowed() || this.editing.status(p.session).ownerEpoch !== args.ownerEpoch || plan.expiresAt <= this.now())
      throw new Refusal('STALE_PLAN')
    const load = plan.copyPlanId ? writer.savedCopyLoader!(lease,plan.target.file) : dispatch
    if (!load) throw new Refusal('CAPABILITY_UNAVAILABLE')
    if (plan.copyPlanId) validate(plan.copyPlanId,plan.name)
    if (p.taskGrant?.dynamic && !p.taskGrant.allowsOutput(plan.target.file)) throw new Refusal('DOC_NOT_AUTHORIZED')
    if (!allowed() || this.editing.status(p.session).ownerEpoch!==args.ownerEpoch || plan.expiresAt<=this.now()) throw new Refusal('STALE_PLAN')
    // file:will-open may synchronously reclaim. Retain the response channel only;
    // no other request may use the old grant, even before the next host tick.
    this.opening = p
    authority.revoke()
    const live = () => this.opening === p && this.peers.get(id) === p && p.expires > this.now()
    const finish = (verified:boolean) => {
      if (!live()) return
      const status = verified ? 'OPEN_VERIFIED' : 'OUTCOME_UNKNOWN'
      this.record(p,tool,verified ? 'OK' : 'OUTCOME_UNKNOWN',start)
      try { this.io.send(id,{ ok:true,requestId,data:{ status,planId:plan.planId,name:plan.name,reconnect:true } }) }
      finally { this.drop(id) }
    }
    try {
      const result = load(plan.target.file)
      void Promise.resolve(result).catch(() => finish(false))
      void verifyOpen(this.source,lease,plan.target,live).then(finish,() => finish(false))
    } catch { finish(false) }
    finally { if (this.editing.holder === p.session) this.editing.release(true) }
  }
  private documentFile(id:string,p:Peer,args:Args,tool:Tool) {
    const { grant,authority,files } = p, writer = this.source.writer
    if (!grant || !files || !authority || !writer || p.inbox?.receipt) throw new Refusal('PERMISSION_DENIED')
    if (tool === 'inkchapter_get_document_file_status') {
      grant.current()
      return files.status(args.planId!)
    }
    const create = tool === 'inkchapter_create_document' || args.method === 'create'
    const method = create ? 'create' : 'save-as', scope = create ? 'document.create' : 'document.save-as'
    const allowed = () => this.peers.get(id) === p && p.grant === grant && p.authority === authority && p.expires > this.now() &&
      authority.permits(this.subject(p),scope,this.now()) && !p.inbox?.receipt
    if (!allowed()) throw new Refusal('PERMISSION_DENIED')
    if (this.saving || [...this.peers.values()].some(row => row.reserving || row.tasks?.busy || row.operations?.reviewing ||
      row.workflows?.busy || row.hostBusy || row.saveUnknown || row.inbox?.receipt)) throw new Refusal('TASK_BUSY')
    const lease = grant.snapshot(args), target = this.target(p), baseline = writer.baseline(lease)
    if (tool === 'inkchapter_plan_document_file') return files.preview(lease,args,method,target.generation)
    return this.editing.transact(args.ownerEpoch!,target,current => {
      const result = files.publish(lease,args,method,target.generation,() => {
        if (!current() || !allowed() || (this.source.actions?.generation ?? 0) !== target.generation) throw new Refusal('STALE_PLAN')
        if (writer.baseline(grant.snapshot(args)) !== baseline) throw new Refusal('SOURCE_DISK_CONFLICT')
      },baseline)
      if (result.status === 'OUTCOME_UNKNOWN') this.editing.release(true)
      return result
    },() => ({ target:this.target(p),expected:lease.markdown }))
  }
  private documentLock(id:string,p:Peer,args:Args,write:boolean) {
    const grant = p.grant, authority = p.authority, source = this.source
    if (!grant?.permissions.includes('lockRead') || grant.inboxOnly || p.inbox?.receipt) throw new Refusal('PERMISSION_DENIED')
    const lease = grant.snapshot(args), state = source.documentLock?.(), generation = source.actions?.generation ?? 0
    if (!state || state.root !== lease.root || !state.root.isConnected) throw new Refusal('CAPABILITY_UNAVAILABLE')
    if (!p.lockState || p.lockState.stamp !== state.stamp || p.lockState.generation !== generation || p.lockState.version !== args.version) {
      p.lockState = { stamp:state.stamp,generation,version:args.version!,token:opaque() }
    }
    const configVersion = p.lockState.token
    if (!write) return { status:'INSPECTED',locked:state.locked,configVersion }
    const allowed = () => this.peers.get(id) === p && p.authority === authority && p.expires > this.now() &&
      authority?.permits(this.subject(p),'document.lock',this.now()) && !p.inbox?.receipt
    if (!grant.permissions.includes('lockControl') || !allowed() || !source.writer?.lockBaseline) throw new Refusal('PERMISSION_DENIED')
    if (args.configVersion !== configVersion) throw new Refusal('STALE_PLAN')
    if (this.saving || p.saveUnknown || [...this.peers.values()].some(other => other.tasks?.busy || other.reserving || other.workflows?.busy || other.operations?.reviewing)) throw new Refusal('TASK_BUSY')
    const locked = args.method === 'lock', target = this.target(p), baseline = source.writer.lockBaseline
    if (this.editing.unlockOnly !== state.locked) throw new Refusal('EDIT_OWNERSHIP_REQUIRED')
    return this.editing.transact(args.ownerEpoch!,target,current => {
      if (locked === state.locked) return { status:'UNCHANGED',locked,configVersion }
      const disk = baseline(lease)
      grant.snapshot(args)
      if (!current() || !allowed() || source.documentLock?.()?.stamp !== state.stamp) throw new Refusal('STALE_PLAN')
      try {
        if (!state.set(locked)) throw Error()
        const after = source.documentLock?.()
        if (!after || after.locked !== locked || after.root !== state.root || after.stamp === state.stamp ||
            baseline(grant.snapshot(args)) !== disk || generation !== (source.actions?.generation ?? 0)) throw Error()
        p.lockState = { stamp:after.stamp,generation,version:args.version!,token:opaque() }
        this.editing.release()
        return { status:'LOCK_VERIFIED',locked,configVersion:p.lockState.token }
      } catch { throw new Refusal('READBACK_FAILED') }
    },() => ({ target:this.target(p),expected:lease.markdown }),locked ? undefined : 'unlock')
  }
  private layoutSettings(id:string,p:Peer,tool:Tool,requestId:string,args:Args,start:number) {
    const print = tool.endsWith('_export_layout'), indent = tool.endsWith('_paragraph_indent')
    const pair = indent ? p.indent : print ? p.print : p.typography, grant = p.grant, authority = p.authority, generation = this.source.actions?.generation ?? 0
    if (!pair || !grant || p.inbox?.receipt || !grant.permissions.includes(indent ? 'indentRead' : print ? 'printRead' : 'typographyRead')) throw new Refusal('PERMISSION_DENIED')
    const { control,preferences } = pair
    const sample = () => {
      if (this.peers.get(id) !== p || p.expires <= this.now() || p.inbox?.receipt) throw new Refusal('PERMISSION_DENIED')
      if ((indent ? this.source.paragraph?.() : print ? this.source.exportLayout?.() : this.source.typography?.()) !== control || generation !== (this.source.actions?.generation ?? 0)) throw new Refusal('CAPABILITY_UNAVAILABLE')
      return grant.snapshot(args)
    }
    const lease = sample()
    if (tool === 'inkchapter_get_paragraph_indent' || tool === 'inkchapter_get_typography' || tool === 'inkchapter_get_export_layout') {
      try {
        const data = indent ? p.indent!.preferences.inspect(lease.key,generation,args.offset,args.configVersion)
          : print ? p.print!.preferences.inspect(lease.key,generation)
          : p.typography!.preferences.inspect(lease.key,generation,args.offset,args.configVersion,args.name)
        sample()
        this.record(p,tool,'OK',start)
        this.io.send(id,{ requestId,ok:true,data })
        return
      } catch (error) {
        if (error instanceof Refusal) throw error
        throw new Refusal(error instanceof CapabilityError ? error.code : 'TASK_FAILED')
      }
    }
    const shared = !indent && grant.permissions.includes(print ? 'printManage' : 'typographyManage')
    const scope = indent ? 'paragraph.write' : print ? shared ? 'print.manage' : 'print.write' : shared ? 'typography.manage' : 'typography.write'
    if (!authority || !grant.permissions.includes(indent ? 'indentWrite' : print ? 'printWrite' : 'typographyWrite') ||
        !shared && (print ? args.target === 'global' : tool.endsWith('_template') || args.target && args.target !== 'doc')) {
      throw new Refusal('PERMISSION_DENIED')
    }
    let done = false
    const guard = () => {
      if (done || this.now() >= start + 3500) throw new Refusal('TIMEOUT')
      sample()
      if (p.authority !== authority || !authority.permits(this.subject(p),scope,this.now())) throw new Refusal('PERMISSION_DENIED')
      if (this.saving || p.saveUnknown || [...this.peers.values()].some(row => row.tasks?.busy || row.reserving || row.operations?.reviewing || row.workflows?.busy)) throw new Refusal('TASK_BUSY')
    }
    guard()
    if (pair.busy) throw new Refusal('TASK_BUSY')
    if (this.editing.status(p.session).ownerEpoch !== args.ownerEpoch) throw new Refusal('EDIT_OWNERSHIP_REQUIRED')
    pair.busy = true
    const finish = (code?:Code,data?:unknown) => {
      if (done) return
      done = true; pair.busy = false; clearTimeout(timer)
      if (this.peers.get(id) !== p) return
      if (code === 'IME_ACTIVE' && this.editing.status(p.session).ownerEpoch === args.ownerEpoch) this.editing.release(true)
      this.record(p,tool,code ?? 'OK',start)
      this.io.send(id,code ? failure(requestId,code) : { requestId,ok:true,data })
      if (code === 'DOCUMENT_UNBOUND' || code === 'DOC_NOT_AUTHORIZED') this.drop(id,code)
    }
    const timer = setTimeout(() => finish('TIMEOUT'),3500)
    void preferences.lock(async () => {
      guard()
      if (!await this.source.inputClear?.()) throw new Refusal('IME_ACTIVE')
      guard()
      let expected=lease.markdown
      return this.editing.transact(args.ownerEpoch!,this.target(p),current => {
        const baseline = this.source.writer!.baseline(lease)
        const verify = () => {
          guard()
          if (!current()) throw new Refusal('EDIT_OWNERSHIP_REQUIRED')
          if (this.source.writer!.baseline(lease) !== baseline) throw new Refusal('SOURCE_DISK_CONFLICT')
        }
        const write = (next:string) => {
          let used=false
          const authorized=()=>current() && this.peers.get(id)===p && p.authority===authority &&
            authority.permits(this.subject(p),scope,this.now()) && authority.permits(this.subject(p),'document.write',this.now())
          grant.commit(lease,next,(original,candidate)=>{
            if (used || original!==lease || candidate!==next || !authorized()) return false
            verify()
            used=true
            return authorized()
          },authorized)
          if (!used) throw new Refusal('APPROVAL_REQUIRED')
          expected=next
        }
        const result = pair===p.typography
          ? p.typography.preferences.commit(lease.key,generation,args,shared,verify,write)
          : preferences.commit(lease.key,generation,args,shared,verify)
        if (result.status !== 'UNCHANGED') for (const other of this.peers.values()) {
          other.modulePlan = undefined
          other.operations?.cancelPending()
        }
        return result
      },() => ({ target:this.target(p),expected }))
    }).then(data => finish(undefined,data),e => finish(e instanceof CapabilityError || e instanceof Refusal ? e.code : 'TASK_FAILED'))
  }
  private hostSettings(id: string, p: Peer, tool: Tool, requestId: string, args: Args, start: number) {
    const host = p.host, authority = p.authority
    if (!host || p.inbox?.receipt) throw new Refusal('PERMISSION_DENIED')
    if (p.hostBusy) throw new Refusal('TASK_BUSY')
    p.hostBusy = true
    let done = false, dispatched = false
    const finish = (reason?: Code, data?: unknown) => {
      if (done) return
      done = true
      clearTimeout(timer)
      p.hostBusy = false
      if (this.peers.get(id) !== p) return
      if (reason === 'IME_ACTIVE' && args.ownerEpoch && this.editing.status(p.session).ownerEpoch === args.ownerEpoch) this.editing.release(true)
      const code = dispatched && reason && reason !== 'READBACK_FAILED' ? 'OUTCOME_UNKNOWN' : reason
      this.record(p,tool,code ?? 'OK',start)
      this.io.send(id,code ? failure(requestId,code) : { ok:true,requestId,data })
      if (reason === 'DOC_NOT_AUTHORIZED' || reason === 'DOCUMENT_UNBOUND' || p.expires <= this.now()) this.drop(id,reason ?? 'TIMEOUT')
    }
    const timer = setTimeout(() => finish('TIMEOUT'),3500)
    void host.call(tool,args,action => {
      if (done || this.now() >= start + 3500 || p.expires <= this.now()) throw new Refusal('TIMEOUT')
      if (this.peers.get(id) !== p || p.host !== host || p.inbox?.receipt || action && (authority !== p.authority ||
          !authority?.permits(this.subject(p),action === 'check' ? 'host.check' : 'host.write',this.now()))) throw new Refusal('PERMISSION_DENIED')
      if (args.ownerEpoch && !dispatched) {
        if (this.saving || p.saveUnknown || [...this.peers.values()].some(row => row.tasks?.busy || row.reserving || row.workflows?.busy)) throw new Refusal('TASK_BUSY')
        this.editing.check(this.target(p))
        if (this.editing.status(p.session).ownerEpoch !== args.ownerEpoch) throw new Refusal('EDIT_OWNERSHIP_REQUIRED')
      }
    },() => { dispatched = true }).then(data => finish(undefined,data),error => finish(error instanceof Refusal ? error.code : 'TASK_FAILED'))
  }
  private checkConnection(id: string, peer: Peer, requestId: string, start: number) {
    if (!peer.grant || peer.grant.inboxOnly) throw new Refusal('PERMISSION_DENIED')
    if (!this.io.ping) throw new Refusal('CAPABILITY_UNAVAILABLE')
    if (peer.pingPending) throw new Refusal('TASK_BUSY')
    peer.grant.current()
    peer.pingPending = true
    if (!this.io.ping(() => {
      peer.pingPending = false
      if (this.peers.get(id) !== peer) return
      if (peer.expires <= this.now()) return this.drop(id,'TIMEOUT')
      try { peer.grant!.current() } catch { return this.drop(id,'DOC_NOT_AUTHORIZED') }
      this.record(peer,'inkchapter_check_connection','OK',start)
      this.io.send(id,{ ok:true, requestId, data:{ status:'PONG', protocol, expires:peer.expires,
        elapsedMs:Math.max(0,this.now() - start), client:peer.client.id ?? 'unknown', policy:peer.authority?.policy ?? 'perOperation',
        editing:this.editing.status(peer.session).mine, savingUnconfirmed:!!peer.saveUnknown } })
    })) { peer.pingPending = false; throw new Refusal('TASK_BUSY') }
  }
  private records(peer: Peer, tool: Tool, args: Args) {
    if (!peer.grant || !peer.records || peer.grant.inboxOnly) throw new Refusal('PERMISSION_DENIED')
    peer.grant.current()
    if (peer.inbox?.receipt && tool.startsWith('inkchapter_clear_')) throw new Refusal('TASK_BUSY')
    if (tool === 'inkchapter_get_bridge_audit') this.record(peer,tool,'OK')
    return peer.records.call(tool,args)
  }
  private checkImage(id: string, p: Peer, requestId: string, args: Args, start: number) {
    const grant = p.grant
    if (!grant || p.inbox?.receipt) throw new Refusal('PERMISSION_DENIED')
    if (p.imageCheck) throw new Refusal('TASK_BUSY')
    const controller = p.imageCheck = new AbortController()
    const timeout = setTimeout(() => { controller.abort(); finish('TIMEOUT') },3500)
    const finish = (reason?: Code, data?: unknown) => {
      if (p.imageCheck !== controller) return
      clearTimeout(timeout)
      p.imageCheck = undefined
      if (this.peers.get(id) !== p || grant !== p.grant) return
      if (!this.checkTask(p)) return this.drop(id,'DOC_NOT_AUTHORIZED')
      if (p.expires <= this.now()) return this.drop(id,'TIMEOUT')
      this.record(p,'inkchapter_invoke_action',reason ?? 'OK',start)
      this.io.send(id,reason ? failure(requestId,reason) : { ok:true, requestId, data })
      if (reason === 'DOCUMENT_UNBOUND' || reason === 'DOC_NOT_AUTHORIZED') this.drop(id,reason)
    }
    void grant.validateImage(args,controller.signal).then(data => finish(undefined,data),
      error => finish(error instanceof Refusal ? error.code : 'INTERNAL_ERROR'))
  }

  receive(id: string, value: unknown, inputClear = true) {
    const p = this.peers.get(id), start = this.now()
    const reject = (code: Code) => {
      if (isObject(value) && key(value.requestId)) this.io.send(id, failure(value.requestId, code))
      this.drop(id, code)
    }
    if (!isObject(value) || !key(value.requestId)) return reject('INVALID_REQUEST')
    const { requestId, kind } = value
    if (value.protocol !== protocol) return reject('PROTOCOL_UNSUPPORTED')
    if (!p) {
      if (kind !== 'hello' || !exact(value, ['kind','requestId','protocol','label',...('instance' in value ? ['instance'] : []),...('profile' in value ? ['profile'] : []),...('version' in value ? ['version'] : []),...('project' in value ? ['project'] : [])]) ||
          ('instance' in value && !key(value.instance)) ||
          ('profile' in value && value.profile !== 'codex' && value.profile !== 'trae') ||
          ('version' in value && (typeof value.version !== 'string' || !/^[a-zA-Z0-9.+_-]{0,40}$/.test(value.version))) || typeof value.label !== 'string' ||
          !/^[\w .-]{1,48}$/.test(value.label)) return reject('AUTH_REQUIRED')
      if (this.peers.size >= 8) return reject('LIMIT_EXCEEDED')
      const challenge = opaque()
      const client=identify(value.label,String(value.version ?? ''),value.profile as 'codex'|'trae'|undefined)
      let project:ProjectContext|undefined
      if ('project' in value) {
        if (!key(value.instance)) return reject('AUTH_REQUIRED')
        try {project=projectContext(value.project,client.id)} catch {return reject('DOC_NOT_AUTHORIZED')}
      }
      const proofRequest = key(value.instance) ? {host:this.host,challenge,instance:value.instance,label:value.label,
        version:String(value.version ?? ''),profile:value.profile as string|undefined,project} : undefined
      this.peers.set(id, { proofRequest, project, saves: new Map(), client, label: value.label, challenge, session: opaque(), started: start, expires: start + 30000,
        next: 1, requests: new Set([requestId]) })
      this.io.send(id, { requestId, protocol, challenge,...(proofRequest && {proof:'instance-v1'}) })
      return
    }
    if (p.expires <= start) return reject('TIMEOUT')
    if (p.requests.has(requestId) || value.seq !== p.next++ || p.pending) return reject('INVALID_REQUEST')
    if (p.requests.size >= 4096) return reject('LIMIT_EXCEEDED')
    p.requests.add(requestId)
    if (this.opening) return this.io.send(id,failure(requestId,'TASK_BUSY'))
    if (p.proofRequest) {
      const hello = p.proofRequest
      p.proofRequest = undefined
      if (kind!=='authenticate' || !exact(value,['kind','requestId','protocol','seq','proof'])) return reject('AUTH_REQUIRED')
      const fingerprint = verifyInstance(hello,value.proof)
      if (!fingerprint) return reject('AUTH_REQUIRED')
      p.fingerprint = fingerprint
      p.challenge = opaque()
      this.io.send(id,{requestId,protocol,challenge:p.challenge,authenticated:true})
      this.io.update()
      return
    }
    if (kind === 'checkpoint' || kind === 'renew') {
      if (!exact(value,['kind','requestId','protocol','seq','token'])) return reject('INVALID_REQUEST')
      if (!p.token || value.token !== p.token) return reject('AUTH_REQUIRED')
      if (p.renewalLimit === undefined || !p.direct || !p.fingerprint || !p.taskGrant?.receipt || !p.grant)
        return this.io.send(id,failure(requestId,'PERMISSION_DENIED'))
      if (!this.checkTask(p)) return reject('DOC_NOT_AUTHORIZED')
      if (!inputClear) return this.io.send(id,failure(requestId,'IME_ACTIVE'))
      if (this.editing.busy || this.saving || p.saveUnknown || p.held || p.reserving || p.hostBusy || p.imageCheck ||
          p.pingPending || p.tasks?.busy || p.operations?.reviewing || p.workflows?.busy || p.inbox?.waiting ||
          p.inbox?.receipt || p.outbox?.busy || p.indent?.busy || p.print?.busy || p.typography?.busy)
        return this.io.send(id,failure(requestId,'TASK_BUSY'))
      const now = this.now()
      if (p.expires <= now) return reject('TIMEOUT')
      if (kind==='checkpoint') {
        if (!p.project || !p.taskGrant.dynamic) return reject('PERMISSION_DENIED')
        try {
          const checkpoint=projectCheckpoint(p.project,p.grant.current(),p.taskGrant.checkpointBinding)
          return this.io.send(id,{ok:true,requestId,checkpoint})
        } catch {return reject('DOC_NOT_AUTHORIZED')}
      }
      p.expires = Math.max(p.expires,Math.min(now+sessionTtl,p.renewalLimit))
      this.io.send(id,{ok:true,requestId,expiresAt:p.expires,renewable:p.expires < p.renewalLimit})
      this.io.update()
      return
    }
    if (kind === 'resume') {
      // Never convert an unattended reconnect into a UI invitation or consume a temporary grant.
      if (!p.fingerprint || !p.challenge || value.challenge!==p.challenge ||
          !exact(value,['kind','requestId','protocol','challenge','seq'])) return reject('AUTH_REQUIRED')
      p.direct=true
      p.challenge=undefined
      try {p.pending={requestId,lease:this.source.read(),inbox:false}} catch {return reject('DOCUMENT_UNBOUND')}
      const task=this.taskGrants.get(p.fingerprint)
      if (task?.receipt && this.restoreTask(id,p)) return
      if (!this.restoreSaved(id,p)) return reject(task?.receipt?'DOC_NOT_AUTHORIZED':'AUTH_REQUIRED')
      return
    }
    if (kind === 'pair') {
      if (p.project) return reject('AUTH_REQUIRED')
      if (!p.challenge || value.challenge !== p.challenge || !exact(value, ['kind','requestId','protocol','challenge','seq',...('inbox' in value ? ['inbox'] : [])]) ||
          ('inbox' in value && typeof value.inbox !== 'boolean')) return reject('AUTH_REQUIRED')
      p.challenge = undefined
      try { p.pending = { requestId, lease: this.source.read(), inbox: value.inbox === true } } catch { return reject('DOCUMENT_UNBOUND') }
      if (!this.restoreTask(id,p) && !this.restoreInvitation(id,p) && !this.restoreSaved(id,p)) this.io.update()
      return
    }
    if (kind !== 'call' || !exact(value, ['kind','requestId','protocol','seq','tool','args','token']) || !valid(value.tool, value.args)) return reject('INVALID_REQUEST')
    const tool = value.tool as Tool
    if (p.grant ? value.token !== p.token : value.token !== null || tool !== 'inkchapter_get_capabilities') return reject('AUTH_REQUIRED')
    try {
      if (!this.checkTask(p)) return reject('DOC_NOT_AUTHORIZED')
      if (!inputClear) {
        if (this.editing.busy) this.editing.release(true)
        throw new Refusal('IME_ACTIVE')
      }
      if (this.editing.unlockOnly && this.editing.holder === p.session && !['inkchapter_get_capabilities','inkchapter_get_edit_state',
        'inkchapter_get_active_document','inkchapter_get_document_lock','inkchapter_set_document_lock','inkchapter_read_document'].includes(tool)) {
        throw new Refusal('DOCUMENT_LOCKED')
      }
      if (p.direct && interactiveOnly[tool]) throw new Refusal('INTERACTION_REQUIRED')
      const structure = structural(tool, value.args)
      if ((tool.endsWith('_markdown_copy') || tool.endsWith('_remote_profile') || tool.endsWith('_uploader') || projectMethod(tool) || tool.endsWith('_image_package') || tool.endsWith('_image_receive') || tool.includes('_offline_') || tool.endsWith('_window_images') || tool.endsWith('_inline_share') || placementTool(tool) || repositoryTool(tool) || sourceTool(tool) || tool.endsWith('_image_scope') || tool.endsWith('_library') || tool === 'inkchapter_inspect_image_storage') && p.inbox?.receipt) throw new Refusal('PERMISSION_DENIED')
      if (tool.endsWith('_image_conversion') && (!p.grant?.permissions.includes('imageConvert') || p.inbox?.receipt)) throw new Refusal('PERMISSION_DENIED')
      if ((structure || tool === 'inkchapter_propose_replacement') && p.inbox?.receipt) throw new Refusal('PERMISSION_DENIED')
      const service = structure ? 'operations' : route(tool).service
      if (service !== 'document' && !p[service]) throw new Refusal('PERMISSION_DENIED')
      const assignable = service === 'tasks' || service === 'operations'
      if ((value.args.assignmentId || value.args.workerId) && !p.inbox) throw new Refusal('PERMISSION_DENIED')
      const linked = assignable && !!p.inbox?.authorize(tool,value.args,
        !!value.args.clientId && !!p.tasks?.hasIntent(value.args.clientId))
      if (tool === 'inkchapter_get_edit_state' && !p.grant?.propose) throw new Refusal('PERMISSION_DENIED')
      if (tool==='inkchapter_export_document') {
        if (p.direct && !value.args.ownerEpoch) throw new Refusal('OVERWRITE_POLICY_REQUIRED')
        if (value.args.ownerEpoch && !this.automatic(p) && !(p.direct && p.taskGrant?.automation==='manual'))
          throw new Refusal('PERMISSION_DENIED')
      }
      if (this.editing.busy && (tool === 'inkchapter_request_apply' || service === 'tasks' && !value.args.taskId && !(tool==='inkchapter_export_document' && value.args.ownerEpoch) &&
          tool !== 'inkchapter_inspect_resources' && !sourceTool(tool) && tool !== 'inkchapter_inspect_image_storage' && !repositoryTool(tool) && !tool.endsWith('_markdown_copy') && !tool.endsWith('_remote_profile') && !tool.endsWith('_uploader') && !projectMethod(tool) && !tool.endsWith('_image_package') && !tool.endsWith('_image_receive') && !tool.includes('_offline_') && !tool.endsWith('_image_scope') && !tool.endsWith('_library') && !tool.endsWith('_window_images') && !tool.endsWith('_inline_share') && !placementTool(tool) && tool !== 'inkchapter_plan_image_conversion')) throw new Refusal('TASK_BUSY')
      if (tool==='inkchapter_get_edit_state' && value.args.method) {
        if (p.workflows?.busy || p.reserving) throw new Refusal('TASK_BUSY')
        void this.lease(id,p,requestId,value.args)
        return
      }
      if (tool === 'inkchapter_get_edit_state' && this.editing.holder === p.session) this.editing.check(this.target(p))
      if (p.workflows?.busy && !['inkchapter_get_workflow_status','inkchapter_cancel_workflow','inkchapter_run_workflow',
        'inkchapter_get_edit_state','inkchapter_get_capabilities'].includes(tool)) throw new Refusal('TASK_BUSY')
      if (tool.includes('_workflow') && (!p.workflows || p.inbox?.receipt)) throw new Refusal('PERMISSION_DENIED')
      if (tool === 'inkchapter_invoke_action' && value.args.capabilityId === 'image.validate')
        return this.checkImage(id,p,requestId,value.args,start)
      if (tool.endsWith('_close_tabs')) return this.closeTabs(id,p,tool,requestId,value.args,start)
      if (tool==='inkchapter_reveal_file') return this.revealFile(id,p,tool,requestId,value.args,start)
      if (tool.endsWith('_open_document')) return this.openDocument(id,p,tool,requestId,value.args,start)
      if (tool.endsWith('_paragraph_indent') || tool.includes('_typography') || tool.endsWith('_export_layout')) return this.layoutSettings(id,p,tool,requestId,value.args,start)
      if (tool.endsWith('_host_settings')) return this.hostSettings(id,p,tool,requestId,value.args,start)
      if (tool === 'inkchapter_check_connection') return this.checkConnection(id,p,requestId,start)
      const recovery = tool.endsWith('_recovery')
      if (recovery && (!p.recovery || p.inbox?.receipt)) throw new Refusal('PERMISSION_DENIED')
      if (recovery && value.args.planId && (this.saving || p.saveUnknown || [...this.peers.values()].some(row => row.tasks?.busy || row.reserving))) {
        throw new Refusal('TASK_BUSY')
      }
      const recoveryScope = resolutionTool(tool) ? 'recovery.resolve' : tool === 'inkchapter_export_recovery' ? 'recovery.export' : tool === 'inkchapter_delete_recovery' ? 'recovery.delete' : undefined
      if (tool.startsWith('inkchapter_runtime_') && (!p.runtime || p.inbox?.receipt)) throw new Refusal('PERMISSION_DENIED')
      if (tool.includes('_dispatch') && !p.outbox) throw new Refusal('PERMISSION_DENIED')
      if (tool==='inkchapter_get_capabilities' && value.args.requested) {
        if (!p.grant || !p.direct || !p.taskGrant?.receipt) throw new Refusal('PERMISSION_DENIED')
        const missing=missingPermissions(p.grant.permissions,value.args.requested.map(row=>row.permission))
        if (missing.length) throw new Refusal('PERMISSION_DENIED',missing)
      }
      const data = tool==='inkchapter_get_capabilities' && p.grant ? {
        ...p.grant.call(tool,value.args,p.direct),authorization:{preset:p.preset,policy:p.authority?.policy ?? 'perOperation',
          automation:p.taskGrant?.automation ?? 'manual',canAcquire:this.automatic(p),lifetime:p.taskGrant?.receipt?'remembered':p.taskGrant?'task':'connection',scope:p.taskGrant?.boundary ?? 'document',
          expiresAt:p.expires,verifiedInstance:!!p.fingerprint,canSave:p.grant.canSave,continuous:p.grant.continuous}
      } : tool.includes('_dispatch') ? p.outbox!.call(tool,value.args)
        : tool.includes('_document_file') || tool === 'inkchapter_create_document' || tool === 'inkchapter_save_document_as' ? this.documentFile(id,p,value.args,tool)
        : tool.endsWith('_document_lock') ? this.documentLock(id,p,value.args,tool === 'inkchapter_set_document_lock')
        : tool.startsWith('inkchapter_runtime_') ? p.runtime!.call(tool,value.args)
        : tool === 'inkchapter_apply_recovery' ? this.resolveRecovery(id,p,value.args)
        : recovery ? p.recovery!.call(value.args,tool,() => (!recoveryScope || !!p.authority?.permits(this.subject(p),recoveryScope,this.now())) && this.peers.get(id) === p && this.now() < p.expires &&
        this.source.recovery?.() === p.recovery?.service && !p.inbox?.receipt,this.source.actions?.generation ?? 0)
        : tool.endsWith('_bridge_audit') || tool.endsWith('_assignment_results') ? this.records(p,tool,value.args)
        : tool === 'inkchapter_change_workflow' ? this.configure(p,value.args,true,'workflow')
        : tool.includes('_workflow') ? p.workflows!.call(tool,value.args)
        : controlsView(tool,value.args) ? this.view(p,value.args)
        : tool === 'inkchapter_get_template' || tool === 'inkchapter_change_template' ? this.configure(p,value.args,tool === 'inkchapter_change_template','template')
        : tool === 'inkchapter_get_settings' || tool === 'inkchapter_change_settings' ? this.configure(p,value.args,tool === 'inkchapter_change_settings')
        : tool === 'inkchapter_plan_modules' || tool === 'inkchapter_apply_modules' ? this.modules(id,p,value.args,tool === 'inkchapter_apply_modules')
        : tool === 'inkchapter_get_edit_state' ? { ...this.editing.status(p.session), policy: p.authority?.policy ?? 'perOperation',
          ...(p.grant?.history && this.editing.status(p.session).ownerEpoch && {
            history: p.grant.history.state(p.grant.current(),this.source.actions?.generation ?? 0) }) }
        : tool === 'inkchapter_undo_document' || tool === 'inkchapter_redo_document' ? this.traverse(id,p,value.args,tool === 'inkchapter_undo_document' ? 'undo' : 'redo')
        : tool === 'inkchapter_save_document' || tool === 'inkchapter_get_save_status' ? this.save(p,value.args,tool === 'inkchapter_get_save_status')
        : tool === 'inkchapter_execute_operation' ? this.execute(id,p,value.args)
        : service === 'inbox' ? p.inbox!.call(tool as CollaborationTool, value.args)
        : service === 'tasks' ? p.tasks!.call(tool as TaskTool, value.args)
        : service === 'operations' ? p.operations!.call(tool, value.args)
        : p.grant ? p.grant.call(tool, value.args) : capabilities(false)
      if (assignable) p.inbox?.link(linked,data)
      if (tool !== 'inkchapter_get_bridge_audit' && (tool !== 'inkchapter_wait_for_assignment' || p.inbox?.receipt)) this.record(p, tool, 'OK', start)
      if (tool === 'inkchapter_clear_bridge_audit' || tool === 'inkchapter_clear_assignment_results') this.io.update()
      this.io.send(id, { ok: true, requestId, data })
    } catch (e) {
      const code = e instanceof Refusal ? e.code : 'DOCUMENT_UNBOUND'
      this.record(p, tool, code, start)
      this.io.send(id, failure(requestId, code, p.direct && e instanceof Refusal ? e.missing : undefined))
      if (code === 'DOCUMENT_UNBOUND' || code === 'DOC_NOT_AUTHORIZED') this.drop(id, code)
    }
  }
}
