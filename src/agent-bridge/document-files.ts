import { Buffer } from 'buffer'
import * as fs from 'fs'
import * as path from 'path'
import { createExclusiveMarkdown,markdownLeaf } from '../infrastructure/markdown-file'
import { describe,sampleDisk } from '../infrastructure/document-version-io'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import { checkedLocal,identity } from './local-target'
import { opaque,Refusal } from './document'
import type { Args } from './protocol'

type Method = 'create'|'save-as'
type Snapshot = Omit<ReturnType<typeof snapshot>,'bytes'>
type Plan = { method:Method;name:string;version:string;generation:number;expiresAt:number;planId:string;source:Snapshot }
type Result = { status:'FILE_VERIFIED'|'OUTCOME_UNKNOWN';planId:string;name:string;method:Method;sha256:string|null;bytes:number|null }
const limit = 8 * 1024 * 1024
const unsafe = ():never => { throw new Refusal('TARGET_UNSAFE') }
export function documentFolder(lease:Pick<SourceLease,'key'|'markdown'>) {
  // Validate the unmodified components before resolving the editor's lowercase Windows key.
  // Persistent grants and isolated launch targets use the on-disk spelling.
  const key = lease.key.replaceAll('/',path.sep)
  const source = checkedLocal(key)
  const original = process.platform === 'win32' ? fs.realpathSync.native(key) : key
  if (path.relative(key,original)) return unsafe()
  const folder = path.dirname(original)
  if (folder === path.parse(folder).root || folder.split(path.sep).some(s => /^\./.test(s))) return unsafe()
  if (source.size > BigInt(limit) || Buffer.byteLength(lease.markdown) > limit) throw new Refusal('LIMIT_EXCEEDED')
  return { original,folder,parent:identity(folder,true) }
}
function snapshot(lease:SourceLease,name:string,method:Method) {
  if (!markdownLeaf(name)) return unsafe()
  const { original,folder,parent } = documentFolder(lease), file = path.join(folder,name)
  if (fs.lstatSync(file,{ throwIfNoEntry:false }) || path.dirname(file) !== folder) return unsafe()
  const base = sampleDisk(original).version, current = describe(lease.markdown)
  if (!base.text || !current.text || [current.eol,base.eol].some(v => v === 'mixed' || v === 'CR') || lease.markdown.startsWith('\uFEFF'))
    throw new Refusal('PROTECTED_SOURCE')
  const lines = lease.markdown.replace(/\r\n/g,'\n')
  const body = method === 'create' ? '' : (base.encoding === 'utf8-bom' ? '\uFEFF' : '') +
    (base.eol === 'CRLF' || base.eol === 'none' && current.eol === 'CRLF' ? lines.replace(/\n/g,'\r\n') : lines)
  if (Buffer.byteLength(body) > limit) throw new Refusal('LIMIT_EXCEEDED')
  const bytes = Buffer.from(body,'utf8'), format = describe(bytes)
  return { parent,folder,file,source:[base.physical,base.modified,base.sha].join(':'),bytes,format }
}

/** A plan can publish exactly one new file. A status lookup never touches the filesystem. */
export class DocumentFiles {
  private plan?:Plan
  private copy?:{ plan:Plan; stamp:string; expires:number;baseline:string }
  private receipts = new Map<string,Result>()
  constructor(private now:()=>number,private allowed?:(file:string)=>boolean) {}
  release() { this.plan = undefined; this.copy = undefined }
  /** A successful create or a matching filename is not proof of an exact saved draft. */
  verifyCopy(lease:SourceLease,receiptId:string,name:string,version:string,generation:number,baseline:string) {
    const saved = this.copy, p = saved?.plan
    if (saved && saved.baseline!==baseline) throw new Refusal('SOURCE_DISK_CONFLICT')
    if (!saved || !p || p.planId!==receiptId || p.name!==name || p.version!==version || p.generation!==generation ||
        saved.expires<=this.now() || this.receipts.get(receiptId)?.status!=='FILE_VERIFIED') throw new Refusal('STALE_PLAN')
    try {
      const {original,folder,parent} = documentFolder(lease), origin = sampleDisk(original).version
      const file = path.join(folder,name), stamp = identity(file,false,folder), version = sampleDisk(file).version
      if (file!==p.source.file || parent!==p.source.parent || stamp!==saved.stamp || stamp!==identity(file,false,folder) ||
          [origin.physical,origin.modified,origin.sha].join(':')!==p.source.source || version.sha!==p.source.format.sha ||
          !version.text || version.text!==describe(lease.markdown).text) throw Error()
    } catch { throw new Refusal('RESOURCE_CHANGED') }
  }
  status(planId:string) {
    const receipt = this.receipts.get(planId)
    if (!receipt) throw new Refusal('STALE_PLAN')
    return { ...receipt }
  }
  private sample(lease:SourceLease,name:string,method:Method) {
    try {
      if (this.allowed && (!markdownLeaf(name) || !this.allowed(path.join(documentFolder(lease).folder,name))))
        throw new Refusal('DOC_NOT_AUTHORIZED')
      return snapshot(lease,name,method)
    }
    catch (error) { if (error instanceof Refusal) throw error; return unsafe() }
  }
  preview(lease:SourceLease,args:Args,method:Method,generation:number) {
    this.release()
    if (this.receipts.size >= 64) throw new Refusal('LIMIT_EXCEEDED')
    const { parent,folder,file,source:stamp,format } = this.sample(lease,args.name!,method)
    const source = { parent,folder,file,source:stamp,format }, planId = opaque(), expiresAt = this.now()+30000
    this.plan = { name:args.name!,method,source,planId,expiresAt,generation,version:args.version! }
    const { size:bytes,sha:sha256,encoding,eol } = source.format
    return { status:'PLANNED',planId,expiresAt,method,name:args.name!,target:'document-directory',conflict:'reject',bytes,sha256,encoding,eol }
  }
  publish(lease:SourceLease,args:Args,method:Method,generation:number,guard:()=>void,baseline?:string) {
    const p = this.plan
    if (!p || args.planId !== p.planId || p.method !== method || p.version !== args.version || p.expiresAt <= this.now() ||
      p.generation !== generation) throw new Refusal('STALE_PLAN')
    this.release()
    const { name,planId } = p, now = this.sample(lease,name,method)
    if (now.parent !== p.source.parent || now.file !== p.source.file || now.source !== p.source.source ||
      now.format.sha !== p.source.format.sha) throw new Refusal('RESOURCE_CHANGED')
    guard()
    if (p.expiresAt <= this.now() || identity(now.folder,true) !== now.parent) return unsafe()
    const result = createExclusiveMarkdown(now.folder,name,now.bytes)
    if (!result.ok && result.code !== 'UNKNOWN') return unsafe()
    const receipt:Result = { status:'OUTCOME_UNKNOWN',planId,name,method,sha256:null,bytes:null }
    this.receipts.set(planId,receipt)
    try {
      guard()
      if (!result.ok || identity(now.folder,true) !== now.parent || result.version.sha !== now.format.sha ||
          checkedLocal(now.file,false,now.folder).size !== BigInt(now.format.size)) return this.status(planId)
      const after = sampleDisk(now.file).version
      if (after.physical !== result.version.physical || after.sha !== result.version.sha) return this.status(planId)
      if (method==='save-as' && baseline) this.copy = { plan:p,baseline,stamp:identity(now.file,false,now.folder),expires:this.now()+60000 }
      Object.assign(receipt,{ status:'FILE_VERIFIED',bytes:after.size,sha256:after.sha })
    } catch { /* Never retry a dispatched filesystem operation. */ }
    return this.status(planId)
  }
}
