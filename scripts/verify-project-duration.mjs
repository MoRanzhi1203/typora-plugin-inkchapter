import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'

const cwd=fs.realpathSync(process.cwd()),base=fs.realpathSync(process.argv[2]||cwd)
const dir=fs.mkdtempSync(path.join(base,'duration-'))
const file=path.join(dir,'chapter.md'),bundle=path.join(dir,'session.cjs')
const result={type:'real elapsed time, signed Sessions with synthetic editor and isolated test storage',samples:[]}
const write=()=>console.log(JSON.stringify(result))
try {
  const compiled=await build({stdin:{contents:[
    "export {signedSession,signer} from './src/agent-bridge/instance-fixture.ts'",
    "export {ClientTrust} from './src/agent-bridge/client-trust.ts'",
    "export {dynamicPlan} from './src/agent-bridge/task-grant.ts'",
    "export {projectContext} from './src/agent-bridge/project-context.ts'",
    "export {verifyInstance} from './src/agent-bridge/instance-proof.ts'",
    "export {opaque} from './src/agent-bridge/document.ts'",
  ].join('\n'),resolveDir:cwd},platform:'node',bundle:true,format:'cjs',outfile:bundle,metafile:true})
  result.bundleSha=createHash('sha256').update(fs.readFileSync(bundle)).digest('hex')
  result.inputsSha=createHash('sha256').update(JSON.stringify(Object.keys(compiled.metafile.inputs).filter(s=>s.startsWith('src/')).sort()
    .map(name=>[name,createHash('sha256').update(fs.readFileSync(name)).digest('hex')]))).digest('hex')
  const {signedSession,signer,ClientTrust,dynamicPlan,projectContext,verifyInstance,opaque}=createRequire(import.meta.url)(bundle)
  fs.writeFileSync(file,'# Sample')
  const store=new ClientTrust(dir,{protect:async v=>Buffer.from(v).toString('base64'),unprotect:async v=>Buffer.from(v,'base64').toString()})
  const host=signedSession(file,store,signer(),Date.now)
  host.source.inputRevision=()=>0
  async function client(id,label){
    const key=signer(),h={host:opaque(),instance:opaque(),challenge:opaque(),label,version:'1'}
    const fp=verifyInstance(h,key(h))
    const plan=dynamicPlan(id,{current:false,projects:[dir],documents:[],excluded:[]},
      {choice:'save',preset:'operate',permissions:[],directories:{},selected:[]},'auto-when-safe',Date.now())
    const receipt=await store.save(fp,JSON.stringify(plan),()=>true)
    const context=projectContext({client:id,association:opaque(),generation:1,source:'roots',roots:[dir],task:opaque(),targets:[file]},id)
    async function open(checkpoint) {
      const project=projectContext({...context,checkpoint},id)
      const peer=host.pair({key,label,direct:true,project})
      for(let i=0;i<500&&!peer.reply();i++)await wait(10)
      const {token,expiresAt}=peer.reply()??{}
      assert(token && expiresAt>Date.now())
      const call=(tool,args={})=>peer.call(tool,token,args)
      const ref=()=>{
        const {id:docId,version}=call('get_active_document').data
        assert(call('read_document',{docId,version}).data?.markdown===host.live.markdown)
        return {docId,version}
      }
      const send=kind=>peer.send({kind,token})
      return {peer,token,expiresAt,call,ref,send}
    }
    return {receipt,open}
  }
  const a=await client('codex','codex-mcp-client'),b=await client('dsh','dsh-mcp-client')
  const first=await a.open(),second=await b.open()
  const start=performance.now(),wall=Date.now(),original=first.expiresAt
  result.started=new Date(wall).toISOString()
  const ref=first.ref()
  let deadline=original
  for (const target of [0,120,240,360,480,600,720,840,910]) {
    while(performance.now()-start<target*1000)await wait(Math.ceil(target*1000-(performance.now()-start)))
    host.sessions.tick()
    assert.deepEqual(first.ref(),ref)
    second.ref()
    assert(store.active(a.receipt)&&store.active(b.receipt))
    const renew=first.send('renew')
    assert(renew.ok && renew.expiresAt>=deadline && second.send('renew').ok)
    deadline=renew.expiresAt
    const sample={elapsedMs:Math.floor(performance.now()-start),wallMs:Date.now()-wall,
      oldDeadlinePassed:Date.now()>original,renewedUntilMs:deadline-wall,reads:2,active:host.sessions.list().length}
    assert.equal(sample.active,2)
    result.samples.push(sample)
    console.error(JSON.stringify(sample))
  }
  assert(performance.now()-start>900000 && Date.now()-wall>900000 && Date.now()>original)
  const {checkpoint}=first.send('checkpoint')
  assert(checkpoint)
  host.sessions.drop(first.peer.id,'CANCELLED',true)
  assert.equal(host.sessions.trustedTasks().length,1)
  const resumed=await a.open(checkpoint)
  assert(resumed.token!==first.token)
  const current=resumed.ref()
  resumed.call('get_edit_state',{...current,method:'acquire'})
  for(let i=0;i<500&&!resumed.peer.reply();i++)await wait(10)
  assert(resumed.peer.reply()?.data?.ownerEpoch && host.sessions.editing.busy)
  host.sessions.drop(resumed.peer.id,'HOST_OFFLINE',true)
  assert(!host.sessions.editing.busy && !resumed.call('get_active_document')?.ok && store.active(a.receipt))
  const fresh=await a.open()
  fresh.ref()
  const selected=host.sessions.trustedTasks().find(t=>t.fingerprint===a.receipt.fingerprint)
  assert(selected)
  host.sessions.endTask(selected.id,false)
  assert(!fresh.call('get_active_document')?.ok && store.active(a.receipt))
  const revoked=await a.open()
  assert(host.sessions.forget(a.receipt))
  assert(!revoked.call('get_active_document')?.ok&&!store.active(a.receipt)&&store.active(b.receipt))
  second.ref()
  host.sessions.drop(second.peer.id,'CANCELLED',true)
  assert(!host.sessions.trustedTasks().length&&!host.sessions.list().length&&store.active(b.receipt))
  result.verified=['sameTokenAcrossOriginalDeadline','independentHeartbeat','pauseResume','disconnectReleasesEditor','stopPreservesTrust','isolatedRevocation','endReleasesScope']
  result.completed=new Date().toISOString()
  write()
} finally {
  assert.equal(path.dirname(dir),base)
  assert.equal(fs.realpathSync(dir),dir)
  fs.rmSync(dir,{recursive:true})
}
