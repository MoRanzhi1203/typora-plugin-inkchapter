import * as fs from 'fs/promises'
import * as path from 'path'
import { inspect,single } from '../image-management/image-validation'
import type { DirectoryResolver } from './image-directories'
import type { Args } from './protocol'
import type { TaskPlan,TaskServices,ResourceFact } from './tasks'
import { checkedLocal,identity,readVerified } from './local-target'
import { opaque,Refusal } from './document'

interface Entry { name:string; stamp:string; size:number }
interface Binding { generation:number; version:string; expires:number }
export function sourceTool(tool:string) {
  return tool === 'inkchapter_list_image_sources' || tool === 'inkchapter_read_image_source' || tool === 'inkchapter_copy_image'
}
const stale = ():never => { throw new Refusal('STALE_PLAN') }
const changed = ():never => { throw new Refusal('RESOURCE_CHANGED') }

/** Only the user supplies a directory. Filenames come from one bounded, nonrecursive enumeration. */
export class ImageSources {
  private listing?:Binding & { entries:Map<string,Entry> }
  private content?:Binding & { id:string; bytes:Buffer; source?:string }
  constructor(private directory:DirectoryResolver|undefined,private now:()=>number) {}
  dispose() { this.listing = this.content = undefined }
  private root() { return this.directory?.('sourceRoot') ?? stale() }
  private check(binding:Binding|undefined,version:string,generation:number) {
    if (!binding || binding.version !== version || binding.generation !== generation || binding.expires <= this.now()) stale()
  }
  resolve(id:string,version:string,generation:number) {
    this.check(this.listing,version,generation)
    const item = this.listing!.entries.get(id) ?? stale(), root = this.root(), file = path.join(root,item.name)
    if (item.stamp !== identity(file,false,root)) changed()
    return { file,root,item }
  }
  match(file:string,version:string,generation:number) {
    this.check(this.listing,version,generation)
    const root = this.root(), leaf = path.basename(file)
    if (!path.isAbsolute(file) || path.relative(root,path.dirname(file))) throw new Refusal('TARGET_UNSAFE')
    const entries = [...this.listing!.entries].filter(([,entry])=>entry.name === leaf)
    if (entries.length !== 1) throw new Refusal('TARGET_UNSAFE')
    const id = entries[0][0]
    if (this.resolve(id,version,generation).file !== file && identity(file,false,root) !== entries[0][1].stamp) changed()
    return id
  }
  expires(id:string,version:string,generation:number) {
    this.resolve(id,version,generation)
    return this.listing!.expires
  }
  read(id:string,version:string,generation:number) {
    const { file,root,item } = this.resolve(id,version,generation)
    const data = inspect(readVerified(file,single,root))
    if (this.resolve(id,version,generation).item !== item) changed()
    return { ...data,file }
  }
  private async list(check:()=>void,version:string,generation:number) {
    this.listing = undefined
    const root = this.root(), folder = await fs.opendir(root), entries = new Map<string,Entry>()
    let count = 0
    for await (const entry of folder) {
      if (++count > 4096) throw new Refusal('LIMIT_EXCEEDED')
      if (count%32 === 0) { await new Promise(resolve=>setTimeout(resolve,0)); check(); this.root() }
      const name = entry.name
      if (!entry.isFile() || name.startsWith('.') || name.length > 160 || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name) ||
        !/\.(?:png|jpe?g|gif|webp|svg)$/i.test(name)) continue
      const file = path.join(root,name)
      try {
        const stat = checkedLocal(file,false,root)
        if (!stat.size || stat.size > BigInt(single)) continue
        entries.set(opaque(),{ name,stamp:identity(file,false,root),size:Number(stat.size) })
      } catch { continue }
      if (entries.size > 512) throw new Refusal('LIMIT_EXCEEDED')
    }
    check(); this.root()
    const expires = this.now()+180000
    this.listing = { version,generation,entries,expires }
    return { expires,items:[...entries].map(([resourceId,r])=>({ resourceId,name:r.name,bytes:r.size,kind:'image',state:'unchecked' })) }
  }
  private chunk(id:string,offset=0) {
    const content = this.content
    if (!content || content.id !== id || content.expires <= this.now()) throw new Refusal('STALE_PLAN')
    if (content.source) this.resolve(content.source,content.version,content.generation)
    if (offset < 0 || offset >= content.bytes.length) throw new Refusal('INVALID_REQUEST')
    const end = Math.min(offset+18432,content.bytes.length)
    return { offset,base64:content.bytes.subarray(offset,end).toString('base64'),nextOffset:end < content.bytes.length ? end : null }
  }
  plan(args:Args,generation:number,services:TaskServices,ref?:{ index:number; row:ResourceFact }):TaskPlan {
    const version = args.version!, source = ref ? undefined : args.resourceId
    if (args.method && !ref) stale()
    return { preview:()=>({ title:'图片来源',lines:[],canRun:true }),run:async ctx=>{
      ctx.check()
      if (!args.resourceId) {
        const { items,expires } = await this.list(ctx.check,version,generation)
        ctx.verified({ result:'IMAGE_SOURCES_LISTED',expiresAt:expires })
        return { items }
      }
      if (ref && args.method === 'info') {
        const details = services.imageInfo?.(ctx.lease,ref.index) ?? stale()
        ctx.check()
        ctx.verified({ result:'IMAGE_REFERENCE_INFO',details:{ ...ref.row,...details } })
        return
      }
      const rendered = args.method === 'rendered', inline = args.method === 'inline-markdown'
      const data = source ? this.read(source,version,generation) : inline ? await services.inlineMarkdown?.(ctx.lease,ref!.index,ctx.signal) ?? stale() :
        rendered ? await services.renderedImage?.(ctx.lease,ref!.index) ?? stale() :
        services.uploadImage?.(ctx.lease,ref!.index) ?? stale()
      ctx.check()
      const id = opaque(), expires = Math.min(this.now()+180000,source ? this.listing!.expires : Infinity)
      this.content = { id,version,generation,expires,bytes:data.bytes,source }
      ctx.verified({ result:inline ? 'INLINE_MARKDOWN_VERIFIED' : 'IMAGE_BYTES_VERIFIED',sha256:data.hash,bytes:data.bytes.length,expiresAt:expires,details:{ format:data.format,rendered } })
      return { chunk:offset=>this.chunk(id,offset) }
    } }
  }
}
