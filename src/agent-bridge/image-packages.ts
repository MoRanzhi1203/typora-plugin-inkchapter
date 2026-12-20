import * as path from 'path'
import { lstatSync } from 'fs'
import { boundedImageReferences,parseProjectImageManifest,isPathInside } from '../image-management/image-asset-model'
import { decodeInlineImage,inspect,single } from '../image-management/image-validation'
import { markdownLeaf } from '../infrastructure/markdown-file'
import { documentFolder } from './document-files'
import { identity,readVerified,sha } from './local-target'
import { Refusal,opaque } from './document'
import type { DirectoryResolver } from './image-directories'
import type { Args } from './protocol'
import type { TaskPlan,TaskServices } from './tasks'

type Review = { id:string; hash:string; generation:number; baseline:string; version:string; expires:number; receive:boolean; name:string; zip:boolean }
const unsafe = ():never=>{ throw new Refusal('TARGET_UNSAFE') }
const stale = ():never=>{ throw new Refusal('STALE_PLAN') }
const changed = ():never=>{ throw new Refusal('RESOURCE_CHANGED') }
const exists = (file:string)=>!!lstatSync(file,{ throwIfNoEntry:false })
const digest = (data:Buffer)=>sha(new Uint8Array(data))
const limit = 32*1024*1024

/** Supplied paths are local grants. Only a new directory leaf crosses the protocol. */
export class ImagePackages {
  private pending?:Review
  constructor(private now:()=>number) {}
  release() { this.pending = undefined }
  plan(args:Args,receive:boolean,generation:number,baseline:string,services:TaskServices,dir:DirectoryResolver):TaskPlan {
    const saved = args.planId ? this.pending : undefined, version = args.version!
    if (args.planId && (!saved || args.planId!==saved.id || args.candidateHash!==saved.hash || saved.receive!==receive ||
        saved.generation!==generation || saved.version!==version || saved.baseline!==baseline || saved.expires<=this.now())) stale()
    const name = saved?.name ?? args.name!, zip = saved?.zip ?? args.method==='zip'
    if (!name || !markdownLeaf(name+'.md') || /[. ]$/.test(name)) unsafe()
    const root = dir('packageSource'), parent = dir('packageTarget'), out = path.join(parent,name)
    if (path.dirname(out)!==parent || !path.relative(root,out) || isPathInside(root,out) || isPathInside(out,root) || exists(out)) unsafe()
    const catalog = services.repositories?.() ?? stale(), api = catalog.packages, policy = services.policy?.()?.service ?? stale()
    return { preview:()=>({ title:receive ? '接收分享包' : '导出分享包',lines:[],canRun:true }),run:async ctx=>{
      this.release()
      const stamps = new Map<string,string>()
      const check = ()=>{
        ctx.check()
        if (saved && this.now()>=saved.expires) stale()
        if (dir('packageSource')!==root || dir('packageTarget')!==parent || services.policy?.()?.service!==policy || services.repositories?.()?.index!==catalog.index) changed()
        for (const [file,stamp] of stamps) if (identity(file)!==stamp) changed()
      }
      const current = ()=>{ try { check(); return true } catch { return false } }
      const read = (file:string)=>{
        const bytes = readVerified(file,single,root)
        stamps.set(file,identity(file,false,root)); return bytes
      }
      try {
        const settings = async()=>{
          if (receive) return undefined
          const scope = await policy.editContext(current), cfg = scope.resolved.settings
          if (!scope.documentPath || path.relative(scope.documentPath,ctx.lease.key) || !cfg.enabled || !cfg.initialized || cfg.placement==='global') unsafe()
          return cfg
        }
        const cfg = await settings(), binding = JSON.stringify(cfg)
        const source = receive ? await api.findShareDocument(root) ?? unsafe() : documentFolder(ctx.lease).original
        if (!markdownLeaf(path.basename(source)) || !/\.md$/i.test(source)) unsafe()
        const assetRoot = cfg ? api.resolveImagePlacement(source,cfg) ?? unsafe() : root
        if (cfg && (path.relative(cfg.placement==='project' ? cfg.projectRoot : path.dirname(source),root) ||
            (path.relative(root,assetRoot) && !isPathInside(root,assetRoot)))) unsafe()
        if (cfg && exists(assetRoot)) identity(assetRoot,true)
        const content = api.decodeProjectMarkdown(new Uint8Array(read(source)))
        if (!receive && content!==ctx.lease.markdown) throw new Refusal('PROTECTED_SOURCE')
        const refs = boundedImageReferences({ markdown:content,key:source })
        if (!refs || refs.length>128) throw new Refusal('LIMIT_EXCEEDED')
        const manifestPath = path.join(root,api.manifestName), manifest = receive && exists(manifestPath) ? read(manifestPath) : undefined
        const entries = manifest ? parseProjectImageManifest(JSON.parse(manifest.toString('utf8'))).manifest ?? unsafe() : null
        const known = new Map<string,string>()
        for (const asset of entries?.assets ?? []) {
          const item = path.resolve(root,asset.projectRelativePath).toLowerCase()
          if (known.has(item) || !isPathInside(root,item)) unsafe()
          known.set(item,asset.sha256)
        }
        const hashes:string[] = [], local = new Map<string,string>()
        let total = 0, remote = 0
        for (const [i,{ resolved:r }] of refs.entries()) {
          ctx.progress(i,refs.length); ctx.check()
          if (r.kind==='data') { hashes.push(decodeInlineImage(r.decoded).hash); continue }
          if (r.remoteUrl) { remote++; hashes.push(digest(Buffer.from(r.remoteUrl))); continue }
          const file = r.fsPath ?? unsafe()
          if (!isPathInside(assetRoot,file)) unsafe()
          if (!local.has(file)) {
            const bytes = read(file), hash = inspect(bytes).hash
            if ((total+=bytes.length)>limit) throw new Refusal('LIMIT_EXCEEDED')
            if (entries && known.get(file.toLowerCase())!==hash) changed()
            local.set(file,hash)
          }
          hashes.push(local.get(file)!)
        }
        check()
        const hash = digest(Buffer.from(JSON.stringify([receive,zip,name,root,parent,binding,[...stamps],digest(Buffer.from(content)),hashes,manifest && digest(manifest)])))
        if (!saved) {
          const id = opaque(), expires = this.now()+60000
          this.pending = { id,hash,expires,generation,version,baseline,receive,name,zip }
          ctx.verified({ result:'IMAGE_PACKAGE_PLANNED',planId:id,sha256:hash,expiresAt:expires,bytes:total,
            details:{ receive,name,zip,images:local.size,remote,manifest:!!manifest,references:refs.length } })
          return
        }
        if (saved.hash!==hash) changed()
        let fault:unknown, started = false
        const authorize = async()=>{
          try {
            if (JSON.stringify(await settings())!==binding) changed()
            await ctx.beforeEffect!(); check()
            if (!started && exists(out)) unsafe()
            if (receive && exists(manifestPath)!==!!manifest) changed()
            return true
          } catch (e) { fault=e; throw e }
        }
        const publish = ()=>{ check(); ctx.effect(); started=true }
        await authorize()
        let published:ReadonlyMap<string,string> = new Map()
        const result = receive ? await api.importSharePackage({ packageDir:root,targetProjectRoot:out,targetAssetRoot:path.join(out,'assets'),
          signal:ctx.signal,current,downloadRemote:false,overwrite:false,
          confirmNewProject:(file,count,used)=>file===source && count===refs.length && used===!!manifest && current(),
          beforePublish:async()=>{ await authorize(); publish() } }) :
          await api.exportSharePackage({ documentPath:source,projectRoot:root,assetRoot,outDir:out,zip,
            snapshot:{ markdown:content,current,revalidatePolicy:authorize },beforePublish:files=>{ published=files; publish() } })
        if (fault) throw fault
        check()
        if (!result.ok || !result.documentPath || path.dirname(result.documentPath)!==out) throw new Refusal('TASK_FAILED')
        const bytes = readVerified(result.documentPath,single,out), markdown = api.decodeProjectMarkdown(new Uint8Array(bytes))
        const copied = boundedImageReferences({ markdown,key:result.documentPath })
        if (!copied || copied.length!==hashes.length) return changed()
        for (const [i,{resolved:r}] of copied.entries()) {
          const actual = r.remoteUrl ? digest(Buffer.from(r.remoteUrl)) : r.kind==='data' ? decodeInlineImage(r.decoded).hash :
            inspect(readVerified(r.fsPath ?? unsafe(),single,out)).hash
          if (hashes[i]!==actual) changed()
        }
        const details:Record<string,unknown> = { name,images:local.size,remote,references:refs.length }
        if ('manifestPath' in result) {
          if (!published.size) changed()
          for (const [file,expected] of published) {
            if (digest(readVerified(path.join(out,file),limit+single*2,out))!==expected) changed()
          }
          const data = readVerified(result.manifestPath ?? unsafe(),single,out), review = parseProjectImageManifest(JSON.parse(data.toString('utf8')))
          if (!review.ok || !review.manifest || review.manifest.assets.length!==local.size) return changed()
          for (const entry of review.manifest.assets) {
            if (digest(readVerified(path.resolve(out,entry.projectRelativePath),single,out))!==entry.sha256) changed()
          }
          details.manifestSha256 = digest(data)
          if (zip) {
            const archive = readVerified(result.zipPath ?? unsafe(),limit+single*2,out)
            if (archive.readUInt32LE(0)!==0x04034b50 || archive.readUInt32LE(archive.length-22)!==0x06054b50) changed()
            details.zipSha256 = digest(archive); details.zipBytes = archive.length
          }
        } else if (result.downloaded || result.uploaded || result.manifestUsed!==!!manifest) changed()
        check(); ctx.verified({ result:receive ? 'IMAGE_PACKAGE_RECEIVED' : 'IMAGE_PACKAGE_VERIFIED',sha256:digest(bytes),bytes:bytes.length,details })
      } catch (error) {
        if (error instanceof Refusal) throw error
        check(); throw new Refusal('ACCESS_UNVERIFIED')
      }
    } }
  }
}
