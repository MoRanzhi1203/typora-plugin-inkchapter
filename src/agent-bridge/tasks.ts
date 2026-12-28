import type { ImageValidation } from '../core/capability-registry'
import { WindowImageWork,type WindowImageMethod } from './window-image-work'
import { InlineShare,type shareRenderer } from './inline-share'
import { ImagePlacement,placementTool } from './image-placement'
import { ImageSources,sourceTool } from './image-sources'
import type { ProfileTasks } from './repository-profiles'
import { MarkdownTransfer } from './markdown-transfer'
import { UploaderTasks } from './uploader'
import { ProjectImages,projectMethod,type ProjectMethod } from './project-images'
import { ImagePackages } from './image-packages'
import { OfflineImages } from './offline-images'
import { DualLinks } from './dual-links'
import { DocumentUploads } from './document-uploads'
import { DocumentDownloads } from './document-downloads'
import { SelectedDownload } from './selected-download'
import { repositoryTool } from './repositories'
import type { Repositories } from './repositories'
import { PolicyTasks,type PolicyJob } from './image-policy'
import { Gallery } from './gallery'
import type { AssetPorts } from './assets'
import { opaque, Refusal } from './document'
import type { DocumentGrant, SourcePort } from './document'
import { permitted, supports } from './protocol'
import type { Args, Code, Format, TaskTool, Transfer } from './protocol'
import type { SourceLease } from '../infrastructure/document-source-transaction'

export interface ResourceFact { line: number; kind: string; syntax: string; status: string; duplicate?: boolean; bytes?: number }
type TaskItem = GalleryFact | { resourceId:string; kind:WindowImageMethod; state:'queue'|'running' }
export interface GalleryFact { name?:string;resourceId?:string;kind: string; bytes: number; state: string; group?: number }
export interface Output { details?:Record<string,unknown>;planId?:string;expiresAt?:number;relative?: string; bytes?: number; sha256?: string; result: string }
export type Phase = 'PLANNED' | 'AWAITING_APPROVAL' | 'PREPARING' | 'RUNNING' | 'CANCELLING' |
  'CANCELLED' | 'EXPIRED' | 'REJECTED' | 'FAILED' | 'SUCCEEDED' | 'PARTIAL' | 'UNCERTAIN'
export interface TaskPreview {
  revision: string; taskId: string; title: string; lines: string[]; canRun: boolean; choices?: string[]; selected?: boolean[]
  folder?: boolean; prepare?: string; cli?: boolean; destinations?: string[]; destination?: number; running?: string
}
export interface TaskContext {
  lease: SourceLease; signal: AbortSignal; check(): void; progress(done: number, total: number): void
  beforeEffect?(): Promise<void>
  effect(): void; verified(output: Output): void; commit(next: string, verify: () => void): Promise<void>
}
type FileChunk = (offset?:number) => { offset:number; base64:string; nextOffset:number|null }
export interface TaskPlan {
  preview(): Omit<TaskPreview, 'revision' | 'running' | 'taskId'>
  configure?(option: 'directory' | 'destination' | 'prepare' | 'toggle', index: number, ctx: TaskContext): Promise<void>
  run(ctx: TaskContext): Promise<{ items?: TaskItem[]; link?: string; chunk?:FileChunk } | void>
}
export interface TaskServices {
  inlineMarkdown?(lease:SourceLease,index:number,signal:AbortSignal):Promise<{ bytes:Buffer;format:string;hash:string }>
  renderedImage?(lease:SourceLease,index:number):Promise<{ bytes:Buffer;format:string;hash:string }>
  imageInfo?(lease:SourceLease,index:number):Record<string,unknown>
  uploadImage?(lease:SourceLease,index:number):{ bytes:Buffer;format:string;hash:string }
  windowImages?:AssetPorts['windowImages']
  inlineShare?():ReturnType<typeof shareRenderer>
  placement?:AssetPorts['placement']
  navigationFiles?:AssetPorts['navigationFiles']
  profiles?:AssetPorts['profiles']
  uploader?:AssetPorts['uploader']
  project?:AssetPorts['project']
  protectedDocument?:AssetPorts['protectedDocument']
  repositories?:AssetPorts['repositories']
  policy?:AssetPorts['policy']
  storage?:AssetPorts['storage']
  library?:AssetPorts['library']
  formats(): Format[]; actions(): Transfer[]; gallery(): string[]; share(): boolean
  inspect(lease: SourceLease,check?:(file:string)=>void): ResourceFact[]
  validateImage?(lease: SourceLease, index: number, line: number, signal: AbortSignal,check?:(file:string)=>void): Promise<ImageValidation>
  plan(args: Args, lease: SourceLease, indices: number[], check?:(file:string)=>void): TaskPlan
}
export interface ResourceControl {
  check(epoch:string,generation:number,scope?:'remote.profiles'|'host.uploader'|'resource.delete'|'resource.cancel'|'export.create'|'export.overwrite'|'resource.download'|'resource.upload'|'resource.create'|'resource.overwrite'|'resource.share'|'resource.transfer'|'gallery.index'|'image.document'|'image.folder'|'image.global'|'image.locations'|'image.initialize'|'image.adopt'|'image.automation'):void
  clear():Promise<boolean>
  commit(epoch:string,lease:SourceLease,baseline:string,next:string,verify:()=>void,dispatch?:()=>void):string
}
interface Job {
  repository?:{ dual?:boolean;web?:boolean;generation:number; epoch?:string; scope?:'resource.download'|'resource.upload'|'resource.share'|'resource.create'|'resource.overwrite' }; chunk?:FileChunk
  policy?:PolicyJob
  source?:{ generation:number; copy:boolean }
  windowImages?:{ generation:number;epoch?:string;port:NonNullable<TaskServices['windowImages']> }
  boundTask?:{ generation:number;epoch?:string;kind:'profiles'|'uploader'|'markdownCopy' }
  project?:{ generation:number;epoch?:string;method:ProjectMethod }
  exportCopy?:{ generation:number;epoch?:string;document?:boolean;pack?:'export'|'receive';offline?:'copy'|'pin';refresh?:boolean }
  storage?:{ generation:number }
  library?: { generation:number;epoch?:string }
  placement?: { generation:number;epoch?:string;version?:string;localize?:boolean }
  conversion?: { generation:number;epoch?:string;version?:string }
  id: string; client: string; request: string; ref: Args; status: Phase; reason?: Code; revision: string
  controller: AbortController; expires: number; plan?: TaskPlan; baseline: string; done: number; total: number
  effect: boolean; outputs: Output[]; items?: TaskItem[]; link?: string; committed?: boolean
}
const denied = (code: Code): never => { throw new Refusal(code) }
const errorCode = (e: unknown): Code => e instanceof Refusal ? e.code : 'TASK_FAILED'
const page = <T>(items: T[], offset = 0) => {
  if (offset > items.length) return denied('INVALID_REQUEST')
  return { items: items.slice(offset, offset + 64), nextOffset: items.length > offset + 64 ? offset + 64 : null }
}
/** Session-local intent keys survive eviction: an old request cannot create a second side effect. */
export class ResourceTasks {
  private jobs = new Map<string, Job>()
  private used = new Set<string>()
  private active?: Job
  private markdownCopy = new MarkdownTransfer(()=>this.now())
  private uploader = new UploaderTasks(()=>this.now())
  private projects = new ProjectImages(()=>this.now())
  private packages = new ImagePackages(()=>this.now())
  private offline = new OfflineImages(()=>this.now())
  private dualLinks = new DualLinks(()=>this.now())
  private uploadPages = new DocumentUploads(()=>this.now())
  private batches = new DocumentDownloads(()=>this.now())
  private webDownloads?:SelectedDownload
  private windowWork?:WindowImageWork
  private sharing?:InlineShare
  private placement?:ImagePlacement
  private sources?:ImageSources
  private policy?:PolicyTasks
  private library?:Gallery
  private snapshot?: { version: string; ids: string[]; rows: ResourceFact[] }
  constructor(private port: SourcePort, private grant: DocumentGrant, private now: () => number,
    private changed: () => void, private alive: () => boolean, private record: (status: Phase, code: Code | 'OK', id: string) => void,
    private control?:ResourceControl,private directory?:import('./image-directories').DirectoryResolver,
    private repositories?:Repositories,private webGrant?:(raw:string)=>string,private profileTasks?:ProfileTasks) {}
  get busy() { return !!this.active && !(this.active.conversion && this.active.status === 'PLANNED') }
  reclaim() {
    const job = this.active
    this.windowWork?.release()
    this.sharing?.release()
    this.placement?.release()
    this.markdownCopy.release()
    this.profileTasks?.release()
    this.uploader.release()
    this.projects.release()
    this.packages.release()
    this.offline.release()
    this.dualLinks.release()
    this.uploadPages.release()
    this.batches.release()
    this.webDownloads?.release()
    this.repositories?.release()
    this.policy?.release()
    this.library?.release()
    if (job && (job.conversion || job.windowImages || job.boundTask || job.project || job.exportCopy || job.placement || job.library?.epoch || job.policy || job.repository?.scope) && !job.committed) this.cancel(job,'EDIT_OWNERSHIP_REQUIRED')
  }
  private get access() { return permitted(this.grant.permissions, this.port.services!, !!this.grant.checkResource) }
  private receipt(j: Job, offset?: number) {
    if (j.source && j.status === 'SUCCEEDED') {
      this.checkSource(j.source)
      this.grant.snapshot(j.ref)
    }
    if (j.repository && j.status === 'SUCCEEDED') this.checkRepository(j.repository.generation,j.repository.web)
    return { ...(j.chunk && j.status === 'SUCCEEDED' && j.chunk(offset)),taskId: j.id, status: j.status, reason: j.reason, done: j.done, total: j.total, expiresAt: j.expires,
      ...(j.placement && { sourceVersion:j.ref.version,version:j.placement.version }),
      ...(j.conversion && { action:j.ref.action,target:j.ref.target,conflict:j.ref.conflict,selected:j.ref.targets?.length,
        sourceVersion:j.ref.version,version:j.conversion.version }),
      outputs: j.outputs.slice(), ...(j.items && page(j.items, offset)), link: j.link, saveRequested: false }
  }
  private finish(j: Job, status: Phase, reason?: Code) {
    if (j !== this.active) return
    j.status = status; j.reason = reason; j.plan = undefined; this.active = undefined
    this.record(status, reason ?? 'OK', j.id)
    if (this.alive()) {
      if (status === 'SUCCEEDED') this.port.feedback?.(j.link ? '远端文件已核验：' + j.link : '任务完成，已核验 ' + j.outputs.length + ' 项结果', false)
      else if (reason && reason !== 'CANCELLED' && reason !== 'APPROVAL_DENIED') this.port.feedback?.(status === 'UNCERTAIN' ? '结果未核实，请检查目标，勿重复执行' : '操作结束：' + reason + '，已核验 ' + j.outputs.length + ' 项', true)
      this.changed()
    }
  }
  private fail(j: Job, code: Code) {
    this.finish(j, j.effect ? 'UNCERTAIN' : j.outputs.length ? 'PARTIAL' : code === 'CANCELLED' ? 'CANCELLED' :
      code === 'APPROVAL_EXPIRED' ? 'EXPIRED' : 'FAILED', j.effect ? 'OUTCOME_UNKNOWN' : code)
  }
  private cancel(j: Job, reason: Code) {
    if (j !== this.active || j.controller.signal.aborted) return
    j.controller.abort(); j.reason = reason
    if (j.status === 'RUNNING' || j.status === 'PREPARING') { j.status = 'CANCELLING'; this.changed() }
    else this.fail(j, reason)
  }
  activity() {
    const job = this.active ?? [...this.jobs.values()].at(-1)
    if (!job) return
    return { kind:'resource' as const,id:job.id,status:job.status,reason:job.reason,done:job.done,total:job.total,
      verified:job.outputs.length,cancellable:this.active === job && !job.controller.signal.aborted }
  }
  cancelLocal(id:string) {
    if (this.active?.id !== id || this.active.controller.signal.aborted) return false
    this.cancel(this.active,'CANCELLED')
    return true
  }
  hasIntent(client: string) { return this.used.has(client) }
  cancelLinked(id: string, reason: Code) {
    const job = this.active
    if (job?.id !== id) return false
    this.cancel(job, reason)
    return job.effect || job.committed || job.outputs.length > 0 || job.status === 'CANCELLING'
  }
  dispose() { this.markdownCopy.release(); this.profileTasks?.release(); this.uploader.dispose(); this.projects.dispose(); this.packages.release(); this.offline.release(); this.dualLinks.release(); this.uploadPages.release(); this.batches.release(); this.webDownloads?.release(); this.windowWork?.release(); this.sharing?.release(); this.placement?.release(); this.sources?.dispose(); this.repositories?.dispose(); if (this.active) this.cancel(this.active, 'CANCELLED'); this.snapshot = undefined }
  private checkRepository(generation:number,web=false) {
    if (web) {
      if (!this.webGrant || !this.access.webDownload || generation !== (this.port.actions?.generation ?? 0)) return denied('CAPABILITY_UNAVAILABLE')
      return
    }
    if (!this.repositories || !this.access.repositories || generation !== (this.port.actions?.generation ?? 0)) return denied('CAPABILITY_UNAVAILABLE')
    this.repositories.check()
  }
  private checkSource(source:NonNullable<Job['source']>) {
    if (source.generation !== (this.port.actions?.generation ?? 0) || !(source.copy ? this.access.copyImages : this.access.sourceImages))
      return denied('CAPABILITY_UNAVAILABLE')
    if (!source.copy) (this.directory ?? denied('PERMISSION_DENIED'))('sourceRoot')
  }
  private checkPolicy({ generation,target,epoch,automation,locations,initialize,adopt }:PolicyJob) {
    const access = this.access.imageScopes
    if (!this.control || !access?.[target] || automation && !access.automation || locations && !access.locations ||
      initialize && !access.initialize || adopt && !access.adopt || generation !== (this.port.actions?.generation ?? 0))
      return denied('CAPABILITY_UNAVAILABLE')
    if (epoch) {
      this.control.check(epoch,generation,target === 'global' ? 'image.global' : target === 'folder' ? 'image.folder' : 'image.document')
      if (initialize) this.control.check(epoch,generation,'image.initialize')
      if (adopt) this.control.check(epoch,generation,'image.adopt')
      if (locations) this.control.check(epoch,generation,'image.locations')
      if (automation) this.control.check(epoch,generation,'image.automation')
    }
  }
  private check(j: Job, disk = true) {
    if (!this.alive() || this.active !== j || j.controller.signal.aborted) return denied(j.reason ?? 'CANCELLED')
    if (this.now() >= j.expires) return denied('APPROVAL_EXPIRED')
    if (j.repository) {
      this.checkRepository(j.repository.generation,j.repository.web)
      if (j.repository.dual) {
        if (!this.access.repositories?.download || !this.access.repositories.upload) return denied('CAPABILITY_UNAVAILABLE')
        if (j.repository.epoch) this.control!.check(j.repository.epoch,j.repository.generation,'resource.upload')
      }
      if (j.repository.epoch) this.control!.check(j.repository.epoch,j.repository.generation,j.repository.scope)
    }
    if (j.windowImages) {
      const { port,generation,epoch } = j.windowImages
      if (!this.control || !this.access.windowImages || this.port.services?.windowImages !== port || generation !== (this.port.actions?.generation ?? 0)) return denied('CAPABILITY_UNAVAILABLE')
      if (epoch) this.control.check(epoch,generation,'resource.cancel')
    }
    if (j.boundTask) {
      const { generation,epoch,kind } = j.boundTask
      if (!this.control || !this.access[kind] || generation !== (this.port.actions?.generation ?? 0)) return denied('CAPABILITY_UNAVAILABLE')
      if (epoch) this.control.check(epoch,generation,kind==='markdownCopy' ? 'resource.transfer' : kind==='profiles' ? 'remote.profiles' : 'host.uploader')
    }
    if (j.project) {
      const { generation,epoch,method } = j.project
      if (!this.control || !this.access.projects?.[method] || generation !== (this.port.actions?.generation ?? 0)) return denied('CAPABILITY_UNAVAILABLE')
      if (epoch) {
        this.control.check(epoch,generation,'resource.transfer')
        if (method!=='migrate') this.control.check(epoch,generation,'resource.delete')
      }
    }
    if (j.exportCopy) {
      const { generation,epoch,offline,refresh,pack } = j.exportCopy
      const available = j.exportCopy.document ? !!j.ref.format && this.access.formats.includes(j.ref.format) : pack ? this.access.packages?.[pack] : offline ? this.access.offline?.[offline] : this.access.inlineShare
      if (!this.control || !available || generation !== (this.port.actions?.generation ?? 0)) return denied('CAPABILITY_UNAVAILABLE')
      if (epoch) this.control.check(epoch,generation,'export.create')
      if (epoch && refresh) this.control.check(epoch,generation,'export.overwrite')
    }
    if (j.placement) {
      const allowed = j.placement.localize ? (j.repository?.web ? this.access.webLocalize : this.access.repositories?.localize) : this.access.placement
      if (!this.control || !allowed || j.placement.generation !== (this.port.actions?.generation ?? 0)) return denied('CAPABILITY_UNAVAILABLE')
      if (!j.placement.localize) this.checkSource({ generation:j.placement.generation,copy:false })
      if (j.placement.epoch) this.control.check(j.placement.epoch,j.placement.generation)
    }
    if (j.source) this.checkSource(j.source)
    if (j.policy) this.checkPolicy(j.policy)
    if (j.storage && (!this.access.libraryStats || j.storage.generation !== (this.port.actions?.generation ?? 0))) return denied('CAPABILITY_UNAVAILABLE')
    if (j.library) {
      if (j.library.generation !== (this.port.actions?.generation ?? 0) || !this.access.libraryRead) return denied('CAPABILITY_UNAVAILABLE')
      if (j.library.epoch) this.control!.check(j.library.epoch,j.library.generation,'gallery.index')
    }
    if (j.conversion) {
      if (!this.control || (this.port.actions?.generation ?? 0) !== j.conversion.generation ||
          !this.access.conversions?.some(action => action === j.ref.action)) return denied('CAPABILITY_UNAVAILABLE')
      if (j.conversion.epoch) this.control.check(j.conversion.epoch,j.conversion.generation)
    }
    const lease = this.grant.snapshot(j.ref)
    if (disk && this.port.writer!.baseline(lease) !== j.baseline) return denied('SOURCE_DISK_CONFLICT')
    return lease
  }
  tick() {
    const j = this.active
    if (!j || j.committed) return
    try { this.check(j, false) } catch (e) { this.cancel(j, errorCode(e)) }
  }
  call(tool: TaskTool, args: Args) {
    this.tick()
    if (args.taskId) {
      const j = this.jobs.get(args.taskId) ?? denied('APPROVAL_REQUIRED')
      if (tool === 'inkchapter_cancel_task') this.cancel(j, 'CANCELLED')
      if (tool === 'inkchapter_execute_image_conversion') {
        if (!j.conversion || !this.control) return denied('PERMISSION_DENIED')
        if (j.status === 'PLANNED') {
          this.check(j)
          this.control.check(args.ownerEpoch!,j.conversion.generation)
          j.conversion.epoch = args.ownerEpoch!
          void this.decide(j.revision,'accept')
        }
      }
      if (tool === 'inkchapter_apply_resource_transfer') {
        if (j.conversion || j.placement) return denied('PERMISSION_DENIED')
        if (!j.ref.action) return denied('INVALID_REQUEST')
        if (j.status === 'PLANNED') { this.check(j); j.status = 'AWAITING_APPROVAL'; this.changed() }
      }
      return this.receipt(j, args.offset)
    }
    const access = this.access
    if (!supports(tool, access)) return denied('PERMISSION_DENIED')
    if (tool === 'inkchapter_inspect_resources') {
      const lease = this.grant.snapshot(args)
      if (this.snapshot?.version !== args.version || !this.snapshot) {
        const rows = this.port.services!.inspect(lease,this.grant.checkResource)
        this.snapshot = { rows, version: args.version!, ids: rows.map(() => opaque()) }
      }
      const { rows, ids } = this.snapshot
      return page(rows.map((r,i) => ({ ...r, resourceId: ids[i] })), args.offset)
    }
    const client = args.clientId!, request = JSON.stringify([tool, args.docId, args.version, args.action, args.targets, args.format, args.scope, args.target, args.conflict, args.resourceId,args.planId,args.ownerEpoch,args.method,args.settings,args.slot,args.candidateHash,args.name,args.index,args.offset,args.branch,args.directory])
    if (this.used.has(client)) {
      const old = [...this.jobs.values()].find(j => j.client === client)
      return old?.request === request ? this.receipt(old) : denied('INVALID_REQUEST')
    }
    if (this.active) return denied('TASK_BUSY')
    const direct = tool === 'inkchapter_plan_image_conversion'
    if (direct && (!this.control || !access.conversions?.some(a => a === args.action))) return denied('PERMISSION_DENIED')
    if ((args.format && !access.formats.includes(args.format)) || (!direct && args.action && !access.actions.includes(args.action)) ||
        (args.scope && !access.gallery.includes(args.scope))) return denied('PERMISSION_DENIED')
    const lease = this.grant.snapshot(args), baseline = this.port.writer!.baseline(lease)
    const sharing = tool.endsWith('_repository_share'), localize = tool.endsWith('_image_localization')
    const dual = tool.endsWith('_dual_links')
    const batch = tool.endsWith('_batch_image_download')
    const web = batch ? !!access.webDownload : tool.endsWith('_web_image_download') || tool.endsWith('_web_image_localization')
    const fromDocument = web || localize || tool.endsWith('_document_image_download'), download = localize || tool.endsWith('_image_download')
    const indices = (sharing || download && !fromDocument ? [] : args.targets ?? []).map(t => this.snapshot && this.snapshot.version === args.version ? this.snapshot.ids.indexOf(t.resourceId) : -1)
    if (indices.includes(-1) || new Set(indices).size !== indices.length) return denied('INVALID_REQUEST')
    const method = tool === 'inkchapter_list_library' ? 'list' : tool === 'inkchapter_verify_library' ? 'verify' : tool === 'inkchapter_index_library' ? 'index' : undefined
    const generation = this.port.actions?.generation ?? 0
    const documentExport=tool==='inkchapter_export_document' && !!args.ownerEpoch
    if (this.grant.checkResource && args.format && (!documentExport ||
        lease.markdown.includes('![') && !this.grant.permissions.includes('resources'))) return denied('PERMISSION_DENIED')
    if (documentExport) {
      if (!this.control || args.conflict!=='reject') return denied('PERMISSION_DENIED')
      this.control.check(args.ownerEpoch!,generation,'export.create')
    }
    if (method) {
      if (!this.port.services?.library) return denied('CAPABILITY_UNAVAILABLE')
      if (method === 'index') {
        if (!this.control) return denied('PERMISSION_DENIED')
        this.control.check(args.ownerEpoch!,generation,'gallery.index')
      }
      this.library ??= new Gallery(() => {
        const location=this.port.services?.library?.()
        if (location) this.grant.checkResource?.(location.root,true)
        return location
      },this.now)
    }
    let policy:ReturnType<PolicyTasks['plan']>|undefined
    if (tool.endsWith('_image_scope')) {
      this.policy ??= new PolicyTasks(() => this.port.services?.policy?.(),this.now,this.directory)
      policy = this.policy.plan(args,generation,baseline,access.imageScopes!)
      this.checkPolicy(policy.job)
    }
    const storage = tool === 'inkchapter_inspect_image_storage' ? this.port.services?.storage?.() : undefined
    if (tool === 'inkchapter_inspect_image_storage' && !storage) return denied('CAPABILITY_UNAVAILABLE')
    const upload = tool.endsWith('_image_upload')
    const scope = dual || download ? 'resource.download' : upload ? 'resource.upload' : sharing ? 'resource.share' : tool === 'inkchapter_create_repository_file' || tool === 'inkchapter_plan_repository_create' ? 'resource.create' :
      tool === 'inkchapter_update_repository_file' || tool === 'inkchapter_plan_repository_update' ? 'resource.overwrite' : undefined
    if (scope && args.ownerEpoch) (this.control ?? denied('PERMISSION_DENIED')).check(args.ownerEpoch,generation,scope)
    const remote = (!web || batch && access.repositories?.download) && repositoryTool(tool) ? this.repositories ?? denied('PERMISSION_DENIED') : undefined
    if (dual && args.ownerEpoch) (this.control ?? denied('PERMISSION_DENIED')).check(args.ownerEpoch,generation,'resource.upload')
    if (web || dual && access.webDownload) {
      if (!this.webGrant || !this.control) return denied('PERMISSION_DENIED')
      this.webDownloads ??= new SelectedDownload(()=>this.port.services?.repositories?.() ?? denied('CAPABILITY_UNAVAILABLE'),new Map(),this.now,this.webGrant)
    }
    const repo = dual ? this.dualLinks.plan(args,generation,baseline,this.directory ?? denied('PERMISSION_DENIED'),this.sources ?? denied('STALE_PLAN'),
      ()=>this.port.services?.policy?.(),remote!,access.webDownload ? this.webDownloads : undefined) : batch ? this.batches.plan(args,generation,baseline,this.directory ?? denied('PERMISSION_DENIED'),()=>this.port.services?.policy?.(),
      remote?.downloads,web ? this.webDownloads : undefined) : download ? (web ? this.webDownloads! : remote!.downloads).plan(args,generation,baseline,this.directory ?? denied('PERMISSION_DENIED'),()=>this.port.services?.policy?.(),
      fromDocument ? { lease,indices,place:localize ? this.port.services?.placement?.() ?? denied('CAPABILITY_UNAVAILABLE') : undefined } : undefined) :
      tool.endsWith('_batch_image_upload') ? this.uploadPages.plan(args,generation,baseline,this.sources ?? denied('STALE_PLAN'),()=>this.port.services?.policy?.(),remote!.uploads) :
      upload ? remote!.uploads.plan(args,generation,baseline,this.sources ?? denied('STALE_PLAN'),()=>this.port.services?.policy?.()) :
      remote?.plan(tool,args,generation,baseline,indices[0],this.port.services?.uploadImage)
    const windowPort = tool.endsWith('_window_images') ? this.port.services?.windowImages ?? denied('CAPABILITY_UNAVAILABLE') : undefined
    let windowPlan:TaskPlan|undefined
    if (windowPort) {
      if (!this.control || !access.windowImages) return denied('PERMISSION_DENIED')
      if (args.ownerEpoch) this.control.check(args.ownerEpoch,generation,'resource.cancel')
      this.windowWork ??= new WindowImageWork(this.now)
      windowPlan = this.windowWork.plan(args,generation,windowPort)
    }
    const boundTask = tool.endsWith('_markdown_copy') ? 'markdownCopy' : tool.endsWith('_remote_profile') ? 'profiles' : tool.endsWith('_uploader') ? 'uploader' : undefined
    if (boundTask && (!this.control || !access[boundTask])) return denied('PERMISSION_DENIED')
    const boundPlan = boundTask==='markdownCopy' ? this.markdownCopy.plan(args,generation,baseline,this.port.services!,this.directory ?? denied('PERMISSION_DENIED')) :
      boundTask==='profiles' ? (this.profileTasks ?? denied('PERMISSION_DENIED')).plan(args,generation,baseline,()=>this.port.services?.profiles?.()) :
      boundTask==='uploader' ? this.uploader.plan(args,generation,baseline,this.port.services!) : undefined
    const project = projectMethod(tool)
    let projectPlan:TaskPlan|undefined
    if (project) {
      if (!this.control || !access.projects?.[project]) return denied('PERMISSION_DENIED')
      projectPlan = this.projects.plan(args,project,generation,baseline,this.port.services!,this.directory ?? denied('PERMISSION_DENIED'))
    }
    const pack = tool==='inkchapter_receive_image_package' || tool==='inkchapter_plan_image_receive' ? 'receive' : tool.endsWith('_image_package') ? 'export' : undefined
    const offline = tool.endsWith('_offline_copy') ? 'copy' : tool.endsWith('_offline_pin') ? 'pin' : undefined
    const refresh = offline==='pin' && !!access.offline?.refresh
    let inlineShare:TaskPlan|undefined
    if (pack) {
      if (!this.control || !access.packages?.[pack]) return denied('PERMISSION_DENIED')
      if (args.ownerEpoch) this.control.check(args.ownerEpoch,generation,'export.create')
      inlineShare = this.packages.plan(args,pack==='receive',generation,baseline,this.port.services!,this.directory ?? denied('PERMISSION_DENIED'))
    } else if (offline) {
      if (!this.control || !access.offline?.[offline]) return denied('PERMISSION_DENIED')
      if (args.ownerEpoch) {
        this.control.check(args.ownerEpoch,generation,'export.create')
        if (refresh) this.control.check(args.ownerEpoch,generation,'export.overwrite')
      }
      inlineShare = this.offline.plan(args,offline==='copy',refresh,generation,baseline,this.port.services!,this.directory ?? denied('PERMISSION_DENIED'),
        access.repositories?.read ? this.repositories?.downloads : undefined,access.webDownload ? this.webGrant : undefined)
    } else if (tool.endsWith('_inline_share')) {
      if (!this.control || !access.inlineShare) return denied('PERMISSION_DENIED')
      if (args.ownerEpoch) this.control.check(args.ownerEpoch,generation,'export.create')
      this.sharing ??= new InlineShare(this.now)
      inlineShare = this.sharing.plan(args,generation,baseline,this.port.services?.inlineShare?.() ?? denied('CAPABILITY_UNAVAILABLE'))
    }
    let placement:TaskPlan|undefined
    if (placementTool(tool)) {
      if (!this.control || !access.placement) return denied('PERMISSION_DENIED')
      if (this.grant.checkResource && indices.some(i => this.snapshot?.rows[i]?.status === 'outside_or_unsafe'))
        return denied('DOC_NOT_AUTHORIZED')
      if (args.ownerEpoch) this.control.check(args.ownerEpoch,generation)
      this.placement ??= new ImagePlacement(this.now)
      placement = this.placement.plan(args,generation,baseline,this.sources ?? denied('STALE_PLAN'),access.placement.absolute,
        this.port.services?.placement?.() ?? denied('CAPABILITY_UNAVAILABLE'),indices[0],this.grant.checkResource)
    }
    let local:TaskPlan|undefined
    const copy = tool === 'inkchapter_copy_image'
    if (sourceTool(tool)) {
      const index = copy && this.snapshot?.version === args.version ? this.snapshot!.ids.indexOf(args.resourceId!) : -1
      if (copy && index < 0) return denied('STALE_PLAN')
      this.sources ??= new ImageSources(this.directory,this.now)
      local = this.sources.plan(args,generation,this.port.services!,copy ? { index,row:this.snapshot!.rows[index] } : undefined)
    }
    const plan:TaskPlan = boundPlan ?? projectPlan ?? windowPlan ?? inlineShare ?? placement ?? local ?? repo ?? (policy ? policy.plan : storage ? {
      preview:() => ({ title:'图库与图片策略',lines:[],canRun:true }),
      run:async ctx => {
        ctx.check()
        const details = await storage(args.method as import('../image-management/library-overview').OverviewMethod,lease,ctx.signal)
        ctx.check()
        ctx.verified({ result:'STORAGE_INSPECTED',details })
      },
    } : method ? this.library!.plan(args,method,generation) : this.port.services!.plan(args, lease, indices,this.grant.checkResource))
    const j: Job = { ...(direct && { conversion:{ generation:this.port.actions?.generation ?? 0 } }),id: opaque(), client, request, plan, ref: args, baseline, status: args.action ? 'PLANNED' : 'AWAITING_APPROVAL',
      controller: new AbortController(), expires: this.now() + 180000, revision: opaque(), done: 0, total: indices.length || 1, effect: false, outputs: [] }
    if (windowPort) j.windowImages = { generation,epoch:args.ownerEpoch,port:windowPort }
    if (boundTask) j.boundTask = { generation,epoch:args.ownerEpoch,kind:boundTask }
    if (project) j.project = { generation,epoch:args.ownerEpoch,method:project }
    if (documentExport) j.exportCopy={generation,epoch:args.ownerEpoch,document:true}
    if (inlineShare) j.exportCopy = { generation,epoch:args.ownerEpoch,offline,refresh,pack }
    if (placement || localize) j.placement = { generation,epoch:args.ownerEpoch,localize }
    if (local) j.source = { generation,copy }
    if (repo) j.repository = { dual,web,generation,scope,epoch:args.ownerEpoch }
    if (policy) j.policy = policy.job
    if (storage) j.storage = { generation }
    if (method) j.library = { generation,epoch:args.ownerEpoch }
    this.active = j; this.used.add(client); this.jobs.set(j.id, j)
    if (this.jobs.size > 16) this.jobs.delete(this.jobs.keys().next().value!)
    if (documentExport || method || storage || policy || repo || local || placement || inlineShare || boundPlan || projectPlan || windowPlan) void this.decide(j.revision,'accept')
    else this.changed()
    return { ...this.receipt(j), action: args.action, format: args.format, selected: indices.length }
  }
  review(): TaskPreview | undefined {
    const j = this.active
    if (!j?.plan || j.windowImages || j.boundTask || j.project || j.exportCopy || j.placement || j.source || j.repository || j.policy || j.storage || j.library || j.conversion || j.status === 'PLANNED') return
    if (j.status === 'AWAITING_APPROVAL') {
      try { return { ...j.plan.preview(), taskId: j.id, revision: j.revision } }
      catch (error) { this.fail(j, errorCode(error)); return }
    }
    const running = j.status === 'CANCELLING' ? '等待已发出的操作结束' : j.status === 'PREPARING' ? '正在核对目标' : '正在执行'
    return { taskId: j.id, title: running, lines: [j.done + ' / ' + j.total, '已发出的操作可能已生效，取消不会回滚。'], canRun: false, revision: j.revision, running }
  }
  async decide(revision: string, option: 'directory' | 'destination' | 'prepare' | 'toggle' | 'accept' | 'reject', index = 0) {
    const j = this.active
    if (!j?.plan || revision !== j.revision) return
    if (option === 'reject') {
      if (j.status === 'AWAITING_APPROVAL') this.finish(j, 'REJECTED', 'APPROVAL_DENIED')
      else this.cancel(j, 'CANCELLED')
      return
    }
    if (j.conversion ? !j.conversion.epoch || option !== 'accept' || j.status !== 'PLANNED' : j.status !== 'AWAITING_APPROVAL') return
    try {
      const lease = this.check(j), plan = j.plan, run = option === 'accept'
      if (run && !j.exportCopy?.document && !plan.preview().canRun) return
      j.status = run ? 'RUNNING' : 'PREPARING'; j.revision = opaque()
      j.done = 0; j.total = j.ref.targets?.length || 1
      if (run) j.expires = this.now() + 300000
      this.changed()
      const direct = j.conversion ?? j.placement
      const beforeEffect = async () => {
        this.check(j)
        const clear = direct || j.windowImages?.epoch || j.boundTask?.epoch || j.project?.epoch || j.exportCopy?.epoch || j.library?.epoch || j.policy?.epoch || j.repository?.epoch ? await this.control!.clear() : await this.port.inputClear?.()
        if (!clear) return denied('IME_ACTIVE')
        this.check(j)
      }
      const ctx: TaskContext = {
        ...((j.ref.action || j.windowImages?.epoch || j.boundTask?.epoch || j.project?.epoch || j.exportCopy?.epoch || j.library?.epoch || j.policy?.epoch || j.repository?.epoch) && { beforeEffect }),
        lease, signal: j.controller.signal, check: () => { this.check(j) },
        effect: () => { this.check(j); j.effect = true },
        verified: output => { j.outputs.push(output); j.effect = false },
        progress: (done, total) => { j.done = done; j.total = total; j.revision = opaque(); this.changed() },
        commit: async (next, verify) => {
          if (j.exportCopy?.document) return denied('PERMISSION_DENIED')
          await beforeEffect()
          this.check(j); verify()
          if (j.committed || next === lease.markdown) return denied('INVALID_REQUEST')
          this.check(j)
          if (direct) {
            if (!direct.epoch) return denied('EDIT_OWNERSHIP_REQUIRED')
            direct.version = this.control!.commit(direct.epoch,lease,j.baseline,next,verify,() => { j.effect = true })
            j.committed = true; j.outputs.push({ result:'BUFFER_VERIFIED' }); j.effect = false
            return
          }
          let used = false
          this.port.writer!.commit(lease, next, (original, candidate) => {
            if (used || original !== lease || candidate !== next) return false
            this.check(j); used = true; j.effect = true
            return true
          })
          if (!used) return denied('APPROVAL_REQUIRED')
          j.committed = true; j.outputs.push({ result: 'BUFFER_VERIFIED' }); j.effect = false
        },
      }
      if (!run) {
        await plan.configure?.(option, index, ctx)
        ctx.check(); j.done = 0; j.total = j.ref.targets?.length || 1
        j.status = 'AWAITING_APPROVAL'; j.revision = opaque(); this.changed()
        return
      }
      if (j.exportCopy?.document) {
        // Both native and numbered exports start without a directory. Index 1 binds only
        // the existing document directory; never invoke the interactive folder picker.
        await plan.configure?.('directory',1,ctx)
        ctx.check()
        if (!plan.preview().canRun) return denied('INTERACTION_REQUIRED')
      }
      this.record('RUNNING','OK',j.id)
      const result = await plan.run(ctx)
      if (!j.committed) ctx.check()
      if (j.effect || !j.outputs.length) return denied('OUTCOME_UNKNOWN')
      j.chunk = result?.chunk; j.items = result?.items; j.link = result?.link; j.done = j.total
      this.finish(j, 'SUCCEEDED')
    } catch (e) { this.fail(j, e instanceof Refusal && e.code === 'IME_ACTIVE' ? e.code : j.reason ?? errorCode(e)) }
  }
}
