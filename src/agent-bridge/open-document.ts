import * as path from 'path'
import { markdownLeaf } from '../infrastructure/markdown-file'
import { describe,sampleDisk } from '../infrastructure/document-version-io'
import { fileKey } from '../infrastructure/document-file-watch'
import { sameDisk } from '../core/document-version'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import { documentFolder } from './document-files'
import { checkedLocal,identity } from './local-target'
import { opaque,Refusal,type SourcePort } from './document'
import type { Args } from './protocol'

function inspect(lease:SourceLease,name:string,allowed?:(file:string)=>boolean) {
  try {
    if (!markdownLeaf(name)) throw Error()
    const { original,folder,parent } = documentFolder(lease), file = path.join(folder,name)
    if (allowed && !allowed(file)) throw Error()
    if (fileKey(file) === fileKey(original) || checkedLocal(file,false,folder).size > 8388608n) throw Error()
    const origin = sampleDisk(original).version, { version,bytes } = sampleDisk(file)
    if (origin.physical === version.physical || !version.text || bytes.includes(0) || ['CR','mixed'].includes(version.eol) ||
        identity(folder,true) !== parent) throw Error()
    return { original,origin,folder,parent,file,version }
  } catch { throw new Refusal('TARGET_UNSAFE') }
}
type Target = ReturnType<typeof inspect>
function unchanged(t:Target) {
  const read = (file:string,version:Target['version']) => {
    if (checkedLocal(file,false,t.folder).size !== BigInt(version.size)) return false
    const after = sampleDisk(file).version
    return sameDisk(version,after) && after.modified === version.modified
  }
  return identity(t.folder,true) === t.parent && read(t.file,t.version) && read(t.original,t.origin)
}

/** No target content, hashes or absolute paths leave the host. A new document needs its own grant. */
export class OpenDocument {
  private plan?: { copyPlanId?:string;name:string;planId:string;version:string;generation:number;expiresAt:number;target:Target }
  constructor(private now:()=>number,private allowed?:(file:string)=>boolean) {}
  release() { this.plan = undefined }
  preview(lease:SourceLease,args:Args,generation:number) {
    this.release()
    const name = args.name!, target = inspect(lease,name,this.allowed), expiresAt = this.now()+30000, planId = opaque()
    this.plan = { name,target,expiresAt,planId,version:args.version!,generation,copyPlanId:args.copyPlanId }
    return { name,planId,expiresAt,status:'PLANNED',target:'document-directory',unsaved:args.unsaved,reconnect:true }
  }
  take(args:Args,generation:number) {
    const p = this.plan
    if (!p || args.planId !== p.planId || args.version !== p.version || generation !== p.generation || p.expiresAt <= this.now())
      throw new Refusal('STALE_PLAN')
    this.release()
    if (this.allowed && !this.allowed(p.target.file)) throw new Refusal('DOC_NOT_AUTHORIZED')
    try { if (!unchanged(p.target)) throw Error() } catch { throw new Refusal('RESOURCE_CHANGED') }
    if (p.expiresAt <= this.now()) throw new Refusal('STALE_PLAN')
    return p
  }
}

/** file:will-open can invalidate the editing lease synchronously. Observe only after
 * dispatch; neither a callback nor the active tab name proves buffer identity. */
export async function verifyOpen(port:SourcePort,previous:SourceLease,t:Target,live:()=>boolean) {
  for (const delay of [50,100,200,400,800,1200]) {
    await new Promise(resolve => setTimeout(resolve,delay))
    if (!live()) return false
    let next:SourceLease
    try { next = port.read() } catch { continue }
    if (next.renderer !== previous.renderer) return false
    if (next.generation === previous.generation && next.key === previous.key) continue
    if (next.generation <= previous.generation || fileKey(next.key) !== fileKey(t.file)) return false
    if (describe(next.markdown).text !== t.version.text) continue
    try {
      if (!port.writer?.clean?.(next)) continue
      return unchanged(t) && live()
    } catch { /* Disk binding may settle one event after the editor. */ }
  }
  return false
}
