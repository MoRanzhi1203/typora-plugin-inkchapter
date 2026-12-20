import * as path from 'path'
import { lstatSync } from 'fs'
import { describe,sampleDisk,digest } from '../infrastructure/document-version-io'
import { markdownLeaf } from '../infrastructure/markdown-file'
import { identity,checkedLocal } from './local-target'
import { opaque,Refusal } from './document'
import type { Args } from './protocol'
import type { DirectoryResolver } from './image-directories'
import type { TaskPlan,TaskServices } from './tasks'

interface Review { version:string;generation:number;baseline:string;id:string;hash:string;expires:number;name:string }
const unsafe = ():never=>{ throw new Refusal('TARGET_UNSAFE') }
const changed = ():never=>{ throw new Refusal('RESOURCE_CHANGED') }
const stale = ():never=>{ throw new Refusal('STALE_PLAN') }

/** An explicit copy to a bound directory is the programmatic equivalent of a drop.
 * Never synthesize pointer events or let the OS decide whether to move the original. */
export class MarkdownTransfer {
  private pending?:Review
  constructor(private now:()=>number) {}
  release() { this.pending=undefined }
  plan(args:Args,generation:number,baseline:string,services:TaskServices,dir:DirectoryResolver):TaskPlan {
    const saved = args.planId ? this.pending : undefined,version = args.version!
    if (!!args.ownerEpoch!==!!args.planId || args.planId && (!saved || saved.id!==args.planId || saved.hash!==args.candidateHash ||
      saved.version!==version || saved.generation!==generation || saved.baseline!==baseline || saved.expires<=this.now())) stale()
    const name = saved?.name ?? args.name!
    if (!markdownLeaf(name)) unsafe()
    const from = dir('markdownSource'),to = dir('markdownTarget'),file = path.join(from,name),target = path.join(to,name)
    if (!path.relative(from,to) || path.dirname(file)!==from || path.dirname(target)!==to) unsafe()
    const api = services.navigationFiles?.() ?? stale()
    return {preview:()=>({title:'复制 Markdown 文件',canRun:true,lines:[name]}),run:async ctx=>{
      this.release()
      const check = ()=>{
        ctx.check()
        if (saved && saved.expires<=this.now()) stale()
        if (services.navigationFiles?.()!==api || dir('markdownSource')!==from || dir('markdownTarget')!==to) changed()
      }
      const verify = ()=>{
        check()
        if (lstatSync(target,{throwIfNoEntry:false})) unsafe()
        const open = api.open(), active = !path.relative(ctx.lease.key,file)
        if (!open.complete || open.paths.some(p=>!path.relative(p,target) || !active && !path.relative(p,file)) ||
            services.protectedDocument?.(file)!==false || services.protectedDocument(target)!==false) throw new Refusal('PROTECTED_SOURCE')
        if (checkedLocal(file,false,from).size>8388608n) throw new Refusal('LIMIT_EXCEEDED')
        const stamp = identity(file,false,from),sample = sampleDisk(file).version
        if (!sample.text || identity(file,false,from)!==stamp) unsafe()
        if (active && sample.text!==describe(ctx.lease.markdown).text) throw new Refusal('SOURCE_DISK_CONFLICT')
        return { stamp,sample,hash:digest(JSON.stringify([file,target,stamp,sample.sha])) }
      }
      try {
        const {stamp,sample,hash} = verify()
        if (!saved) {
          const id = opaque(),expires = this.now()+60000
          this.pending = {id,hash,version,generation,baseline,name,expires}
          ctx.verified({result:'FILE_COPY_PLANNED',planId:id,expiresAt:expires,sha256:hash,bytes:sample.size,details:{name,sourceSha256:sample.sha}})
          return
        }
        if (saved.hash!==hash) changed()
        const copied = await api.copy.copyOne(file,to,{vaultRoot:to,conflictPolicy:'skip',beforeCopy:async (source,destination)=>{
          if (source!==file || destination!==target) unsafe()
          await ctx.beforeEffect!()
          return ()=>{ if (verify().hash!==hash) changed(); ctx.effect() }
        }})
        check()
        if (copied.status!=='copied' || copied.destination!==target || copied.renamed) unsafe()
        const dest = identity(target,false,to)
        if (identity(file,false,from)!==stamp || sampleDisk(file).version.sha!==sample.sha ||
            sampleDisk(target).version.sha!==sample.sha || identity(target,false,to)!==dest) changed()
        check()
        ctx.verified({result:'FILE_COPY_VERIFIED',bytes:sample.size,sha256:sample.sha,details:{name,sourceRetained:true}})
      } catch (error) {
        if (error instanceof Refusal) throw error
        throw new Refusal('TARGET_UNSAFE')
      }
    } }
  }
}
