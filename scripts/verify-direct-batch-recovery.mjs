import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { fileURLToPath } from 'node:url'
import { ClientTrust } from '../src/agent-bridge/client-trust.ts'
import { identity } from '../src/agent-bridge/local-target.ts'
import { configPublication,publishDirectBatch,recoverDirectBatch,snapshotConfig } from '../tools/inkchapter-mcp/direct-batch.mjs'

const protection={protect:async value=>Buffer.from(value).toString('base64'),unprotect:async value=>Buffer.from(value,'base64').toString()}
const journal='.inkchapter-direct-batch-recovery'
const clients=['codex','trae','dsh']
const before=['# synthetic original\r\n','',null]
const keys=clients.map((_,i)=>String(i+1).repeat(64))
const reviewed=client=>'synthetic replacement for '+client
const config=(base,client)=>path.join(base,client+'.config')
const wake=(base,key)=>path.join(base,key+'.wake')
const bytes=file=>fs.existsSync(file)?fs.readFileSync(file,'utf8'):null

async function publishAndWait(base,mode) {
  const parent=identity(base,true),store=new ClientTrust(base,protection)
  const rows=clients.map((client,i)=>{
    const file=config(base,client),previous=snapshotConfig(file,base)
    const current=()=>{
      const live=snapshotConfig(file,base)
      return previous ? live?.binding===previous.binding && live.bytes.equals(previous.bytes) : live===null
    }
    const next=reviewed(client)
    return {client,config:file,requestFile:path.join(base,client+'.request'),document:path.join(base,'Synthetic.md'),
      automation:'manual',fingerprint:keys[i],payload:JSON.stringify({automation:'manual',permissions:[]}),
      lines:['Synthetic approval fixture'],requestCurrent:()=>true,
      plan:{batchPublication:()=>configPublication({file,dir:base,parent,previous,next,current})}}
  })
  const pause=()=>{
    fs.writeSync(1,'PUBLISHED\n')
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0)
  }
  const rename=fs.renameSync,link=fs.linkSync,open=fs.openSync,sync=fs.fsyncSync
  let pauseFd
  fs.openSync=(file,...args)=>{
    const fd=open(file,...args)
    if (typeof file==='string' && args[0]===(mode==='early-stage'?'r+':'wx') && (
        mode==='grant-stage' && file.endsWith(keys[0]+'.grant') ||
        mode==='early-stage' && file.startsWith(rows[0].config+'.pending-') ||
        mode==='early-empty' && file===path.join(base,journal+'.intent') ||
        mode==='journal-handoff' && file===path.join(base,journal))) pauseFd=fd
    return fd
  }
  fs.fsyncSync=fd=>{sync(fd);if (fd===pauseFd) pause()}
  fs.renameSync=(from,to)=>{
    if (mode==='before-commit' && path.basename(from).startsWith('.pending-batch-')) pause()
    rename(from,to)
    if (mode==='recovery' && from.includes('.before-inkchapter-') || mode==='rename' && to===rows[0].config ||
        mode==='commit' && path.basename(from).startsWith('.pending-batch-')) pause()
  }
  fs.linkSync=(from,to)=>{
    link(from,to)
    if (mode==='link' && to===rows[2].config || mode==='wake-link' && to===wake(base,keys[0])) pause()
  }
  syncBuiltinESMExports()
  if (mode==='recovery') await recoverDirectBatch(store,base,protection)
  else await publishDirectBatch(rows,store,base,cards=>cards.map(({Key:key,Review:review})=>({key,review,install:false})),protection)
  assert.fail('synthetic process did not stop at publication: '+mode)
}

async function terminateAtPublication(base,mode) {
  const child=spawn(process.execPath,[fileURLToPath(import.meta.url),'child',base,mode],{windowsHide:true,stdio:['ignore','pipe','pipe']})
  let output='',stderr=''
  try {
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('synthetic child publication timeout')),12000)
      child.stderr.on('data',data=>{stderr+=data})
      child.stdout.on('data',data=>{
        output+=data
        if (output==='PUBLISHED\n') {clearTimeout(timer);resolve()}
      })
      child.once('error',error=>{clearTimeout(timer);reject(error)})
      child.once('exit',code=>{clearTimeout(timer);reject(Error('synthetic child exited before publication: '+code+' '+stderr))})
    })
    const store=new ClientTrust(base,protection)
    assert.equal((await recoverDirectBatch(store,base,protection)).status,'RECOVERY_BUSY')
  } finally {
    if (child.exitCode===null && child.signalCode===null) {
      const exited=new Promise(resolve=>child.once('exit',resolve))
      child.kill('SIGKILL')
      await exited
    }
  }
}

if (process.argv[2]==='child') await publishAndWait(process.argv[3],process.argv[4])
else {
  const workspace=fs.mkdtempSync(path.join(import.meta.dirname,'..','artifacts','direct-batch-recovery-'))
  try {
    for (const kind of ['early-empty','early-drift','early-hidden','early-stage','journal-handoff','grant-stage','grant-drift','cleanup-retry',
      'before-commit','rename','link','drift','wake-link','commit','commit-drift','commit-config','recovery','lock-drift','rollback-retry']) {
      const base=path.join(workspace,kind)
      fs.mkdirSync(base)
      for (const [i,client] of clients.entries()) if (before[i]!==null) fs.writeFileSync(config(base,client),before[i])
      const mode={'early-drift':'early-empty','early-hidden':'early-empty',drift:'rename','commit-drift':'commit','grant-drift':'grant-stage',
        'commit-config':'commit','cleanup-retry':'before-commit',recovery:'before-commit','lock-drift':'before-commit','rollback-retry':'before-commit'}[kind]??kind
      await terminateAtPublication(base,mode)
      const trust=path.join(base,'ClientTrust')
      const pending=()=>fs.readdirSync(trust).filter(name=>name.startsWith('.pending-batch-'))
      const store=new ClientTrust(base,protection)
      if (['early-empty','early-drift','early-hidden'].includes(kind)) {
        const intent=path.join(base,journal+'.intent')
        assert.ok(fs.existsSync(intent) && !fs.existsSync(path.join(base,journal)))
        assert.deepEqual(clients.map(client=>bytes(config(base,client))),before)
        if (kind==='early-drift') fs.writeFileSync(config(base,'codex'),'synthetic external edit')
        if (kind==='early-hidden') fs.mkdirSync(path.join(trust,'.pending-batch-foreign'),{recursive:true})
        const result=await recoverDirectBatch(store,base,protection)
        assert.equal(result.status,kind==='early-empty'?'BATCH_RECOVERED':'RECOVERY_REQUIRED')
        assert.equal(fs.existsSync(intent),kind!=='early-empty')
        if (kind==='early-empty') assert.equal((await recoverDirectBatch(store,base,protection)).status,'NO_RECOVERY')
        if (kind==='early-drift') assert.equal(bytes(config(base,'codex')),'synthetic external edit')
        if (kind==='early-hidden') assert.deepEqual(pending(),['.pending-batch-foreign'])
        continue
      }
      if (kind==='early-stage') {
        assert.ok(!fs.existsSync(path.join(base,journal+'.intent')))
        assert.ok(fs.existsSync(path.join(base,journal)))
        assert.deepEqual(clients.map(client=>bytes(config(base,client))),before)
        const stage=fs.readdirSync(base).find(name=>name.startsWith('codex.config.pending-'))
        assert.ok(stage)
        assert.equal(bytes(path.join(base,stage)),reviewed('codex'))
      }
      assert.ok(fs.existsSync(path.join(base,journal)))
      if (kind==='journal-handoff') assert.ok(fs.existsSync(path.join(base,journal+'.intent')))
      const metadata=await protection.unprotect(fs.readFileSync(path.join(base,journal),'utf8'))
      assert.ok(!metadata.includes('synthetic original') && !metadata.includes('synthetic replacement'))
      if (kind==='commit') {
        const old=new Date('2020-01-01T00:00:00Z')
        for (const key of keys) fs.utimesSync(wake(base,key),old,old)
        assert.equal(store.revoke((await store.read(keys[1])).receipt),true)
        assert.equal((await recoverDirectBatch(store,base,protection)).status,'BATCH_COMMITTED')
        assert.deepEqual(keys.map(key=>fs.statSync(wake(base,key)).mtimeMs>old.getTime()),[true,false,true])
        assert.deepEqual(await Promise.all(keys.map(async key=>!!await store.read(key))),[true,false,true])
        assert.deepEqual(clients.map(client=>bytes(config(base,client))),clients.map(reviewed))
        assert.equal(fs.readdirSync(base).filter(name=>name.includes('.before-inkchapter-')).length,2)
      } else if (kind==='commit-drift' || kind==='commit-config') {
        const file=kind==='commit-drift'?wake(base,keys[0]):config(base,'codex'),moved=file+'.replacement'
        fs.renameSync(file,moved)
        fs.copyFileSync(moved,file)
        if (kind==='commit-config') fs.appendFileSync(file,' external edit')
        const old=new Date('2020-01-01T00:00:00Z')
        for (const key of keys) fs.utimesSync(wake(base,key),old,old)
        assert.equal((await recoverDirectBatch(store,base,protection)).status,'RECOVERY_REQUIRED')
        assert.deepEqual(keys.map(key=>fs.statSync(wake(base,key)).mtimeMs>old.getTime()),[false,true,true])
        if (kind==='commit-config') assert.equal(bytes(file),reviewed('codex')+' external edit')
        assert.ok(fs.existsSync(path.join(base,journal)))
        assert.deepEqual(await Promise.all(keys.map(async key=>!!await store.read(key))),[true,true,true])
      } else if (kind==='grant-drift') {
        assert.equal(pending().length,1)
        const file=path.join(trust,pending()[0],'foreign-data')
        fs.writeFileSync(file,'synthetic foreign data')
        assert.equal((await recoverDirectBatch(store,base,protection)).status,'RECOVERY_REQUIRED')
        assert.equal(bytes(file),'synthetic foreign data')
        assert.deepEqual(store.list(),[])
        assert.ok(fs.existsSync(path.join(base,journal)))
      } else if (kind==='drift') {
        assert.deepEqual(store.list(),[])
        const backup=fs.readdirSync(base).find(name=>name.startsWith('codex.config.before-inkchapter-'))
        const original=path.join(base,backup),moved=path.join(base,'external')
        fs.renameSync(original,moved)
        fs.copyFileSync(moved,original)
        const result=await recoverDirectBatch(store,base,protection)
        assert.equal(result.status,'RECOVERY_REQUIRED')
        assert.ok(result.backups.includes(backup))
        assert.equal(bytes(config(base,'codex')),reviewed('codex'))
        assert.equal(bytes(original),before[0])
      } else {
        assert.deepEqual(store.list(),[])
        assert.equal(pending().length,1)
        if (kind==='recovery' || kind==='lock-drift') {
          await terminateAtPublication(base,'recovery')
          const lock=path.join(base,journal+'.lock')
          assert.ok(fs.existsSync(lock))
          assert.deepEqual(clients.map(client=>bytes(config(base,client))),[reviewed('codex'),before[1],null])
          if (kind==='lock-drift') {
            fs.renameSync(lock,lock+'.old')
            fs.copyFileSync(lock+'.old',lock)
            assert.equal((await recoverDirectBatch(store,base,protection)).status,'RECOVERY_REQUIRED')
            assert.ok(fs.existsSync(lock))
            assert.equal(bytes(config(base,'codex')),reviewed('codex'))
            continue
          }
        }
        if (kind==='rollback-retry') {
          const rename=fs.renameSync
          fs.renameSync=(from,to)=>{
            if (to===config(base,'codex')) throw Error('SYNTHETIC_BACKUP_LOCKED')
            rename(from,to)
          }
          try {assert.equal((await recoverDirectBatch(store,base,protection)).status,'RECOVERY_REQUIRED')}
          finally {fs.renameSync=rename}
          assert.equal(bytes(config(base,'codex')),reviewed('codex'))
          assert.ok(fs.existsSync(path.join(base,journal)))
        }
        if (kind==='cleanup-retry') {
          const rmdir=fs.rmdirSync
          fs.rmdirSync=(file,...args)=>{
            rmdir(file,...args)
            if (path.basename(file).startsWith('.pending-batch-')) throw Error('SYNTHETIC_INTERRUPTED_CLEANUP')
          }
          syncBuiltinESMExports()
          try {assert.equal((await recoverDirectBatch(store,base,protection)).status,'RECOVERY_REQUIRED')}
          finally {fs.rmdirSync=rmdir;syncBuiltinESMExports()}
          assert.deepEqual(pending(),[])
        }
        assert.equal((await recoverDirectBatch(store,base,protection)).status,'BATCH_RECOVERED')
        assert.deepEqual(pending(),[])
        assert.ok(!fs.existsSync(path.join(base,journal+'.intent')))
        assert.deepEqual(clients.map(client=>bytes(config(base,client))),before)
        assert.ok(!keys.some(key=>fs.existsSync(wake(base,key))))
        assert.equal((await recoverDirectBatch(store,base,protection)).status,'NO_RECOVERY')
        assert.equal(fs.readdirSync(base).some(name=>name.includes('.before-inkchapter-')||name.includes('.pending-')),false)
      }
    }
    console.log('Interrupted batch recovery: nineteen grant, configuration, recovery lock, wake, and revocation scenarios passed')
  } finally { fs.rmSync(workspace,{recursive:true,force:true}) }
}
