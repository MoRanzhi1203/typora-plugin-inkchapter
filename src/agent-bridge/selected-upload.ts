import type { RepositoryChoice,RepositoryAccess } from '../image-management/repository-access'
import type { Repository } from '../image-management/github-resources'
import type { PolicyEditor } from '../image-management/image-policy-edit'
import { scopePathKey } from '../image-management/image-scope-settings'
import type { Args } from './protocol'
import type { TaskPlan } from './tasks'
import type { ImageSources } from './image-sources'
import { checkIndex } from './gallery'
import { opaque,Refusal } from './document'

interface UploadPlan {
  id:string; source:string; generation:number; version:string; baseline:string; choice:RepositoryChoice; repo:Repository
  original:string; file:string; hash:string; expires:number; reuse:boolean; blob?:string; policy:string; index:string
}
const changed = ():never => { throw new Refusal('RESOURCE_CHANGED') }
const denied = ():never => { throw new Refusal('PERMISSION_DENIED') }

export interface UploadSequence { head?:Repository; created:Map<string,string>; useLinks?:boolean }
export class SelectedUpload {
  private pending?:UploadPlan
  constructor(private access:()=>RepositoryAccess,private choices:RepositoryChoice[],private now:()=>number) {}
  release() { this.pending = undefined }
  fork() { return new SelectedUpload(this.access,this.choices,this.now) }
  plan(args:Args,generation:number,baseline:string,sources:ImageSources,policy:()=>PolicyEditor|undefined,sequence?:UploadSequence):TaskPlan {
    const saved = args.planId ? this.pending : undefined, version = args.version!
    if (args.planId && (!saved || saved.id !== args.planId || saved.hash !== args.candidateHash || saved.generation !== generation ||
      saved.version !== version || saved.baseline !== baseline || saved.expires <= this.now())) throw new Refusal('STALE_PLAN')
    const choice = saved?.choice ?? this.choices.find(c=>c.slot === args.slot) ?? denied()
    if (!choice.upload) denied()
    const source = saved?.source ?? args.resourceId!, reuse = saved?.reuse ?? args.method === 'reuse-identical'
    const editor = policy()?.service ?? denied(), catalog = this.access(), index = catalog.index
    const current = () => policy()?.service === editor && this.access().index === index
    return { preview:()=>({ title:'上传本地图片',lines:[],canRun:true }),run:async ctx=>{
      this.release()
      const check = () => {
        ctx.check()
        if (!current() || saved && saved.index !== index) changed()
        if (saved && saved.expires <= this.now()) throw new Refusal('STALE_PLAN')
        sources.resolve(source,version,generation)
        checkIndex(index)
      }
      const settings = async () => {
        const scope = await editor.editContext(current)
        check()
        const cfg = scope.resolved.settings
        if (!scope.documentPath || scopePathKey(scope.documentPath) !== scopePathKey(ctx.lease.key) || !cfg.enabled || !cfg.initialized || cfg.uploadService !== 'github') denied()
        return JSON.stringify(cfg)
      }
      try {
        check()
        const binding = await settings(), image = sources.read(source,version,generation)
        if (saved && (binding !== saved.policy || saved.hash !== image.hash)) changed()
        const api = catalog.client(choice,ctx.signal,check), profile = catalog.resolve(choice)
        const repo = await api.repository(profile), visibility = repo.private ? 'private' : 'public'
        if (!repo.writable || visibility !== choice.upload) denied()
        const expected = sequence?.head ?? saved?.repo
        if (expected && (expected.id !== repo.id || expected.branch !== repo.branch || expected.commit !== repo.commit || expected.tree !== repo.tree)) changed()
        if (sequence && !sequence.head) sequence.head = repo
        const ext = image.format === 'svg+xml' ? 'svg' : image.format
        const original = saved?.original ?? 'image-'+(reuse ? image.hash.slice(8,24) : opaque().slice(0,16))+'.'+ext
        let file = saved?.file ?? catalog.imageDestination(profile.remoteDirectory,original,image.hash) ?? denied()
        const listing = reuse ? await api.list(repo) : []
        if (!saved && sequence?.useLinks) {
          const linked = await catalog.linkedPaths(image.hash,profile.remoteProfileId,repo.branch)
          check()
          const verified = listing.find(f=>f.kind === 'image' && linked.includes(f.path))
          if (verified) file = verified.path
        }
        const existing = listing.find(f=>f.path === file)
        if (saved && existing?.blob !== (sequence?.created.get(file) ?? saved.blob)) changed()
        if (existing) {
          const prior = await api.read(repo,file,existing.blob)
          if (!prior.bytes.equals(new Uint8Array(image.bytes))) changed()
        } else await api.verifyTarget(repo,file)
        check()
        const details = { slot:choice.slot,branch:repo.branch,visibility,file,format:image.format,willReuse:!!existing }
        if (!saved) {
          const id = opaque(), expires = Math.min(this.now()+60000,sources.expires(source,version,generation))
          this.pending = { id,expires,source,generation,version,baseline,choice,repo,hash:image.hash,original,file,reuse,blob:existing?.blob,policy:binding,index }
          ctx.verified({ result:'IMAGE_UPLOAD_PLANNED',planId:id,expiresAt:expires,bytes:image.bytes.length,sha256:image.hash,details })
          return
        }
        const verify = () => {
          check()
          if (sources.read(source,version,generation).hash !== image.hash) changed()
        }
        const authorize = async () => {
          if (await settings() !== binding) changed()
          await ctx.beforeEffect!(); verify()
        }
        const result = await catalog.upload({ filePath:image.file,originalFilename:original,sha256:image.hash,
          profileId:profile.remoteProfileId,branch:repo.branch,remotePath:file,
          put:async()=>{
            const outcome = existing ? { link:catalog.permanentLink(repo,file),blob:existing.blob } :
              await api.create(repo,file,image.bytes,async()=>{ await authorize(); ctx.effect() },true,sequence ? (head,blob)=>{
                sequence.head = head; sequence.created.set(file,blob)
              } : undefined)
            check()
            ctx.verified({ result:existing ? 'REMOTE_IMAGE_REUSED' : 'REMOTE_IMAGE_VERIFIED',sha256:image.hash,bytes:image.bytes.length,
              details:{ ...details,link:outcome.link,uploadTransfers:existing ? 0 : 1 } })
            return outcome
          },beforeIndex:authorize,beforePublish:()=>{ verify(); ctx.effect() } })
        check()
        ctx.verified({ result:'IMAGE_INDEX_VERIFIED',sha256:image.hash,bytes:image.bytes.length })
        return { link:result.link }
      } catch (error) {
        if (error instanceof Refusal) throw error
        check(); throw new Refusal('ACCESS_UNVERIFIED')
      }
    } }
  }
}
