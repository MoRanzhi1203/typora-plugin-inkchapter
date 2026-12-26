import * as path from 'path'
import { createHash } from 'crypto'
import type { UploaderAccess } from '../image-management/uploader-access'
import { identity,readVerified,sha } from './local-target'
import { opaque,Refusal } from './document'
import type { Args } from './protocol'
import type { TaskPlan,TaskServices } from './tasks'

const stale = ():never=>{ throw new Refusal('STALE_PLAN') }
const changed = ():never=>{ throw new Refusal('RESOURCE_CHANGED') }
const invalid = ():never=>{ throw new Refusal('TARGET_UNSAFE') }
const digest = (text:string)=>createHash('sha256').update(text).digest('hex')
const read = (file:string)=>readVerified(file,4*1024*1024).toString('utf8')
interface Review { api:UploaderAccess; version:string; generation:number; baseline:string; id:string; expires:number; hash:string; restore:boolean }
interface Backup { file:string; stamp:string; hash:string; api:UploaderAccess }

/** Only restore a backup captured from this host during the paired connection. */
export class UploaderTasks {
  private review?:Review
  private previous?:Backup
  constructor(private now:()=>number) {}
  release() { this.review = undefined }
  dispose() { this.release(); this.previous = undefined }
  plan(args:Args,generation:number,baseline:string,services:TaskServices):TaskPlan {
    const api = services.uploader?.() ?? stale(), version = args.version!, saved = args.planId ? this.review : undefined
    if (!!args.ownerEpoch!==!!args.planId || args.planId && (!saved || saved.api!==api || saved.id!==args.planId ||
        saved.hash!==args.candidateHash || saved.generation!==generation || saved.version!==version || saved.baseline!==baseline || this.now()>=saved.expires)) stale()
    const restore = saved?.restore ?? args.method==='restore', backup = restore ? this.previous ?? stale() : undefined
    if (backup && backup.api!==api) stale()
    const { profilePath,settingsFile,nodeExecutable,cliPath,command } = api
    const files = [profilePath,settingsFile,nodeExecutable,cliPath]
    if (files.some(file=>!path.isAbsolute(file) || /["%&|<>^!\r\n]/.test(file)) || path.basename(profilePath)!=='profile.data' ||
        path.basename(nodeExecutable).toLowerCase()!=='node.exe' || path.basename(cliPath)!=='upload-cli.cjs' ||
        path.basename(settingsFile)!=='ranzhi.inkchapter.json') invalid()
    return { preview:()=>({ title:restore ? '恢复原生上传器' : '切换至墨章上传器',lines:[],canRun:true }),run:async ctx=>{
      this.release()
      await api.exclusive(async()=>{
        const check = ()=>{
          ctx.check()
          if (services.uploader?.()!==api) changed()
          if (saved && this.now()>=saved.expires) stale()
        }
        check()
        const stamps = files.map(f=>identity(f))
        const verify = ()=>{
          check()
          if (files.some((f,i)=>identity(f)!==stamps[i])) changed()
          if (backup && (identity(backup.file)!==backup.stamp || digest(read(backup.file))!==backup.hash)) changed()
        }
        if (sha(new Uint8Array(readVerified(cliPath,8*1024*1024)))!==api.hash) changed()
        const raw = read(profilePath), profile = api.decodeTyporaProfileData(raw) ?? invalid()
        const before = api.readTyporaUploaderState(profile)
        const active = before.imageUploader==='custom' && before.customImageUploader===command && before.imageSaveLocation==='ipic'
        if (restore && !active) changed()
        const expected = backup ? api.restoredUploaderProfile(profile,api.decodeTyporaProfileData(read(backup.file)) ?? changed()) :
          { ...profile,image_save_location:'ipic',image_uploader:'custom',custom_image_uploader:command }
        const hash = digest(JSON.stringify([restore,stamps,digest(raw),backup?.hash,api.hash,command]))
        verify()
        if (!saved) {
          const id = opaque(), expires = this.now()+30000
          this.review = { api,id,expires,hash,version,generation,baseline,restore }
          ctx.verified({ result:'UPLOADER_PLANNED',planId:id,expiresAt:expires,sha256:hash,details:{ restore,active,changes:restore || !active } })
          return
        }
        if (saved.hash!==hash) changed()
        let fault:unknown
        const guard = {
          beforeEffect:async()=>{ try { await ctx.beforeEffect!(); verify() } catch (e) { fault=e; throw e } },
          check:()=>{ try { verify() } catch (e) { fault=e; throw e } },dispatch:()=>ctx.effect(),
        }
        await guard.beforeEffect()
        const result = backup ? await api.restoreTyporaUploaderFromLatestBackup({profilePath,expectedBackup:backup.file,guard}) :
          await api.switchTyporaUploaderToInkChapter({profilePath,nodeExecutable,cliPath,settingsFile,guard})
        if (fault) throw fault
        check()
        if (!result.ok) throw new Refusal('TASK_FAILED')
        const actual = read(profilePath)
        if (actual!==(active && !restore ? raw : api.encodeTyporaProfileData(expected))) throw new Refusal('READBACK_FAILED')
        if ('backupPath' in result && result.changed) {
          const file = result.backupPath ?? changed()
          if (!file.startsWith(profilePath+'.inkchapter-backup-') || path.dirname(profilePath)!==path.dirname(file) || read(file)!==raw) changed()
          this.previous = { api,file,hash:digest(raw),stamp:identity(file) }
        } else if (restore) this.previous = undefined
        const stamp = identity(profilePath)
        await ctx.beforeEffect!(); check()
        if (identity(profilePath)!==stamp || files.slice(1).some((f,i)=>identity(f)!==stamps[i+1])) changed()
        ctx.effect()
        const applied = api.apply(api.readTyporaUploaderState(expected))
        ctx.verified({ result:restore ? 'UPLOADER_RESTORED' : 'UPLOADER_SELECTED',details:{ runtimeVerified:applied,
          restartRequired:!applied,restoreAvailable:!!this.previous,changed:restore || !active } })
      })
    } }
  }
}
