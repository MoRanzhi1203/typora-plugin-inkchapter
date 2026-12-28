import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { configPublication,publishDirectBatch,validateDirectRows } from '../tools/inkchapter-mcp/direct-batch.mjs'
import { identity } from '../src/agent-bridge/local-target.ts'
import { ClientTrust } from '../src/agent-bridge/client-trust.ts'

const base=fs.realpathSync(process.cwd()),dir=fs.mkdtempSync(path.join(base,'ink-policy-'))
const fake={protect:async s=>Buffer.from(s).toString('base64'),unprotect:async s=>Buffer.from(s,'base64').toString()}
try {
  const file=path.join(dir,'review.cjs')
  await build({stdin:{contents:"export {prepareClient,dynamicDetails} from './tools/inkchapter-mcp/setup.mjs';export {dynamicPlan} from './src/agent-bridge/task-grant.ts'",
    resolveDir:base},outfile:file,platform:'node',bundle:true,format:'cjs',define:{'process.env.LOCALAPPDATA':JSON.stringify(dir)}})
  const {prepareClient,dynamicDetails,dynamicPlan}=createRequire(import.meta.url)(file)
  const clients=['codex','trae','dsh'],names=['config.toml','mcp.json','cordis.patch.yml']
  const policy={current:true,projects:[],documents:[],excluded:[]}
  const rows=clients.map((client,i)=>{
    const config=path.join(dir,names[i]),requestFile=path.join(dir,client+'.json')
    const request={client,config,policy,boundary:'dynamic',preset:'read',automation:'manual',permissions:[]}
    const check=extra=>{
      fs.writeFileSync(requestFile,JSON.stringify({...request,...extra}))
      return prepareClient(requestFile,true,true)
    }
    for(const extra of [{document:path.join(dir,'unused.md')},{policy:{...policy,current:false}},
      {policy:{...policy,projects:[path.parse(dir).root]}},{automation:'unattended-test'},
      {permissions:['moduleManage']},{permissions:['closeTabs']},{repositories:[]}]) assert.throws(()=>check(extra))
    const checked=check({})
    assert.equal(checked.document,undefined)
    assert.equal(checked.configured,false)
    assert(!fs.existsSync(config))
    const details=dynamicDetails(checked.policy)
    assert(details.some(s=>s.includes('当前稿')) && details.some(s=>s.includes('原生工作区')))
    const payload=JSON.stringify(dynamicPlan(client,policy,{choice:'inspect',preset:'read',permissions:[],directories:{},selected:[]},'manual',100))
    return {...checked,fingerprint:String(i+1).repeat(64),payload,lines:details,
      plan:{batchPublication:()=>configPublication({file:config,dir,parent:identity(dir,true),previous:null,
        next:'synthetic-'+client,current:()=>!fs.existsSync(config)})}}
  })
  validateDirectRows(rows)
  assert.throws(()=>validateDirectRows([{...rows[0],document:rows[1].config},...rows.slice(1)]))
  assert.throws(()=>validateDirectRows([{...rows[0],policy:{...policy,documents:[rows[1].config]}},...rows.slice(1)]))
  const store=new ClientTrust(dir,fake)
  const cards=[]
  await assert.rejects(publishDirectBatch(rows,store,dir,review=>{
    cards.push(...review)
    fs.appendFileSync(rows[0].requestFile,' ')
    return review.map(({Key:key,Review:review})=>({key,review,install:false}))
  },fake))
  assert.equal(cards.length,3)
  assert.equal(new Set(cards.map(card=>card.Review)).size,3)
  assert.deepEqual(store.list(),[])
  assert(rows.every(row=>!fs.existsSync(row.config)))
  for (const row of rows) {
    const live=prepareClient(row.requestFile,true,true)
    row.requestCurrent=live.requestCurrent
  }
  await publishDirectBatch(rows,store,dir,review=>review.map(({Key:key,Review:review})=>({key,review,install:false})),fake)
  assert.equal(store.list().length,3)
  for (const row of rows) {
    assert.equal((await store.document(row.fingerprint)).payload,row.payload)
    assert.equal(fs.readFileSync(row.config,'utf8'),'synthetic-'+row.client)
  }
  assert(store.revoke((await store.document(rows[1].fingerprint)).receipt))
  assert.deepEqual(await Promise.all(rows.map(async row=>!!await store.document(row.fingerprint))),[true,false,true])
  console.log('Dynamic batch: three document-free preflights, restrictions, collisions, stale review, atomic publication and revocation passed')
} finally {
  assert.equal(path.dirname(dir),base)
  assert.equal(fs.realpathSync(dir),dir)
  fs.rmSync(dir,{recursive:true})
}
