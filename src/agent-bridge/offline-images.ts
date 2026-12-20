import * as fs from 'fs'
import * as path from 'path'
import { markdownLeaf } from '../infrastructure/markdown-file'
import { boundedImageReferences } from '../image-management/image-asset-model'
import { scopePathKey } from '../image-management/image-scope-settings'
import { inspect,decodeInlineImage,single } from '../image-management/image-validation'
import { opaque,Refusal } from './document'
import { documentFolder } from './document-files'
import { identity,readVerified,sha } from './local-target'
import type { Args } from './protocol'
import type { TaskPlan,TaskServices } from './tasks'
import type { SelectedDownload } from './selected-download'
import type { DirectoryResolver } from './image-directories'

type Review = { id:string; hash:string; expires:number; generation:number; version:string; baseline:string; name?:string; copy:boolean; refresh:boolean }
const unsafe = ():never=>{ throw new Refusal('TARGET_UNSAFE') }
const changed = ():never=>{ throw new Refusal('RESOURCE_CHANGED') }
const stale = ():never=>{ throw new Refusal('STALE_PLAN') }
const digest = (text:string)=>sha(new Uint8Array(Buffer.from(text)))
const exists = (file:string)=>!!fs.lstatSync(file,{ throwIfNoEntry:false })
const max = 32*1024*1024

/** A plan holds only a digest. Remote data must be obtained under the same source grants on execution. */
export class OfflineImages {
  private pending?:Review
  constructor(private now:()=>number) {}
  release() { this.pending = undefined }
  plan(args:Args,copy:boolean,refresh:boolean,generation:number,baseline:string,services:TaskServices,dir:DirectoryResolver,
    listed?:SelectedDownload,web?:(raw:string)=>string):TaskPlan {
    const version = args.version!, saved = args.planId ? this.pending : undefined
    if (args.planId && (!saved || args.planId!==saved.id || args.candidateHash!==saved.hash || saved.copy!==copy || saved.refresh!==refresh ||
        saved.generation!==generation || saved.version!==version || saved.baseline!==baseline || saved.expires<=this.now())) stale()
    const name = saved?.name ?? args.name
    if (copy && (!name || !markdownLeaf(name+'.md') || /[. ]$/.test(name) || ['objects','manifests'].includes(name.toLowerCase()))) unsafe()
    const root = dir('offlineRoot'), policy = services.policy?.()?.service ?? stale(), catalog = services.repositories?.() ?? stale()
    return { preview:()=>({ title:copy ? '离线工作副本' : '固定离线图片',lines:[],canRun:true }),run:async ctx=>{
      this.release()
      const { original,folder,parent } = documentFolder(ctx.lease), source = identity(original), stamps = new Map<string,string>()
      const check = ()=>{
        ctx.check()
        if (saved && this.now()>=saved.expires) stale()
        if (dir('offlineRoot')!==root || identity(folder,true)!==parent || identity(original)!==source || policy!==services.policy?.()?.service ||
            services.repositories?.()?.index!==catalog.index) changed()
      }
      const current = ()=>{ try { check(); return true } catch { return false } }
      const settings = async()=>{
        const scope = await policy.editContext(current), cfg = scope.resolved.settings
        check()
        if (!scope.documentPath || scopePathKey(scope.documentPath)!==scopePathKey(original) || !cfg.enabled || !cfg.initialized) changed()
        return cfg
      }
      try {
        const body = readVerified(original,single,folder).toString('utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n')
        if (body!==ctx.lease.markdown.replace(/\r\n/g,'\n')) throw new Refusal('PROTECTED_SOURCE')
        const cfg = await settings(), binding = JSON.stringify(cfg), files = new Map<string,Buffer>(), remote = new Map<string,Buffer>()
        const { paths,service } = catalog.offline(cfg,async url=>{
          check()
          const bytes = remote.get(url) ?? unsafe()
          return new Response(new Uint8Array(bytes),{ headers:{ 'Content-Type':'application/octet-stream' } })
        })
        const usePins = !path.relative(paths.offlineRoot,root)
        if (!copy && !usePins) unsafe()
        const manifest = service.manifestPathFor(original), outDir = copy ? path.join(root,name!) : undefined
        if (outDir && (path.dirname(outDir)!==root || exists(outDir))) unsafe()
        if (usePins) for (const sub of [paths.offlineManifestsDir,paths.offlineObjectsDir]) if (exists(sub)) identity(sub,true,root)
        const previous = usePins && exists(manifest) ? sha(new Uint8Array(readVerified(manifest,single,root))) : null
        if (previous && !copy && !refresh) throw new Refusal('PERMISSION_DENIED')
        const pins = previous ? await service.readManifest(original) ?? unsafe() : null
        const refs = boundedImageReferences(ctx.lease)
        if (!refs || !refs.length || refs.length>128) throw new Refusal('LIMIT_EXCEEDED')
        const hashes:string[] = [], limit = Math.min(single,cfg.limits.downloadMaxBytes)
        let total = 0, reused = 0
        for (const [i,{resolved:r}] of refs.entries()) {
          ctx.progress(i,refs.length); check()
          if (r.kind==='data') { hashes.push(decodeInlineImage(r.decoded).hash); continue }
          const url = r.remoteUrl, file = r.fsPath
          if (!file && !url) unsafe()
          const key = (file ?? url)!, existing = files.get(key)
          if (existing) { hashes.push(sha(new Uint8Array(existing))); continue }
          let bytes:Buffer
          const pin = copy && url ? pins?.entries.find(p=>p.objectRelativePath && p.source==='sha256:'+digest(url)) : undefined
          if (file || pin) {
            const local = file ?? path.join(root,pin!.objectRelativePath!)
            const boundary = file ? folder : paths.offlineObjectsDir
            stamps.set(local,identity(local,false,boundary))
            bytes = readVerified(local,limit,boundary)
            if (pin) {
              if (pin.sha256!==sha(new Uint8Array(bytes)) || pin.sizeBytes!==bytes.length) changed()
              reused++
            }
          } else {
            const normalized = new URL(url!)
            if (/(^|\.)(github\.com|githubusercontent\.com)$/.test(normalized.hostname)) {
              if (!listed) throw new Refusal('PERMISSION_DENIED')
              bytes = await listed.readDocumentImage(ctx.lease,i,generation,limit,ctx.signal,check)
            } else {
              if (!web) throw new Refusal('PERMISSION_DENIED')
              bytes = await catalog.fetchAuthorizedImage(url!,web,limit,ctx.signal,check)
            }
            remote.set(normalized.href,bytes)
          }
          if ((total+=bytes.length)>max || bytes.length>limit) throw new Refusal('LIMIT_EXCEEDED')
          hashes.push(inspect(bytes).hash); files.set(key,bytes)
        }
        const verify = ()=>{
          check()
          for (const [file,stamp] of stamps) if (identity(file)!==stamp) changed()
        }
        verify()
        const hash = digest(JSON.stringify([copy,name,refresh,root,parent,source,previous,binding,hashes,[...stamps]]))
        if (!saved) {
          const id = opaque(),expires = this.now()+60000
          this.pending = { id,expires,generation,version,baseline,hash,name,copy,refresh }
          ctx.verified({ result:'OFFLINE_PLANNED',planId:id,sha256:hash,expiresAt:expires,bytes:total,
            details:{ name,copy,references:refs.length,remote:remote.size,reused,replace:!!previous&&!copy } })
          return
        }
        if (hash!==saved.hash) changed()
        let refusal:unknown
        const revalidatePolicy = async()=>{
          try {
            if (binding!==JSON.stringify(await settings())) changed()
            await ctx.beforeEffect!(); verify()
            return true
          } catch (e) { refusal=e; throw e }
        }
        const input = { markdown:ctx.lease.markdown,documentPath:original,signal:ctx.signal,current,revalidatePolicy,
          beforePublish:()=>{ verify(); ctx.effect() },inspect:(bytes:Buffer)=>{
            const image = inspect(bytes)
            if (!hashes.includes(image.hash)) changed()
            return image.format==='svg+xml' ? 'svg' : image.format
          } }
        await revalidatePolicy()
        if (outDir) {
          const result = await service.createOfflineWorkingCopy({ ...input,outDir,usePins })
          if (refusal) throw refusal
          if (!result.ok || !result.outputPath) throw new Refusal('TASK_FAILED')
          verify()
          const bytes = readVerified(result.outputPath,single,outDir), markdown = bytes.toString('utf8')
          const copied = boundedImageReferences({ key:result.outputPath,markdown })
          if (!copied || copied.length!==refs.length) return changed()
          for (const [i,{resolved:r}] of copied.entries()) {
            const actual = r.kind==='data' ? decodeInlineImage(r.decoded).hash : inspect(readVerified(r.fsPath ?? unsafe(),limit,path.join(outDir,'assets'))).hash
            if (actual!==hashes[i]) changed()
          }
          ctx.verified({ result:'OFFLINE_COPY_VERIFIED',relative:name,bytes:bytes.length,sha256:sha(new Uint8Array(bytes)),
            details:{ copied:result.copied,replaced:result.replaced } })
        } else {
          const result = await service.prepareDocumentOffline({ ...input,expectedManifest:previous,onObject:(file,expected)=>{
            check()
            const bytes = readVerified(file,limit,paths.offlineObjectsDir)
            if (sha(new Uint8Array(bytes))!==expected || !hashes.includes(expected)) changed()
            ctx.verified({ result:'OFFLINE_OBJECT_VERIFIED',bytes:bytes.length,sha256:expected })
          } })
          if (refusal) throw refusal
          if (!result.ok || result.manifestPath!==manifest) throw new Refusal('TASK_FAILED')
          const checked = await service.verifyDocumentOffline(original)
          verify()
          if (!checked.ok || !checked.manifest || checked.manifest.entries.length!==refs.length ||
            checked.manifest.entries.some((e,i)=>e.status==='failed' || (e.status!=='inline' && e.sha256!==hashes[i]))) changed()
          const raw = readVerified(manifest,single,root)
          if (JSON.stringify(JSON.parse(raw.toString('utf8')))!==JSON.stringify(result.manifest)) changed()
          ctx.verified({ result:'OFFLINE_MANIFEST_VERIFIED',bytes:raw.length,sha256:sha(new Uint8Array(raw)),details:{ pinned:checked.verified,references:refs.length } })
        }
        ctx.progress(refs.length,refs.length)
      } catch (error) {
        if (error instanceof Refusal) throw error
        check(); throw new Refusal('ACCESS_UNVERIFIED')
      }
    } }
  }
}
