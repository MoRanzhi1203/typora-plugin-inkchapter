import * as fs from 'fs'
import * as path from 'path'
import { createExclusiveMarkdown,markdownLeaf } from '../infrastructure/markdown-file'
import { inspect,single,decodedDimensions } from '../image-management/image-validation'
import type { AssetPorts } from './assets'
import { documentFolder } from './document-files'
import { opaque,Refusal } from './document'
import { identity,readVerified,sha } from './local-target'
import type { Args } from './protocol'
import type { TaskContext,TaskPlan } from './tasks'

const stale = ():never => { throw new Refusal('STALE_PLAN') }
const unsafe = ():never => { throw new Refusal('TARGET_UNSAFE') }
export function shareRenderer(ports:AssetPorts) {
  const convert = ports.convert(), copies = ports.copies, numbering = copies?.numbering('object-md')
  if (!convert || !copies || !numbering) return
  const revision = copies.exportRevision()
  return async (ctx:Pick<TaskContext,'lease'|'progress'|'signal'|'check'>)=>{
    const { lease } = ctx, { folder,parent } = documentFolder(lease)
    const current = () => {
      ctx.check()
      if (ctx.signal.aborted || convert !== ports.convert() || copies.exportRevision() !== revision ||
          copies.numbering('object-md')?.owner !== numbering.owner || identity(folder,true) !== parent) stale()
      return true
    }
    current()
    const markdown = numbering.render(lease.markdown), stamps = new Map<string,string>()
    const readImage = (file:string) => {
      current()
      const stamp = identity(file,false,folder)
      if (stamps.has(file) && stamps.get(file) !== stamp) throw new Refusal('RESOURCE_CHANGED')
      stamps.set(file,stamp)
      return inspect(readVerified(file,single,folder))
    }
    const result = await convert({ markdown,file:lease.key,action:'share',current,readImage,progress:ctx.progress,
      validate:async uri=>{ await decodedDimensions(uri,ctx.signal) } })
    await result.verifyAssets()
    const verify = () => {
      current()
      if (numbering.render(lease.markdown) !== markdown) stale()
      for (const [file,stamp] of stamps) if (identity(file,false,folder) !== stamp) throw new Refusal('RESOURCE_CHANGED')
    }
    verify()
    const bytes = Buffer.from(result.markdown,'utf8')
    if (!bytes.length || bytes.toString('utf8') !== result.markdown || bytes.length > 32*1024*1024) throw new Refusal('LIMIT_EXCEEDED')
    return { bytes,hash:sha(new Uint8Array(bytes)),count:result.count,verify,revision,folder,parent }
  }
}

type Plan = { id:string; name:string; version:string; generation:number; baseline:string; hash:string; expires:number; revision:string; parent:string }
export class InlineShare {
  private pending?:Plan
  constructor(private now:()=>number) {}
  release() { this.pending = undefined }
  plan(args:Args,generation:number,baseline:string,render:NonNullable<ReturnType<typeof shareRenderer>>):TaskPlan {
    const saved = args.planId ? this.pending : undefined, version = args.version!
    if (args.planId && (!saved || saved.id !== args.planId || saved.hash !== args.candidateHash || saved.version !== version ||
        saved.generation !== generation || saved.baseline !== baseline || saved.expires <= this.now())) stale()
    const name = saved?.name ?? args.name!
    if (!markdownLeaf(name)) unsafe()
    return { preview:()=>({ title:'生成单文件分享稿',lines:[],canRun:true }),run:async ctx=>{
      this.release()
      const { folder,parent } = documentFolder(ctx.lease), file = path.join(folder,name)
      const absent = () => {
        if (identity(folder,true) !== parent || fs.lstatSync(file,{ throwIfNoEntry:false })) unsafe()
      }
      absent()
      const copy = await render(ctx)
      if (copy.folder !== folder || copy.parent !== parent) stale()
      const { bytes,hash,count,revision } = copy
      if (!saved) {
        absent()
        const id = opaque(), expires = this.now()+60000
        this.pending = { id,name,version,generation,baseline,hash,expires,revision,parent }
        ctx.verified({ result:'INLINE_SHARE_PLANNED',planId:id,expiresAt:expires,relative:name,bytes:bytes.length,sha256:hash,details:{ count } })
        return
      }
      if (hash !== saved.hash || revision !== saved.revision || parent !== saved.parent) stale()
      await ctx.beforeEffect!()
      copy.verify(); absent()
      if (this.now() >= saved.expires) stale()
      ctx.effect()
      const result = createExclusiveMarkdown(folder,name,bytes)
      if (!result.ok || identity(folder,true) !== parent) throw new Refusal('OUTCOME_UNKNOWN')
      ctx.verified({ result:'FILE_VERIFIED',relative:name,bytes:bytes.length,sha256:hash,details:{ count } })
    } }
  }
}
