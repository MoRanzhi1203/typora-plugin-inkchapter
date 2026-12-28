import { conforms } from './contract-schema'
import type { Shape } from './contract-schema'

export type Effect = 'read' | 'view' | 'buffer-write' | 'save' | 'resource-write' | 'config-write' | 'module-change' | 'dev-change'
export interface Contract {
  readonly id: string
  readonly title: string
  readonly description: string
  readonly schemaVersion: number
  readonly inputSchema: Shape
  readonly outputSchema: Shape
  readonly permissions: readonly string[]
  readonly target: 'document' | 'window' | 'library' | 'workspace' | 'installation' | 'user'
  readonly effect: Effect
  readonly editOwnership: 'none' | 'document-exclusive'
  readonly idempotency: 'read-only' | 'request-key' | 'none'
  readonly preview: boolean
  readonly rollback: 'none' | 'undo' | 'restore' | 'inverse'
}
export type Descriptor = Contract & { readonly moduleId: string; readonly moduleVersion: string; readonly dependencies: readonly string[] }
export type Access = (action: Descriptor) => boolean
export type Input = Record<string, unknown>
/** Private transaction companion. Never included in an action result or serialized to clients. */
export interface SourceEffect {
  readonly proof: string
  readonly properties?: { readonly next:string; apply(write:()=>void):void }
  readonly body?: import('../infrastructure/reviewed-object-body').ReviewedBody
  readonly ledger?: { added:number; updated:number; removed:number }
  readonly adoptions?: readonly number[]
  readonly caption?: { kind: 'table' | 'code'; ordinal: number; line: number; before: string; after: string }
  current(): boolean
  verified(next: string, connected?: () => boolean): boolean
}
export interface ImageValidation { format: string; bytes: number; width: number; height: number; sha256: string }
export interface ActionSource {
  /** Internal comparison key, supplied only to the saved-path binding after explicit disclosure consent. */
  readonly documentKey?: string
  /** Per-grant, per-revision scope for opaque object handles. */
  readonly objectHandles?: WeakMap<object,string>
  /** Resolve an opaque, session-local handle against the exact checked snapshot. */
  readonly missingName?: (id: string, kind: 'table' | 'code', title: string) => number
  readonly diagnosticIndex?: (handle: string, snapshot: object) => number
  readonly validatedImage?: ImageValidation
  readonly imageFacts?: () => readonly { line: number; kind: string; syntax: string; status: string; bytes?: number }[]
  readonly stage?: (effect: SourceEffect) => void
  readonly markdown: string
  readonly sections: readonly { sectionId: string; parentId: string | null; level: number; title: string; line: number; start: number }[]
}
export type Failure = 'PROTECTED_SOURCE' | 'LIMIT_EXCEEDED' | 'CAPABILITY_UNAVAILABLE' | 'INVALID_REQUEST' | 'PERMISSION_DENIED' | 'STALE_PLAN' | 'VERSION_INCOMPATIBLE' | 'READBACK_FAILED'
export class CapabilityError extends Error {
  readonly code: Failure
  constructor(code: Failure) { super(code); this.code = code }
}
export interface Binding {
  contract: Contract
  ready(): boolean
  execute(input: Input, source?: ActionSource): Input
}
interface Owner { id: string; version: string; required: Readonly<Record<string,string>> }
interface Entry { descriptor: Descriptor; ready(): boolean; execute: Binding['execute'] }
function freeze<T>(data: T): T {
  if (data && typeof data === 'object') {
    for (const child of Object.values(data)) freeze(child)
    Object.freeze(data)
  }
  return data
}
function fail(code: Failure): never { throw new CapabilityError(code) }

/** Per renderer. Activations publish a complete batch or nothing; no callable escapes discovery. */
export class CapabilityRegistry {
  private entries = new Map<string,Entry>()
  private revision = 1
  get generation() { return this.revision }
  // A provider with no public actions can change the readiness of its consumers.
  invalidate() { this.revision++ }

  bind(owner: Owner, bindings: readonly Binding[], signal: AbortSignal) {
    if (signal.aborted) return fail('CAPABILITY_UNAVAILABLE')
    const batch = new Map<string,Entry>()
    for (const { contract, ready, execute } of bindings) {
      const { id, effect, permissions, schemaVersion } = contract
      if (!/^[a-z][a-z0-9-]*(?:[.][a-z][a-z0-9-]*)+$/.test(id) || id.length > 96 || this.entries.has(id) || batch.has(id) ||
          !Number.isSafeInteger(schemaVersion) || schemaVersion < 1 || !permissions.length || typeof ready !== 'function' ||
          typeof execute !== 'function' || (effect === 'read') !== (contract.idempotency === 'read-only') ||
          (effect === 'buffer-write' || effect === 'save') && contract.editOwnership !== 'document-exclusive') return fail('INVALID_REQUEST')
      const descriptor: Descriptor = freeze({ ...contract, moduleId: owner.id, moduleVersion: owner.version, dependencies: Object.keys(owner.required) })
      batch.set(id, { descriptor, ready: () => !signal.aborted && ready(), execute })
    }
    if (!batch.size) return () => {}
    for (const [id, entry] of batch) this.entries.set(id, entry)
    this.revision++
    const release = () => {
      signal.removeEventListener('abort',release)
      let changed = false
      for (const [id, entry] of batch) if (this.entries.get(id) === entry) { this.entries.delete(id); changed = true }
      if (changed) this.revision++
    }
    signal.addEventListener('abort',release,{ once: true })
    return release
  }

  discover(allow: Access) {
    const result = []
    for (const { descriptor, ready } of this.entries.values()) {
      if (!allow(descriptor)) continue
      let available = false
      try { available = ready() } catch { /* service not initialized */ }
      result.push({ ...descriptor, available })
    }
    return { generation: this.generation, items: result }
  }

  private resolve(id: string, schemaVersion: number, generation: number, input: Input, allow: Access) {
    if (this.generation !== generation) return fail('STALE_PLAN')
    const entry = this.entries.get(id)
    if (!entry) return fail('CAPABILITY_UNAVAILABLE')
    const action = entry.descriptor
    if (action.schemaVersion !== schemaVersion) return fail('VERSION_INCOMPATIBLE')
    if (!allow(action)) return fail('PERMISSION_DENIED')
    if (!conforms(action.inputSchema,input)) return fail('INVALID_REQUEST')
    let ready = false
    try { ready = entry.ready() } catch { /* fail closed */ }
    if (!ready || this.entries.get(id) !== entry) return fail('CAPABILITY_UNAVAILABLE')
    if (this.generation !== generation) return fail('STALE_PLAN')
    return entry
  }

  // Gate asynchronous reads before I/O. Invocation repeats the full check after I/O.
  checkRead(id: string, schemaVersion: number, generation: number, input: Input, allow: Access) {
    this.resolve(id,schemaVersion,generation,input,a => a.effect === 'read' && a.editOwnership === 'none' && allow(a))
  }

  invoke(id: string, schemaVersion: number, generation: number, input: Input, allow: Access, source?: ActionSource) {
    const entry = this.resolve(id,schemaVersion,generation,input,allow), action = entry.descriptor
    const result = entry.execute(input, source)
    if (this.generation !== generation || this.entries.get(id) !== entry) return fail('STALE_PLAN')
    if (!conforms(action.outputSchema,result)) return fail('READBACK_FAILED')
    return result
  }
}
