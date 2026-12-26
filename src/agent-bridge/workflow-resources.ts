import type { Step } from '../core/workflow'
import type { StepResult } from '../core/workflow-run'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import { Refusal, type DocumentGrant, type SourcePort } from './document'
import { isNumbered, nativeFormats, numberedFormat, type Format, type Transfer } from './protocol'
import type { TaskContext } from './tasks'

export type Artifact = { step: string; bytes: number; sha256: string; relative?: string; format?: Format }
export interface ResourceHost {
  source: SourcePort; grant: DocumentGrant
  clear(): Promise<boolean>
  authorize(scope: 'resource.transfer' | 'export.create'): void
  commitImage(epoch: string, lease: SourceLease, baseline: string, next: string, verify: () => void): string
}
export function resourceAction(host: ResourceHost, step: Step) {
  const { services, writer } = host.source
  const image = step.action === 'image.convert'
  if (!host.grant.continuous || !host.grant.permissions.includes(image ? 'workflowImages' : 'workflowExport')) throw new Refusal('PERMISSION_DENIED')
  host.authorize(image ? 'resource.transfer' : 'export.create')
  if (!services || !writer) throw new Refusal('CAPABILITY_UNAVAILABLE')
  const action = image ? step.input.mode as Transfer : undefined
  const format = numberedFormat(step.action) ?? nativeFormats.find(f => step.action === 'export.' + f)
  if (image ? !['embed','extract','relative'].includes(action!) || !services.actions().includes(action!) :
    !format || !services.formats().includes(format)) throw new Refusal('CAPABILITY_UNAVAILABLE')
  return { action, format, services, writer }
}

function matchesExport(format: Format, relative: string) {
  if (isNumbered(format)) return /^InkChapter-[a-f0-9]{12}-(heading|object)\.md$/.test(relative) && relative.endsWith('-' + format.slice(0,-3) + '.md')
  return /^InkChapter-[a-f0-9]{12}\/document(?:-\d{3}\.png|\.(docx|pdf|html|png))$/.test(relative) && relative.endsWith('.' + format)
}

/** Reuse the reviewed converter and exporters. No client-supplied path, picker or approval callback. */
export async function runResource(host: ResourceHost, step: Step, ref: { docId: string; version: string }, epoch: string,
  signal: AbortSignal, current: () => void, files: Artifact[]): Promise<StepResult> {
  const { action, format, services, writer } = resourceAction(host,step)
  const lease = host.grant.snapshot(ref), baseline = writer.baseline(lease)
  const check = () => {
    if (signal.aborted) throw new Refusal('CANCELLED')
    current()
    const active = resourceAction(host,step)
    if (active.services !== services || active.writer !== writer) throw new Refusal('STALE_PLAN')
    if (writer.baseline(lease) !== baseline) throw new Refusal('SOURCE_DISK_CONFLICT')
  }
  const indices: number[] = []
  if (!isNumbered(format)) for (const [i,row] of services.inspect(lease).entries()) {
    if (row.kind === 'remote' && row.status === 'remote_unchecked') continue
    if (row.status !== 'inline' && row.status !== 'present') throw new Refusal('TARGET_UNSAFE')
    if (action && (action === 'extract') === (row.status === 'inline')) indices.push(i)
  }
  check()
  if (action && !indices.length) return { status: 'UNCHANGED', count: 0 }
  if (indices.length > 24) throw new Refusal('LIMIT_EXCEEDED')
  const plan = services.plan(format ? { format } : { action },lease,indices)
  const start = files.length
  let pending = false, committed = false, unchanged = false
  const beforeEffect = async () => {
    check()
    if (!await host.clear()) throw new Refusal('IME_ACTIVE')
    check()
  }
  const ctx: TaskContext = {
    lease, signal, check, beforeEffect, progress: () => check(),
    effect() { check(); pending = true },
    verified(output) {
      if (action && output.result === 'UNCHANGED') { unchanged = true; return }
      const { bytes, sha256, relative } = output
      if (output.result !== 'FILE_VERIFIED' || !bytes || !Number.isSafeInteger(bytes) || bytes < 0 || !sha256 || !/^[a-f0-9]{64}$/.test(sha256)) throw new Refusal('OUTCOME_UNKNOWN')
      if (format && (!relative || !matchesExport(format,relative) || format !== 'png' && files.length !== start)) throw new Refusal('OUTCOME_UNKNOWN')
      files.push({ step: step.id, bytes, sha256, ...(format && { format, relative }) })
      pending = false
    },
    async commit(next,verify) {
      if (!action || committed || next === lease.markdown) throw new Refusal('INVALID_REQUEST')
      await beforeEffect()
      verify(); check()
      ref.version = host.commitImage(epoch,lease,baseline,next,verify)
      committed = true
    },
  }
  try {
    if (format || action === 'extract') {
      if (!plan.configure) throw new Refusal('CAPABILITY_UNAVAILABLE')
      await plan.configure('directory',1,ctx)
    }
    check()
    if (!plan.preview().canRun) throw new Refusal('CAPABILITY_UNAVAILABLE')
    await plan.run(ctx)
    if (pending || (format ? files.length === start : !committed && !unchanged)) throw new Refusal('OUTCOME_UNKNOWN')
    if (format) return { status: 'FILE_VERIFIED', count: files.length - start }
    return { status: committed ? 'BUFFER_VERIFIED' : 'UNCHANGED', count: committed ? indices.length : 0 }
  } catch (error) {
    if (pending) throw new Refusal('OUTCOME_UNKNOWN')
    if (files.length !== start) return { status: 'PARTIAL', count: files.length - start,
      followupError: error instanceof Refusal ? error.code : 'TASK_FAILED' }
    if (!(error instanceof Refusal)) check()
    throw error
  }
}
