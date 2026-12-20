import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdir,rename } from 'node:fs/promises'
import path from 'node:path'
import { installationLocation, installationScope } from './installation-grant.mjs'

// Synthetic policy fixtures only: never provision an account or approve a desktop request.
export async function verifyInstallationScope(config) {
  const id = () => randomBytes(32).toString('hex')
  const grant = id(), key = id(), instance = id().slice(0,32), jobId = id(), digest = id(), previous = id(), rollback = id()
  let active = true, now = 100
  const record = { purpose:'inkchapter-installation/1',config,binding:installationLocation(config),issued:now,expires:now+900000,
    allowRollback:true,previous,rollback,instance,key,grant,builds:[{jobId,digest}] }
  const scope = (source=record,client=instance,proof=key) => installationScope(source,grant,client,proof,()=>active,()=>now)
  const access = scope()
  access.allow(previous,jobId,digest)
  access.allow(digest,'rollback',previous)
  access.allow(previous,'rollback',rollback)
  for (const invalid of [() => scope(record,id().slice(0,32)),() => scope(record,instance,id()),
    () => scope({...record,grant:id()}),() => scope({...record,purpose:'document'}),
    () => scope({...record,allowRollback:false}).allow(digest,'rollback',previous),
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
