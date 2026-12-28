import { describe,it,expect,vi } from 'vitest'
import * as fs from 'fs'
import { dirname,join } from 'path'
import { ClientTrust } from './client-trust'
import { signedSession,signer } from './instance-fixture'
import { instanceDigest,verifyInstance } from './instance-proof'
import { opaque } from './document'
import { projectContext,reviewedPolicy,bindProject } from './project-context'
import { dynamicPlan,TaskGrant } from './task-grant'
import { assetServices,exportResources,inspectReferences } from './assets'
import { OpenDocument } from './open-document'
import { convertImageReferences } from '../image-management/image-inline'
import { permitted } from './protocol'
import type { ApprovedAccess } from './task-grant'
import type { ProjectContext } from './project-context'
import type { DpapiRunner } from '../infrastructure/windows-user-protection'

const fake:DpapiRunner={protect:async s=>Buffer.from(s).toString('base64'),unprotect:async s=>Buffer.from(s,'base64').toString()}
const labels={codex:'codex-mcp-client',trae:'Trae CN',dsh:'dsh-mcp-client'}
const access:ApprovedAccess={choice:'save',preset:'operate',permissions:[],directories:{},selected:[]}
const scenario=async(run:(data:ReturnType<typeof fixture>)=>Promise<void>)=>{
  const temp=fs.realpathSync(process.cwd()),base=fs.mkdtempSync(join(temp,'ink-context-'))
  try {await run(fixture(base))}
  finally {
    if (dirname(base)!==temp || fs.realpathSync(base)!==base) throw Error('unexpected fixture')
    fs.rmSync(base,{recursive:true})
  }
}
function fixture(base:string) {
  const a=join(base,'A'),b=join(base,'B'),sub=join(a,'sub'),excluded=join(a,'private')
  for(const dir of [a,b,sub,excluded]) fs.mkdirSync(dir)
  const file=join(sub,'sample.md'),other=join(b,'sample.md'),outside=join(base,'external.md'),secret=join(excluded,'s.md')
  for(const f of [file,other,outside,secret]) fs.writeFileSync(f,'# Sample\r\n\r\n~~~ts\r\nx\r\n~~~\r\n')
  const store=new ClientTrust(base,fake),policy={current:false,projects:[a,b],documents:[outside],excluded:[excluded]}
  const ctx:ProjectContext={client:'codex',association:opaque(),generation:1,source:'roots',roots:[a,b],task:opaque(),targets:[file,other]}
  async function open(client:keyof typeof labels='codex',current=false,permissions:ApprovedAccess['permissions']=[]) {
    const sign=signer(),s=signedSession(file,store,sign),label=labels[client]
    const hello={host:opaque(),challenge:opaque(),instance:opaque(),label,version:'1'}
    const fingerprint=verifyInstance(hello,sign(hello))!
    const grant=dynamicPlan(client,{...policy,current},{...access,permissions},'auto-when-safe',100)
    const receipt=await store.save(fingerprint,JSON.stringify(grant),()=>true)
    const pair=async(project?:ProjectContext)=>{
      const p=s.pair({direct:true,label,profile:client==='trae'?'trae':'codex',project})
      await vi.waitFor(()=>expect(p.reply()).toBeTruthy(),{interval:5})
      return {...p,token:p.reply().token}
    }
    return {...s,connect:pair,receipt,hello,sign,fingerprint}
  }
  return {base,a,b,file,other,outside,secret,excluded,store,policy,ctx,open}
}
describe('dynamic direct access',()=>{
  it('checks exact open intent before preview and again before consuming the plan',()=>scenario(async({file,ctx,policy})=>{
    const name='other.md',target=join(dirname(file),name)
    fs.writeFileSync(target,'# Other\r\n')
    const plan=dynamicPlan('codex',policy,{...access,permissions:['documentOpen']},'manual',100)
    const lease=signedSession(file).live
    const peer={client:{id:'codex',label:'codex',version:'1'},fingerprint:opaque()+opaque(),project:{...ctx,targets:[file,target]}}
    const task=TaskGrant.reopen(JSON.stringify(plan),peer,lease,101,()=>[])
    const open=new OpenDocument(()=>101,f=>task.allowsOutput(f))
    const args={name,version:opaque()}
    fs.writeFileSync(join(dirname(file),'unlisted.md'),'# Unlisted')
    expect(()=>open.preview(lease,{...args,name:'unlisted.md'},1)).toThrow('TARGET_UNSAFE')
    const {planId}=open.preview(lease,args,1)
    task.revoke()
    expect(()=>open.take({...args,planId},1)).toThrow('DOC_NOT_AUTHORIZED')
  }))
  it('limits dynamic export to native formats and rechecks every raster and destination',()=>scenario(async({file})=>{
    const formats=()=>['docx','pdf','png','html','object-md','heading-md'] as const
    const service={formats:()=>[...formats()],actions:()=>[],gallery:()=>[],share:()=>false}
    expect(permitted(['export'],service,true).formats).toEqual(['docx','pdf','png','html'])
    expect(permitted(['export'],service).formats).toHaveLength(6)
    const image=join(dirname(file),'a.gif'),out=join(dirname(file),'new','document.pdf')
    const gif='R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
    fs.writeFileSync(image,gif,'base64')
    const lease={...signedSession(file).live,markdown:'![a](a.gif)'}
    const check=vi.fn(),verify=exportResources(lease,check)
    verify(out)
    expect(check.mock.calls.flat()).toEqual([image,out,image])
    for(const markdown of ['<img src="x">','![x](https://example.invalid/a)','![x][ref]','---\nbibliography: x\n---','![a](../a.gif)'])
      expect(()=>exportResources({...lease,markdown},check)).toThrow()
    fs.writeFileSync(image,'changed')
    expect(()=>verify(out)).toThrow()
  }))
  it('uses signed task permissions for conversion and refuses excluded assets and revoked tasks',()=>scenario(async({open,file,ctx,excluded})=>{
    const s=await open('codex',false,['resources','imageConvert'])
    s.source.services=assetServices({installed:()=>true,library:()=>undefined,convert:()=>convertImageReferences})
    const gif=new Uint8Array(Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64'))
    fs.writeFileSync(join(dirname(file),'a.gif'),gif)
    fs.writeFileSync(join(excluded,'b.gif'),gif)
    s.live.markdown='![a](a.gif)\n\n![b](../private/b.gif)'
    const plan=async(index:number)=>{
      const p=await s.connect({...ctx,task:opaque()})
      const {id:docId,version}=p.call('get_active_document',p.token).data
      const {items}=p.call('inspect_resources',p.token,{docId,version}).data
      expect(items.map((row:{status:string})=>row.status)).toEqual(['present','outside_or_unsafe'])
      return p.call('plan_image_conversion',p.token,{docId,version,clientId:opaque(),action:'embed',
        target:'document-directory',conflict:'reject',targets:[{resourceId:items[index].resourceId}]})
    }
    expect((await plan(1)).error.code).toBe('DOC_NOT_AUTHORIZED')
    expect(s.sessions.list()).toHaveLength(0)
    const allowed=await plan(0)
    expect(allowed.error?.code).toBeUndefined()
    expect(allowed.data.status).toBe('PLANNED')
    s.sessions.endTask(s.sessions.trustedTasks()[0].id,false)
    expect(s.sessions.list()).toHaveLength(0)
    expect(s.live.markdown).toContain('a.gif')
  }))
  it.each(['codex','trae','dsh'] as const)('requires an explicit project task and ends only that task for %s',client=>scenario(async({open,ctx,store})=>{
    const s=await open(client)
    expect((await s.connect()).reply().error.code).toBe('AUTH_REQUIRED')
    const p=await s.connect({...ctx,client}),q=await s.connect({...ctx,client,association:opaque(),task:opaque()})
    expect(p.token).toBeTruthy()
    expect(q.token).toBeTruthy()
    expect(p.token).not.toBe(q.token)
    expect(s.sessions.trustedTasks()).toHaveLength(2)
    s.sessions.endTask(s.sessions.trustedTasks()[0].id,false)
    expect(store.active(s.receipt)).toBe(true)
    expect(q.call('get_active_document',q.token).ok).toBe(true)
    expect(s.sessions.forget(s.receipt)).toBe(true)
    expect(s.sessions.list()).toHaveLength(0)
    expect((await s.connect({...ctx,client})).token).toBeUndefined()
  }))
  it('binds the signed roots, conversation, task and generation',()=>scenario(async({ctx,open})=>{
    const {hello,sign}=await open()
    const h={...hello,project:ctx},proof=sign(h)
    for(const patch of [{association:opaque()},{task:opaque()},{roots:[]},{conversation:opaque()},{generation:2},{targets:[]}]) {
      const changed={...h,project:{...ctx,...patch}}
      expect(instanceDigest(changed)).not.toBe(instanceDigest(h))
      expect(verifyInstance(changed,proof)).toBeUndefined()
    }
  }))
  it('refuses target substitution and a changed lease after pause, and renews beyond the old transport deadline',()=>scenario(async({ctx,open,other,store})=>{
    const s=await open(),p=await s.connect(ctx)
    s.advance(890000)
    expect(p.send({kind:'renew',token:p.token}).ok).toBe(true)
    s.advance(30000)
    expect(p.call('get_active_document',p.token).ok).toBe(true)
    const {checkpoint}=p.send({kind:'checkpoint',token:p.token})
    expect(checkpoint).toMatch(/^[0-9a-f]{64}$/)
    s.sessions.drop(p.id,'CANCELLED',true)
    expect(s.sessions.trustedTasks()).toHaveLength(0)
    const ok=await s.connect({...ctx,checkpoint})
    expect(ok.token).toBeTruthy()
    s.sessions.drop(ok.id)
    expect((await s.connect({...ctx,checkpoint,generation:2})).token).toBeUndefined()
    s.live.revision++
    expect((await s.connect({...ctx,checkpoint})).token).toBeUndefined()
    s.live.key=other
    expect((await s.connect({...ctx,targets:[ctx.targets[0]]})).token).toBeUndefined()
    expect(store.active(s.receipt)).toBe(true)
  }))
  it('permits a separately reviewed current document or exact outside document without roots',()=>scenario(async({ctx,open,outside,secret})=>{
    const s=await open('codex',true)
    const local:ProjectContext={...ctx,source:'local',roots:[],targets:[]}
    expect((await s.connect(local)).token).toBeTruthy()
    s.live.key=outside
    s.sessions.tick()
    expect(s.sessions.list()).toHaveLength(0)
    expect((await s.connect({...local,targets:[outside]})).token).toBeTruthy()
    s.live.key=secret
    expect((await s.connect(local)).token).toBeUndefined()
  }))
  it('requires both the reviewed and active native scope and rejects root replacement',()=>scenario(async({ctx,open,base,a,b,file,secret})=>{
    const s=await open()
    for(const patch of [{roots:[b]},{targets:[]},{targets:[file,secret]},{targets:[file,join(base,'unreviewed.md')]}])
      expect((await s.connect({...ctx,...patch})).token).toBeUndefined()
    const p=await s.connect({...ctx,targets:[file]})
    expect(p.token).toBeTruthy()
    fs.renameSync(b,join(base,'old'));fs.mkdirSync(b)
    expect(p.call('get_active_document',p.token).error.code).toBe('DOC_NOT_AUTHORIZED')
    expect((await s.connect({...ctx,roots:[a],targets:[file]})).token).toBeUndefined()
  }))
  it('rejects unsafe secondary targets and invalidates replacement before use',()=>scenario(async({ctx,open,file,other,a,b})=>{
    const s=await open(),link=join(a,'alias')
    fs.symlinkSync(b,link,'junction')
    for (const target of [join(link,'sample.md'),join(link,'new.md'),join(a,'absent','new.md')])
      expect((await s.connect({...ctx,targets:[file,target]})).token).toBeUndefined()
    const p=await s.connect(ctx)
    expect(p.token).toBeTruthy()
    fs.renameSync(other,other+'.old')
    fs.writeFileSync(other,'# Different')
    expect(p.call('get_active_document',p.token).error.code).toBe('DOC_NOT_AUTHORIZED')
  }))
  it('rejects a changed secondary workspace even when the reviewed project remains intact',()=>scenario(async({ctx,open,file,a,b})=>{
    const s=await open(),root=join(b,'workspace')
    fs.mkdirSync(root)
    const scope={...ctx,roots:[a,root],targets:[file]}
    const p=await s.connect(scope)
    const {checkpoint}=p.send({kind:'checkpoint',token:p.token})
    expect(checkpoint).toBeTruthy()
    s.sessions.drop(p.id)
    fs.renameSync(root,root+'.old')
    fs.mkdirSync(root)
    expect((await s.connect({...scope,checkpoint})).token).toBeUndefined()
  }))
  it('checks new file intent before preview and preserves the original bytes',()=>scenario(async({ctx,open,file})=>{
    const s=await open('codex',false,['documentCreate'])
    const name='new.md',dest=join(dirname(file),name),before=fs.readFileSync(file)
    const p=await s.connect({...ctx,targets:[file,dest]})
    const {id:docId,version}=p.call('get_active_document',p.token).data
    const preview=(name:string)=>p.call('plan_document_file',p.token,{method:'create',docId,version,name,target:'document-directory',conflict:'reject'})
    expect(preview(name).data.status).toBe('PLANNED')
    expect(preview('other.md').error.code).toBe('DOC_NOT_AUTHORIZED')
    expect(fs.existsSync(dest)).toBe(false)
    expect(fs.readFileSync(file)).toEqual(before)
  }))
  it('protects cross-project junctions, escaped components, sensitive paths and unknown fields',()=>scenario(async({ctx,base,a,b,file,policy})=>{
    const link=join(a,'link')
    fs.symlinkSync(b,link,'junction')
    const review=reviewedPolicy(policy)
    expect(()=>bindProject(review,{...ctx,roots:[link]},file)).toThrow()
    for (const raw of [join(a,'sub')+'\\..\\a.md',file+':stream',file+' ',file+'\0','\\\\server\\share\\draft.md'])
      expect(()=>projectContext({...ctx,targets:[raw]},'codex')).toThrow()
    expect(()=>projectContext({...ctx,extra:true},'codex')).toThrow()
    expect(()=>reviewedPolicy({...policy,projects:[join(base,'.codex')]})).toThrow()
    expect(()=>dynamicPlan('codex',policy,{...access,permissions:['closeTabs']},'manual',100)).toThrow()
  }))
  it('refuses a checkpoint after in-place disk changes without editor notification',()=>scenario(async({ctx,open,file})=>{
    const s=await open(),p=await s.connect(ctx)
    const {checkpoint}=p.send({kind:'checkpoint',token:p.token})
    expect(checkpoint).toBeTruthy()
    s.sessions.drop(p.id)
    fs.appendFileSync(file,'updated')
    expect((await s.connect({...ctx,checkpoint})).token).toBeUndefined()
  }))
  it('isolates increments and single-client revocation across three reviewed clients',()=>scenario(async({open,ctx,store})=>{
    const [s,t,d]=await Promise.all([open(),open('trae'),open('dsh')])
    const saved=(await store.document(s.fingerprint))!
    await store.addPermissions(saved,['documentHistory'],()=>true)
    expect(JSON.parse((await store.document(s.fingerprint))!.payload).permissions).toEqual(['documentHistory'])
    expect(store.revoke(t.receipt)).toBe(true)
    expect(store.active(s.receipt)).toBe(true)
    expect(store.active(d.receipt)).toBe(true)
    expect((await d.connect({...ctx,client:'dsh'})).token).toBeTruthy()
    expect(JSON.parse((await store.document(d.fingerprint))!.payload).permissions).toEqual([])
  }))
  it('rejects stale checkpoints across a reviewed permission increment',()=>scenario(async({open,ctx,store})=>{
    const s=await open(),p=await s.connect(ctx)
    const {checkpoint}=p.send({kind:'checkpoint',token:p.token})
    expect(checkpoint).toBeTruthy()
    s.sessions.drop(p.id)
    await store.addPermissions((await store.document(s.fingerprint))!,['documentCreate'],()=>true)
    expect((await s.connect({...ctx,checkpoint})).token).toBeUndefined()
    expect((await s.connect({...ctx,task:opaque()})).token).toBeTruthy()
  }))
  it('applies exclusions to referenced images and pins approved source and gallery roots',()=>scenario(async({file,b,ctx,policy,excluded})=>{
    const blocked=join(dirname(file),'hidden')
    fs.mkdirSync(blocked)
    fs.writeFileSync(join(blocked,'a.png'),'synthetic')
    fs.writeFileSync(join(dirname(file),'ok.png'),'synthetic')
    const project={...policy,excluded:[excluded,blocked]}
    const imageAccess:ApprovedAccess={...access,permissions:['resources','sourceImages','libraryRead'],directories:{sourceRoot:b,libraryRoot:b}}
    expect(()=>dynamicPlan('codex',project,{...imageAccess,directories:{sourceRoot:dirname(file),libraryRoot:b}},'manual',100)).toThrow()
    const plan=dynamicPlan('codex',project,imageAccess,'manual',100)
    const lease={...signedSession(file).live,markdown:'![ok](ok.png)\n![hidden](hidden/a.png)'}
    const peer={client:{id:'codex',label:'codex',version:'1'},fingerprint:opaque()+opaque(),project:ctx}
    const task=TaskGrant.reopen(JSON.stringify(plan),peer,lease,101,()=>[])
    expect(inspectReferences(lease,task.checkResource).map(row=>row.status)).toEqual(['present','outside_or_unsafe'])
    expect(()=>task.checkResource!(b,true)).not.toThrow()
    expect(()=>task.checkResource!(dirname(file),true)).toThrow()
    fs.renameSync(b,b+'-moved');fs.mkdirSync(b)
    expect(()=>task.checkResource!(b,true)).toThrow()
  }))
})
