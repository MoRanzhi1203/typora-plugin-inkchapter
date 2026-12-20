import { Buffer } from 'buffer'
import { lstatSync } from 'fs'
import type { DocumentProtection } from '../document-utilities/document-protection'
import { diffPage } from '../document-utilities/document-recovery-view'
import type { RecoveryEntry, Source } from '../infrastructure/document-recovery-store'
import { describe, digest, documentId } from '../infrastructure/document-version-io'
import type { Args } from './protocol'
import { fragment, opaque, Refusal, sameDocument, type DocumentGrant } from './document'

const limit = 8 * 1024 * 1024
const stale = (): never => { throw new Refusal('RESOURCE_CHANGED') }
interface Page { id: string; key: string; start: number[]; left: number; right: number }
interface Index { id: string; version: string; signature: string; handles: Map<string,string>; page?: Page }

/** History is authorized for this exact canonical document path, never a global list.
 * The live file must retain the identity sampled at local approval. No user-supplied paths. */
export class RecoveryReader {
  private index?: Index
  private physical: string
  private session: number
  constructor(private grant: DocumentGrant, private protection: DocumentProtection) {
    this.session = protection.session
    const sample = this.sample()
    this.physical = sample.disk.version.physical
    if (protection.guard.base && protection.guard.base.physical !== this.physical) return stale()
  }
  private sample() {
    const live = this.grant.current(), service = this.protection
    if (service.session !== this.session || service.currentFile !== live.key || service.guard.bound !== live.key) return stale()
    if (lstatSync(live.key).size > limit || Buffer.byteLength(live.markdown) > limit) throw new Refusal('LIMIT_EXCEEDED')
    const preview = service.preview()
    if (!sameDocument(preview.lease,live) || preview.lease.revision !== live.revision || preview.lease.markdown !== live.markdown ||
        preview.disk.version.document !== documentId(live.key) || preview.disk.bytes.length > limit) return stale()
    return preview
  }
  call(args: Args, compare: boolean) {
    const lease = this.grant.snapshot(args)
    try {
      const { disk,epoch } = this.sample(), service = this.protection, base = service.guard.baseBytes
      if (disk.version.physical !== this.physical) return stale()
      const inventory = service.store.inspect(disk.version.document)
      const rows = [...inventory.partials,...inventory.entries]
      if (rows.length > 4096) throw new Refusal('LIMIT_EXCEEDED')
      const signature = digest(JSON.stringify([epoch,disk.version.sha,service.guard.base?.sha,inventory]))
      const from = args.offset ?? 0
      if (from > rows.length) throw new Refusal('INVALID_REQUEST')
      if (!compare && !from && !args.recoveryVersion) {
        this.index = { id:opaque(), version:args.version!, signature, handles:new Map() }
      }
      const index = this.index
      if (!index || index.signature !== signature || index.version !== args.version ||
          (compare || from || args.recoveryVersion) && index.id !== args.recoveryVersion) return stale()
      const result = compare ? this.compare(index,args,rows,{ local:Buffer.from(lease.markdown),disk:disk.bytes,base }) : {
        status:'LIST', recoveryVersion:index.id, damaged:inventory.damaged, interrupted:inventory.interrupted,
        current:{ local:describe(lease.markdown).size, disk:disk.bytes.length, base:base?.length ?? null },
        items:rows.slice(from,from + 30).map(({ record,resolved,incomplete }) => {
          let handle = index.handles.get(record.id)
          if (!handle) index.handles.set(record.id,handle = opaque())
          return { recoveryId:handle,created:record.created,resolved,incomplete:!!incomplete,
            parts:Object.entries(record.parts).map(([role,part]) => ({ role,size:part.size })) }
        }), nextOffset:from + 30 < rows.length ? from + 30 : null,
      }
      this.grant.snapshot(args)
      if (service.revision !== epoch || service.session !== this.session) return stale()
      const verified = this.sample().disk.version
      if (verified.physical !== this.physical || verified.sha !== disk.version.sha) return stale()
      return result
    } catch (error) { if (error instanceof Refusal) throw error; return stale() }
  }
  private compare(index: Index, args: Args, rows: RecoveryEntry[], current: Partial<Record<Source,Buffer>>) {
    const entry = args.recoveryId && rows.find(row => index.handles.get(row.record.id) === args.recoveryId)
    if (args.recoveryId && !entry) return stale()
    const key = [args.recoveryId,args.left,args.right].join(':')
    const page = args.pageId ? index.page : undefined
    if (args.pageId && (!page || page.id !== args.pageId || page.key !== key)) return stale()
    const load = (role: Source) => {
      if (entry && (entry.record.parts[role]?.size ?? 0) > limit) throw new Refusal('LIMIT_EXCEEDED')
      const bytes = entry ? this.protection.store.read(entry,role) : current[role]
      if (!bytes) throw new Refusal('CAPABILITY_UNAVAILABLE')
      if (bytes.length > limit) throw new Refusal('LIMIT_EXCEEDED')
      const info = describe(bytes)
      if (!info.text) throw new Refusal('ACCESS_UNVERIFIED')
      return { text:bytes.toString('utf8'), info }
    }
    const a = load(args.left as Source), b = args.left === args.right ? a : load(args.right as Source)
    const start = page?.start ?? [0,0], diff = diffPage(a.text,b.text,start,true)
    const left = fragment(diff.left,page?.left ?? 0,24000), right = fragment(diff.right,page?.right ?? 0,24000)
    const continued = left.truncated || right.truncated
    index.page = continued || diff.more ? { id:opaque(), key, start:continued ? start : diff.next,
      left:continued ? left.nextOffset ?? diff.left.length : 0, right:continued ? right.nextOffset ?? diff.right.length : 0 } : undefined
    return { status:'VERIFIED', recoveryVersion:index.id, identical:a.info.sha === b.info.sha,
      left:{ ...a.info, text:left.markdown }, right:{ ...b.info, text:right.markdown },
      continued, nextPageId:index.page?.id ?? null }
  }
}
