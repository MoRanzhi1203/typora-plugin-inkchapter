import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { identity } from '../src/agent-bridge/local-target.ts'
import { configPublication,publishDirectBatch,snapshotConfig,validateDirectRows } from '../tools/inkchapter-mcp/direct-batch.mjs'

const workspace=fs.mkdtempSync(path.join(import.meta.dirname,'..','artifacts','direct-batch-test-'))
const clients=['codex','trae','dsh']
const protection={protect:async value=>Buffer.from(value).toString('base64'),unprotect:async value=>Buffer.from(value,'base64').toString()}
const approve=cards=>cards.map(({Key:key,Review:review})=>({key,review,install:false}))
let index=0
function fixture() {
  const base=path.join(workspace,String(index++))
  fs.mkdirSync(base)
  const parent=identity(base,true)
  const rows=clients.map((client,i)=>{
    const config=path.join(base,client+'.config'),requestFile=path.join(base,client+'.json')
    const doc=path.join(base,'Review.md')
    const old=client==='codex'?'existing synthetic config':client==='trae'?'':null
    if (old!==null) fs.writeFileSync(config,old)
    const previous=snapshotConfig(config,base)
    const configCurrent=()=>{
      const live=snapshotConfig(config,base)
      return previous ? live?.binding===previous.binding && live.bytes.equals(previous.bytes) : live===null
    }
    const next='synthetic reviewed configuration for '+client
    fs.writeFileSync(requestFile,'synthetic request')
    const requestBinding=identity(requestFile)
    return {client,config,requestFile,document:doc,automation:'manual',fingerprint:String(i+1).repeat(64),payload:client,
      old,next,lines:['synthetic review for '+client],requestCurrent:()=>identity(requestFile)===requestBinding,
      plan:{batchPublication:()=>configPublication({file:config,dir:base,parent,previous,next,current:configCurrent})}}
  })
  const active=new Set(),revoked=[]
  const store={
    staged:[],
    async directBatchState() { return 'pending' },
    beginDirectBatch() { return {witness:{batch:'synthetic'},stage:(...args)=>this.stage(...args),commit:current=>this.commit(current),rollback:()=>this.rollback()} },
    async read(fingerprint) {
      const saved=[...active].find(item=>item.fingerprint===fingerprint)
      if (saved) return {receipt:{batch:'synthetic',fingerprint},payload:saved.payload}
    },
    active(receipt) {return [...active].some(item=>item.fingerprint===receipt.fingerprint)},
    paused() {return false},
    async stage(fingerprint,payload,current) {
      assert.ok(current())
      this.staged.push({fingerprint,payload})
      assert.equal(active.size,0)
    },
    async commit(current) {
      assert.ok(current())
      assert.equal(fs.readdirSync(base).filter(name=>name.endsWith('.wake')).length,3)
      for (const receipt of this.staged) active.add(receipt)
    },
    rollback() { for (const receipt of this.staged.reverse()) revoked.push(receipt.payload) },
  }
  const run=(review,checks)=>publishDirectBatch(rows,store,base,review,protection,checks)
  const names=()=>fs.readdirSync(base).sort()
  const currentConfigs=()=>rows.map(row=>fs.existsSync(row.config)?fs.readFileSync(row.config,'utf8'):null)
  return {base,rows,active,revoked,store,run,names,currentConfigs,originalNames:names()}
}

try {
  const success=fixture()
  let shown=0, refreshed=0
  const futimes=fs.futimesSync
  fs.futimesSync=(...args)=>{
    const index=refreshed++
    // Capture the state here because wake notification is best-effort.
    wakeSizes.push(success.active.size)
    if (index===0) throw Error('SYNTHETIC_WAKE_REFRESH_FAILURE')
    return futimes(...args)
  }
  const wakeSizes=[]
  const result=await success.run(cards=>{
    assert.deepEqual(success.names(),success.originalNames)
    assert.equal(success.active.size,0)
    assert.deepEqual(cards.map(row=>row.Client),['Codex','TRAE','DSH'])
    assert.ok(cards.every(row=>row.Direct && row.Deployment===''))
    shown++
    return approve(cards)
  }).finally(()=>{fs.futimesSync=futimes})
  assert.deepEqual(wakeSizes,[3,3,3])
  assert.equal(result.wakePending,true)
  assert.ok(success.names().includes('.inkchapter-direct-batch-recovery'))
  assert.equal(shown,1)
  assert.equal(success.active.size,3)
  assert.deepEqual(success.currentConfigs(),success.rows.map(row=>row.next))
  assert.deepEqual(result.clients.map(row=>row.client),clients)
  assert.equal(result.clients[2].backup,null)
  assert.deepEqual(result.clients.slice(0,2).map(row=>fs.readFileSync(path.join(success.base,row.backup),'utf8')),
    success.rows.slice(0,2).map(row=>row.old))
  assert.equal(success.names().filter(name=>name.endsWith('.wake')).length,3)
  assert.equal(success.names().some(name=>name.includes('.pending-')),false)

  for (const review of [()=>{throw Error('REVIEW_CANCELLED')},()=>[],cards=>approve(cards).slice(0,2),
    cards=>approve(cards).map(item=>({...item,install:true})),cards=>approve(cards).map((item,i)=>i?item:{...item,review:'foreign'})]) {
    const denied=fixture()
    await assert.rejects(denied.run(review))
    assert.deepEqual(denied.names(),denied.originalNames)
    assert.equal(denied.active.size,0)
  }
  const stale=fixture()
  await assert.rejects(stale.run(cards=>{
    fs.writeFileSync(stale.rows[0].requestFile,'external edit')
    return approve(cards)
  }),/INVALID_SETUP/)
  assert.equal(stale.active.size,0)
  assert.deepEqual(stale.names(),stale.originalNames)
  assert.deepEqual(stale.currentConfigs(),stale.rows.map(row=>row.old))

  const first=fixture()
  assert.throws(()=>validateDirectRows(first.rows.slice(0,2)),/INVALID_SETUP/)
  for (const patch of [{client:'trae'},{isolated:true},{automation:'unattended-test'},
    {config:first.rows[1].config.toUpperCase()},{config:first.rows[1].requestFile}]) {
    assert.throws(()=>validateDirectRows([{...first.rows[0],...patch},...first.rows.slice(1)]),/INVALID_SETUP/)
  }
  const stage=first.store.stage.bind(first.store)
  first.store.stage=async (...args)=>{
    if (args[1]==='dsh') throw Error('SYNTHETIC_SAVE_FAILURE')
    return stage(...args)
  }
  await assert.rejects(first.run(approve),/SYNTHETIC_SAVE_FAILURE/)
  assert.deepEqual(first.revoked,['trae','codex'])
  assert.equal(first.active.size,0)
  assert.deepEqual(first.names(),first.originalNames)

  const rename=fs.renameSync
  const preview=fixture()
  await assert.rejects(preview.run(cards=>{
    fs.writeFileSync(preview.rows[1].config,'external change after preview')
    return approve(cards)
  }),/INVALID_SETUP/)
  assert.deepEqual(preview.currentConfigs(),[preview.rows[0].old,'external change after preview',null])
  assert.deepEqual(preview.names(),preview.originalNames)

  const locked=fixture()
  fs.renameSync=(from,to)=>{
    if (to===locked.rows[1].config) throw Object.assign(Error('SYNTHETIC_LOCKED'),{code:'EBUSY'})
    rename(from,to)
  }
  try {await assert.rejects(locked.run(approve),{code:'EBUSY'})} finally {fs.renameSync=rename}
  assert.deepEqual(locked.currentConfigs(),locked.rows.map(row=>row.old))
  assert.deepEqual(locked.names(),locked.originalNames)
  assert.equal(locked.active.size,0)

  const unhealthy=fixture(),probed=[]
  await assert.rejects(unhealthy.run(approve,{beforeCommit:async client=>{
    assert.equal(unhealthy.active.size,0)
    assert.deepEqual(unhealthy.currentConfigs(),unhealthy.rows.map(row=>row.next))
    probed.push(client)
    return client!=='trae'
  }}),/INVALID_SETUP/)
  assert.deepEqual(probed,['codex','trae'])
  assert.deepEqual(unhealthy.currentConfigs(),unhealthy.rows.map(row=>row.old))
  assert.deepEqual(unhealthy.names(),unhealthy.originalNames)
  assert.equal(unhealthy.active.size,0)

  for (const healthy of [true,false]) {
    const committed=fixture(),observed=[]
    const result=await committed.run(approve,{afterCommit:async client=>{
      observed.push([client,committed.active.size])
      if (!healthy && client==='trae') throw Error('SYNTHETIC_CLIENT_START_FAILED')
      return true
    }})
    assert.deepEqual(observed,clients.map(client=>[client,3]))
    assert.equal(result.hostHealth,healthy?'verified':'unverified')
    assert.equal(!!result.healthPending,!healthy)
    assert.equal(result.configured,true)
    assert.deepEqual(committed.revoked,[])
    assert.deepEqual(committed.currentConfigs(),committed.rows.map(row=>row.next))
  }
  for (const replace of [false,true]) {
    const failed=fixture()
    const destination=failed.rows[1].config
    const foreign='external config',external=destination+'.external'
    fs.renameSync=(from,to)=>{
      rename(from,to)
      if (to!==destination || !from.includes('.pending-')) return
      if (replace) {fs.writeFileSync(external,foreign);fs.unlinkSync(destination);rename(external,destination)}
      throw Error('SYNTHETIC_POST_RENAME_FAILURE')
    }
    try {
      await assert.rejects(failed.run(approve),replace?/RECOVERY_REQUIRED/:/SYNTHETIC_POST_RENAME_FAILURE/)
    } finally { fs.renameSync=rename }
    assert.deepEqual(failed.revoked,replace?[]:['dsh','trae','codex'])
    assert.equal(failed.active.size,0)
    assert.deepEqual(failed.currentConfigs(),[failed.rows[0].old,replace?foreign:failed.rows[1].old,null])
    if (!replace) assert.deepEqual(failed.names(),failed.originalNames)
    else assert.equal(failed.names().filter(name=>name.includes('.before-inkchapter-')).length,1)
  }

  const linked=fixture()
  const link=fs.linkSync
  fs.linkSync=(from,to)=>{
    link(from,to)
    if (to===linked.rows[2].config) throw Error('SYNTHETIC_POST_LINK_FAILURE')
  }
  try { await assert.rejects(linked.run(approve),/SYNTHETIC_POST_LINK_FAILURE/) } finally { fs.linkSync=link }
  assert.deepEqual(linked.names(),linked.originalNames)
  assert.deepEqual(linked.currentConfigs(),linked.rows.map(row=>row.old))
  assert.equal(linked.active.size,0)

  const collision=fixture()
  const wakeCollision=path.join(collision.base,collision.rows[2].fingerprint+'.wake')
  collision.store.beginDirectBatch=()=>assert.fail('Existing wake must be rejected before staging')
  fs.writeFileSync(wakeCollision,'external wake')
  const collisionNames=collision.names()
  await assert.rejects(collision.run(approve),/INVALID_SETUP/)
  assert.deepEqual(collision.names(),collisionNames)
  assert.deepEqual(collision.currentConfigs(),collision.rows.map(row=>row.old))
  assert.equal(fs.readFileSync(wakeCollision,'utf8'),'external wake')

  const competing=fixture()
  const recoveryFile=path.join(competing.base,'.inkchapter-direct-batch-recovery')
  competing.store.beginDirectBatch=()=>assert.fail('Pending recovery must be rejected before staging')
  await assert.rejects(competing.run(cards=>{
    fs.writeFileSync(recoveryFile,'synthetic competing transaction')
    return approve(cards)
  }),/RECOVERY_REQUIRED/)
  assert.deepEqual(competing.names(),[...competing.originalNames,path.basename(recoveryFile)].sort())
  assert.equal(fs.readFileSync(recoveryFile,'utf8'),'synthetic competing transaction')

  const failed=fixture()
  failed.store.stage=async()=>{throw Error('SYNTHETIC_STAGE_FAILURE')}
  failed.store.rollback=()=>{throw Error('SYNTHETIC_GRANT_CLEANUP_FAILURE')}
  await assert.rejects(failed.run(approve),/RECOVERY_REQUIRED/)
  assert.deepEqual(failed.revoked,[])
  assert.deepEqual(failed.currentConfigs(),failed.rows.map(row=>row.old))
  assert.ok(failed.names().includes('.inkchapter-direct-batch-recovery'))
  console.log('Formal direct batch approval, target validation, stale review, rollback and collision scenarios passed')
} finally { fs.rmSync(workspace,{force:true,recursive:true}) }
