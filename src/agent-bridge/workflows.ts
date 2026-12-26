import { createHash } from 'crypto'
import { conforms, record } from '../core/contract-schema'
import { CapabilityError } from '../core/capability-registry'
import { numberingStep, stepPolicy, workflow, workflowRevision, type Step, type Workflow } from '../core/workflow'
import { bindSkill, exportSkill } from '../core/portable-workflow'
import { WorkflowRun, type StepResult } from '../core/workflow-run'
import { WorkflowLibrary } from '../settings/workflow-library'
import { ConfigurationError, type UiConfiguration } from '../settings/ui-configuration'
import { SettingTemplates } from '../settings/setting-templates'
import { DocumentGrant, opaque, Refusal, type SourcePort } from './document'
import type { Operations } from './operations'
import { isHeadingWrite, isObjectWrite } from './protocol'
import { missingPermissions } from './access-presets'
import type { Args, Code, Permission, Tool } from './protocol'
import { resourceAction, runResource, type Artifact, type ResourceHost } from './workflow-resources'
import type { SaveReceipt } from './save'

interface Host extends ResourceHost {
  source: SourcePort; grant: DocumentGrant; config: UiConfiguration; operations?: Operations
  now(): number
  check(ownerEpoch?: string): void
  clear(): Promise<boolean>
  view(args: Args): unknown
  configure(args: Args): { status: string; configVersion: string }
  execute(args: Args): { version: string; bufferVerified: boolean; selectedChanges: number; reason?: Code }
  save(args: Args, query: boolean): SaveReceipt
  record(action: string, code: Code | 'OK'): void
}
const failure = (e: unknown): Code => e instanceof ConfigurationError || e instanceof CapabilityError || e instanceof Refusal ? e.code : 'TASK_FAILED'
const refuse = (code: Code): never => { throw new Refusal(code) }
type Plan = { planId: string; name: string; ref: { docId: string; version: string }; definition: Workflow; revision: string;
  generation: number; configVersion: string; expiresAt: number; handoff: boolean }
type Job = { files: Artifact[]; run: WorkflowRun; planId: string; clientId: string; ref: Plan['ref']; revision: string }

/** Session-only plans and idempotency. Each side effect still enters its original service. */
export class Workflows {
  private plan?: Plan
  private jobs = new Map<string,Job>()
  private current?: Job
  constructor(private host: Host) {}
  get busy() { return !!this.current?.run.busy }
  // Local dashboard only; never expose workflow inputs, client keys or artifact paths.
  activity() {
    const job = this.current
    if (!job) return
    const { status,reason,steps } = job.run.snapshot()
    const done = steps.filter(step => !['NOT_STARTED','RUNNING'].includes(step.status)).length
    return { kind:'workflow' as const,id:job.planId,status,reason,done,total:steps.length,
      verified:job.files.length,cancellable:status === 'RUNNING' }
  }
  cancelLocal(planId:string) {
    if (this.current?.planId !== planId || this.activity()?.cancellable !== true) return false
    this.current.run.cancel()
    return true
  }
  stop() { this.plan = undefined; this.current?.run.cancel() }
  private status(job: Job, offset = 0) {
    const { ref, revision, planId, clientId, run, files } = job
    if (offset > files.length) return refuse('INVALID_REQUEST')
    const artifacts = files.slice(offset,offset + 32).map(file => ({ ...file }))
    return { ...ref, revision, planId, clientId, ...run.snapshot(), artifacts, nextOffset: offset + 32 < files.length ? offset + 32 : null }
  }
  private template(step: Step) {
    const item = new SettingTemplates(this.host.config).read('preview',String(step.input.name))
    if (!('revision' in item) || !('diff' in item) || !Array.isArray(item.diff) || item.revision !== step.input.revision) return refuse('STALE_PLAN')
    return { count: item.diff.length }
  }
  private inspect(definition: Workflow) {
    const { grant, source } = this.host
    const required: Permission[] = []
    for (const step of definition.steps) {
      const { effect, permission } = stepPolicy(step.action)
      if (effect !== 'read' && !grant.continuous || permission === 'document.inspect' && !grant.inspect ||
          effect === 'save' && !grant.canSave) return refuse('PERMISSION_DENIED')
      if (effect === 'settings') required.push('configWrite')
      if (effect === 'view') required.push('viewControl')
      if (effect === 'resource') required.push('workflowImages')
      if (effect === 'export') required.push('workflowExport')
    }
    const missing = missingPermissions(grant.permissions,required)
    if (missing.length) throw new Refusal('PERMISSION_DENIED',missing)
    return definition.steps.map(step => {
      const policy = stepPolicy(step.action)
      const { action, schemaVersion } = step
      if (policy.effect === 'resource' || policy.effect === 'export') resourceAction(this.host,step)
      else if (numberingStep(action)) this.host.config.planRule(action.split('.')[0],step.input)
      else if (action === 'document.save') {
        if (!source.writer?.save) return refuse('CAPABILITY_UNAVAILABLE')
      } else if (action === 'template.apply') this.template(step)
      else if (action === 'diagnostic.fix' || action === 'diagnostic.list') {
        if (!source.checking() || action === 'diagnostic.fix' && (!this.host.operations || !source.planner?.())) return refuse('CAPABILITY_UNAVAILABLE')
      } else if (action !== 'document.read' && action !== 'heading.outline') {
        const descriptor = grant.descriptor(action)
        if (!descriptor?.available) return refuse('CAPABILITY_UNAVAILABLE')
        const effect = policy.effect === 'write' ? 'buffer-write' : policy.effect
        if (descriptor.schemaVersion !== schemaVersion || descriptor.effect !== effect || descriptor.target !== policy.target ||
            descriptor.permissions.length !== 1 || descriptor.permissions[0] !== policy.permission) return refuse('VERSION_INCOMPATIBLE')
        const bound = !step.from ? {} : action === 'code.fold.block' ? { index: 0, block: '0'.repeat(64) } : { match: '0'.repeat(64) }
        if (!conforms(descriptor.inputSchema,{ ...step.input,...bound })) return refuse('VERSION_INCOMPATIBLE')
      }
      return { id: step.id, action, schemaVersion, ...policy }
    })
  }
  call(tool: Tool, args: Args) {
    try { return this.request(tool,args) } catch (error) {
      if (error instanceof Refusal) throw error
      return refuse(failure(error))
    }
  }
  private request(tool: Tool, args: Args) {
    const { grant, config, source } = this.host
    const library = new WorkflowLibrary(config)
    if (tool === 'inkchapter_get_workflow_status' || tool === 'inkchapter_cancel_workflow') {
      const job = this.jobs.get(args.clientId!)
      if (!job) return refuse('INVALID_REQUEST')
      if (tool === 'inkchapter_cancel_workflow') job.run.cancel()
      return this.status(job,args.offset)
    }
    if (tool === 'inkchapter_run_workflow') {
      const existing = this.jobs.get(args.clientId!)
      if (existing) return existing.planId === args.planId ? this.status(existing) : refuse('INVALID_REQUEST')
    }
    grant.snapshot(args)
    if (tool === 'inkchapter_get_workflow') {
      if (args.method === 'list' && !args.name && !args.definition) return library.list()
      if (args.method === 'bind' && !args.name && args.definition) {
        const definition = bindSkill(args.definition)
        return { status:'BOUND', definition, revision:workflowRevision(definition), steps:this.inspect(definition) }
      }
      if (args.method === 'validate' && !args.name && args.definition) {
        const definition = workflow(args.definition)
        return { status: 'VALID', revision: workflowRevision(definition), steps: this.inspect(definition) }
      }
      if (!args.name || args.definition || !['inspect','plan','export'].includes(args.method!)) return refuse('INVALID_REQUEST')
      const item = library.inspect(args.name)
      if (args.method === 'inspect') return item
      if (args.method === 'export') return { status:'EXPORTED',skill:exportSkill(item.definition) }
      const steps = this.inspect(item.definition)
      const { name, definition, revision, configVersion } = item
      const plan = this.plan = { planId: opaque(), name, definition, revision, configVersion,
        ref: { docId: args.docId!, version: args.version! }, generation: source.actions?.generation ?? 0,
        handoff: steps.some(row => row.effect !== 'read'), expiresAt: this.host.now() + 120000 }
      const { definition: _definition, ...preview } = plan
      return { ...preview, status: 'PLANNED', steps }
    }
    if (tool !== 'inkchapter_run_workflow') return refuse('INVALID_REQUEST')
    const plan = this.plan
    if (!plan || plan.planId !== args.planId || plan.ref.version !== args.version || plan.ref.docId !== args.docId ||
        this.host.now() >= plan.expiresAt || config.inspect().configVersion !== plan.configVersion ||
        library.inspect(plan.name).revision !== plan.revision || (source.actions?.generation ?? 0) !== plan.generation) return refuse('STALE_PLAN')
    if (this.busy) return refuse('TASK_BUSY')
    if (this.jobs.size >= 32) return refuse('LIMIT_EXCEEDED')
    if (plan.handoff && !args.ownerEpoch) return refuse('EDIT_OWNERSHIP_REQUIRED')
    const epoch = plan.handoff ? args.ownerEpoch : undefined
    this.host.check(epoch)
    this.inspect(plan.definition)
    this.plan = undefined
    const ref = { ...plan.ref }, files: Artifact[] = []
    const check = () => {
      if ((source.actions?.generation ?? 0) !== plan.generation || config.inspect().configVersion !== plan.configVersion) refuse('STALE_PLAN')
      grant.snapshot(ref)
      this.host.check(epoch)
    }
    const run = new WorkflowRun(plan.definition,{ check, failure, invoke: async (step,output,signal) => {
      try {
        if (stepPolicy(step.action).effect !== 'read' && !await this.host.clear()) return refuse('IME_ACTIVE')
        if (signal.aborted) return refuse('CANCELLED')
        check()
        const effect = stepPolicy(step.action).effect
        const result = effect === 'export' || effect === 'resource'
          ? await runResource(this.host,step,ref,epoch!,signal,check,files)
          : step.action === 'diagnostic.fix' ? await this.repair(ref,epoch,check,signal)
          : await this.invoke(plan,ref,step,output,epoch)
        this.host.record(step.action,result.followupError as Code | undefined ?? 'OK')
        return result
      } catch (error) { this.host.record(step.action,failure(error)); throw error }
    } })
    const job = this.current = { run, ref, files, revision: plan.revision, planId: plan.planId, clientId: args.clientId! }
    this.jobs.set(job.clientId,job)
    void run.start()
    return this.status(job)
  }
  private diagnostics(ref: Plan['ref']) {
    const counts = new Map<string,number>()
    let offset: number | null = 0, remaining = 0, automatic = 0
    do {
      const page = this.host.grant.call('inkchapter_get_diagnostics',{ ...ref, offset }) as {
        status: string; items: { code: string; repair?: string }[]; nextOffset: number | null
      }
      if (page.status !== 'verified') return refuse('STALE_DIAGNOSTICS')
      for (const { code, repair } of page.items) {
        if (repair === 'AUTO_SAFE') automatic++
        counts.set(code,(counts.get(code) ?? 0) + 1)
        remaining++
      }
      offset = page.nextOffset
    } while (offset !== null)
    this.host.grant.snapshot(ref)
    if (counts.size > 256) return refuse('LIMIT_EXCEEDED')
    const issues = Array.from(counts,([code,count]) => ({ code, count }))
    return { remaining, automatic, issues }
  }
  /** Never carry a source offset or an approval across batches. Each commit
   * produces a new version, and cancellation preserves the earlier receipts. */
  private async repair(ref:Plan['ref'],ownerEpoch:string | undefined,check:()=>void,signal:AbortSignal):Promise<StepResult> {
    const { operations,source } = this.host
    if (!operations || !source.planner?.()) return refuse('CAPABILITY_UNAVAILABLE')
    let state = this.diagnostics(ref), count = 0
    const receipt = (followupError?:Code):StepResult => ({ status:count ? 'BUFFER_VERIFIED' : 'UNCHANGED',count,
      remaining:state.remaining,issues:state.issues,followupError })
    try {
      for (let batch = 0; state.automatic; batch++) {
        if (batch >= 64) return receipt('LIMIT_EXCEEDED')
        if (batch) {
          await new Promise(resolve => setTimeout(resolve,0))
          if (signal.aborted) return receipt('CANCELLED')
          if (!await this.host.clear()) return receipt('IME_ACTIVE')
        }
        if (signal.aborted) return receipt('CANCELLED')
        check()
        const proposal = operations.call('inkchapter_propose_diagnostic_fixes',{ ...ref,mode:'safeBatch' }) as {
          proposalId:string; candidateHash:string }
        const { proposalId,candidateHash } = proposal
        try {
          const result = this.host.execute({ ...ref,ownerEpoch,proposalId,candidateHash })
          if (!result.bufferVerified) return refuse('READBACK_FAILED')
          ref.version = result.version
          count += result.selectedChanges
          if (result.reason) return { status:'BUFFER_VERIFIED',count,followupError:result.reason }
        } finally { operations.call('inkchapter_cancel_operation',{ proposalId }) }
        const previous = state.automatic
        try { state = this.diagnostics(ref) }
        catch (error) { return { status:'BUFFER_VERIFIED',count,followupError:failure(error) } }
        if (!state.automatic) break
        if (state.automatic >= previous) return receipt('STALE_DIAGNOSTICS')
      }
      return receipt()
    } catch (error) {
      if (!count) throw error
      return receipt(failure(error))
    }
  }
  private async invoke(plan: Plan, ref: Plan['ref'], step: Step, binding: StepResult['output'], ownerEpoch?: string): Promise<StepResult> {
    const { grant, source, operations } = this.host
    const { action, schemaVersion, input } = step
    const lease = grant.snapshot(ref)
    if (action === 'document.read') {
      if (lease.markdown.length > 524288) return refuse('LIMIT_EXCEEDED')
      const hash = createHash('sha256')
      let offset: number | null = 0, count = 0
      do {
        const page = grant.call('inkchapter_read_document',{ ...ref, offset }) as { markdown: string; nextOffset: number | null }
        hash.update(page.markdown)
        count += page.markdown.length
        offset = page.nextOffset
      } while (offset !== null)
      if (count !== lease.markdown.length) return refuse('READBACK_FAILED')
      return { status: 'READ', count, sha256: hash.digest('hex') }
    }
    if (action === 'heading.outline') {
      let count = 0, offset: number | null = 0
      do {
        const page = grant.call('inkchapter_get_outline',{ ...ref, offset }) as { items: unknown[]; nextOffset: number | null }
        count += page.items.length
        offset = page.nextOffset
      } while (offset !== null)
      return { status: 'READ', count }
    }
    if (numberingStep(action)) {
      const settings = { kind: action.split('.')[0], patch: input }
      const result = this.host.configure({ ...ref, ownerEpoch, operation: 'numbering', settings, configVersion: plan.configVersion })
      plan.configVersion = result.configVersion
      return { status: result.status, count: result.status === 'UNCHANGED' ? 0 : 1 }
    }
    if (action === 'template.apply') {
      const template = this.template(step)
      const result = this.host.configure({ ...ref, ownerEpoch, method: 'apply', name: String(input.name), configVersion: plan.configVersion })
      plan.configVersion = result.configVersion
      return { status: result.status, count: template.count }
    }
    if (action === 'document.save') {
      if (source.writer?.clean?.(lease)) return { status: 'DISK_UNCHANGED', count: 0 }
      const clientId = opaque()
      let result = this.host.save({ ...ref, clientId, ownerEpoch },false)
      for (let i = 0; result.status === 'SAVE_PENDING' && i < 200; i++) {
        await new Promise(resolve => setTimeout(resolve,50))
        try { result = this.host.save({ clientId },true) } catch { return refuse('OUTCOME_UNKNOWN') }
      }
      if (result.status !== 'DISK_VERIFIED') return refuse(result.status === 'DISK_UNCONFIRMED' ? 'DISK_UNCONFIRMED' : 'OUTCOME_UNKNOWN')
      return { status: result.status, count: 1, sha256: result.sha256, bytes: result.bytes }
    }
    if (action === 'diagnostic.list') {
      const { remaining,issues } = this.diagnostics(ref)
      return { status:'READ',count:remaining,remaining,issues }
    }
    const args = { ...ref, ownerEpoch, generation: plan.generation, capabilityId: action, schemaVersion, input: { ...input,...binding } }
    if (stepPolicy(action).effect === 'write') {
      if (!operations) return refuse('PERMISSION_DENIED')
      const proposal = operations.call('inkchapter_invoke_action',args) as { proposalId: string; candidateHash: string; status: string }
      if (proposal.status === 'UNCHANGED') return { status: 'UNCHANGED', count: 0 }
      try {
        const stable = isObjectWrite(action) ? this.host.config.pinSourcePreferences('object') :
          isHeadingWrite(action) && this.host.config.pinSourcePreferences()
        const result = this.host.execute({ ...ref, ownerEpoch, proposalId: proposal.proposalId, candidateHash: proposal.candidateHash })
        if (!result.bufferVerified) return refuse('READBACK_FAILED')
        ref.version = result.version
        const receipt = { status: 'BUFFER_VERIFIED', count: result.selectedChanges }
        if (result.reason) return { ...receipt, followupError: result.reason }
        if (stable) {
          try {
            const version = this.host.config.inspect().configVersion
            if (version !== plan.configVersion && !stable()) return { ...receipt, followupError: 'STALE_PLAN' }
            plan.configVersion = version
          } catch { return { ...receipt, followupError: 'OUTCOME_UNKNOWN' } }
        }
        return receipt
      } finally { operations.call('inkchapter_cancel_operation',{ proposalId: proposal.proposalId }) }
    }
    if (stepPolicy(action).effect === 'view') {
      const { result } = this.host.view(args) as { result: { matched?: boolean; folded: boolean | number } }
      return { status: result.matched === false ? 'UNCHANGED' : 'VIEW_VERIFIED', count: Number(result.folded) }
    }
    const page = grant.call('inkchapter_invoke_action',args)
    if (!('result' in page) || !record(page.result)) return refuse('READBACK_FAILED')
    const { lines, index, block, total, blocks, items } = page.result
    if (action === 'code.copy') {
      if (typeof lines !== 'number' || typeof index !== 'number' || typeof block !== 'string') return refuse('READBACK_FAILED')
      return { status: 'READ', count: lines, output: { index, block } }
    }
    const match = action.endsWith('.check') && Array.isArray(items) && items[0]?.match
    const count = total ?? blocks
    if (typeof count !== 'number') return refuse('READBACK_FAILED')
    return { status: 'READ', count, ...(typeof match === 'string' && { output: { match } }) }
  }
}
