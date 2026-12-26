import * as path from 'path'
import { createHash } from 'crypto'
import { lstatSync } from 'fs'
import type { ProjectMigrationJournal,ProjectMigrationGuard } from '../image-management/image-project-migration'
import { isPathInside } from '../image-management/image-asset-model'
import { identity,readVerified } from './local-target'
import { Refusal,opaque } from './document'
import type { DirectoryResolver } from './image-directories'
import type { Args } from './protocol'
import type { TaskPlan,TaskServices } from './tasks'

export type ProjectMethod = 'migrate'|'rollback'|'cleanup'
export function projectMethod(tool:string):ProjectMethod|undefined {
  switch (tool) {
    case 'inkchapter_plan_project_migrate': case 'inkchapter_execute_project_migrate': return 'migrate'
    case 'inkchapter_plan_project_rollback': case 'inkchapter_execute_project_rollback': return 'rollback'
    case 'inkchapter_plan_project_cleanup': case 'inkchapter_execute_project_cleanup': return 'cleanup'
  }
}
interface Review {
  id:string; hash:string; version:string; generation:number; baseline:string; expires:number
  method:ProjectMethod; all:boolean; resourceId?:string
}
interface Receipt { file:string; stamp:string; hash:string; journal:ProjectMigrationJournal }
const stale = ():never=>{ throw new Refusal('STALE_PLAN') }
const changed = ():never=>{ throw new Refusal('RESOURCE_CHANGED') }
const unsafe = ():never=>{ throw new Refusal('TARGET_UNSAFE') }
const digest = (data:string|Buffer)=>createHash('sha256').update(typeof data==='string' ? data : new Uint8Array(data)).digest('hex')
const exists = (file:string)=>!!lstatSync(file,{ throwIfNoEntry:false })
const journalHash = (j:ProjectMigrationJournal)=>digest(JSON.stringify(j,null,2))
const maxJournal = 4*1024*1024

/** Only a receipt issued by this connection can select a journal. Never resolve client paths. */
export class ProjectImages {
  private pending?:Review
  private receipts = new Map<string,Receipt>()
  constructor(private now:()=>number) {}
  release() { this.pending = undefined }
  dispose() { this.release(); this.receipts.clear() }
  plan(args:Args,method:ProjectMethod,generation:number,baseline:string,services:TaskServices,dir:DirectoryResolver):TaskPlan {
    const saved = args.planId ? this.pending : undefined, version = args.version!
    if (!!args.ownerEpoch!==!!args.planId || args.planId && (!saved || saved.id!==args.planId || saved.hash!==args.candidateHash ||
      saved.generation!==generation || saved.method!==method || saved.version!==version || saved.baseline!==baseline || saved.expires<=this.now())) stale()
    const all = saved?.all ?? args.method==='all', resourceId = saved?.resourceId ?? args.resourceId
    const receipt = method==='migrate' ? undefined : this.receipts.get(resourceId!) ?? stale()
    if (method==='cleanup' && receipt?.journal.sourcesCleaned) stale()
    const api = services.project?.() ?? stale(), backupDir = api.backupDir
    const projectRoot = dir('migrationProject'), assetRoot = dir('migrationSource'), targetRoot = dir('migrationTarget')
    const roots = [projectRoot,assetRoot,targetRoot,backupDir]
    if (!isPathInside(projectRoot,targetRoot) || (path.relative(projectRoot,assetRoot) && !isPathInside(projectRoot,assetRoot)) ||
      !path.relative(assetRoot,targetRoot) || isPathInside(targetRoot,assetRoot) || !path.relative(projectRoot,backupDir) ||
      isPathInside(projectRoot,backupDir) || isPathInside(backupDir,projectRoot)) unsafe()
    const blocked = (file:string)=>api.open(file) || services.protectedDocument?.(file)!==false
    return { preview:()=>({ title:'工程图库：'+method,lines:[],canRun:true }),run:async ctx=>{
      this.release()
      if (!path.isAbsolute(ctx.lease.key) || isPathInside(projectRoot,ctx.lease.key)) unsafe()
      const check = ()=>{
        ctx.check()
        if (services.project?.()!==api || dir('migrationProject')!==projectRoot || dir('migrationSource')!==assetRoot ||
          dir('migrationTarget')!==targetRoot || api.backupDir!==backupDir) changed()
      }
      const verifyJournal = (file:string,journal:ProjectMigrationJournal)=>{
        const stamp = identity(file,false,backupDir), hash = journalHash(journal)
        if (digest(readVerified(file,maxJournal,backupDir))!==hash || stamp!==identity(file,false,backupDir) ||
            journal.projectRoot!==projectRoot || journal.assetRoot!==assetRoot || journal.targetRoot!==targetRoot) changed()
        return { file,journal,hash,stamp }
      }
      let fault:unknown
      try {
        check()
        const plan = receipt ? undefined : await api.planProjectImageMigration({ projectRoot,assetRoot,
          targetDirectory:path.relative(projectRoot,targetRoot),includeUnreferenced:all })
        check()
        if (plan && (!plan.ok || plan.scan.truncated || plan.targetRoot!==targetRoot || !plan.operations.length)) unsafe()
        if (receipt && verifyJournal(receipt.file,receipt.journal).stamp!==receipt.stamp) changed()
        const files = plan?.operations ?? receipt!.journal.files, docs = plan?.documents ?? receipt!.journal.documents
        if (files.length>512 || docs.length>256 || (plan?.scan.documents.length ?? 0)>512) throw new Refusal('LIMIT_EXCEEDED')
        const stamps:string[] = []
        const closed = (file:string)=>{ if (blocked(file)) throw new Refusal('PROTECTED_SOURCE') }
        for (const doc of plan?.scan.documents ?? docs) {
          closed(doc.absolutePath); stamps.push(identity(doc.absolutePath,false,projectRoot))
        }
        for (const file of files) {
          const from = file.sourceAbsolutePath, to = file.targetAbsolutePath
          stamps.push(receipt && !exists(from) ? 'missing' : identity(from,false,assetRoot),exists(to) ? identity(to,false,targetRoot) : 'missing')
        }
        const hash = digest(JSON.stringify([roots,method,all,resourceId,receipt?.hash,stamps,plan?.operations,plan?.documents]))
        const details = { method,all,documents:docs.length,images:files.length,...(plan && { summary:plan.summary }) }
        check()
        if (!saved) {
          const id = opaque(), expires = this.now()+60000
          this.pending = { id,hash,version,generation,baseline,expires,method,all,resourceId }
          ctx.verified({ result:'PROJECT_IMAGES_PLANNED',planId:id,sha256:hash,expiresAt:expires,details })
          return
        }
        if (saved.hash!==hash) changed()
        if (this.now()>=saved.expires) stale()
        let effects = 0
        const live = ()=>{
          if (fault) throw fault
          try {
            check()
            if (receipt && identity(receipt.file,false,backupDir)!==receipt.stamp) changed()
          } catch (error) { fault=error; throw error }
        }
        const guard:ProjectMigrationGuard = {
          prepare:async step=>{
            live()
            try {
              await ctx.beforeEffect!(); live()
              for (const doc of docs) closed(doc.absolutePath)
              if (step!=='start') ctx.progress(effects++,files.length+docs.length*(plan ? 2 : 1))
            } catch (error) { fault=error; throw error }
          },
          check:()=>{ live(); ctx.effect() },
        }
        if (plan) {
          if (this.receipts.size>=16) throw new Refusal('LIMIT_EXCEEDED')
          const result = await api.executeProjectImageMigration(plan,{ backupDir,isDocumentOpen:blocked,guard })
          if (fault) throw fault
          check()
          if (!result.ok || !result.journal || !result.journalPath || result.journal.status!=='applied') throw new Refusal('TASK_FAILED')
          const entry = verifyJournal(result.journalPath,result.journal), id = opaque()
          this.receipts.set(id,entry)
          ctx.verified({ result:'PROJECT_IMAGES_MIGRATED',sha256:entry.hash,details:{ ...details,resourceId:id } })
          return
        }
        if (!receipt || !resourceId) return stale()
        const bound = { ...guard,journalSha256:receipt.hash }
        const result = method==='cleanup' ? await api.cleanupProjectImageSources(receipt.file,blocked,bound) :
          await api.rollbackProjectImageMigration(receipt.file,blocked,bound)
        if (fault) throw fault
        check()
        if (!result.ok) throw new Refusal('RESOURCE_CHANGED')
        const expected = structuredClone(receipt.journal)
        if ('removed' in result) {
          expected.sourcesCleaned = true
          for (const file of expected.files) if (exists(file.sourceAbsolutePath)) changed()
        } else {
          expected.status = 'rolled-back'
          for (const doc of expected.documents) doc.state = 'restored'
          for (const file of expected.files) if (file.state==='copied') {
            if (exists(file.targetAbsolutePath)) changed()
            file.state = 'failed'
          }
        }
        const entry = verifyJournal(receipt.file,expected)
        if ('removed' in result) this.receipts.set(resourceId,entry)
        else this.receipts.delete(resourceId)
        ctx.verified({ result:'removed' in result ? 'PROJECT_SOURCES_CLEANED' : 'PROJECT_IMAGES_ROLLED_BACK',
          sha256:entry.hash,details:{ ...details,resourceId,...result } })
      } catch (error) {
        if (error instanceof Refusal) throw error
        check(); throw new Refusal('ACCESS_UNVERIFIED')
      }
    } }
  }
}
