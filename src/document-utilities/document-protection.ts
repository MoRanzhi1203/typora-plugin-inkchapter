import * as path from 'path'
import type { FileVersion, VersionState } from '../core/document-version'
import { sameDisk } from '../core/document-version'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import { documentWatchStats, watchDocument } from '../infrastructure/document-file-watch'
import { describe, digest, documentId } from '../infrastructure/document-version-io'
import type { DiskObservation, SourceDiskGuard } from '../infrastructure/source-disk-guard'
import { DocumentRecoveryStore, SnapshotWriteFailure, type RecoveryEntry, type Source } from '../infrastructure/document-recovery-store'
import { DisposableStore } from '../utils/disposable-store'

export interface ProtectionHost {
  read(): SourceLease
  writable(owner?: () => boolean): boolean
  commit(lease: SourceLease, next: string, validate: () => boolean, owner?: () => boolean): void
  invalidate(): void
  notify(): void
  refresh(): void
}
export interface ResolutionPlan {
  lease: SourceLease; disk: FileVersion; epoch: number; entry: RecoveryEntry; next: string; ids: Set<string>; owner?: () => boolean
}
export type ProtectionStatus = VersionState | 'protecting' | 'failed' | 'overwritten' | 'recoverable' | 'pending-save' | 'resolved'

/** M10 session coordinator. The guard owns Base and reads; the existing lease owns Local. */
export class DocumentProtection {
  private readonly lifetime = new DisposableStore()
  private unwatch?: () => void
  private retry?: ReturnType<typeof setTimeout>
  private writing?: { count: number; truncated: boolean; timeout: ReturnType<typeof setTimeout> }
  private pruneTimer?: ReturnType<typeof setTimeout>
  private epoch = 0
  private ticket = 0
  private file = ''
  private stopped = false
  private monitoring = false
  private latest?: RecoveryEntry
  private fingerprint = ''
  private stale = false
  private failed = false
  unverified: Source[] = []
  private notify() {
    // Foreground rendering must never interrupt a capture or change a transaction outcome.
    try { this.host.notify() } catch { /* the hub also reads the authoritative status on demand */ }
  }
  private historic?: RecoveryEntry
  private verified = false
  private cleanUpdate = false
  get revision() { return this.epoch }
  get recovery() { return this.historic ?? this.latest }
  get backedUp() { return !this.failed && this.verified && !this.stale }
  get failure() { return this.failed }
  get changed() { return this.stale }
  get session() { return this.ticket }
  private blocked = false
  private pending?: { sha: string; previous: FileVersion; ids: Set<string> }
  private processing = false
  private lastSignal = 0
  private cleanupRunning = false
  readonly times = { signal: 0, read: 0, commit: 0, save: 0, captures: 0 }
  status: ProtectionStatus = 'normal'
  constructor(readonly guard: SourceDiskGuard, readonly store: DocumentRecoveryStore, private host: ProtectionHost) {
    this.lifetime.add(guard.connect(change => this.observe(change), file => this.refuses(file)))
  }
  get active() { return this.latest }
  get currentFile() { return this.file }
  get warning() { return this.blocked || (!!this.file && !this.monitoring) }
  get watcherFailed() { return !!this.file && !this.monitoring }
  get resources() {
    return { ...documentWatchStats(this.file), timers: Number(!!this.retry) + Number(!!this.pruneTimer) + Number(!!this.writing),
      tasks: Number(this.processing) + Number(this.cleanupRunning), ...this.guard.metrics, ...this.times }
  }
  private refuses(file: string) {
    return this.stopped || !this.file || documentId(file) !== documentId(this.file) || this.blocked
  }
  hasRecovery(file: string): boolean {
    try {
      const found = this.store.list(documentId(file))
      return !!(found.damaged || found.interrupted || found.entries.some(e => !e.resolved))
    } catch { return true }
  }
  private change(status: ProtectionStatus) {
    if (status === 'failed') this.failed = true
    if (this.status !== status) { this.status = status; this.notify() }
  }
  private block() {
    if (!this.blocked) { this.blocked = true; this.epoch++; this.host.invalidate() }
  }
  detach() {
    this.ticket++; this.epoch++
    clearTimeout(this.writing?.timeout); this.writing = undefined
    this.unwatch?.(); this.unwatch = undefined
    clearTimeout(this.retry); this.retry = undefined
    this.file = ''; this.latest = this.pending = undefined
    this.blocked = this.monitoring = false
    this.fingerprint = ''; this.status = 'normal'
    this.unverified = []
    this.stale = this.failed = this.verified = this.cleanUpdate = false; this.historic = undefined
    this.guard.release()
    this.notify()
  }
  dispose() {
    if (this.stopped) return
    this.stopped = true
    clearTimeout(this.pruneTimer); this.pruneTimer = undefined
    this.detach(); this.lifetime.dispose()
  }
  bind(file: string, local: string) {
    if (this.stopped || !path.isAbsolute(file)) return
    this.detach()
    this.file = file
    const ticket = this.ticket
    this.monitoring = true
    this.unwatch = watchDocument(file, kind => {
      if (this.ticket !== ticket) return
      this.times.signal = Date.now()
      this.monitoring = kind !== 'error'
      if (kind === 'error' || kind === 'ready') this.notify()
      // Leading-edge capture. The trailing read reconciles rename bursts and partial writes.
      if (!this.retry || this.times.signal - this.lastSignal > 4) { this.lastSignal = this.times.signal; this.check(true) }
      this.schedule(ticket, 35, 2)
    })
    this.guard.open(file,local)
    try {
      const found = this.store.list(documentId(file))
      this.latest = found.entries.find(e => !e.resolved)
      if (found.interrupted || found.damaged || this.latest) {
        this.block()
        this.change(found.interrupted || found.damaged ? 'failed' : this.guard.base ? 'recoverable' : 'conflict')
      }
    } catch { this.block(); this.change('failed') }
    if (!this.guard.base) this.schedule(ticket, 40, 2)
  }
  private schedule(ticket: number, ms: number, left: number) {
    if (ticket !== this.ticket || this.retry) return
    this.retry = setTimeout(() => {
      this.retry = undefined
      if (this.ticket !== ticket) return
      this.check(false, false, true)
      if (left && ['missing','unknown'].includes(this.status)) this.schedule(ticket,ms*3,left-1)
    },ms)
  }
  edited() {
    if (!this.blocked && this.status !== 'dirty') this.status = 'dirty'
    if (!this.stale) { this.stale = true; this.epoch++; this.notify() }
  }
  /** Native saves are still cancelable at command entry; file:will-save is notification only.
   * A confirmed recovery authorizes exactly its result against the reviewed disk. */
  allowsNativeSave(lease: SourceLease): boolean {
    if (!this.matches(lease) || this.processing) return false
    const observation = this.guard.inspect(lease.key, lease.markdown)
    this.observe(observation)
    if (!this.matches(lease)) return false
    if (!this.blocked) return observation.state === 'normal' || observation.state === 'dirty'
    return !this.failed && !!this.pending && !!observation.disk &&
      sameDisk(this.pending.previous, observation.disk.version) &&
      this.pending.sha === describe(lease.markdown).text
  }
  beforeSave(lease: SourceLease) {
    this.times.save = Date.now()
    if (!this.matches(lease)) return false
    this.observe(this.guard.inspect(lease.key, lease.markdown))
    this.schedule(this.ticket, 90, 1)
    return !this.blocked
  }
  private matches(lease: SourceLease) {
    return !!this.file && !this.stopped && documentId(this.file) === documentId(lease.key)
  }
  revalidate(retry = false) {
    if (!this.file || this.stopped || this.processing) return false
    if (retry) {
      // A new successful write cannot repair an interrupted or damaged older record.
      try {
        const records = this.store.list(documentId(this.file))
        if (records.damaged || records.interrupted) throw Error('INCOMPLETE_RECORD')
        for (const entry of records.entries) if (!entry.resolved) this.store.verify(entry)
      } catch { this.block(); this.change('failed'); return false }
      this.fingerprint = ''
    }
    if (!this.check(false,retry)) return false
    const entry = this.recovery
    if (entry && this.blocked) {
      try {
        this.store.verify(entry)
        this.verified = true
      } catch { this.verified = false; this.change('failed') }
      this.notify()
    }
    return true
  }
  /** The native writer can truncate an existing file during our scheduled
   * readback. Wait for this particular save batch, never for a guessed write
   * duration. A stuck writer must not suppress an external deletion forever. */
  trackNativeSave(result: Promise<unknown>) {
    if (!this.file || this.stopped) return
    const settle = () => {
      if (this.writing !== batch) return
      this.writing = undefined
      clearTimeout(batch.timeout)
      if (batch.truncated) this.check()
    }
    const batch = this.writing ??= { count: 0, truncated: false, timeout: setTimeout(settle, 3000) }
    batch.count++
    const done = () => { if (--batch.count === 0) settle() }
    void result.then(done, done)
  }
  check(leadingWatch = false, retry = false, scheduled = false) {
    if (!this.file || this.processing || this.stopped) return
    const ticket = this.ticket
    let live: SourceLease
    try { live = this.host.read() } catch { return }
    if (ticket !== this.ticket || !this.matches(live)) return
    const observation = this.guard.inspect(live.key, live.markdown)
    // Native saves can truncate before writing. Recheck empty/unavailable signals on the trailing edge;
    // never defer a non-empty outside version or a pre-write decision.
    if (leadingWatch && (!observation.disk || (!observation.disk.version.size && observation.base?.version.size))) return
    // Once a replacement is backed up, a transient open/truncate must not
    // displace it with a local-only row. Keep the veto and review the disk
    // again at settlement (or the bounded timeout). A different empty file,
    // changed draft or explicit check still goes through immediately.
    if (scheduled && this.writing && !observation.disk?.version.size) {
      const prior = this.latest?.record
      const protectedDraft = this.blocked && this.backedUp && !this.pending && prior?.parts.disk?.size &&
        prior.parts.local?.sha === digest(live.markdown)
      const physical = observation.disk?.version.physical
      if ((protectedDraft && (!physical || physical === prior?.physical)) ||
          (observation.base?.version.size && physical === observation.base.version.physical)) {
        this.writing.truncated = true
        return
      }
    }
    const batch = this.writing, prior = this.latest
    this.observe(observation,retry)
    // A synchronous recovery commit can span another external write. The
    // native writer may win before the next queued watch event. Sample once
    // on this stack, only after a new capture; never chase a stream of edits.
    if (batch && this.writing === batch && ticket === this.ticket && this.latest !== prior &&
        this.latest && !this.failed && observation.disk && this.matches(live)) {
      const next = this.guard.inspect(live.key, live.markdown)
      if (next.disk?.version.size && !sameDisk(observation.disk.version, next.disk.version)) {
        this.observe(next)
      }
    }
    return true
  }
  private context(lease: SourceLease) {
    return { document: documentId(lease.key), name: path.basename(lease.key), session: digest(lease.renderer + ':' + lease.generation),
      generation: lease.generation, revision: lease.revision }
  }
  private observe(change: DiskObservation, retry = false) {
    if (!this.file || this.processing || documentId(this.file) !== documentId(change.file)) return
    const {state,disk,base} = change
    this.times.read = this.guard.metrics.lastRead
    const normal = state === 'normal' || state === 'dirty'
    if (!this.blocked && normal) { this.stale = false; this.change(state); return }
    this.processing = true
    try {
      const lease = this.host.read()
      if (!this.matches(lease)) return
      if (this.pending && !disk) this.pending = undefined
      if (this.pending && disk) {
        if (disk.version.text === this.pending.sha && describe(lease.markdown).text === disk.version.text) {
          this.finish(lease,disk.version,this.pending.ids)
          return
        }
        if (sameDisk(disk.version,this.pending.previous) && describe(lease.markdown).text === this.pending.sha) return
        this.pending = undefined
      }
      // An already synchronized restart remains blocked, without generating another history row.
      if (normal && this.latest && !this.fingerprint && this.status === 'recoverable' && !this.stale) return
      const fingerprint = [state,disk?.version.physical,disk?.version.sha,digest(lease.markdown)].join(':')
      const wasStale = this.stale
      this.stale = false
      if (this.fingerprint === fingerprint) { if (wasStale) this.notify(); return }
      const prior = this.latest
      if (prior && disk && state!=='identity' && state!=='unknown' && state!=='unverified' &&
          disk.version.text === describe(lease.markdown).text && this.blocked && !this.failed) {
        const outside = prior.record.parts.disk
        if (outside && outside.sha === disk.version.sha && this.cleanUpdate && base && prior.record.parts.local?.text === base.version.text) {
          // Only a clean, verified external refresh can settle without an explicit conflict decision.
          this.store.verify(prior)
          this.finish(lease,disk.version,new Set([prior.record.id]),false)
          return
        }
        if (outside && prior.record.parts.local?.text === disk.version.text && outside.sha !== disk.version.sha) {
          this.store.verify(prior)
          this.historic = prior; this.verified = true; this.cleanUpdate = false
          this.fingerprint = fingerprint; this.epoch++
          this.change('overwritten')
          return
        }
        if (outside && outside.sha === disk.version.sha) {
          this.store.verify(prior)
          this.historic = prior; this.verified = true; this.fingerprint = fingerprint; this.epoch++
          this.change('recoverable')
          return
        }
      }
      this.cleanUpdate = !this.blocked && state === 'external'
      this.historic = undefined; this.verified = false
      this.block()
      this.epoch++
      this.change('protecting')
      this.latest = this.store.capture(this.context(lease), { base: base?.bytes, local: lease.markdown, disk: disk?.bytes }, disk?.version, this.latest, !!this.writing)
      this.verified = true
      this.times.commit = Date.now(); this.times.captures++
      this.fingerprint = fingerprint
      if (retry) { this.failed = false; this.unverified = [] }
      this.change(this.failed ? 'failed' : state === 'synchronized' || state === 'normal' ? 'recoverable' : state === 'dirty' ? 'conflict' : state)
    } catch (error) {
      this.unverified = error instanceof SnapshotWriteFailure ? error.unverified : []
      this.block(); this.change('failed')
    }
    finally { this.processing = false }
  }

  /** A resolution is local to one document generation. Never use an old record name as a target path. */
  preview() {
    const lease = this.host.read()
    if (!this.matches(lease)) throw Error('SOURCE_UNBOUND')
    const disk = this.guard.sample(lease.key)
    return { lease, disk, epoch: this.epoch }
  }
  prepare(preview: ReturnType<DocumentProtection['preview']>, next: string, selected?: RecoveryEntry, owner?: () => boolean): ResolutionPlan {
    const { lease, disk, epoch } = preview
    if (this.failed || !this.live(lease,epoch,disk.version,owner) || !describe(next).text) throw Error('STALE_SOURCE')
    const records = this.store.list(documentId(lease.key))
    if (records.damaged || records.interrupted) throw Error('INCOMPLETE_RECORD')
    const context = this.context(lease)
    const selectedId = selected?.record.document === context.document && !selected.resolved ? selected.record.id : undefined
    if (selectedId && !records.entries.some(e=>!e.resolved && e.record.id === selectedId)) throw Error('RECOVERY_CHANGED')
    let entry: RecoveryEntry
    try {
      entry = this.store.capture(context, { base: this.guard.baseBytes, before: lease.markdown,
        local: lease.markdown, disk: disk.bytes, result: next },disk.version,this.latest)
    } catch (error) {
      this.unverified = error instanceof SnapshotWriteFailure ? error.unverified : []
      this.block(); this.change('failed'); throw error
    }
    this.block()
    this.historic = undefined; this.verified = true; this.fingerprint = ''
    this.latest = entry
    this.change('conflict')
    // Blocking invalidates every earlier asynchronous edit, including leases created by the preview.
    const current = this.host.read()
    if (current.key !== lease.key || current.root !== lease.root || current.editor !== lease.editor ||
        current.renderer !== lease.renderer || current.generation !== lease.generation || current.markdown !== lease.markdown) throw Error('STALE_SOURCE')
    return { lease: current, disk: disk.version, epoch: ++this.epoch, entry, next, owner,
      ids: new Set([...records.entries.filter(e=>!e.resolved &&
        (e.record.session === context.session || e.record.id === selectedId)).map(e=>e.record.id),entry.record.id]) }
  }
  private live(lease: SourceLease, epoch: number, disk: FileVersion, owner?: () => boolean) {
    if (!this.matches(lease) || (owner && !owner()) || !this.host.writable(owner) || epoch !== this.epoch) return false
    const now = this.host.read()
    return now.renderer === lease.renderer && now.generation === lease.generation && now.key === lease.key &&
      now.editor === lease.editor && now.root === lease.root && now.revision === lease.revision && now.markdown === lease.markdown &&
      sameDisk(disk,this.guard.sample(now.key).version)
  }
  apply(plan: ResolutionPlan): 'resolved' | 'pending-save' | 'remaining' {
    const { lease, epoch, disk, entry, next, ids, owner } = plan
    if (this.processing || this.failed || !this.live(lease,epoch,disk,owner) || entry.record.id !== this.latest?.record.id) throw Error('STALE_SOURCE')
    this.processing = true
    try {
      const authorize = () => {
        if (this.store.read(entry,'result').toString('utf8') !== next ||
            this.store.read(entry,'before').toString('utf8') !== lease.markdown || digest(this.store.read(entry,'disk')) !== disk.sha) return false
        return this.live(lease,epoch,disk,owner)
      }
      this.host.commit(lease,next,authorize,owner)
      const after = this.host.read(), check = this.guard.sample(lease.key).version
      if ((owner && !owner()) || after.editor !== lease.editor || after.key !== lease.key || after.generation !== lease.generation || after.renderer !== lease.renderer ||
          after.root !== lease.root || after.markdown !== next || !sameDisk(disk,check)) throw Error('SOURCE_READBACK_FAILED')
      this.epoch++
      if (describe(next).text === check.text) {
        return this.finish(after,check,ids)
      }
      this.pending = { sha: describe(next).text!, previous: disk, ids }
      this.change('pending-save')
      this.host.refresh()
      return 'pending-save'
    } catch (e) {
      this.pending = undefined
      this.change('failed')
      throw e
    } finally { this.processing = false }
  }
  private finish(lease: SourceLease, disk: FileVersion, ids: Set<string>, refresh = true) {
    const found = this.store.list(documentId(lease.key))
    if (found.damaged || found.interrupted || [...ids].some(id=>!found.entries.some(e=>e.record.id===id))) throw Error('RECOVERY_CHANGED')
    if (!sameDisk(disk,this.guard.sample(lease.key).version) || describe(lease.markdown).text !== disk.text) throw Error('STALE_SOURCE')
    this.guard.open(lease.key,lease.markdown)
    if (!this.guard.base || !sameDisk(this.guard.base,disk)) throw Error('STALE_SOURCE')
    for (const entry of found.entries) if (ids.has(entry.record.id) && !entry.resolved) this.store.resolve(entry)
    const rest = this.store.list(documentId(lease.key))
    this.pending = this.historic = undefined; this.fingerprint = ''; this.epoch++
    this.cleanUpdate = this.verified = this.failed = this.stale = false
    this.latest = rest.entries.find(e=>!e.resolved)
    if (rest.damaged || rest.interrupted) throw Error('INCOMPLETE_RECORD')
    if (this.latest) {
      this.host.invalidate(); this.change('recoverable'); if (refresh) this.host.refresh()
      return 'remaining' as const
    }
    this.blocked = false
    this.host.invalidate(); this.change('resolved'); if (refresh) this.host.refresh()
    clearTimeout(this.pruneTimer)
    this.pruneTimer = setTimeout(() => {
      this.pruneTimer = undefined
      this.cleanupRunning = true
      void this.store.prune(()=>!this.stopped && !this.processing).catch(()=>{}).finally(()=>{ this.cleanupRunning = false })
    }, 1500)
    return 'resolved' as const
  }
}
