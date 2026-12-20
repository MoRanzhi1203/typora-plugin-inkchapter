import * as fs from 'fs'
import * as path from 'path'
import { createHash, randomBytes } from 'crypto'
import { Buffer } from 'buffer'
import type { ContentVersion, FileVersion } from '../core/document-version'
import { asBytes, describe, digest } from './document-version-io'
import { fileKey } from './document-file-watch'

export type Source = 'base' | 'local' | 'disk' | 'before' | 'result'
export class SnapshotWriteFailure extends Error {
  constructor(readonly unverified: Source[]) { super('SNAPSHOT_NOT_VERIFIED') }
}
export type RecoveryParts = Partial<Record<Source, Buffer | string>>
export interface RecoveryRecord {
  schema: 1; id: string; document: string; name: string; session: string; created: number
  generation: number; revision: number; physical?: string; modified?: string
  bundled?: true
  parts: Partial<Record<Source, ContentVersion>>
}
export interface RecoveryEntry { record: RecoveryRecord; resolved: boolean; directory: string; incomplete?: boolean }
const token = () => randomBytes(16).toString('hex')
const isHash = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
const sources: Source[] = ['base','local','disk','before','result']
const fail = (): never => { throw Error('RECOVERY_INTEGRITY') }
const stat = (file: string) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })
const same = (a: fs.BigIntStats, b?: fs.BigIntStats) => !!b && a.dev === b.dev && a.ino === b.ino

/** Reject links along the entire existing path before creating any child. */
function directory(dir: string, create: boolean): boolean {
  if (!path.isAbsolute(dir) || path.resolve(dir) !== dir) return fail()
  let parent = path.parse(dir).root
  for (const part of dir.slice(parent.length).split(path.sep).filter(Boolean)) {
    parent = path.join(parent, part)
    let item = stat(parent)
    if (!item) {
      if (!create) return false
      try { fs.mkdirSync(parent, { mode: 0o700 }) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
      item = stat(parent)
    }
    if (!item?.isDirectory() || item.isSymbolicLink() || fileKey(fs.realpathSync.native(parent)) !== fileKey(parent)) fail()
  }
  return true
}

function regular(file: string): fs.BigIntStats {
  const item = stat(file)
  if (!item?.isFile() || item.isSymbolicLink() || fileKey(fs.realpathSync.native(file)) !== fileKey(file)) return fail()
  return item
}

function verified(file: string, info: Pick<ContentVersion,'size'|'sha'>, load = false, start = 0, size = info.size): Buffer {
  const item = regular(file)
  if (item.size !== BigInt(size) || start + info.size > size) return fail()
  const fd = fs.openSync(file, 'r')
  try {
    if (!same(item, fs.fstatSync(fd, { bigint: true }))) return fail()
    const data = Buffer.allocUnsafe(load ? info.size : Math.min(info.size, 128 * 1024))
    const hash = createHash('sha256')
    for (let at = 0; at < info.size;) {
      const offset = load ? at : 0
      const n = fs.readSync(fd, asBytes(data), offset, Math.min(data.length,info.size-at), start + at)
      if (!n) return fail()
      hash.update(asBytes(data).subarray(offset,offset+n)); at += n
    }
    const end = stat(file)
    if (hash.digest('hex') !== info.sha || !same(item,end) || end?.size !== item.size || end.mtimeNs !== item.mtimeNs) return fail()
    return load ? data : Buffer.alloc(0)
  } finally { fs.closeSync(fd) }
}

// Only a small in-flight conflict can use the two-flush path. The sealed
// intent defines the offset of every unique byte sequence in insertion order.
// No process-local index or pending payload has to survive a renderer exit.
const bundleLimit = 1024 * 1024
function partFiles(record: RecoveryRecord) {
  return record.bundled ? ['bundle'] : Object.values(record.parts).map(part => part.sha)
}

function checkParts(dir: string, record: RecoveryRecord, load?: Source): Buffer {
  const wanted = load && record.parts[load]
  if (load && !wanted) return fail()
  if (!record.bundled) {
    if (wanted) return verified(path.join(dir, wanted.sha), wanted, true)
    for (const part of Object.values(record.parts)) verified(path.join(dir, part.sha), part)
    return Buffer.alloc(0)
  }
  const offsets = new Map<string, number>()
  let size = 0
  for (const part of Object.values(record.parts)) {
    if (!offsets.has(part.sha)) { offsets.set(part.sha, size); size += part.size }
  }
  if (size > bundleLimit) return fail()
  const file = path.join(dir, 'bundle')
  // Check the requested range independently: a damaged sibling must not
  // prevent the user from exporting a still-verifiable version.
  if (wanted) return verified(file, wanted, true, offsets.get(wanted.sha), size)
  for (const part of Object.values(record.parts)) verified(file, part, false, offsets.get(part.sha), size)
  return Buffer.alloc(0)
}

function flushDirectory(dir: string) {
  if (process.platform === 'win32') return // Windows does not expose directory fsync via Node.
  const fd = fs.openSync(dir, 'r')
  try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}

/** Publish by exclusive hard link; never replace an entry created by another session. */
function publish(file: string, data: Buffer | string, privateBlob = false) {
  const temp = file + '.' + token() + '.pending'
  const fd = fs.openSync(temp, 'wx', 0o600)
  const owner = fs.fstatSync(fd, { bigint: true })
  try {
    try { fs.writeFileSync(fd, typeof data === 'string' ? data : asBytes(data)); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    // Capture blobs already have a sealed expected digest. The caller reads
    // and verifies the final link before committing the record, as does any
    // concurrent intent recovery. Avoid hashing the input and rereading the
    // same inode twice while a native save is waiting on this renderer.
    if (!privateBlob) verified(temp, { size: typeof data === 'string' ? Buffer.byteLength(data) : data.length, sha: digest(data) })
    if (!same(owner, stat(temp))) return fail()
    fs.linkSync(temp, file)
    if (!same(owner, stat(file))) return fail()
    flushDirectory(path.dirname(file))
  } finally { if (same(owner, stat(temp))) fs.unlinkSync(temp) }
}

function metadata<T>(file: string): T {
  if (regular(file).size > 32768n) return fail()
  const raw = fs.readFileSync(file, 'utf8')
  if (raw[64] !== '\n' || digest(raw.slice(65)) !== raw.slice(0,64)) return fail()
  return JSON.parse(raw.slice(65))
}
function seal(file: string, value: unknown) {
  const raw = JSON.stringify(value)
  publish(file, digest(raw) + '\n' + raw)
}

export interface RecoveryInventory { entries: RecoveryEntry[]; partials: RecoveryEntry[]; damaged: number; interrupted: number }
export interface RecoveryContext { document: string; name: string; session: string; generation: number; revision: number }

/** Every manifest is its own durable index row. A pending manifest precedes any blob;
 * after interruption it is promoted only if all required hashes still verify. */
export class DocumentRecoveryStore {
  constructor(private readonly root: string) {}

  private folder(doc: string, id?: string) {
    if (!isHash(doc) || (id !== undefined && !/^[a-f0-9]{32}$/.test(id))) return fail()
    return path.join(this.root, doc, ...(id ? [id] : []))
  }

  private parse(dir: string, manifest: string) {
    const r = metadata<RecoveryRecord>(path.join(dir, manifest))
    if (r.schema !== 1 || (r.bundled !== undefined && r.bundled !== true) || !isHash(r.document) || this.folder(r.document, r.id) !== dir ||
        typeof r.name !== 'string' || path.basename(r.name) !== r.name || !Number.isSafeInteger(r.created) ||
        !r.parts?.local || Object.entries(r.parts).some(([role, part]) => !sources.includes(role as Source) ||
          !isHash(part.sha) || !Number.isSafeInteger(part.size) || part.size < 0)) return fail()
    return r
  }

  private entry(dir: string): RecoveryEntry {
    const indexed = !!stat(path.join(dir, 'record'))
    const record = this.parse(dir, indexed ? 'record' : 'intent')
    if (!indexed && !record.bundled) return fail()
    const marker = path.join(dir, 'resolved')
    const resolved = !!stat(marker) && metadata<string>(marker) === digest(JSON.stringify(record))
    return { record, resolved, directory: dir }
  }

  /** A remote inspection must not promote a recoverable intent to a committed record. */
  inspect(document: string): RecoveryInventory { return this.inventory(document,false) }
  list(document?: string): RecoveryInventory { return this.inventory(document,true) }
  private inventory(document: string | undefined, repair: boolean): RecoveryInventory {
    const result: RecoveryInventory = { entries: [], partials: [], damaged: 0, interrupted: 0 }
    if (!directory(this.root, false)) return result
    const docs = document ? [document] : fs.readdirSync(this.root).filter(isHash)
    for (const doc of docs) {
      const bucket = this.folder(doc)
      if (!directory(bucket, false)) continue
      for (const id of fs.readdirSync(bucket)) {
        if (!/^[a-f0-9]{32}$/.test(id)) continue
        const dir = this.folder(doc, id)
        try {
          if (!directory(dir, false)) continue
          if (!stat(path.join(dir,'record'))) {
            if (!stat(path.join(dir,'intent'))) { result.interrupted++; continue }
            const r = this.parse(dir, 'intent')
            if (!repair) {
              result.interrupted++
              result.partials.push({ record:r, directory:dir, resolved:false, incomplete:true })
              continue
            }
            try {
              checkParts(dir, r)
              if (!stat(path.join(dir,'record'))) seal(path.join(dir,'record'), r)
            } catch {
              result.interrupted++
              result.partials.push({ record:r, directory:dir, resolved:false, incomplete:true })
              continue
            }
          }
          result.entries.push(this.entry(dir))
        } catch { result.damaged++ }
      }
    }
    result.entries.sort((a,b) => b.record.created - a.record.created || b.record.id.localeCompare(a.record.id))
    return result
  }

  capture(context: RecoveryContext, parts: RecoveryParts, disk?: FileVersion, reuse?: RecoveryEntry, inFlight = false): RecoveryEntry {
    const { document, name, session, generation, revision } = context
    const id = token(), dir = this.folder(document, id)
    if (path.basename(name) !== name || !parts.local && parts.local !== '' || (disk && disk.document !== document)) return fail()
    const record: RecoveryRecord = { schema: 1, id, document, name, session, generation, revision,
      created: Date.now(), physical: disk?.physical, modified: disk?.modified, parts: {} }
    const blobs = new Map<string, string | Buffer>()
    for (const role of ['disk','local','base','before','result'] as Source[]) {
      const data = parts[role]
      if (data === undefined) continue
      const info = describe(data)
      if (role === 'disk' && disk && info.sha !== disk.sha) return fail()
      if (typeof data === 'string' && !info.text) return fail()
      record.parts[role] = info
      blobs.set(info.sha, data)
    }
    const size = [...blobs.values()].reduce((n, data) => n + (typeof data === 'string' ? Buffer.byteLength(data) : data.length), 0)
    if (inFlight && size <= bundleLimit) record.bundled = true
    directory(path.dirname(dir), true)
    fs.mkdirSync(dir, { mode: 0o700 })
    directory(dir, false)
    try { seal(path.join(dir,'intent'), record) } catch (error) {
      // No blob has been published. Never leave a known-empty failed reservation blocking a future session.
      try { if (directory(dir,false) && !fs.readdirSync(dir).length) fs.rmdirSync(dir) } catch { /* preserve uncertain ownership */ }
      throw error
    }
    if (record.bundled) {
      // Publish only after fsync. list() can reconstruct the redundant final
      // index after a crash, just as it does for a complete set of loose blobs.
      const bytes = Buffer.concat([...blobs.values()].map(data => asBytes(typeof data === 'string' ? Buffer.from(data) : data)))
      const target = path.join(dir, 'bundle')
      try {
        publish(target, bytes, true)
        checkParts(dir, record)
        flushDirectory(path.dirname(dir))
      } catch (error) {
        // Low space may still suffice for the irreplaceable outside version.
        // Salvage it separately, never promote a failed bundle as complete.
        const disk = record.parts.disk
        let rescued = false
        if ((error as NodeJS.ErrnoException).code === 'ENOSPC' && disk && parts.disk !== undefined) {
          try {
            const file = path.join(dir, disk.sha)
            publish(file, parts.disk, true)
            verified(file, disk)
            rescued = true
          } catch { /* expose the missing part to the recovery UI */ }
        }
        throw new SnapshotWriteFailure(sources.filter(role => !!record.parts[role] && !(role === 'disk' && rescued)))
      }
      const saved = this.entry(dir)
      if (saved.resolved || JSON.stringify(saved.record) !== JSON.stringify(record)) return fail()
      return saved
    }
    for (const [sha,data] of blobs) {
      const dest = path.join(dir, sha)
      const shared = reuse?.record.document === document && Object.values(reuse.record.parts).find(v => v.sha === sha)
      if (reuse && shared) {
        const previous = this.folder(document,reuse.record.id)
        if (directory(previous,false) && stat(path.join(previous,sha))) {
          try {
            verified(path.join(previous,sha),shared)
            fs.linkSync(path.join(previous,sha),dest)
          } catch { /* A damaged earlier copy is never trusted as the new one. */ }
        }
      }
      try {
        if (!stat(dest)) publish(dest,data,true)
        verified(dest,{sha,size:typeof data === 'string' ? Buffer.byteLength(data) : data.length})
      } catch {
        const failed = sources.filter(role=>{
          const part = record.parts[role]
          if (!part) return false
          try { verified(path.join(dir,part.sha),part); return false } catch { return true }
        })
        throw new SnapshotWriteFailure(failed)
      }
    }
    if (!stat(path.join(dir,'record'))) seal(path.join(dir,'record'),record)
    flushDirectory(path.dirname(dir))
    const saved = this.entry(dir)
    if (JSON.stringify(saved.record) !== JSON.stringify(record)) return fail()
    return saved
  }

  read(entry: RecoveryEntry, role: Source): Buffer {
    const dir = this.folder(entry.record.document, entry.record.id)
    if (!directory(dir,false)) return fail()
    const current = entry.incomplete ? this.parse(dir,'intent') : this.entry(dir).record
    const part = current.parts[role]
    if (!part || JSON.stringify(current) !== JSON.stringify(entry.record)) return fail()
    if (entry.incomplete && current.bundled && role === 'disk' && stat(path.join(dir, part.sha))) {
      return verified(path.join(dir, part.sha), part, true)
    }
    return checkParts(dir, current, role)
  }

  verify(entry: RecoveryEntry) {
    const dir = this.folder(entry.record.document,entry.record.id)
    if (entry.incomplete || !directory(dir,false)) return fail()
    const current = this.entry(dir)
    if (current.resolved || JSON.stringify(current.record) !== JSON.stringify(entry.record)) return fail()
    checkParts(dir, current.record)
  }

  resolve(entry: RecoveryEntry) {
    const dir = this.folder(entry.record.document,entry.record.id)
    if (!directory(dir,false)) return fail()
    if (entry.incomplete) return fail()
    const current = this.entry(dir)
    if (JSON.stringify(current.record) !== JSON.stringify(entry.record)) return fail()
    checkParts(dir, current.record)
    if (!current.resolved) seal(path.join(dir,'resolved'),digest(JSON.stringify(entry.record)))
  }

  verifyResolved(entry: RecoveryEntry) {
    const dir = this.folder(entry.record.document,entry.record.id)
    if (!directory(dir,false) || !entry.resolved || entry.incomplete) return fail()
    const current = this.entry(dir)
    if (!current.resolved || JSON.stringify(current.record) !== JSON.stringify(entry.record)) return fail()
    const files = new Set(['intent','record','resolved'])
    if (JSON.stringify(this.parse(dir,'intent')) !== JSON.stringify(entry.record)) return fail()
    checkParts(dir, entry.record)
    for (const name of partFiles(entry.record)) files.add(name)
    if (fs.readdirSync(dir).some(f=>!files.has(f))) return fail()
    return { dir, owned:[...files].map(f=>[path.join(dir,f),regular(path.join(dir,f))] as const) }
  }

  /** Only the named, verified, resolved record is removable. Shared blobs retain their other links. */
  remove(entry: RecoveryEntry) {
    const { dir,owned } = this.verifyResolved(entry)
    // Retire the record as a unit. A crash during deletion leaves no active index pointing to missing bytes.
    const retired = dir + '.retired-' + token()
    if (stat(retired)) return fail()
    fs.renameSync(dir,retired)
    for (const [file,id] of owned) {
      const next = path.join(retired,path.basename(file))
      if (!same(id,stat(next))) return fail()
      fs.unlinkSync(next)
    }
    fs.rmdirSync(retired)
  }

  // Low-frequency cleanup after an explicit resolution. Yield between records.
  async prune(active: () => boolean, now = Date.now(), budget = 256 * 1024 * 1024) {
    const records = this.list()
    if (records.damaged || records.interrupted) return
    let used = 0
    const counted = new Set<string>()
    for (const entry of records.entries) {
      if (!active()) return
      if (!entry.resolved) continue
      for (const name of partFiles(entry.record)) {
        const s = regular(path.join(entry.directory, name)), key = s.dev + ':' + s.ino
        if (!counted.has(key)) { counted.add(key); used += Number(s.size) }
      }
      const marker = regular(path.join(entry.directory,'resolved'))
      if (used > budget || Number(marker.mtimeMs) + 30 * 86400000 < now) {
        if (!active()) return
        this.remove(entry)
        await new Promise<void>(done => setTimeout(done, 0))
      }
    }
  }
}

/** User-selected directory, exclusive random names; never materialize an original path from metadata. */
export function exportRecoveryCopy(parent: string, role: Source, data: Buffer): string {
  if (!directory(parent,false) || !sources.includes(role)) return fail()
  const file = path.join(parent, 'InkChapter-' + role + '-' + token().slice(0,12) + '.md')
  publish(file,data)
  verified(file,{ size:data.length, sha:digest(data) })
  return file
}
