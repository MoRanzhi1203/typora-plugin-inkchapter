import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root=fs.realpathSync(process.cwd()),dir=fs.mkdtempSync(path.join(root,'ink-native-'))
try {
  const bundle=path.join(dir,'task.cjs')
  await build({stdin:{contents:[
    "export {projectTasks,validateTask} from './tools/inkchapter-mcp/project-task.mjs'",
    "export {ClientTrust} from './src/agent-bridge/client-trust.ts'",
    "export {signedSession,signer} from './src/agent-bridge/instance-fixture.ts'",
    "export {verifyInstance} from './src/agent-bridge/instance-proof.ts'",
    "export {dynamicPlan} from './src/agent-bridge/task-grant.ts'",
    "export {projectContext} from './src/agent-bridge/project-context.ts'",
    "export {opaque} from './src/agent-bridge/document.ts'",
  ].join('\n'),resolveDir:root},platform:'node',bundle:true,format:'cjs',outfile:bundle})
  const {projectTasks,validateTask,ClientTrust,signedSession,signer,verifyInstance,dynamicPlan,projectContext,opaque}=createRequire(import.meta.url)(bundle)
  const file=path.join(dir,'chapter.md')
  fs.writeFileSync(file,'# Sample')
  const store=new ClientTrust(dir,{protect:async v=>Buffer.from(v).toString('base64'),unprotect:async v=>Buffer.from(v,'base64').toString()})
  for (const [client,label] of [['codex','codex-mcp-client'],['trae','Trae CN'],['dsh','dsh-mcp-client']]) {
    const sign=signer(),host=signedSession(file,store,sign)
    const hello={host:opaque(),instance:opaque(),challenge:opaque(),label,version:'1'}
    const fingerprint=verifyInstance(hello,sign(hello))
    const policy={current:true,projects:[dir],documents:[],excluded:[]}
    const plan=dynamicPlan(client,policy,{choice:'inspect',preset:'read',permissions:[],directories:{},selected:[]},'manual',100)
    const receipt=await store.save(fingerprint,JSON.stringify(plan),()=>true)
    let changed,hasRoots=true
    const signal=new AbortController().signal,slot={},meta={threadId:opaque()}
    const server={getClientVersion:()=>({name:label,version:'1'}),getClientCapabilities:()=>hasRoots?{roots:{listChanged:true}}:{},
      setNotificationHandler:(_,fn)=>{changed=fn},removeNotificationHandler(){changed=null},
      listRoots:async()=>({roots:[{uri:pathToFileURL(dir).href}]})}
    const disconnect=link=>{
      if (!link) return
      host.sessions.drop(link.id,'CANCELLED',true)
      slot.link=undefined
    }
    const connect=async target=>{
      const project=JSON.parse(JSON.stringify(target.task.context))
      const p=host.pair({direct:true,project,label,profile:client==='dsh'?undefined:client})
      for (let i=0;i<100 && !p.reply();i++) await new Promise(resolve=>setTimeout(resolve,5))
      assert(p.reply()?.token,p.reply()?.error?.code)
      return target.link={...p,...p.reply(),expiresAt:Date.now()+900000}
    }
    const manager=projectTasks(server,{slots:[slot]},disconnect,connect,(p,message)=>{
      const result=p.send(message)
      return result.expiresAt ? {...result,expiresAt:Date.now()+900000} : result
    },client==='dsh'?undefined:client)
    const initial=manager.status(await manager.inspect(meta,signal),slot)
    assert.equal(initial.rootsStatus,'available')
    assert.equal(initial.clientVersion,'1')
    assert.equal(initial.profile,client)
    const getVersion=server.getClientVersion
    server.getClientVersion=()=>({name:client==='trae'?'codex':'Trae',version:'1'})
    await assert.rejects(manager.inspect(meta,signal),e=>e==='AUTH_REQUIRED')
    server.getClientVersion=getVersion
    const call=async(method,extra={})=>{
      const args={method,...extra}
      assert(validateTask(args))
      return manager.control(slot,args,await manager.inspect(meta,signal),signal)
    }
    assert(!validateTask({method:'start',current:true,targets:[file]}))
    assert(!validateTask({method:'start',current:false}))
    assert(!validateTask({method:'resume',targets:[file]}))
    assert.equal((await call('start',{targets:[file]})).state,'running')
    const link=slot.link,doc=link.call('get_active_document',link.token).data
    assert(doc.id && doc.version)
    assert.equal(host.sessions.list()[0].canSave,false)
    host.advance(890000)
    assert.equal((await call('heartbeat')).state,'running')
    host.advance(20000)
    assert.equal(link.call('get_active_document',link.token).data.id,doc.id)
    for (const method of ['pause','wait']) {
      await call(method)
      assert(!slot.link && !host.sessions.list().length)
      assert.equal((await call('resume')).state,'running')
      assert.notEqual(slot.link.token,link.token)
    }
    changed()
    assert.equal(slot.task.state,'failed')
    assert(!slot.link && !host.sessions.list().length)
    await assert.rejects(call('resume'),e=>e==='STALE_PLAN')
    hasRoots=false
    const fallback=await manager.inspect(meta,signal)
    assert.equal(fallback.source,'local')
    assert.equal(!!fallback.workingDirectory,client!=='trae')
    await call('start',{current:true})
    if (client==='codex') {
      const original=meta.threadId,previous=slot.link
      meta.threadId=opaque()
      await assert.rejects(call('status'),e=>e==='TASK_BUSY')
      await assert.rejects(call('cancel'),e=>e==='TASK_BUSY')
      assert.equal(slot.link,previous)
      meta.threadId=original
      assert.equal((await call('status')).state,'running')
    }
    slot.link.expiresAt=Date.now()-1
    assert.equal((await call('status')).state,'failed')
    assert(!slot.link && !host.sessions.list().length)
    for (const method of ['cancel','fail','complete']) {
      if (!slot.link) await call('start',{current:true})
      await call(method)
      assert(!slot.link && !host.sessions.list().length && store.active(receipt))
    }
    manager.dispose()
    assert.equal(changed,null)
    // Use the real file publisher, with an isolated signing key and a synthetic editor.
    assert(store.revoke(receipt))
    const writable=dynamicPlan(client,policy,{choice:'save',preset:'operate',permissions:['documentCreate','documentSaveAs'],
      directories:{},selected:[]},'auto-when-safe',100)
    const saved=await store.save(fingerprint,JSON.stringify(writable),()=>true)
    const original='\uFEFF# Sample\r\n\r\n~~~ts\r\nx\r\n~~~\r\n'
    fs.writeFileSync(file,original)
    host.live.markdown='# Changed\n\n~~~ts\nx\n~~~\n'
    host.live.revision++
    host.source.inputRevision=()=>0
    const names=[client+'-copy.md',client+'-new.md',client+'-conflict.md']
    const context={...fallback,source:'roots',roots:[dir],workingDirectory:undefined,task:opaque(),
      targets:[file,...names.map(n=>path.join(dir,n))]}
    slot.task={context:projectContext(context,client),state:'pending'}
    const peer=await connect(slot),invoke=(method,args={})=>peer.call(method,peer.token,args)
    const {id:docId,version}=invoke('get_active_document').data,ref={docId,version}
    const preview=(method,name)=>invoke('plan_document_file',{...ref,method,name,target:'document-directory',conflict:'reject'})
    for (const [i,name] of names.entries()) {
      if (!host.sessions.editing.busy) {
        invoke('get_edit_state',{...ref,method:'acquire'})
        for(let n=0;n<100&&!peer.reply();n++) await new Promise(resolve=>setTimeout(resolve,5))
      }
      const ownerEpoch=invoke('get_edit_state').data.ownerEpoch
      assert(ownerEpoch)
      assert.equal(peer.send({kind:'checkpoint',token:peer.token}).error.code,'TASK_BUSY')
      const method=i===0?'save-as':'create',tool=i===0?'save_document_as':'create_document'
      const out=path.join(dir,name),planned=preview(method,name)
      assert(planned.ok,client+' '+i+' '+planned.error?.code)
      const {planId}=planned.data
      const args={...ref,ownerEpoch,planId}
      if (i===2) fs.writeFileSync(out,'existing',{flag:'wx'})
      const result=invoke(tool,args)
      if (i===2) assert.equal(result.error.code,'TARGET_UNSAFE')
      else assert.equal(result.data?.status,'FILE_VERIFIED',client+' '+i+' '+result.error?.code)
      assert.equal(fs.readFileSync(out,'utf8'),i===0?'\uFEFF'+host.live.markdown.replaceAll('\n','\r\n'):i===1?'':'existing')
      const retained=host.sessions.editing.busy
      assert.equal(invoke(tool,args).error.code,retained?'STALE_PLAN':'EDIT_OWNERSHIP_REQUIRED')
      assert.equal(fs.readFileSync(file,'utf8'),original)
    }
    assert.equal(preview('create','unlisted.md').error.code,'DOC_NOT_AUTHORIZED')
    assert(!host.sessions.list().length && !fs.existsSync(path.join(dir,'unlisted.md')))
    disconnect(peer)
    assert(!host.sessions.editing.busy && store.active(saved))
    assert(store.revoke(saved))
  }
  console.log('Dynamic output passed for three identities: edit ownership, create, save-as, BOM, CRLF, fences, collision and no replay')
  console.log('Project task integration passed for three synthetic identities: signed host, selection, renewal, checkpoints, invalidation and release')
} finally {
  assert.equal(path.dirname(dir),root)
  assert.equal(fs.realpathSync(dir),dir)
  fs.rmSync(dir,{recursive:true})
}
