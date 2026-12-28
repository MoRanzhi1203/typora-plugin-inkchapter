import * as fs from 'fs'
import * as path from 'path'
import { ClientTrust } from './client-trust'
import { identity,readVerified } from './local-target'
import { TaskGrant,dynamicPlan } from './task-grant'
import { documentFolder } from './document-files'
import { markdownLeaf } from '../infrastructure/markdown-file'
import type { SourcePort } from './document'

/** A wake event only asks the renderer to revalidate a stored scope. It never grants access. */
export class DirectService {
  private watcher?:fs.FSWatcher
  private checking=new Set<string>()
  private generation=0
  private readonly store:ClientTrust
  private readonly disabled:string
  constructor(private base:string,private source:SourcePort,private start:()=>void,private stop:()=>void) {
    this.store=new ClientTrust(base)
    this.disabled=path.join(base,'service.disabled')
  }
  get standby() {
    try {return this.enabled && this.store.list().some(r=>fs.existsSync(path.join(this.base,r.fingerprint+'.wake')))}
    catch {return false}
  }
  get enabled() {return !fs.existsSync(this.disabled)}
  toggle(enable:boolean) {
    this.generation++
    if (enable!==this.enabled) {
      if (enable) {identity(this.disabled,false,this.base);fs.unlinkSync(this.disabled)}
      else fs.writeFileSync(this.disabled,'disabled',{flag:'wx',mode:0o600})
    }
    if (enable!==this.enabled) throw Error('SERVICE_STATE_UNKNOWN')
  }
  watch() {
    this.watcher=fs.watch(this.base,{persistent:false},(_,name)=>{
      if (name==='service.disabled' && !this.enabled) {this.generation++;this.stop()}
      if (name && /^[a-f0-9]{64}\.wake$/.test(name)) void this.check(name.slice(0,64))
    })
    this.watcher.on('error',()=>this.dispose())
  }
  dispose() {this.generation++;this.watcher?.close();this.watcher=undefined}
  async check(fingerprint:string) {
    if (this.checking.has(fingerprint) || this.checking.size>=8 || !this.enabled) return
    const generation=this.generation
    this.checking.add(fingerprint)
    try {
      if (!/^[a-f0-9]{64}$/.test(fingerprint) || readVerified(path.join(this.base,fingerprint+'.wake'),64,this.base).toString('utf8')!==fingerprint) return
      const saved=await this.store.read(fingerprint)
      if (!saved || generation!==this.generation || !this.enabled) return
      const data=JSON.parse(saved.payload)
      const [kind,id]=JSON.parse(data.context)
      if (kind!=='direct-v1') return
      if (data.boundary==='dynamic') {
        const plan=dynamicPlan(id,data.policy,{...data,selected:[]},data.automation,data.issued)
        if (data.issued>Date.now() || JSON.stringify(plan)!==saved.payload || !this.store.active(saved.receipt)) return
        // Standby has no native task. Only advertise a route, never construct a grant here.
        if (markdownLeaf(path.basename(documentFolder(this.source.read()).original))) this.start()
        return
      }
      const peer={fingerprint,client:{id,label:'',version:''}}
      const task=TaskGrant.reopen(saved.payload,peer,this.source.read(),Date.now(),()=>this.source.services?.repositories?.()?.choices() ?? [])
      if (task.automation==='unattended-test' && (!task.launch || process.env.INKCHAPTER_QA_VAULT!==path.dirname(task.launch.document))) return
      task.attach(this.store,saved.receipt)
      if (task.automation && task.valid(Date.now()) && this.enabled && generation===this.generation) this.start()
    } catch { /* No host, stale document, revoked grant or unsupported environment. */ }
    finally {this.checking.delete(fingerprint)}
  }
}
