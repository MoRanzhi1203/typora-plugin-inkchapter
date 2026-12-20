import * as path from 'path'
import type { Preset } from './authority'
import { resolvePreset } from './access-presets'
import { checkedLocal } from './local-target'
import { documentFolder } from './document-files'
import { markdownLeaf } from '../infrastructure/markdown-file'
import { directoryRoles,type DirectoryChoices,type DirectoryRole } from './image-directories'
import { opaque,Refusal } from './document'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import { isObject,permissions,type Permission } from './protocol'
import { createHash } from 'crypto'
import type { ClientTrust,TrustReceipt } from './client-trust'
import type { RepositoryChoice } from '../image-management/repository-access'

type Launch={exe:string;document:string;data:string;binding:string}
export type Automation = 'manual'|'auto-when-safe'|'unattended-test'
export const untilRevoked=8640000000000000
export type TaskBoundary = 'document'|'folder'
export type DocumentChoice = 'read'|'inspect'|'propose'|'operate'|'save'
export type ApprovedAccess = {preset?:Preset;choice:DocumentChoice;permissions:Permission[];directories:DirectoryChoices;selected:RepositoryChoice[]}
export type VerifiedClient = {fingerprint?:string;client:{label:string;version:string;id?:string}}
const stamp = (file:string,directory=false) => {
  const s = checkedLocal(file,directory)
  if (!s.ino) throw new Refusal('TARGET_UNSAFE')
  return [s.dev,s.ino,s.birthtimeNs].join(':')
}
const context = (peer:VerifiedClient,direct=false)=>JSON.stringify(direct ? ['direct-v1',peer.client.id] : [peer.client.id,peer.client.label,peer.client.version])
const clone = (a:ApprovedAccess):ApprovedAccess=>({preset:a.preset,choice:a.choice,permissions:[...a.permissions],directories:{...a.directories},selected:a.selected.map(item=>({...item}))})

/** A local, expiring task may span transport sessions but never transfers an editing lease. */
export class TaskGrant {
  readonly id=opaque()
  readonly fingerprint:string
  private readonly context:string
  private readonly access:ApprovedAccess
  readonly root:string
  private readonly anchor:string
  private readonly directories=new Map<DirectoryRole,string>()
  private live=true
  constructor(peer:VerifiedClient,lease:Pick<SourceLease,'key'|'markdown'>,readonly boundary:TaskBoundary,access:ApprovedAccess,readonly expires:number,
      readonly automation?:Automation,readonly launch?:Launch) {
    if (!launch && automation==='unattended-test') throw new Refusal('PERMISSION_DENIED')
    if (launch && (automation!=='unattended-test' || ![launch.document,launch.exe,launch.data,launch.binding].every(v=>typeof v==='string' && v.length)))
      throw new Refusal('PERMISSION_DENIED')
    if (automation!==undefined && (!peer.client.id || !['manual','auto-when-safe','unattended-test'].includes(automation) ||
        expires!==untilRevoked || automation!=='manual' && !['operate','save'].includes(access.choice))) throw new Refusal('PERMISSION_DENIED')
    if (!peer.fingerprint || !/^[0-9a-f]{64}$/.test(peer.fingerprint) || !['document','folder'].includes(boundary)) throw new Refusal('AUTH_REQUIRED')
    this.fingerprint=peer.fingerprint
    this.context=context(peer,automation!==undefined)
    this.access=clone(access)
    this.access.preset=resolvePreset(access.choice,access.permissions,access.preset)
    if (!this.access.preset) throw new Refusal('PERMISSION_DENIED')
    const {original,folder}=documentFolder(lease)
    if (!markdownLeaf(path.basename(original))) throw new Refusal('TARGET_UNSAFE')
    this.root=boundary==='folder'?folder:original
    if (launch && path.relative(this.root,boundary==='folder'?path.dirname(launch.document):launch.document)) throw new Refusal('TARGET_UNSAFE')
    this.anchor=stamp(this.root,boundary==='folder')
    for (const key of Object.keys(directoryRoles) as DirectoryRole[]) {
      const file=access.directories[key]
      if (file) this.directories.set(key,stamp(file,true))
    }
  }
  private saved?:{receipt:TrustReceipt;active:()=>boolean}
  get receipt() {return this.saved?.receipt}
  attach(store:ClientTrust,receipt:TrustReceipt) {
    if (this.saved || receipt.fingerprint!==this.fingerprint || !store.active(receipt)) throw new Refusal('PERMISSION_DENIED')
    this.saved={receipt,active:()=>store.active(receipt)}
  }
  /** Persist only a digest of each exact local repository binding; never copy profile material. */
  serialize(issued:number,expires=this.automation ? untilRevoked : issued+86400000) {
    const {choice,permissions,directories,selected}=this.access
    const repositories=selected.map(({slot,binding,cli,share,create,update,upload})=>({slot,cli,share,create,update,upload,
      digest:createHash('sha256').update(binding).digest('hex')}))
    const roots={...directories}
    if (!permissions.includes('webDownload')) delete roots.webOrigins
    if (!permissions.includes('profileManage')) delete roots.profileTargets
    return JSON.stringify({issued,expires,automation:this.automation,launch:this.launch,context:this.context,boundary:this.boundary,root:this.root,anchor:this.anchor,
      resources:[...this.directories],preset:this.access.preset,choice,permissions,directories:roots,repositories})
  }
  static reopen(payload:string,peer:VerifiedClient,lease:SourceLease,now:number,repositories:()=>readonly RepositoryChoice[]) {
    const data=JSON.parse(payload)
    if (!isObject(data) || typeof data.issued!=='number' || typeof data.expires!=='number' || !Number.isSafeInteger(data.issued) ||
        data.issued>now || data.expires!==(data.automation===undefined ? data.issued+86400000 : untilRevoked) ||
        now>=data.expires || data.context!==context(peer,data.automation!==undefined) ||
        !['document','folder'].includes(String(data.boundary)) || !['read','inspect','propose','operate','save'].includes(String(data.choice)) ||
        !Array.isArray(data.permissions) || data.permissions.some(p=>typeof p!=='string' || !Object.prototype.hasOwnProperty.call(permissions,p)) ||
        !isObject(data.directories) || Object.entries(data.directories).some(([key,value])=>typeof value!=='string' ||
          !Object.prototype.hasOwnProperty.call(directoryRoles,key) && key!=='webOrigins' && key!=='profileTargets') ||
        !Array.isArray(data.repositories) || data.repositories.length>12) throw new Refusal('PERMISSION_DENIED')
    const available=data.repositories.length ? repositories() : []
    const selected=data.repositories.map(r=>{
      const item=available.find(candidate=>candidate.slot===r.slot && (!r.cli || candidate.cli))
      if (!item || typeof r.cli!=='boolean' || createHash('sha256').update(item.binding).digest('hex')!==r.digest ||
          [r.share,r.create,r.update,r.upload].some(value=>value!==undefined && value!=='private' && value!=='public'))
        throw new Refusal('PERMISSION_DENIED')
      return {slot:item.slot,binding:item.binding,cli:r.cli,share:r.share,create:r.create,update:r.update,upload:r.upload}
    })
    const task=new TaskGrant(peer,lease,data.boundary as TaskBoundary,{preset:data.preset as Preset,choice:data.choice as DocumentChoice,
      permissions:data.permissions,directories:data.directories,selected},data.expires,data.automation as Automation|undefined,data.launch as Launch|undefined)
    if (task.serialize(data.issued)!==payload) throw new Refusal('DOC_NOT_AUTHORIZED')
    return task
  }
  valid(now:number) { return this.live && now<this.expires && (!this.saved || this.saved.active()) }
  revoke() { this.live=false }
  describe() {
    return {id:this.id,automation:this.automation,preset:this.access.preset!,persistent:!!this.saved,fingerprint:this.fingerprint,root:this.root,boundary:this.boundary,choice:this.access.choice,
      expires:this.expires,permissions:[...this.access.permissions]}
  }
  accepts(peer:VerifiedClient,lease:SourceLease,now:number) {
    if (!this.valid(now) || peer.fingerprint!==this.fingerprint || this.context!==context(peer,this.automation!==undefined)) return false
    try {
      const {original,folder}=documentFolder(lease),isFolder=this.boundary==='folder'
      if (!markdownLeaf(path.basename(original)) || path.relative(this.root,isFolder?folder:original) || stamp(this.root,isFolder)!==this.anchor) return false
      for (const [role,key] of this.directories) if (stamp(this.access.directories[role]!,true)!==key) return false
      return true
    } catch { return false }
  }
  bind(peer:VerifiedClient,lease:SourceLease,now:number) {
    if (!this.accepts(peer,lease,now)) throw new Refusal('DOC_NOT_AUTHORIZED')
    const file=documentFolder(lease).original, physical=stamp(file)
    return (current:SourceLease,time:number)=>{
      try {
        return current.key===lease.key && current.generation===lease.generation && current.renderer===lease.renderer &&
          current.editor===lease.editor && current.root===lease.root && this.accepts(peer,current,time) && stamp(file)===physical
      } catch { return false }
    }
  }
  restore(peer:VerifiedClient,lease:SourceLease,now:number) {
    return this.accepts(peer,lease,now) ? clone(this.access) : undefined
  }
}
