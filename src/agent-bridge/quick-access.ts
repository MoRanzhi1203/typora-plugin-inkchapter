import type { AgentId } from './agents'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import { documentFolder } from './document-files'
import { opaque,sameDocument } from './document'
import { identity } from './local-target'
import type { Permission } from './protocol'
import { TaskGrant,type VerifiedClient } from './task-grant'

export type Collaboration = { history:boolean; exports:boolean; management:boolean }
export function collaborationAccess(options:Collaboration) {
  const permissions:Permission[]=[]
  if (options.history) permissions.push('documentHistory')
  if (options.exports) permissions.push('workflowRun','export','workflowExport')
  if (options.management) permissions.push('moduleInspect','moduleManage','workflowRun','workflowManage','configRead','configWrite')
  return {choice:'save' as const,preset:options.management?'manage' as const:'operate' as const,
    permissions:[...new Set(permissions)],directories:{},selected:[]}
}

// A local invitation is not a session: it has no token, no authority and no editor lease.
// Pin the file shown before the clipboard operation, then bind the actual signed peer on first use.
export function invitation(lease:SourceLease,client:AgentId,options:Collaboration,now:number) {
  const {original}=documentFolder(lease),stamp=identity(original),access=collaborationAccess(options)
  const anchor={...lease,markdown:''},expires=now+15*60000,id=opaque()
  const valid=(current:SourceLease,time:number)=>time<expires && sameDocument(anchor,current) && identity(original)===stamp
  return {id,client,root:original,expires,access,valid,previous:undefined as VerifiedClient['client']|undefined}
}
export type Invitation=ReturnType<typeof invitation>
export function acceptInvitation(invite:Invitation,peer:VerifiedClient,lease:SourceLease,now:number) {
  if (peer.client.id!==invite.client || !invite.valid(lease,now) || invite.previous &&
      (invite.previous.label!==peer.client.label || invite.previous.version!==peer.client.version)) return
  return new TaskGrant(peer,lease,'document',invite.access,invite.expires)
}
