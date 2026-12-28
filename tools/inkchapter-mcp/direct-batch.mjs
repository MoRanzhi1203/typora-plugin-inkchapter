import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { identity,readVerified,sha } from '../../src/agent-bridge/local-target.ts'

import { clientTrustProtection } from '../../src/infrastructure/windows-user-protection.ts'

const labels={codex:'Codex',trae:'TRAE',dsh:'DSH'}
const fail=ok=>{if (!ok) throw Error('INVALID_SETUP')}
const limit=1024*1024
const fileId=stat=>[stat.dev,stat.ino,stat.birthtimeNs].join(':')
const stat=filename=>{
  try { return fs.lstatSync(filename,{bigint:true}) } catch (error) {
    if (error.code==='ENOENT') return undefined
    throw error
  }
}
const canonical=filename=>path.normalize(filename).toLowerCase()

export function snapshotConfig(file,dir) {
  if (!stat(file)) return null
  const binding=identity(file,false,dir)
  const info=stat(file)
  fail(info)
  const bytes=info.size ? readVerified(file,limit,dir) : Buffer.alloc(0)
  fail(binding===identity(file,false,dir))
  return {binding,bytes}
}

function exact(file,record,links=1n) {
  const before=stat(file)
  if (!before?.isFile() || fileId(before)!==record.id || before.nlink!==links) return false
  const length=record.bytes?.length??record.length
  if (before.size>BigInt(length)) return false
  const fd=fs.openSync(file,'r')
  try {
    const info=fs.fstatSync(fd,{bigint:true})
    if (fileId(info)!==record.id || info.nlink!==links || info.size!==before.size) return false
    const bytes=Buffer.alloc(Number(info.size))
    if (fs.readSync(fd,bytes,0,bytes.length,0)!==bytes.length) return false
    const after=stat(file)
    return !!after && fileId(after)===record.id && after.nlink===links && after.size===info.size &&
      after.mtimeNs===info.mtimeNs && after.ctimeNs===info.ctimeNs &&
      (record.digest ? bytes.length===length && sha(bytes)===record.digest :
        record.complete ? bytes.equals(record.bytes) : bytes.equals(record.bytes.subarray(0,bytes.length)))
  } finally { fs.closeSync(fd) }
}

function reserveOwned(record) {
  const fd=fs.openSync(record.file,'wx',0o600)
  try {
    record.id=fileId(fs.fstatSync(fd,{bigint:true}))
    record.reserved=true
  } finally {fs.closeSync(fd)}
}

function writeOwned(record) {
  const fd=fs.openSync(record.file,record.reserved?'r+':'wx',0o600)
  try {
    const info=fs.fstatSync(fd,{bigint:true})
    if (record.reserved) fail(info.isFile() && info.nlink===1n && info.size===0n && fileId(info)===record.id)
    else record.id=fileId(info)
    fs.writeFileSync(fd,record.bytes)
    fs.fsyncSync(fd)
    record.complete=true
  } finally { fs.closeSync(fd) }
  fail(exact(record.file,record))
}

function removeOwned(record,links=1n) {
  if (!record?.id || !stat(record.file)) return
  fail(exact(record.file,record,links))
  fs.unlinkSync(record.file)
}

export function configPublication({file,dir,parent,previous,next,current}) {
  const stage={file:file+'.pending-'+randomUUID(),bytes:Buffer.from(next)}
  const backup=previous && {file:file+'.before-inkchapter-'+randomUUID(),bytes:previous.bytes}
  const parentCurrent=()=>identity(dir,true)===parent
  let attempted=false, published=false
  return {
    reserve() {
      fail(current())
      reserveOwned(stage)
      if (backup) reserveOwned(backup)
    },
    stage() {
      fail(current())
      writeOwned(stage)
      if (backup) writeOwned(backup)
    },
    publish() {
      fail(current() && exact(stage.file,stage) && (!backup || exact(backup.file,backup)))
      // Record the attempt before rename/link, including failure during readback.
      attempted=true
      if (backup) fs.renameSync(stage.file,file)
      else {
        fs.linkSync(stage.file,file)
        fail(exact(file,stage,2n) && exact(stage.file,stage,2n))
        fs.unlinkSync(stage.file)
      }
      fail(parentCurrent() && exact(file,stage))
      published=true
    },
    current() { return published ? parentCurrent() && exact(file,stage) && (!backup || exact(backup.file,backup)) : current() },
    backup() { return backup ? path.basename(backup.file) : null },
    recovery(reserved=true) {
      fail(current() && (!reserved || exact(stage.file,stage) && (!backup || exact(backup.file,backup))))
      return {file,parent,stage:metadata(stage),backup:backup?metadata(backup):null,previous:previous?{
        binding:previous.binding,digest:sha(previous.bytes),length:previous.bytes.length}:null}
    },
    rollback() {
      fail(parentCurrent())
      if (attempted && !backup && exact(file,stage,2n)) removeOwned(stage,2n)
      if (attempted && !current()) {
        fail(exact(file,stage))
        if (backup) {
          fail(exact(backup.file,backup))
          fs.renameSync(backup.file,file)
          fail(parentCurrent() && exact(file,backup))
        } else fs.unlinkSync(file)
      }
      removeOwned(stage)
      removeOwned(backup)
    },
  }
}

const journalName='.inkchapter-direct-batch-recovery'
const lockName=journalName+'.lock'
const intentName=journalName+'.intent'
const recoveryPurpose='InkChapter/direct-batch-recovery/1'
const intentPurpose='InkChapter/direct-batch-intent/1'
const lockPurpose='InkChapter/direct-batch-recovery-lock/1'
const journalLimit=64*1024
const metadata=entry=>({file:entry.file,id:entry.id,length:entry.bytes.length,digest:sha(entry.bytes),
  ...(entry.reserved && {reserved:true})})

// Empty reservations are recoverable only under their journaled file identity.
// Never accept them as published configs, rollback sources or visible wakes.
function scratchRecord(record) {
  if (record.reserved===true && record.digest && stat(record.file)?.size===0n)
    return {...record,length:0,digest:sha(Buffer.alloc(0))}
  return record
}
export const directBatchRecoveryPending=base=>[journalName,lockName,intentName].some(name=>!!stat(path.join(base,name)))

async function writeRecord(base,parent,record,protection,target) {
  const proof=JSON.stringify(record)
  const sealed=await protection.protect(proof)
  fail(sealed.length>0 && sealed.length<=journalLimit && await protection.unprotect(sealed)===proof && identity(base,true)===parent)
  target.bytes=Buffer.from(sealed)
  writeOwned(target)
}

async function readIntent(base,parent,protection) {
  const file=path.join(base,intentName),binding=identity(file,false,base)
  const bytes=readVerified(file,journalLimit,base)
  const record=JSON.parse(await protection.unprotect(bytes.toString('utf8')))
  fail(record?.purpose===intentPurpose && record.parent===parent && identity(base,true)===parent &&
    identity(file,false,base)===binding && Number.isSafeInteger(record.pid) && record.pid>0)
  return {record,intent:{file,bytes,id:fileId(stat(file)),complete:true}}
}

function removeIntent(base,record) {
  if (record===undefined) return // Existing journals may predate the intent marker.
  const file=path.join(base,intentName)
  fail(typeof record.id==='string' && Number.isInteger(record.length) && record.length>0 &&
    record.length<=journalLimit && /^[a-f0-9]{64}$/.test(record.digest))
  removeOwned({...record,file})
}

function ownerGone(pid) {
  if (!Number.isSafeInteger(pid) || pid<=0) return false
  try {process.kill(pid,0);return false} catch (error) {return error.code==='ESRCH'}
}

// A recovery worker can itself be killed. A PID alone does not prove ownership
// of the lock, so leave legacy, partial and replaced locks for inspection.
async function acquireRecoveryLock(base,parent,lock,protection) {
  const fd=fs.openSync(lock.file,'wx',0o600)
  try {
    lock.id=fileId(fs.fstatSync(fd,{bigint:true}))
    lock.bytes=Buffer.alloc(0)
    const proof=JSON.stringify({purpose:lockPurpose,parent,id:lock.id,pid:process.pid})
    const sealed=await protection.protect(proof)
    fail(sealed.length>0 && sealed.length<=journalLimit && await protection.unprotect(sealed)===proof &&
      identity(base,true)===parent && exact(lock.file,lock))
    lock.bytes=Buffer.from(sealed)
    fs.writeFileSync(fd,lock.bytes)
    fs.fsyncSync(fd)
    lock.complete=true
  } finally {fs.closeSync(fd)}
  fail(exact(lock.file,lock))
}

async function releaseAbandonedLock(base,parent,file,protection) {
  const binding=identity(file,false,base),bytes=readVerified(file,journalLimit,base)
  const record=JSON.parse(await protection.unprotect(bytes.toString('utf8')))
  fail(record?.purpose===lockPurpose && record.parent===parent && identity(base,true)===parent &&
    identity(file,false,base)===binding && fileId(stat(file))===record.id)
  if (!ownerGone(record.pid)) return false
  removeOwned({file,bytes,id:record.id,complete:true})
  return true
}

const sidecar=(file,candidate,suffix)=>typeof candidate==='string' && candidate.startsWith(file+suffix) &&
  /^[a-f0-9-]{36}$/.test(candidate.slice(file.length+suffix.length))

function pristineIntent(base,{rows,wakes}) {
  fail(Array.isArray(rows) && rows.length===3 && new Set(rows.map(row=>canonical(row.file))).size===3 &&
    Array.isArray(wakes) && wakes.length===3 && new Set(wakes.map(row=>row.fingerprint)).size===3)
  for (const {file,parent,stage,backup,previous} of rows) {
    const dir=path.dirname(file)
    fail(path.isAbsolute(file) && file===path.normalize(file) && identity(dir,true)===parent &&
      sidecar(file,stage?.file,'.pending-') && !stat(stage.file) && !!backup===!!previous &&
      (!backup || sidecar(file,backup.file,'.before-inkchapter-') && !stat(backup.file)))
    const live=snapshotConfig(file,dir)
    fail(previous ? live?.binding===previous.binding && live.bytes.length===previous.length &&
      sha(live.bytes)===previous.digest : live===null)
  }
  for (const {fingerprint,stage} of wakes) {
    fail(typeof fingerprint==='string' && /^[a-f0-9]{64}$/.test(fingerprint))
    const file=path.join(base,fingerprint+'.wake')
    fail(sidecar(file,stage?.file,'.pending-') && !stat(stage.file) && !stat(file))
  }
  const trust=path.join(base,'ClientTrust')
  if (stat(trust)) {
    identity(trust,true,base)
    fail(!fs.readdirSync(trust).some(name=>/^\.pending-batch-/.test(name)))
  }
}

function inspectRecoveryRow(row) {
  const {file,parent,stage,backup,previous}=row,dir=path.dirname(file)
  fail(identity(dir,true)===parent && path.isAbsolute(file) && file===path.normalize(file))
  const checked=(item,suffix)=>{
    const stem=file+suffix
    fail(item.file.startsWith(stem) && /^[a-f0-9-]{36}$/.test(item.file.slice(stem.length)) &&
      typeof item.id==='string' && /^[a-f0-9]{64}$/.test(item.digest) &&
      Number.isInteger(item.length) && item.length>=0 && item.length<=2*limit)
  }
  checked(stage,'.pending-')
  if (backup) checked(backup,'.before-inkchapter-')
  fail(!!backup===!!previous && (!backup || backup.digest===previous.digest && backup.length===previous.length))
  const backupPresent=backup && !!stat(backup.file),stagePresent=!!stat(stage.file)
  if (backupPresent) fail(exact(backup.file,scratchRecord(backup)))
  const linked=!backup && exact(file,stage,2n) && exact(stage.file,stage,2n)
  if (stagePresent && !linked) fail(exact(stage.file,scratchRecord(stage)))
  if (linked) return 'linked'
  if (exact(file,stage)) {
    fail(!backup || backupPresent && exact(backup.file,backup))
    return 'published'
  }
  if (!previous) {fail(!stat(file));return 'original'}
  if (!backupPresent && exact(file,backup)) return 'restored'
  const live=snapshotConfig(file,dir)
  fail(live?.binding===previous.binding && live.bytes.length===previous.length && sha(live.bytes)===previous.digest)
  return 'original'
}

function restoreRecoveryRow(row) {
  const state=inspectRecoveryRow(row),{file,stage,backup}=row
  if (state==='linked') fs.unlinkSync(file)
  if (state==='published') {
    if (backup) {fs.renameSync(backup.file,file);fail(exact(file,backup))}
    else fs.unlinkSync(file)
  }
  removeOwned(scratchRecord(stage))
  if (backup) removeOwned(scratchRecord(backup))
  fail(['original','restored'].includes(inspectRecoveryRow(row)))
}

export async function recoverDirectBatch(store,base,protection=clientTrustProtection) {
  const file=path.join(base,journalName),lock={file:path.join(base,lockName)}
  const result={status:'RECOVERY_REQUIRED',backups:[]}
  let parent
  try {
    parent=identity(base,true)
    if (stat(lock.file) && !await releaseAbandonedLock(base,parent,lock.file,protection)) return {...result,status:'RECOVERY_BUSY'}
    if (!stat(file)) {
      if (stat(path.join(base,intentName))) {
        const {record,intent}=await readIntent(base,parent,protection)
        if (!ownerGone(record.pid)) return {...result,status:'RECOVERY_BUSY'}
        await acquireRecoveryLock(base,parent,lock,protection)
        fail(identity(base,true)===parent && !stat(file) && exact(intent.file,intent))
        pristineIntent(base,record)
        fail(identity(base,true)===parent && !stat(file) && exact(lock.file,lock))
        removeOwned(intent)
        return {status:'BATCH_RECOVERED',backups:[]}
      }
      return {status:stat(lock.file)?'RECOVERY_REQUIRED':'NO_RECOVERY',backups:[]}
    }
    const binding=identity(file,false,base),bytes=readVerified(file,journalLimit,base)
    const journal={file,bytes,id:fileId(stat(file)),complete:true}
    const record=JSON.parse(await protection.unprotect(bytes.toString('utf8')))
    fail(record?.purpose===recoveryPurpose && record.parent===parent && identity(base,true)===parent &&
      identity(file,false,base)===binding && exact(file,journal) && Array.isArray(record.rows) && record.rows.length===3 &&
      new Set(record.rows.map(row=>canonical(row.file))).size===3)
    result.backups=record.rows.filter(row=>row.backup && typeof row.backup.file==='string').map(row=>path.basename(row.backup.file))
    if (!ownerGone(record.pid)) return {...result,status:'RECOVERY_BUSY'}
    await acquireRecoveryLock(base,parent,lock,protection)
    const live=()=>identity(base,true)===parent && exact(file,journal) && exact(lock.file,lock)
    fail(live())
    removeIntent(base,record.intent)
    const state=await store.directBatchState(record.witness)
    fail(live())
    const wakes=recoveryWakes(base,record.wakes)
    if (state==='committed') {
      let notified=true
      for (const [index,wake] of wakes.entries()) {
        fail(live())
        try {
          const saved=await store.read(wake.fingerprint)
          if (!saved) continue // A grant may have been revoked since commit.
          fail(live() && saved.receipt.batch===record.witness.batch && store.active(saved.receipt))
          if (store.paused(saved.receipt)) continue
          fail(inspectRecoveryRow(record.rows[index])==='published')
          notifyWake(wake)
        } catch {notified=false}
      }
      if (!notified || !live()) return result
      removeOwned(journal)
      return {...result,status:'BATCH_COMMITTED'}
    }
    if (state==='discarded' && wakes.length) {
      fail(record.rows.every(row=>['original','restored'].includes(inspectRecoveryRow(row)) &&
        !stat(row.stage.file) && (!row.backup || !stat(row.backup.file))))
      fail(wakes.every(wake=>!stat(wake.stage) && !stat(wake.file)))
    } else {
      if (state!=='pending') return result
      for (const row of record.rows) inspectRecoveryRow(row)
      for (const wake of wakes) inspectWake(wake)
      const discard=wakes.length ? await store.prepareDirectBatchDiscard(record.witness,wakes.map(wake=>wake.fingerprint),live) : undefined
      for (const wake of wakes) {fail(live());restoreWake(wake)}
      for (const row of record.rows.toReversed()) {fail(live());restoreRecoveryRow(row)}
      discard?.()
    }
    fail(live())
    removeOwned(journal)
    return {status:'BATCH_RECOVERED',backups:[]}
  } catch {return result}
  finally {try {if (lock.id && identity(base,true)===parent) removeOwned(lock)} catch { /* Keep a changed lock for manual inspection. */ }}
}

function recoveryWakes(base,records) {
  if (records===undefined) return [] // Journals written by the previous connector.
  fail(Array.isArray(records) && records.length===3 && new Set(records.map(item=>item.fingerprint)).size===3)
  return records.map(({fingerprint,stage})=>{
    fail(typeof fingerprint==='string' && /^[a-f0-9]{64}$/.test(fingerprint))
    const file=path.join(base,fingerprint+'.wake'),prefix=file+'.pending-'
    fail(typeof stage?.file==='string' && stage.file.startsWith(prefix) && /^[a-f0-9-]{36}$/.test(stage.file.slice(prefix.length)) &&
      typeof stage.id==='string' && stage.length===64 && stage.digest===sha(Buffer.from(fingerprint)))
    return {...stage,stage:stage.file,file,fingerprint}
  })
}

function inspectWake(wake) {
  const staged=!!stat(wake.stage),visible=!!stat(wake.file),links=staged && visible ? 2n : 1n
  if (staged) fail(exact(wake.stage,scratchRecord({...wake,file:wake.stage}),links))
  if (visible) fail(exact(wake.file,wake,links))
  return {staged,visible,links}
}

function restoreWake(wake) {
  const {staged,visible,links}=inspectWake(wake)
  if (visible) removeOwned(wake,links)
  if (staged) removeOwned(scratchRecord({...wake,file:wake.stage}))
}

function notifyWake(wake) {
  fail(exact(wake.file,wake))
  const fd=fs.openSync(wake.file,'r+')
  try {
    const info=fs.fstatSync(fd,{bigint:true})
    fail(info.isFile() && info.nlink===1n && fileId(info)===wake.id && exact(wake.file,wake))
    const now=new Date()
    fs.futimesSync(fd,now,now)
  } finally { fs.closeSync(fd) }
}

export function validateDirectRows(rows) {
  fail(rows.length===3 && rows.every(row=>Object.hasOwn(labels,row.client) &&
    ['manual','auto-when-safe'].includes(row.automation) && !row.isolated))
  fail(new Set(rows.map(row=>row.client)).size===3)
  const targets=rows.map(row=>canonical(row.config))
  const inputs=rows.map(row=>canonical(row.requestFile))
  fail(new Set(targets).size===3 && new Set(inputs).size===3 &&
    targets.every(target=>!inputs.includes(target) && !rows.some(row=>row.boundary==='dynamic'
      ? row.document!==undefined || !Array.isArray(row.policy?.documents) || row.policy.documents.some(file=>canonical(file)===target)
      : canonical(row.document)===target)))
}

function approved(cards,answer) {
  return Array.isArray(answer) && answer.length===3 && cards.every(card=>answer.some(item=>item &&
    Object.keys(item).sort().join()==='install,key,review' && item.key===card.Key && item.review===card.Review && item.install===false))
}

export async function publishDirectBatch(rows,store,base,review,protection=clientTrustProtection,checks={}) {
  if (directBatchRecoveryPending(base)) throw Error('RECOVERY_REQUIRED')
  validateDirectRows(rows)
  const keys=rows.map(row=>row.fingerprint)
  fail(keys.every(key=>/^[a-f0-9]{64}$/.test(key)) && new Set(keys).size===3)
  const parent=identity(base,true)
  const cards=rows.map(row=>{
    const Details=row.lines.join('\n')
    fail(Details.length>0 && Details.length<16000 && !/[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(Details))
    return {Client:labels[row.client],Key:row.fingerprint,Review:sha(Buffer.from(JSON.stringify([row.client,row.fingerprint,row.config,row.payload,Details]))),
      Details,Deployment:'',Direct:true}
  })
  const states=rows.map(row=>{
    const file=path.join(base,row.fingerprint+'.wake')
    return {row,publication:row.plan.batchPublication(),file,
      wake:{file:file+'.pending-'+randomUUID(),bytes:Buffer.from(row.fingerprint)}}
  })
  const current=()=>identity(base,true)===parent && states.every(({row,publication})=>row.requestCurrent() && publication.current())
  fail(current())
  fail(approved(cards,review(cards)))
  if (directBatchRecoveryPending(base)) throw Error('RECOVERY_REQUIRED')
  fail(current() && states.every(({file})=>!stat(file)))
  const intent={file:path.join(base,intentName)},journal={file:path.join(base,journalName)}
  let grantBatch
  try {
    await writeRecord(base,parent,{purpose:intentPurpose,parent,pid:process.pid,
      rows:states.map(({publication})=>publication.recovery(false)),
      wakes:states.map(({row,wake})=>({fingerprint:row.fingerprint,stage:metadata(wake)}))},protection,intent)
    if (stat(journal.file) || stat(path.join(base,lockName))) throw Error('RECOVERY_REQUIRED')
    // Persist the file identities before writing any config or wake contents.
    for (const {publication} of states) publication.reserve()
    for (const {file,wake} of states) {fail(current() && !stat(file));reserveOwned(wake)}
    grantBatch=store.beginDirectBatch()
    await writeRecord(base,parent,{purpose:recoveryPurpose,parent,pid:process.pid,witness:grantBatch.witness,
      intent:metadata(intent),rows:states.map(({publication})=>publication.recovery()),
      wakes:states.map(({row,wake})=>({fingerprint:row.fingerprint,stage:metadata(wake)}))},protection,journal)
    removeOwned(intent)
    for (const {publication} of states) publication.stage()
    for (const {file,wake} of states) {fail(current() && !stat(file));writeOwned(wake)}
    for (const {row} of states) await grantBatch.stage(row.fingerprint,row.payload,current)
    for (const {publication} of states) { fail(current()); publication.publish() }
    for (const {file,wake} of states) {
      fail(current() && exact(wake.file,wake))
      fs.linkSync(wake.file,file)
      fail(exact(file,wake,2n))
      removeOwned(wake,2n)
    }
    const activationReady=()=>current() && exact(journal.file,journal) &&
      states.every(({file,wake})=>!stat(wake.file) && exact(file,wake))
    if (checks.beforeCommit) for (const {row} of states) {
      fail(activationReady() && await checks.beforeCommit(row.client,row.fingerprint)===true)
    }
    // Configs are individually published and compensatable. Only the grant
    // directory rename is the commit point shared by all three readers.
    fail(activationReady())
    await grantBatch.commit(activationReady)
  } catch (error) {
    if (journal.complete && await store.directBatchState(grantBatch.witness)!=='pending') throw Error('RECOVERY_REQUIRED')
    let complete=true
    const compensate=action=>{ try { action() } catch { complete=false } }
    for (const {publication,file,wake} of states.reverse()) {
      compensate(()=>{
        fail(identity(base,true)===parent)
        if (wake.id) restoreWake({...wake,stage:wake.file,file})
      })
      compensate(()=>publication.rollback())
    }
    if (complete && grantBatch) compensate(()=>grantBatch.rollback())
    if (complete) compensate(()=>removeOwned(intent))
    if (complete) compensate(()=>removeOwned(journal))
    if (!complete) throw Error('RECOVERY_REQUIRED')
    throw error
  }
  let wakePending=false,healthPending=false
  // Wake again after the grants become visible. Keep the journal if any notification fails.
  for (const {row,publication,file,wake} of states) {
    try {
      const saved=await store.read(row.fingerprint)
      fail(identity(base,true)===parent && exact(journal.file,journal) && publication.current() &&
        saved?.receipt.batch===grantBatch.witness.batch && saved.payload===row.payload && store.active(saved.receipt))
      if (store.paused(saved.receipt)) {healthPending=true;continue}
      notifyWake({...wake,file})
    } catch {wakePending=true}
  }
  for (const {row,publication} of states) {
    try {
      if (checks.afterCommit) fail(await checks.afterCommit(row.client,row.fingerprint)===true)
      fail(identity(base,true)===parent && publication.current())
    } catch {healthPending=true}
  }
  if (!wakePending) {
    try {removeOwned(journal)} catch {wakePending=true}
  }
  return {configured:true,...(wakePending && {wakePending}),...(healthPending && {healthPending}),
    hostHealth:checks.afterCommit && !healthPending && !wakePending?'verified':'unverified',
    clients:states.map(({row,publication})=>({client:row.client,backup:publication.backup()}))}

}
