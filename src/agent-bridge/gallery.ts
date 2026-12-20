import * as path from 'path'
import * as fs from 'fs'
import type { LibraryFile } from '../image-management/local-library'
import { inspect,single } from '../image-management/image-validation'
import { identity,readVerified,checkedLocal } from './local-target'
import { opaque,Refusal } from './document'
import type { AssetPorts } from './assets'
import type { Args } from './protocol'
import type { TaskPlan } from './tasks'

type Location = NonNullable<ReturnType<AssetPorts['library']>>
type Listing = { location:Location;root:string;generation:number;version:string;expires:number;rows:Map<string,LibraryFile> }
type Review = { listing:Listing;item:LibraryFile;resourceId:string;planId:string;stamp:string;hash:string;expires:number }
const changed = ():never => { throw new Refusal('RESOURCE_CHANGED') }
export function checkIndex(index:string) {
  const dir = path.dirname(index)
  if (path.basename(index) !== 'image-assets.json' || path.basename(dir) !== 'image') throw new Refusal('TARGET_UNSAFE')
  checkedLocal(path.dirname(dir),true)
  if (fs.lstatSync(dir,{ throwIfNoEntry:false })) checkedLocal(dir,true)
  if (fs.lstatSync(index,{ throwIfNoEntry:false })) checkedLocal(index)
}

/** Only opaque handles from this connection select files. Display names are never parsed as paths. */
export class Gallery {
  private listing?:Listing
  private review?:Review
  constructor(private location:AssetPorts['library'],private now:()=>number) {}
  release() { this.review = undefined }
  plan(args:Args,method:'list'|'verify'|'index',generation:number):TaskPlan {
    const location = this.location()
    if (!location) throw new Refusal('CAPABILITY_UNAVAILABLE')
    const root = identity(location.root,true), index = location.index
    checkIndex(index)
    const current = () => {
      const next = this.location()
      if (!next || next.root !== location.root || next.index !== index || identity(location.root,true) !== root) changed()
      checkIndex(index)
    }
    const listing = this.listing, item = listing?.rows.get(args.resourceId!), review = this.review
    if (method !== 'list' && (!listing || !item || listing.version !== args.version || listing.generation !== generation ||
        listing.root !== root || listing.location.index !== index || listing.location.root !== location.root || listing.expires <= this.now()))
      throw new Refusal('STALE_PLAN')
    if (method === 'index' && (!review || review.listing !== listing || review.item !== item || review.planId !== args.planId ||
        review.resourceId !== args.resourceId || review.expires <= this.now())) throw new Refusal('STALE_PLAN')
    this.release()
    if (method === 'list') this.listing = undefined
    return {
      preview:() => ({ title:'本地图库',lines:[],canRun:true }),
      run:async ctx => {
        const check = () => { ctx.check(); current() }
        check()
        const library = await location.open()
        check()
        if (method === 'list') {
          const rows = await library.list(ctx.signal)
          check()
          if (rows.length > 4096) throw new Refusal('LIMIT_EXCEEDED')
          const handles = new Map(rows.map(row => [opaque(),row]))
          const items = [...handles].map(([resourceId,r]) => ({ resourceId,kind:'image',state:r.indexed ? 'indexed' : 'unindexed',
            bytes:r.bytes,name:Array.from(r.name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'')).slice(0,100).join('') }))
          this.listing = { location,root,generation,version:args.version!,expires:this.now()+180000,rows:handles }
          ctx.verified({ result:'LIST_VERIFIED' })
          return { items }
        }
        const file = await library.resolve(item!), stamp = identity(file,false,location.root)
        const image = inspect(readVerified(file,single,location.root))
        const same = () => {
          check()
          if (identity(file,false,location.root) !== stamp || this.listing !== listing || listing!.expires <= this.now()) changed()
          return true
        }
        same()
        if (method === 'verify') {
          const known = await library.verifyItem(item!,false,same)
          same()
          const planId = opaque(), expiresAt = Math.min(listing!.expires,this.now()+30000)
          this.review = { listing:listing!,item:item!,resourceId:args.resourceId!,planId,stamp,hash:image.hash,expires:expiresAt }
          ctx.verified({ result:known === 'known' ? 'INDEX_VERIFIED' : 'NOT_INDEXED',bytes:image.bytes.length,sha256:image.hash,planId,expiresAt })
          return
        }
        if (review!.stamp !== stamp || review!.hash !== image.hash) changed()
        await ctx.beforeEffect!()
        await library.verifyItem(item!,true,same,() => {
          same()
          if (review!.expires <= this.now() || inspect(readVerified(file,single,location.root)).hash !== image.hash) changed()
          ctx.effect()
        })
        same()
        if (inspect(readVerified(file,single,location.root)).hash !== image.hash) changed()
        ctx.verified({ result:'INDEX_VERIFIED',bytes:image.bytes.length,sha256:image.hash })
      },
    }
  }
}
