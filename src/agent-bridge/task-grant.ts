import * as path from 'path'
import { checkedLocal } from './local-target'
import { documentFolder } from './document-files'
import { markdownLeaf } from '../infrastructure/markdown-file'
import { directoryRoles,type DirectoryChoices,type DirectoryRole } from './image-directories'
import { opaque,Refusal } from './document'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import type { Permission } from './protocol'
import type { RepositoryChoice } from '../image-management/repository-access'

export type TaskBoundary = 'document'|'folder'
export type DocumentChoice = 'read'|'inspect'|'propose'|'operate'|'save'
export type ApprovedAccess = {choice:DocumentChoice;permissions:Permission[];directories:DirectoryChoices;selected:RepositoryChoice[]}
export type VerifiedClient = {fingerprint?:string;client:{label:string;version:string;id?:string}}
const stamp = (file:string,directory=false) => {
  const s = checkedLocal(file,directory)
  if (!s.ino) throw new Refusal('TARGET_UNSAFE')
  return [s.dev,s.ino,s.birthtimeNs].join(':')
}
const context = (peer:VerifiedClient)=>JSON.stringify([peer.client.id,peer.client.label,peer.client.version])
const clone = (a:ApprovedAccess):ApprovedAccess=>({choice:a.choice,permissions:[...a.permissions],directories:{...a.directories},selected:a.selected.map(item=>({...item}))})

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
  constructor(peer:VerifiedClient,lease:SourceLease,readonly boundary:TaskBoundary,access:ApprovedAccess,readonly expires:number) {
    if (!peer.fingerprint || !/^[0-9a-f]{64}$/.test(peer.fingerprint) || !['document','folder'].includes(boundary)) throw new Refusal('AUTH_REQUIRED')
    this.fingerprint=peer.fingerprint
    this.context=context(peer)
    this.access=clone(access)
    const {original,folder}=documentFolder(lease)
    if (!markdownLeaf(path.basename(original))) throw new Refusal('TARGET_UNSAFE')
    this.root=boundary==='folder'?folder:original
    this.anchor=stamp(this.root,boundary==='folder')
    for (const key of Object.keys(directoryRoles) as DirectoryRole[]) {
      const file=access.directories[key]
      if (file) this.directories.set(key,stamp(file,true))
    }
  }
  valid(now:number) { return this.live && now<this.expires }
  revoke() { this.live=false }
  describe() {
    return {id:this.id,fingerprint:this.fingerprint,root:this.root,boundary:this.boundary,choice:this.access.choice,
      expires:this.expires,permissions:[...this.access.permissions]}
  }
  accepts(peer:VerifiedClient,lease:SourceLease,now:number) {
    if (!this.valid(now) || peer.fingerprint!==this.fingerprint || this.context!==context(peer)) return false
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
