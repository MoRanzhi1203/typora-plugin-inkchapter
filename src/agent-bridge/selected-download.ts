import * as path from 'path'
import { lstatSync } from 'fs'
import { boundedImageReferences } from '../image-management/image-asset-model'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import type { imagePlacementCandidate } from '../image-management/image-placement-candidate'
import { inspect,single } from '../image-management/image-validation'
import { scopePathKey } from '../image-management/image-scope-settings'
import type { RepositoryAccess } from '../image-management/repository-access'
import type { PolicyEditor } from '../image-management/image-policy-edit'
import { identity,readVerified,sha } from './local-target'
import { Refusal,opaque } from './document'
import { checkIndex } from './gallery'
import type { DirectoryResolver } from './image-directories'
import type { Listed } from './repository-write'
import type { Args } from './protocol'
import type { TaskPlan } from './tasks'

type DocumentSelection = { lease:SourceLease; indices:number[]; place?:typeof imagePlacementCandidate }
type Match = { index:number; id:string; web?:string }
type WebRow = { web:string; expires:number }
type Planned = { mode:'files'|'document'|'localize'; matches:Match[]; id:string; ids:string[]; generation:number; baseline:string; version:string; expires:number; hash:string;
  target:string; directory:string; policy:string; index:string }
const changed = ():never => { throw new Refusal('RESOURCE_CHANGED') }
const stale = ():never => { throw new Refusal('STALE_PLAN') }
function state(file:string,dir:string,digest:string) {
  if (!lstatSync(file,{ throwIfNoEntry:false })) return null
  const stamp = identity(file,false,dir)
  if (sha(new Uint8Array(readVerified(file,single,dir))) !== digest) throw new Refusal('TARGET_UNSAFE')
  return stamp
}

/** A destination grant is independent from reading a remote image. No URL or directory argument crosses the bridge. */
export class SelectedDownload {
  private pending?:Planned
  constructor(private access:()=>RepositoryAccess,private files:Map<string,Listed>,private now:()=>number,private webGrant?:(raw:string)=>string) {}
  release() { this.pending = undefined }
  fork() { return new SelectedDownload(this.access,this.files,this.now,this.webGrant) }
  private async readListed(row:Listed,signal:AbortSignal,check:()=>void) {
    const { item,choice } = row, api = this.access().client(choice,signal,check)
    const fresh = await api.recheck(item.repo)
    if (fresh.commit !== item.repo.commit || fresh.tree !== item.repo.tree) changed()
    const { bytes } = await api.read(fresh,item.path,item.blob)
    if (bytes.length !== item.size) changed()
    return bytes
  }
  async readDocumentImage(lease:SourceLease,index:number,generation:number,max:number,signal:AbortSignal,check:()=>void) {
    const [{ id }] = this.match({ lease,indices:[index] },generation,{})
    const row = this.files.get(id) ?? stale()
    if (row.item.size <= 0 || row.item.size > max) throw new Refusal('LIMIT_EXCEEDED')
    const current = ()=>{
      check()
      if (row.expires <= this.now() || this.files.get(id)!==row || row.generation!==generation) stale()
    }
    current()
    const bytes = await this.readListed(row,signal,current)
    current()
    return bytes
  }
  private match(doc:DocumentSelection,generation:number,args:Args):Match[] {
    const catalog = this.access(), refs = boundedImageReferences(doc.lease)
    if (!refs) throw new Refusal('LIMIT_EXCEEDED')
    if (this.webGrant) {
      const keys = new Map<string,string>()
      return doc.indices.map((index,i)=>{
        const source = refs[index]?.resolved.remoteUrl
        if (!source) throw new Refusal('TARGET_UNSAFE')
        try {
          const web = this.webGrant!(source), id = keys.get(web) ?? args.targets![i].resourceId
          keys.set(web,id)
          return { index,id,web }
        } catch { throw new Refusal('ACCESS_UNVERIFIED') }
      })
    }
    const active = [...this.files.entries()].filter(([,r])=>r.generation === generation && r.expires > this.now() && r.item.kind === 'image')
    const repos = [...new Set(active.map(([,r])=>r.item.repo))]
    return doc.indices.map(index=>{
      const url = refs[index]?.resolved.remoteUrl
      if (!url) throw new Refusal('TARGET_UNSAFE')
      try {
        const { repo,file } = catalog.locateRepositoryImage(url,repos)
        const rows = active.filter(([,r])=>r.item.repo === repo && r.item.path === file)
        if (rows.length === 1) return { index,id:rows[0][0] }
      } catch { /* missing, ambiguous or unapproved URL */ }
      throw new Refusal('ACCESS_UNVERIFIED')
    })
  }
  plan(args:Args,generation:number,baseline:string,directory:DirectoryResolver,policy:()=>PolicyEditor|undefined,doc?:DocumentSelection,created?:Map<string,string>):TaskPlan {
    const mode = doc?.place ? 'localize' : doc ? 'document' : 'files'
    const saved = args.planId ? this.pending : undefined, version = args.version!
    if (args.planId && (!saved || saved.mode !== mode || saved.id !== args.planId || saved.hash !== args.candidateHash || saved.version !== version ||
      saved.generation !== generation || saved.baseline !== baseline || saved.expires <= this.now())) stale()
    const matches = saved?.matches ?? (doc ? this.match(doc,generation,args) : [])
    const ids = saved?.ids ?? (doc ? [...new Set(matches.map(m=>m.id))] : args.targets!.map(t=>t.resourceId))
    const target = saved?.target ?? (doc?.place ? 'relative' : args.target!)
    if (new Set(ids).size !== ids.length) throw new Refusal('INVALID_REQUEST')
    const rows = ids.map((id):Listed|WebRow=>this.webGrant ? { web:matches.find(m=>m.id===id)?.web ?? stale(),expires:saved?.expires ?? this.now()+60000 } : this.files.get(id) ?? stale())
    if (rows.some(r=>'item' in r && r.item.kind !== 'image')) throw new Refusal('TARGET_UNSAFE')
    const location = () => directory('downloadRoot'), dir = location(), catalog = this.access(), index = catalog.index
    const editor = policy()?.service ?? stale()
    return { preview:()=>({ title:this.webGrant ? '保存网站图片' : '保存仓库图片',lines:[],canRun:true }),run:async ctx=>{
      this.release()
      const check = () => {
        ctx.check()
        if (saved && saved.expires <= this.now() || rows.some((r,i)=>r.expires <= this.now() || 'item' in r && (r.generation !== generation || this.files.get(ids[i]) !== r))) stale()
        if (policy()?.service !== editor || location() !== dir || this.access().index !== index || saved && (saved.directory !== dir || saved.index !== index)) changed()
        checkIndex(index)
      }
      const current = () => { try { check(); return true } catch { return false } }
      let limit = single
      const settings = async () => {
        const scope = await editor.editContext(current), cfg = scope.resolved.settings
        check()
        if (!cfg.enabled || !cfg.initialized || !scope.documentPath || scopePathKey(scope.documentPath) !== scopePathKey(ctx.lease.key)) changed()
        limit = Math.min(single,cfg.limits.downloadMaxBytes)
        if (rows.some(r=>'item' in r && (r.item.size <= 0 || r.item.size > limit)) ||
          rows.reduce((n,r)=>n+('item' in r ? r.item.size : 0),0)>32*1024*1024) throw new Refusal('LIMIT_EXCEEDED')
        return JSON.stringify(cfg)
      }
      try {
        check()
        if (target === 'document' && path.relative(dir,path.dirname(ctx.lease.key))) throw new Refusal('PERMISSION_DENIED')
        const binding = await settings()
        if (saved && saved.policy !== binding) changed()
        let remaining = 32*1024*1024
        const load = async (row:Listed|WebRow) => {
          if (remaining <= 0) throw new Refusal('LIMIT_EXCEEDED')
          const bytes = 'web' in row ? await catalog.fetchAuthorizedImage(row.web,this.webGrant!,Math.min(limit,remaining),ctx.signal,check) : await this.readListed(row,ctx.signal,check)
          if (bytes.length > limit || (remaining -= bytes.length) < 0) throw new Refusal('LIMIT_EXCEEDED')
          const image = inspect(bytes), ext = image.format === 'svg+xml' ? 'svg' : image.format
          const name = 'image-'+image.hash.slice(0,24)+'.'+ext, file = path.join(dir,name)
          check()
          return { image,items:'item' in row ? [row.item] : [],web:'web' in row ? row.web : undefined,name,file,stamp:state(file,dir,image.hash) }
        }
        const locations = new Map<string,string>()
        const files = new Map<string,Awaited<ReturnType<typeof load>>>()
        const selections = []
        for (const [i,row] of rows.entries()) {
          ctx.progress(i,rows.length)
          const entry = await load(row), prior = files.get(entry.name)
          locations.set(ids[i],entry.file)
          if (prior && (prior.image.hash !== entry.image.hash || prior.stamp !== entry.stamp)) changed()
          if (prior) { if ('item' in row) prior.items.push(row.item) }
          else files.set(entry.name,entry)
          selections.push({ resourceId:ids[i],name:entry.name,kind:'image',...('item' in row && { group:row.choice.slot }),bytes:entry.image.bytes.length,
            state:prior ? 'duplicate' : entry.stamp && created?.get(entry.file) !== entry.stamp ? 'reuse' : 'create',sha256:entry.image.hash })
        }
        const unique = [...files.values()]
        let next = ctx.lease.markdown
        const destinations = new Map<string,string>()
        if (doc?.place) {
          for (const { index,id } of [...matches].sort((a,b)=>b.index-a.index)) {
            const file = locations.get(id) ?? stale()
            const result = doc.place({ ...ctx.lease,markdown:next },{ target:'relative',occurrence:index },file,'')
            if (typeof result === 'string') throw new Refusal(result)
            if (!result.resolved) changed()
            destinations.set(file,result.resolved!)
            next = result.next
          }
        }
        const draftHash = doc?.place ? sha(new Uint8Array(Buffer.from(next))) : undefined
        const hash = sha(new Uint8Array(Buffer.from(JSON.stringify([mode,matches,draftHash,target,selections,unique.map(f=>created?.get(f.file) === f.stamp ? null : f.stamp)]))))
        if (!saved) {
          const id = opaque(), expires = Math.min(this.now()+60000,...rows.map(r=>r.expires))
          this.pending = { mode,matches,id,ids,generation,baseline,version,expires,hash,target,directory:dir,policy:binding,index }
          ctx.verified({ result:doc?.place ? 'IMAGE_LOCALIZATION_PLANNED' : 'IMAGE_DOWNLOAD_PLANNED',planId:id,expiresAt:expires,sha256:hash,
            details:{ target,mode,draftHash,files:unique.length,references:doc ? matches.length : ids.length } })
          return { items:selections }
        }
        if (hash !== saved.hash) changed()
        const written = new Map<string,string>()
        for (const [i,{ items,name,file,stamp,image,web }] of unique.entries()) {
          ctx.progress(i,unique.length)
          const authorize = async () => {
            if (await settings() !== binding) changed()
            await ctx.beforeEffect!(); check()
          }
          await authorize()
          if (state(file,dir,image.hash) !== stamp) changed()
          let published:string|null = null
          const result = await catalog.download(items,image.bytes,image.hash,{
            file,existing:!!stamp,
            beforeFile:async()=>{ await authorize(); if (state(file,dir,image.hash)) changed(); ctx.effect() },
            verifyFile:async()=>{
              check(); published = state(file,dir,image.hash)
              if (!published || stamp && published !== stamp) changed()
              ctx.verified({ result:stamp ? 'IMAGE_FILE_REUSED' : 'IMAGE_FILE_VERIFIED',relative:name,sha256:image.hash,bytes:image.bytes.length })
              await authorize()
            },
            beforeIndex:()=>{ check(); if (!published || state(file,dir,image.hash) !== published) changed(); ctx.effect() },
          },current,ctx.signal,web)
          check()
          if (!published || state(file,dir,image.hash) !== published) changed()
          written.set(file,published!)
          if (!stamp) created?.set(file,published!)
          ctx.verified({ result:'IMAGE_INDEX_VERIFIED',relative:name,sha256:image.hash,details:{ kind:result } })
        }
        if (doc?.place) {
          if (await settings() !== binding) changed()
          await ctx.commit(next,()=>{
            if (this.now() >= saved.expires || location() !== dir || this.access().index !== index || policy()?.service !== editor) stale()
            for (const { file,image } of unique) {
              const resolved = destinations.get(file) ?? stale(), stamp = written.get(file) ?? stale()
              if (state(file,dir,image.hash) !== stamp || resolved !== file && identity(resolved) !== stamp) changed()
            }
          })
        }
        ctx.progress(unique.length,unique.length)
      } catch (error) {
        if (error instanceof Refusal) throw error
        check(); throw new Refusal('ACCESS_UNVERIFIED')
      }
    } }
  }
}
