import { reviewLibraryChange, commitLibraryChange } from './library-installation.mjs'
import { inspectPackage } from './module-installation.mjs'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdir,rename } from 'node:fs/promises'
import path from 'node:path'
import { installationLocation, installationScope,reviewAuthority } from './installation-grant.mjs'

// Synthetic policy fixtures only: never provision an account or approve a desktop request.
export async function verifyInstallationScope(config) {
  const id = () => randomBytes(32).toString('hex')
  const grant = id(), key = id(), instance = id().slice(0,32), jobId = id(), digest = id(), previous = id(), rollback = id()
  let active = true, now = 100
  const record = { purpose:'inkchapter-installation/1',config,binding:installationLocation(config),issued:now,expires:now+900000,
    allowRollback:true,previous,rollback,instance,key,grant,builds:[{jobId,digest}] }
  const scope = (source=record,client=instance,proof=key) => installationScope(source,grant,client,proof,()=>active,()=>now)
  // Only profiles made by the local developer tool can be opted into future builds.
  await assert.rejects(reviewAuthority({dirty:false},{config,instance,jobs:[jobId],allowRollback:true,future:true}))
  assert.throws(()=>scope({...record,expires:8640000000000000}),/PERMISSION_DENIED/)
  assert.throws(()=>scope({...record,source:{profile:'qa-other'}}),/PERMISSION_DENIED/)
  assert.throws(()=>scope({...record,purpose:'inkchapter-qa-installation/1',expires:8640000000000000}),/PERMISSION_DENIED/)
  const access = scope()
  access.allow(previous,jobId,digest)
  access.allow(digest,'rollback',previous)
  access.allow(previous,'rollback',rollback)
  for (const invalid of [() => scope(record,id().slice(0,32)),() => scope(record,instance,id()),
    () => scope({...record,allowRollback:'false'}),() => scope({...record,builds:[...record.builds,...record.builds]}),
    () => scope({...record,grant:id()}),() => scope({...record,purpose:'document'}),
    () => scope({...record,allowRollback:false,rollback:null}).allow(digest,'rollback',previous),
    () => access.allow(id(),jobId,digest),() => access.allow(previous,jobId,id()),
    () => access.allow(previous,id(),digest),() => access.allow(previous,'rollback',id()),
    () => scope({...record,expires:record.expires+1})]) assert.throws(invalid,/PERMISSION_DENIED/)
  now = record.expires
  assert.throws(access.check,/PERMISSION_DENIED/)
  now = record.issued-1
  assert.throws(access.check,/PERMISSION_DENIED/)
  now = record.issued
  active = false
  assert.throws(access.check,/PERMISSION_DENIED/)
  active = true
  const old = path.join(config,'original-plugins'), directory = path.join(config,'plugins')
  await rename(directory,old)
  await mkdir(directory)
  assert.throws(access.check,/PERMISSION_DENIED/)
  await rename(directory,path.join(config,'replaced-plugins'))
  await rename(old,directory)
  access.check()
}

// Use real checked package bytes and the temporary installer's actual directory swaps.
// Identity/consent here is synthetic and never saved to the account store.
export async function verifyLibraryChange(config,isolated,initial,modern,core) {
  await isolated(config)
  const id = () => randomBytes(32).toString('hex')
  const grant = id(), key = id(), instance = id().slice(0,32), upgrade = id(), remove = id()
  const jobs = new Map([[upgrade,modern],[remove,core]])
  let active = true, reads = 0
  const record = { purpose:'inkchapter-installation/1',config,binding:installationLocation(config),issued:100,expires:900100,
    allowRollback:true,previous:initial.digest,rollback:null,instance,key,grant,
    builds:[...jobs].map(([jobId,b]) => ({jobId,digest:b.digest})) }
  const access = installationScope(record,grant,instance,key,()=>active,()=>101)
  const plan = destination => reviewLibraryChange(access,destination,async () => {
    reads++
    const {folder,digest} = jobs.get(destination)
    const {index} = await inspectPackage(folder,digest)
    return { folder,record:{ digest,requested:index.requested,extensions:index.extensions ?? [],
      modules:index.modules.map(({id,version}) => ({id,version})) } }
  })
  const apply = (item,token=item.token) => commitLibraryChange(item,token,isolated)
  await assert.rejects(plan(id()),/PERMISSION_DENIED/)
  assert.equal(reads,0)
  const item = await plan(upgrade), old = await plan(remove)
  assert.deepEqual(item.review.updates,[{id:'ext-terms',from:'1.0.0',to:'1.1.0'}])
  await assert.rejects(apply(item,id()),/STALE_PLAN/)
  active = false
  await assert.rejects(apply(item),/PERMISSION_DENIED/)
  active = true
  assert.equal((await apply(await plan(upgrade),item.token)).digest,modern.digest)
  await assert.rejects(plan(upgrade),/PACKAGE_UNCHANGED/)
  await assert.rejects(apply(await plan(remove),old.token),/STALE_PLAN/)
  const back = await plan('rollback')
  assert.deepEqual(back.review.updates,[{id:'ext-terms',from:'1.1.0',to:'1.0.0'}])
  assert.equal((await apply(back)).digest,initial.digest)
  const uninstall = await plan(remove)
  assert.ok(uninstall.review.removed.includes('ext-terms'))
  assert.equal((await apply(uninstall)).digest,core.digest)
  assert.equal((await apply(await plan('rollback'))).digest,initial.digest)
}
