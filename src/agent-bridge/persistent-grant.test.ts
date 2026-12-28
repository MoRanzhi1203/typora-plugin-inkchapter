import { describe,it,expect,vi } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import {tmpdir} from 'os'
import { navigationFiles } from '../modules/navigation-files'
import { assetServices } from './assets'
import { ResourceTasks } from './tasks'
import { DirectService } from './direct-service'
import { ClientTrust,qaResourceKeys } from './client-trust'
import { signedSession,signer } from './instance-fixture'
import { verifyInstance } from './instance-proof'
import { opaque } from './document'
import { TaskGrant,untilRevoked } from './task-grant'
import type { DpapiRunner } from '../infrastructure/windows-user-protection'

const fake:DpapiRunner={protect:async s=>Buffer.from(s).toString('base64'),unprotect:async s=>Buffer.from(s,'base64').toString()}
async function fixture(run:(base:string,file:string)=>Promise<void>) {
  const temp=fs.realpathSync(tmpdir()),base=fs.mkdtempSync(path.join(temp,'ink-saved-')),file=path.join(base,'a.md')
  try {fs.writeFileSync(file,'# Sample');await run(base,file)} finally {
    if (path.dirname(base)!==temp || fs.realpathSync(base)!==base) throw Error('unexpected fixture')
    fs.rmSync(base,{recursive:true})
  }
}
describe('direct client policy',()=>{
  const ttl = 15*60000
  async function renewable(base:string,file:string,mode:'auto-when-safe'|'manual'|null='auto-when-safe',direct=true,issued=100) {
    const key=signer(),store=new ClientTrust(base,fake),a=signedSession(file,store,key)
    const label='codex-mcp-client', hello={host:opaque(),instance:opaque(),challenge:opaque(),label,version:'1.0',profile:'codex'}
    const fingerprint=verifyInstance(hello,key(hello))!
    const task=new TaskGrant({client:{id:'codex',label,version:'1.0'},fingerprint},a.live,'document',
      {preset:'operate',choice:'save',permissions:[],directories:{},selected:[]},mode ? untilRevoked : issued+86400000,mode ?? undefined)
    const receipt=await store.save(fingerprint,task.serialize(issued),()=>true)
    const p=a.pair({direct,label})
    await vi.waitFor(()=>expect(p.reply()?.token).toBeTruthy())
    const {token,expiresAt,renewable}=p.reply()
    return {...a,p,store,receipt,token,expiresAt,renewable,renew:()=>p.send({kind:'renew',token})}
  }
  it('renews the same persistent direct session and retains the original edit lease',async()=>fixture(async(base,file)=>{
    const a=await renewable(base,file)
    a.source.inputRevision=()=>0
    expect(a.renewable).toBe(true)
    expect(a.expiresAt).toBe(100+ttl)
    const session=a.sessions.list()[0].session
    const doc=a.p.call('get_active_document',a.token).data
    a.advance(ttl-10000)
    a.p.call('get_edit_state',a.token,{method:'acquire',docId:doc.id,version:doc.version})
    await vi.waitFor(()=>expect(a.p.reply()?.data?.ownerEpoch).toBeTruthy())
    expect(a.p.reply().data.leaseUntil).toBe(a.expiresAt)
    expect(a.renew().error.code).toBe('TASK_BUSY')
    expect(a.sessions.list()[0].expires).toBe(a.expiresAt)
    const ownerEpoch=a.p.call('get_edit_state',a.token).data.ownerEpoch
    expect(a.p.call('get_edit_state',a.token,{method:'release',ownerEpoch}).ok).toBe(true)
    const reply=a.renew()
    expect(reply).toMatchObject({ok:true,expiresAt:100+2*ttl-10000,renewable:true})
    a.advance(10000)
    a.sessions.tick()
    expect(a.sessions.list()[0]).toMatchObject({session,expires:reply.expiresAt})
    expect(a.p.call('get_active_document',a.token).data).toMatchObject({id:doc.id,version:doc.version})
    a.p.call('get_edit_state',a.token,{method:'acquire',docId:doc.id,version:doc.version})
    await vi.waitFor(()=>expect(a.p.reply()?.data?.leaseUntil).toBe(a.expiresAt+30000))
    a.advance(30000)
    a.sessions.tick()
    expect(a.sessions.editing.busy).toBe(false)
    expect(a.p.call('get_active_document',a.token).ok).toBe(true)
  }))
  it.each(['inactive','revoked','changed document','wrong token','manual pairing'] as const)('refuses renewal after %s',async event=>fixture(async(base,file)=>{
    const manual=event==='manual pairing', a=await renewable(base,file,manual ? null : 'auto-when-safe',!manual)
    if (event==='inactive') a.advance(ttl)
    if (event==='revoked') expect(a.store.revoke(a.receipt)).toBe(true)
    if (event==='changed document') a.live.generation++
    const reply=event==='wrong token' ? a.p.send({kind:'renew',token:opaque()+opaque()}) : a.renew()
    expect(reply.error.code).toBe(manual?'PERMISSION_DENIED':event==='inactive'?'TIMEOUT':event==='wrong token'?'AUTH_REQUIRED':'DOC_NOT_AUTHORIZED')
    expect(a.sessions.list()).toHaveLength(manual?1:0)
    if (manual) expect(a.sessions.list()[0].expires).toBe(100+ttl)
  }))
  it('caps renewal at the original saved task deadline and reclaims the idle connection',async()=>fixture(async(base,file)=>{
    const expiry=100+ttl+30000, a=await renewable(base,file,null,true,expiry-86400000)
    a.advance(ttl-10000)
    expect(a.renew()).toMatchObject({ok:true,expiresAt:expiry,renewable:false})
    a.advance(40000)
    a.sessions.tick()
    expect(a.sessions.list()).toHaveLength(0)
  }))
  it.runIf(process.platform==='win32')('reopens reviewed Windows paths from the lowercase editor binding',async()=>fixture(async(base,file)=>{
    const peer={client:{id:'codex',label:'',version:''},fingerprint:opaque()+opaque()}
    const reviewed=path.join(base,'Reviewed.md')
    fs.renameSync(file,reviewed)
    const lease={key:reviewed,markdown:'# Sample'}
    const task=new TaskGrant(peer,lease,'folder',
      {preset:'operate',choice:'save',permissions:['export'],directories:{},selected:[]},untilRevoked,
      'unattended-test',{document:reviewed,exe:'Typora.exe',data:base,binding:opaque()})
    const live=signedSession(reviewed,new ClientTrust(base,fake),signer()).live
    const editor={...live,key:reviewed.toLowerCase().replaceAll('\\','/')}
    const reopened=TaskGrant.reopen(task.serialize(100),peer,editor,101,()=>[])
    expect(reopened.root).toBe(base)
    expect(reopened.accepts(peer,editor,102)).toBe(true)
  }))
  it.each(['manual','auto-when-safe'] as const)('runs the real numbered export plan under %s ownership',async automation=>fixture(async(base,file)=>{
    const key=signer(),store=new ClientTrust(base,fake),a=signedSession(file,store,key)
    const label='codex-mcp-client',hello={host:opaque(),instance:opaque(),challenge:opaque(),label,version:'0.1'}
    const fingerprint=verifyInstance(hello,key(hello))!
    const task=new TaskGrant({client:{id:'codex',label,version:'0.1'},fingerprint},a.live,'folder',
      {preset:'operate',choice:'save',permissions:['export'],directories:{},selected:[]},untilRevoked,automation)
    await store.save(fingerprint,task.serialize(100),()=>true)
    const owner={},copy='# 1. Sample'
    a.source.services=assetServices({installed:()=>false,convert:()=>undefined,library:()=>undefined,
      copies:{exportRevision:()=>'v1',numbering:()=>({owner,render:()=>copy})}})
    a.source.inputRevision=()=>0
    const p=a.pair({direct:true,label})
    await vi.waitFor(()=>expect(p.reply()?.token).toBeTruthy())
    const token=p.reply().token,doc=p.call('get_active_document',token).data,ref={docId:doc.id,version:doc.version}
    const args={...ref,format:'heading-md',clientId:opaque()}
    expect(p.call('export_document',token,args).error.code).toBe('OVERWRITE_POLICY_REQUIRED')
    expect(p.call('export_document',token,{...args,ownerEpoch:opaque(),conflict:'reject'}).ok).not.toBe(true)
    if(automation==='manual') {
      expect(await a.sessions.handoff(p.id)).toBe(true)
      p.call('get_edit_state',token)
    } else {
      const acquire=()=>p.call('get_edit_state',token,{...ref,method:'acquire'})
      const busy=vi.spyOn(ResourceTasks.prototype,'busy','get').mockReturnValue(true)
      try {
        acquire()
        await vi.waitFor(()=>expect(p.reply()?.error?.code).toBe('TASK_BUSY'))
        expect(a.sessions.editing.busy).toBe(false)
      } finally { busy.mockRestore() }
      acquire()
    }
    await vi.waitFor(()=>expect(p.reply()?.data?.ownerEpoch).toBeTruthy())
    const ownerEpoch=p.reply().data.ownerEpoch
    const job=p.call('export_document',token,{...args,ownerEpoch,conflict:'reject'})
    expect(job.error).toBeUndefined()
    const read=()=>p.call('get_task_status',token,{taskId:job.data.taskId}).data
    await vi.waitFor(()=>expect(read()?.status).toBe('SUCCEEDED'))
    const [result]=read().outputs
    expect(result.result).toBe('FILE_VERIFIED')
    expect(result.relative).toMatch(/^InkChapter-[a-f0-9]{12}-heading\.md$/)
    expect(fs.readFileSync(path.join(base,result.relative),'utf8')).toBe(copy)
    expect(fs.readFileSync(file,'utf8')).toBe('# Sample')
    a.sessions.drop(p.id);expect(a.sessions.editing.busy).toBe(false)
  }))
  it.each(['clean','ordinary','new-tab','typing','revoked','dirty','moved'])('limits isolated exit: %s',async event=>fixture(async(base,file)=>{
    const key=signer(),store=new ClientTrust(base,fake),a=signedSession(file,store,key),exit=vi.fn()
    const label='codex-mcp-client',hello={host:opaque(),instance:opaque(),challenge:opaque(),label,version:'0.1'}
    const fingerprint=verifyInstance(hello,key(hello))!,ordinary=event==='ordinary'
    const launch={document:file,exe:'Typora.exe',data:base,binding:opaque()}
    const task=new TaskGrant({client:{id:'codex',label,version:'0.1'},fingerprint},a.live,'folder',
      {preset:'operate',choice:'save',permissions:['closeTabs'],directories:{},selected:[]},untilRevoked,
      ordinary?'auto-when-safe':'unattended-test',ordinary?undefined:launch)
    const receipt=await store.save(fingerprint,task.serialize(100),()=>true)
    let changed=false,revision=0
    const api={...navigationFiles({}),tabs:()=>({files:[file],verify(){if(changed) throw Error()},close:async()=>{throw Error()}})}
    const services=assetServices({installed:()=>false,convert:()=>undefined,library:()=>undefined,navigationFiles:()=>api,protectedDocument:()=>false})
    a.source.services=services;a.source.exitIsolated=exit;a.source.inputRevision=()=>revision
    vi.stubEnv('INKCHAPTER_QA_VAULT',base)
    try {
      const p=a.pair({direct:true,label})
      await vi.waitFor(()=>expect(p.reply()).toBeDefined())
      expect(p.reply().error).toBeUndefined()
      const token=p.reply().token,doc=p.call('get_active_document',token).data,ref={docId:doc.id,version:doc.version,generation:0}
      const preview=p.call('plan_close_tabs',token,{...ref,target:'isolated-exit',unsaved:'reject'})
      if (ordinary) {expect(preview.error.code).toBe('PERMISSION_DENIED');return}
      expect(preview.data.count).toBe(1)
      p.call('get_edit_state',token,{method:'acquire',docId:doc.id,version:doc.version})
      await vi.waitFor(()=>expect(p.reply()?.data.ownerEpoch).toBeTruthy())
      a.source.inputClear=async()=>{
        if(event==='new-tab') changed=true
        if(event==='typing') revision++
        if(event==='revoked') store.revoke(receipt)
        if(event==='dirty') a.source.writer!.clean=()=>false
        if(event==='moved') vi.stubEnv('INKCHAPTER_QA_VAULT','other')
        return true
      }
      p.call('close_tabs',token,{...ref,ownerEpoch:p.reply().data.ownerEpoch,planId:preview.data.planId})
      await vi.waitFor(()=>expect(p.reply()).toBeDefined())
      expect(exit).toHaveBeenCalledTimes(event==='clean'?1:0)
      if(event==='clean') expect(p.reply().data.status).toBe('EXIT_REQUESTED')
      else expect(p.reply().ok).not.toBe(true)
    } finally {vi.unstubAllEnvs()}
  }))
  it.runIf(process.platform==='win32')('wakes only a matching enabled desktop scope and refuses revoked records',async()=>fixture(async(base,file)=>{
    const store=new ClientTrust(base),fp=opaque()+opaque(),now=Date.now(),a=signedSession(file,store)
    const task=new TaskGrant({client:{id:'codex',label:'codex',version:'1'},fingerprint:fp},a.live,'document',
      {choice:'inspect',preset:'read',permissions:[],directories:{},selected:[]},untilRevoked,'manual')
    const receipt=await store.save(fp,task.serialize(now),()=>true)
    fs.writeFileSync(path.join(base,fp+'.wake'),fp)
    const start=vi.fn(),service=new DirectService(base,a.source,start,vi.fn())
    service.toggle(false);await service.check(fp);expect(start).not.toHaveBeenCalled()
    service.toggle(true);await service.check(fp);expect(start).toHaveBeenCalledTimes(1)
    a.live.key=path.join(base,'b.md');fs.writeFileSync(a.live.key,'# Other')
    await service.check(fp);expect(start).toHaveBeenCalledTimes(1)
    a.live.key=file;store.revoke(receipt);await service.check(fp);expect(start).toHaveBeenCalledTimes(1)
    service.dispose()
  }),30000)
  it.runIf(process.platform==='win32')('seals a QA resource increment to the original signed scope and revokes only the fixture',async()=>fixture(async(base,file)=>{
    const store=new ClientTrust(base),peer={client:{id:'codex',label:'',version:''},fingerprint:opaque()+opaque()}
    const live=signedSession(file).live,launch={document:file,exe:'Typora.exe',data:base,binding:opaque()}
    const original={preset:'develop' as const,choice:'save' as const,permissions:['workflowRun' as const],directories:{},selected:[]}
    const payload=new TaskGrant(peer,live,'folder',original,untilRevoked,'unattended-test',launch).serialize(100)
    const receipt=await store.save(peer.fingerprint,payload,()=>true)
    const directories={downloadRoot:path.join(base,'QA-Downloads'),sourceRoot:path.join(base,'QA-Images')}
    for(const dir of Object.values(directories))fs.mkdirSync(dir)
    const repo={slot:0,binding:'synthetic-private-scope',cli:true,create:'private',update:'private',upload:'private'} as const
    const next=new TaskGrant(peer,live,'folder',{...original,directories,selected:[repo],permissions:[...original.permissions,...qaResourceKeys]},untilRevoked,'unattended-test',launch).serialize(100)
    const {repositories,resources}=JSON.parse(next),delta={keys:[...qaResourceKeys],repositories,resources,directories}
    for(const bad of [{directories:{...directories,sourceRoot:base}},{repositories:[{...repositories[0],create:'public'}]},{keys:[...delta.keys,'repositoryShare' as const]}])
      await expect(store.addPermissions({receipt,payload},{...delta,...bad},()=>true)).rejects.toThrow()
    const undo=await store.addPermissions({receipt,payload},delta,()=>true)
    expect((await store.document(peer.fingerprint))?.payload).toBe(next)
    expect(TaskGrant.reopen(next,peer,live,200,()=>[repo]).accepts(peer,live,201)).toBe(true)
    expect(()=>TaskGrant.reopen(next,peer,live,200,()=>[{...repo,binding:'other'}])).toThrow()
    expect(undo()).toBe(true)
    expect((await store.document(peer.fingerprint))?.payload).toBe(payload)
    await store.addPermissions({receipt,payload},delta,()=>true)
    expect(store.revoke(receipt)).toBe(true)
    expect(await store.document(peer.fingerprint)).toBeUndefined()
  }),60000)
  it.each(['reclaim','stop','revoke','during-check','ime-end','changed'])('protects automatic wait: %s',async event=>fixture(async(base,file)=>{
    const key=signer(),store=new ClientTrust(base,fake),a=signedSession(file,store,key)
    const label='codex-mcp-client',hello={host:opaque(),instance:opaque(),challenge:opaque(),label,version:'0.1'}
    const fingerprint=verifyInstance(hello,key(hello))!
    const task=new TaskGrant({client:{id:'codex',label,version:'0.1'},fingerprint},a.live,'folder',
      {preset:'operate',choice:'save',permissions:[],directories:{},selected:[]},untilRevoked,'auto-when-safe')
    const receipt=await store.save(fingerprint,task.serialize(100),()=>true)
    a.source.inputRevision=()=>0
    const p=a.pair({direct:true,label})
    await vi.waitFor(()=>expect(p.reply()?.token).toBeTruthy())
    const token=p.reply().token,doc=p.call('get_active_document',token).data
    const request={method:'acquire',docId:doc.id,version:doc.version}
    const acquire=async()=>{p.call('get_edit_state',token,request);await vi.waitFor(()=>expect(p.reply()).toBeDefined());return p.reply()}
    const epoch=(await acquire()).data.ownerEpoch
    expect(p.call('get_edit_state',token,{method:'release',ownerEpoch:epoch}).data.mine).toBe(false)
    a.source.inputClear=async()=>false
    expect((await acquire()).error.code).toBe('IME_ACTIVE')
    expect(a.sessions.editing.busy).toBe(false)
    a.source.inputClear=async()=>{if(event==='during-check')a.sessions.reclaim();return true}
    const session=a.sessions.list()[0].session
    if(event==='reclaim')a.sessions.reclaim()
    if(event==='stop'){a.sessions.pause(session);a.sessions.drop(p.id)}
    if(event==='revoke')expect(a.sessions.forget(receipt)).toBe(true)
    if(event==='changed')a.live.revision++
    if(event!=='stop'&&event!=='revoke') {
      const result=await acquire()
      if(event==='ime-end') {
        expect(result.data.ownerEpoch).not.toBe(epoch)
        expect(p.call('get_edit_state',token,{method:'release',ownerEpoch:epoch}).ok).toBe(false)
        expect(p.call('get_edit_state',token,{method:'release',ownerEpoch:result.data.ownerEpoch}).ok).toBe(true)
      } else expect(result.ok).toBe(false)
      a.sessions.drop(p.id)
    }
    expect(a.sessions.editing.busy).toBe(false)
    expect(fs.readFileSync(file,'utf8')).toBe('# Sample')
    const b=a.pair({direct:true,label})
    await vi.waitFor(()=>expect(b.reply()).toBeDefined())
    if(event==='revoke') return expect(b.reply().error.code).toBe('AUTH_REQUIRED')
    const next=b.reply().token
    expect(next).not.toBe(token)
    expect(b.call('get_capabilities',next).data.authorization.canAcquire).toBe(['ime-end','changed'].includes(event))
    expect(b.call('get_edit_state',token,request)?.ok).not.toBe(true)
  }))
  it.each(['lease','expired-session','input','unknown','paused','revoke','legacy','wrong-client','stale','missing','switch','concurrent'])('checks %s',async event=>fixture(async(base,file)=>{
    const key=signer(),store=new ClientTrust(base,fake),a=signedSession(file,store,key)
    const label='codex-mcp-client',hello={host:opaque(),instance:opaque(),challenge:opaque(),label,version:'0.1'}
    const fingerprint=verifyInstance(hello,key(hello))!
    const task=new TaskGrant({client:{id:'codex',label,version:'0.1'},fingerprint},a.live,'folder',
      {preset:'operate',choice:'save',permissions:[],directories:{},selected:[]},untilRevoked,'auto-when-safe')
    if(event!=='missing') await store.save(fingerprint,task.serialize(100),()=>true)
    a.advance(86400001)
    let revision=0
    a.source.inputRevision=()=>revision
    a.source.inputClear=async()=>{if(event==='input')revision++;return event!=='unknown'}
    const p=a.pair({direct:true,label:event==='wrong-client'?'trae':label,legacy:event==='legacy'})
    await vi.waitFor(()=>expect(p.reply()).toBeDefined())
    expect(a.sessions.list().some(peer=>peer.pending)).toBe(false)
    if(['missing','wrong-client','legacy'].includes(event)) return expect(p.reply().error.code).toBe('AUTH_REQUIRED')
    const token=p.reply().token,doc=p.call('get_active_document',token).data
    if(event==='lease') {
      const caps=p.call('get_capabilities',token).data
      const requested=['repositoryRead','repositoryList','repositoryUpdate','imageConvert','imageConvert'].map(permission=>({permission}))
      expect(p.call('get_capabilities',token,{requested}).error).toMatchObject({code:'PERMISSION_DENIED',
        missing:['repositoryRead','repositoryUpdate','imageConvert']})
      expect(p.call('get_capabilities',token).data.available).not.toContain('inkchapter_plan_image_conversion')
      expect(caps.available).toContain('inkchapter_execute_operation')
      expect(caps.available).not.toContain('inkchapter_request_apply')
      expect(caps.aliases['edit.apply']).toBeUndefined()
      expect(caps.unavailable.inkchapter_request_apply).toBe('INTERACTION_REQUIRED')
      expect(caps.alternatives.inkchapter_request_apply).toEqual(['inkchapter_execute_operation'])
      expect(caps.alternatives.inkchapter_query_gallery).toEqual([])
      expect(p.call('request_apply',token,{proposalId:opaque()}).error.code).toBe('INTERACTION_REQUIRED')
    }
    const request={method:'acquire',docId:doc.id,version:event==='stale'?opaque():doc.version}
    if(event==='switch') a.live.generation++
    p.call('get_edit_state',token,request)
    await vi.waitFor(()=>expect(p.reply()).toBeDefined())
    if(['input','unknown','switch','stale'].includes(event)) {
      expect(p.reply().ok).not.toBe(true)
      if(event==='input'||event==='unknown') expect(p.reply().error.code).toBe(event==='input'?'EDIT_BUSY':'IME_ACTIVE')
      expect(a.sessions.editing.busy).toBe(false);return
    }
    const epoch=p.reply().data.ownerEpoch
    expect(epoch).toMatch(/^[a-f0-9]{32}$/)
    if(event==='concurrent') expect(p.call('get_edit_state',token,request).error.code).toBe('TASK_BUSY')
    if(event==='lease') {
      expect(p.call('get_edit_state',token,{method:'release',ownerEpoch:opaque()}).ok).toBe(false)
      expect(p.call('get_edit_state',token,{method:'release',ownerEpoch:epoch}).data.mine).toBe(false)
    } else if(event==='paused') a.sessions.reclaim()
    else if(event==='revoke') store.revoke(store.list()[0])
    else a.advance(event==='expired-session'?900001:30001)
    a.sessions.tick()
    expect(a.sessions.editing.busy).toBe(false)
    a.sessions.drop(p.id)
    const b=a.pair({direct:true,label})
    await vi.waitFor(()=>expect(b.reply()).toBeDefined())
    if(event==='revoke') return expect(b.reply().error.code).toBe('AUTH_REQUIRED')
    const next=b.reply().token
    expect(next).not.toBe(token)
    expect(b.call('get_capabilities',next).data.authorization.canAcquire).toBe(event!=='paused')
  }))
})
async function exercise(event:string,protection?:DpapiRunner) {
  await fixture(async(base,file)=>{
    const key=signer(),store=new ClientTrust(base,protection),a=signedSession(file,store,key),p=a.pair()
    expect(p.reply()).toBeUndefined()
    a.sessions.decide(p.id,'operate',[],{},[],event==='folder'?'folder':'document')
    const token=p.reply().token,doc=p.call('get_active_document',token).data
    expect(store.list()).toHaveLength(0)
    const task=a.sessions.trustedTasks()[0]
    const save=a.sessions.remember(task.id)
    if(event==='disconnect')a.sessions.drop(p.id)
    if(event==='during-save')a.sessions.endTask(task.id)
    if(['disconnect','during-save'].includes(event)) {
      expect(await save).toBe(false)
      expect(store.list()).toHaveLength(0)
      return
    }
    expect(await save).toBe(true)
    const receipt=store.list()[0]
    expect(await a.sessions.remember(task.id)).toBe(false)
    if(event==='local-revoke')a.sessions.revoke(p.id)
    a.sessions.reset()
    const other=path.join(base,'b.md')
    fs.writeFileSync(other,'# Sample')
    if(event==='swapped'){fs.renameSync(file,path.join(base,'old.md'));fs.writeFileSync(file,'# Sample')}
    if(event==='corrupt')fs.writeFileSync(path.join(base,'ClientTrust',receipt.fingerprint+'.grant'),'xxxx')
    const b=signedSession(['folder','other'].includes(event)?other:file,new ClientTrust(base,protection),event==='different'?signer():key)
    b.advance(event==='expiry'?86400001:900001)
    const client=b.pair({label:event==='label'?'other':undefined,inbox:event==='inbox',legacy:event==='legacy'})
    if(event==='during-read')a.sessions.forget(receipt)
    if(event==='switch')b.live.generation++
    if(event==='stop') b.sessions.reset()
    if(event==='stop') {
      await new Promise(resolve=>setTimeout(resolve,5))
      expect(b.sessions.list()).toEqual([])
      expect(client.reply()).toBeUndefined()
      return
    }
    await vi.waitFor(()=>expect(b.sessions.list().some(peer=>peer.pending || peer.connected)).toBe(true),{timeout:15000,interval:10})
    if(!['folder','restore','cross-revoke','after-load','grant-expiry'].includes(event)) {
      expect(client.reply()).toBeUndefined()
      expect(b.sessions.list()[0]?.pending).toBe(true)
      return
    }
    const fresh=client.reply().token
    expect(fresh).not.toBe(token)
    expect(client.call('get_active_document',fresh).data.id).not.toBe(doc.id)
    expect(client.call('get_edit_state',fresh).data).toMatchObject({state:'USER_OWNED',mine:false,policy:'preAuthorized'})
    expect(b.sessions.list()[0].canSave).toBe(false)
    if(event==='grant-expiry') {b.advance(86400000);b.sessions.tick()}
    else if(event==='cross-revoke') {
      expect(a.sessions.forget(receipt)).toBe(true)
      expect(client.call('get_active_document',fresh).error.code).toBe('DOC_NOT_AUTHORIZED')
    } else if(event==='after-load') {
      expect(a.sessions.forget(receipt)).toBe(true)
      b.sessions.tick()
    } else b.sessions.endTask(b.sessions.trustedTasks()[0].id)
    expect(b.sessions.list()).toHaveLength(0)
    if(event!=='grant-expiry')expect(store.list()).toEqual([])
  })
}
describe('remembered local decisions',()=>{
  it.runIf(process.platform==='win32')('reopens a real DPAPI decision with new session and document tokens',()=>exercise('restore'),30000)
  it.each(['restore','folder','other','swapped','corrupt','label','different','inbox','legacy','disconnect','during-save','during-read',
    'switch','stop','expiry','local-revoke','cross-revoke','after-load','grant-expiry'])('limits reauthentication: %s',event=>exercise(event,fake))
  it('binds repository state by digest without storing configuration material',()=>fixture(async(base,file)=>{
    const peer={fingerprint:'a'.repeat(64),client:{label:'test',version:'1'}}
    const lease=signedSession(file).live,repo={slot:0,cli:false,binding:'synthetic profile value',create:'private' as const}
    const task=new TaskGrant(peer,lease,'document',{choice:'operate',permissions:['repositoryCheck'],directories:{},selected:[repo]},900000)
    const payload=task.serialize(100)
    expect(payload).not.toContain(repo.binding)
    expect(TaskGrant.reopen(payload,peer,lease,110,()=>[repo]).restore(peer,lease,110)?.selected[0].binding).toBe(repo.binding)
    expect(()=>TaskGrant.reopen(payload,peer,lease,110,()=>[{...repo,binding:'changed'}])).toThrow()
    expect(()=>TaskGrant.reopen(payload,peer,lease,99,()=>[repo])).toThrow()
  }))
})
