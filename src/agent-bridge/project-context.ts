import * as path from 'path'
import * as fs from 'fs'
import { createHash } from 'crypto'
import { checkedLocal } from './local-target'
import { markdownLeaf } from '../infrastructure/markdown-file'
import { sampleDisk } from '../infrastructure/document-version-io'
import { Refusal } from './refusal'
import { idPattern,isObject } from './protocol'
import type { SourceLease } from '../infrastructure/document-source-transaction'

/** Client hints can narrow a reviewed scope. They never supply a trust anchor. */
export interface ProjectContext {
  client:string
  association:string
  generation:number
  source:'roots'|'local'
  roots:string[]
  task:string
  conversation?:string
  workingDirectory?:string
  targets:string[]
  checkpoint?:string
}
export interface ProjectPolicy {
  current:boolean
  projects:string[]
  documents:string[]
  excluded:string[]
}
const refuse=():never=>{throw new Refusal('DOC_NOT_AUTHORIZED')}
const inside=(root:string,file:string)=>{
  const rel=path.relative(root,file)
  return !path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep)
}
const same=(a:string,b:string)=>path.relative(a,b)===''
const token=(s:unknown)=>typeof s==='string' && idPattern.test(s)
const paths=(list:unknown,max:number):string[]=>{
  if (!Array.isArray(list) || list.length>max) return refuse()
  const result:string[]=[]
  for (const raw of list) {
    if (typeof raw!=='string' || raw.length>1024 || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(raw)) return refuse()
    const file=raw.replaceAll('/',path.sep),root=path.parse(file).root
    if (!path.isAbsolute(file) || /^[/\\]{2}/.test(file) || process.platform==='win32' && !/^[a-z]:\\$/i.test(root) ||
        file!==path.normalize(file) || file===root || file.endsWith(path.sep) || /[:*?"<>|]/.test(file.slice(root.length)) ||
        file.slice(root.length).split(path.sep).some(s=>/[. ]$/.test(s)) || result.some(item=>same(item,file))) return refuse()
    result.push(file)
  }
  return result
}
export function projectContext(value:unknown,client?:string):ProjectContext {
  if (!isObject(value) || !client || !['codex','trae','dsh'].includes(client) || value.client!==client ||
      !token(value.association) || !token(value.task) || typeof value.generation!=='number' ||
      !Number.isSafeInteger(value.generation) || value.generation<1 || !['roots','local'].includes(String(value.source)) ||
      Object.keys(value).some(k=>!['client','association','generation','source','roots','task','targets','checkpoint','conversation','workingDirectory'].includes(k)) ||
      value.conversation!==undefined && (client!=='codex' || !token(value.conversation)) ||
      value.workingDirectory!==undefined && (client!=='dsh' && (client!=='codex' || !value.conversation) || value.source!=='local') ||
      value.checkpoint!==undefined && (typeof value.checkpoint!=='string' || !/^[a-f0-9]{64}$/.test(value.checkpoint))) return refuse()
  const roots=paths(value.roots,8),targets=paths(value.targets,16)
  if (value.source!==(roots.length?'roots':'local') || targets.some(f=>!markdownLeaf(path.basename(f)))) return refuse()
  return {client,association:value.association as string,generation:value.generation,source:value.source as ProjectContext['source'],
    roots,task:value.task as string,targets,checkpoint:value.checkpoint as string|undefined,conversation:value.conversation as string|undefined,
    workingDirectory:value.workingDirectory===undefined?undefined:paths([value.workingDirectory],1)[0]}
}

export function permitted(file:string,excluded:string[]) {
  if (file.split(path.sep).some(s=>/^(?:\.|appdata$|windows$|program files(?: \(x86\))?$|programdata$|node_modules$|system volume information$)/i.test(s)) ||
      excluded.some(root=>inside(root,file)) ||
      [process.env.CODEX_HOME,process.env.APPDATA,process.env.LOCALAPPDATA,process.env.SystemRoot].some(root=>root && inside(root,file))) refuse()
}
export function reviewedSource(source:string,excluded:string[]) {
  const [root]=paths([source],1)
  permitted(root,excluded)
  if (root!==source || excluded.some(item=>inside(root,item))) refuse()
  return anchor(root,true)
}
function anchor(file:string,folder:boolean) {
  const s=checkedLocal(file,folder)
  if (!s.ino || !same(fs.realpathSync.native(file),file)) return refuse()
  return [s.dev,s.ino,s.birthtimeNs].join(':')
}
export function reviewedPolicy(value:unknown) {
  if (!isObject(value) || typeof value.current!=='boolean' || Object.keys(value).sort().join()!=='current,documents,excluded,projects') return refuse()
  const projects=paths(value.projects,8),documents=paths(value.documents,16),excluded=paths(value.excluded,16)
  if (!value.current && !projects.length && !documents.length) return refuse()
  const policy={current:value.current,projects,documents,excluded}
  const anchors=[...projects.map(root=>{
    permitted(root,excluded)
    if (same(root,process.env.USERPROFILE || process.env.HOME || path.parse(root).root)) return refuse()
    return anchor(root,true)
  }),...documents.map(file=>{
    permitted(file,excluded)
    if (!markdownLeaf(path.basename(file))) return refuse()
    return anchor(path.dirname(file),true)+'/'+anchor(file,false)
  })]
  return {policy,anchors}
}

function targetIdentity(target:string) {
  const parent=anchor(path.dirname(target),true)
  const physical=fs.lstatSync(target,{throwIfNoEntry:false}) ? anchor(target,false) : undefined
  return {parent,physical}
}
const workspaceOf=(context:ProjectContext)=>context.workingDirectory?[context.workingDirectory]:context.roots

export function bindProject(review:ReturnType<typeof reviewedPolicy>,context:ProjectContext,file:string) {
  const {current,projects,documents,excluded}=review.policy
  const selected=context.targets.length ? context.targets.some(item=>same(item,file)) : current
  const workspace=workspaceOf(context)
  const roots=workspace.map(root=>anchor(root,true))
  function verify(target:string) {
    permitted(target,excluded)
    const exact=documents.some(item=>same(item,target))
    const project=projects.some(root=>inside(root,target)) && workspace.some(root=>inside(root,target))
    if (!exact && !project) refuse()
  }
  permitted(file,excluded)
  if (!selected) return refuse()
  for (const target of context.targets) verify(target)
  const targets=context.targets.map(targetIdentity)
  const signature=JSON.stringify({policy:review.policy,anchors:review.anchors})
  return ()=>{
    try {
      permitted(file,excluded)
      return JSON.stringify(reviewedPolicy(review.policy))===signature &&
        workspace.every((root,i)=>anchor(root,true)===roots[i]) &&
        context.targets.every((target,i)=>{
          const now=targetIdentity(target),before=targets[i]
          // A planned output may appear after exclusive creation. Never follow a replacement link.
          return before.parent===now.parent && (!before.physical || before.physical===now.physical)
        })
    } catch {return false}
  }
}

export function projectCheckpoint(ctx:ProjectContext,lease:SourceLease,revision:string) {
  const file=lease.key.replaceAll('/',path.sep)
  const {checkpoint:_,...binding}=ctx
  const {physical,modified,sha}=sampleDisk(file).version
  return createHash('sha256').update(JSON.stringify([binding,revision,lease.renderer,lease.generation,lease.revision,
    workspaceOf(ctx).map(root=>anchor(root,true)),ctx.targets.map(targetIdentity),
    file,anchor(path.dirname(file),true),anchor(file,false),physical,modified,sha,lease.markdown])).digest('hex')
}
