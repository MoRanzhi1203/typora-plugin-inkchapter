import { stepPolicy, workflow, type Step, type Workflow } from './workflow'

/** Opaque output handles are available only inside this run. Never echo document text or credentials. */
type Issues = { code: string; count: number }[]
export interface StepResult {
  status: string; count: number; remaining?: number; issues?: Issues; followupError?: string; sha256?: string; bytes?: number
  output?: { index: number; block: string } | { match: string }
}
type RunStatus = 'RUNNING' | 'CANCELLING' | 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'CANCELLED' | 'UNCERTAIN'
type StepState = { id: string; status: string; completed: number; count?: number; remaining?: number;
  reason?: string; issues?: Issues; sha256?: string; bytes?: number }
export interface WorkflowPort {
  check(): void
  invoke(step: Step, binding: StepResult['output'], signal: AbortSignal): Promise<StepResult>
  failure(error: unknown): string
}
const delay = () => new Promise<void>(resolve => setTimeout(resolve,0))

/** One bounded run. The host supplies a live authorization check for each dispatch.
 * Cancellation never erases a receipt for a write already committed by the host. */
export class WorkflowRun {
  private readonly definition: Workflow
  private readonly controller = new AbortController()
  private readonly results = new Map<string,StepResult>()
  private readonly rows: StepState[]
  private state: RunStatus = 'RUNNING'
  private reason?: string
  private started = false
  constructor(definition: unknown, private readonly port: WorkflowPort) {
    this.definition = workflow(definition)
    this.rows = this.definition.steps.map(({ id }) => ({ id, status: 'NOT_STARTED', completed: 0 }))
  }
  get busy() { return this.state === 'RUNNING' || this.state === 'CANCELLING' }
  cancel() {
    if (this.busy) { this.state = 'CANCELLING'; this.controller.abort() }
    return this.snapshot()
  }
  snapshot() {
    // Keep only the latest breakdown; earlier rows retain their totals within the IPC frame budget.
    const latest = this.rows.reduce((last,row) => row.issues ? row : last,undefined as StepState | undefined)
    const steps = this.rows.map(row => ({ ...row, issues: row === latest ? row.issues?.map(issue => ({ ...issue })) : undefined }))
    return { status: this.state, reason: this.reason, steps }
  }
  private async one(i: number) {
    const step = this.definition.steps[i], row = this.rows[i], signal = this.controller.signal
    if (signal.aborted) return
    try {
      this.port.check()
      if (step.when) {
        const previous = this.results.get(step.when.step)
        if (!previous || (step.when.count === 'positive') !== (previous.count > 0)) { row.status = 'SKIPPED'; return }
      }
      const binding = step.from ? this.results.get(step.from)?.output : undefined
      if (step.from && !binding) { row.status = 'FAILED'; row.reason = 'NEEDS_PARAMETER'; return }
      for (let k = 0; k < (step.repeat ?? 1); k++) {
        if (k) await delay()
        if (signal.aborted) return
        this.port.check()
        row.status = 'RUNNING'
        const result = await this.port.invoke(step,binding,signal)
        const { status, count, remaining, issues, sha256, bytes } = result
        Object.assign(row,{ status, count, remaining, issues, sha256, bytes })
        row.completed++
        if (result.followupError) { row.reason = result.followupError; return }
        // Publish a binding only after the entire step finishes successfully.
        if (k + 1 === (step.repeat ?? 1)) this.results.set(step.id,result)
      }
    } catch (error) {
      row.reason = this.port.failure(error)
      row.status = ['OUTCOME_UNKNOWN','READBACK_FAILED','DISK_UNCONFIRMED'].includes(row.reason) ? 'UNCERTAIN' :
        row.reason === 'CANCELLED' ? 'CANCELLED' : 'FAILED'
    }
  }
  async start() {
    if (this.started) return this.snapshot()
    this.started = true
    const steps = this.definition.steps
    try {
      for (let i = 0; i < steps.length;) {
        await delay()
        if (this.controller.signal.aborted) break
        const block = steps[i].parallel
        let end = i + 1
        while (block && end < steps.length && steps[end].parallel === block) end++
        await Promise.all(steps.slice(i,end).map((_,j) => this.one(i+j)))
        for (; i < end; i++) {
          const { reason } = this.rows[i]
          if (!reason) continue
          this.reason ??= reason
          if (steps[i].onFailure !== 'continue' || stepPolicy(steps[i].action).effect !== 'read' ||
              !['CAPABILITY_UNAVAILABLE','STALE_DIAGNOSTICS'].includes(reason)) return this.finish()
        }
      }
    } catch (error) { this.reason = this.port.failure(error) }
    return this.finish()
  }
  private finish() {
    this.state = this.rows.some(r => r.status === 'UNCERTAIN' || ['OUTCOME_UNKNOWN','READBACK_FAILED','DISK_UNCONFIRMED'].includes(r.reason ?? '')) ? 'UNCERTAIN'
      : this.controller.signal.aborted ? 'CANCELLED' : !this.reason ? 'COMPLETED'
      : this.rows.some(r => r.completed > 0) ? 'PARTIAL' : 'FAILED'
    this.results.clear()
    return this.snapshot()
  }
}
