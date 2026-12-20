/** Desktop-owned provisioning. The developer dispatcher only gets the use side. */
import { execFile,execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { promisify } from 'node:util'
import { ClientTrust } from '../src/agent-bridge/client-trust.ts'
import { identity } from '../src/agent-bridge/local-target.ts'
import { instanceDigest, verifyInstance } from '../src/agent-bridge/instance-proof.ts'
import { connectorVersion, idPattern } from '../src/agent-bridge/protocol.ts'
import { installationProtection } from '../src/infrastructure/windows-user-protection.ts'
import { directory, ensure, fingerprint, root } from './development-workspace.mjs'
import { checkedOutput } from './development-candidate.mjs'
import { manage } from './module-manager.mjs'

const random = () => randomBytes(16).toString('hex')
const valid = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const lifetime = 15 * 60000
const purpose = 'inkchapter-installation/1'
const deny = ok => ensure(ok,'PERMISSION_DENIED')
async function store(create=false) {
  ensure(process.platform === 'win32','PLATFORM_UNSUPPORTED')
  const base = await directory(process.env.LOCALAPPDATA,'inkchapter-install-grants',create)
  return new ClientTrust(base,installationProtection)
}
async function prove(instance,context) {
  ensure(typeof instance === 'string' && idPattern.test(instance))
  const hello = { host:fingerprint([purpose,root,context]).slice(0,32),challenge:random(),instance,
    label:'InkChapter Installer',version:connectorVersion }
  const dir = await directory(await directory(root,'artifacts'),'agent')
  const broker = path.join(dir,'InkChapterBroker.exe')
  identity(broker,false,dir)
  const { stdout } = await promisify(execFile)(broker,['prove',instance,instanceDigest(hello)],
    { windowsHide:true,encoding:'utf8',timeout:4500,maxBuffer:512 })
  const key = verifyInstance(hello,stdout)
  deny(key)
  return key
}
export function installationLocation(config) {
  return fingerprint([root,identity(root,true),config,identity(config,true),identity(path.join(config,'plugins'),true,config)])
}

// Only the independent local manager invokes these three operations. No remote
// command accepts a target path, creates a grant, or expands an existing grant.
export async function reviewAuthority(w,{config,instance,jobs,allowRollback}) {
  ensure(Array.isArray(jobs) && jobs.length <= 8 && (jobs.length || allowRollback) && jobs.every(valid) &&
    new Set(jobs).size === jobs.length && typeof allowRollback === 'boolean')
  ensure(!w.dirty,'CLEAN_DEVELOPMENT_BRANCH_REQUIRED')
  const binding = installationLocation(config), state = await manage({action:'open',config})
  deny(!state.recovery && (!state.previous || state.verified))
  const builds = []
  for (const jobId of jobs) {
    const {record} = await checkedOutput(w,jobId)
    builds.push({ jobId,digest:record.digest,modules:record.modules })
  }
  const rollback = allowRollback && state.rollbackAvailable ?
    (await manage({action:'reviewRollback',config,revision:state.revision})).digest : null
  ensure(builds.length || rollback,'NO_RECOVERY_POINT')
  const key = await prove(instance,binding)
  const review = { purpose,binding,instance,key,head:w.head,previous:state.previous ?? null,
    revision:state.revision,installed:state.installed,allowRollback,rollback,builds }
  return { ...review,reviewId:fingerprint(review) }
}
export async function issueAuthority(w,request) {
  const review = await reviewAuthority(w,request)
  // Never accept consent, a review ID or a callback from the caller. Show the exact
  // server-side review on a separate desktop surface, then rebuild it after the click.
  const answer = execFileSync('python',['-I','-B','-X','utf8',path.join(root,'scripts','module-manager.py'),'--confirm-installation'],
    {cwd:root,windowsHide:true,encoding:'utf8',timeout:120000,maxBuffer:1024,
      input:JSON.stringify({...review,config:request.config}),stdio:['pipe','pipe','ignore']})
  deny(answer.trim() === review.reviewId)
  const { workspace } = await import('./development-workspace.mjs')
  deny((await reviewAuthority(await workspace(),request)).reviewId === review.reviewId)
  const grant = randomBytes(32).toString('hex'),issued = Date.now(),expires = issued + lifetime
  const {config} = request
  const record = { ...review,grant,issued,expires,config }
  const vault = await store(true)
  // Do not let expired sessions exhaust the private store. Never remove a
  // replacement, an undecodable record or another purpose's data.
  if (vault.list().length >= 24) for (const receipt of vault.list()) {
    try {
      const item = await vault.read(receipt.fingerprint)
      const prior = JSON.parse(item.payload)
      if (prior.purpose === purpose && prior.grant === receipt.fingerprint && prior.expires <= Date.now() &&
          vault.revoke(receipt)) break
    } catch { /* preserve unconfirmed records */ }
  }
  await vault.save(grant,JSON.stringify(record),()=>installationLocation(config) === review.binding && Date.now() < expires)
  return { grant,expires }
}
export async function revokeAuthority(grant) {
  ensure(valid(grant))
  const vault = await store(), receipt = vault.list().find(r => r.fingerprint === grant)
  deny(receipt && vault.revoke(receipt))
  return { revoked:true }
}

export function installationScope(record,grant,instance,key,active,now=Date.now) {
  deny(record?.purpose === purpose && valid(grant) && record.grant === grant && record.instance === instance &&
    valid(key) && key === record.key && idPattern.test(instance) && Number.isSafeInteger(record.issued) &&
    Number.isSafeInteger(record.expires) && record.expires - record.issued === lifetime &&
    typeof record.allowRollback === 'boolean' && (record.previous === null || valid(record.previous)) &&
    (record.rollback === null || record.allowRollback && valid(record.rollback)) &&
    Array.isArray(record.builds) && record.builds.length <= 8 && record.builds.every(b => valid(b?.jobId) && valid(b.digest)) &&
    new Set(record.builds.map(b => b.jobId)).size === record.builds.length)
  const check = () => {
    const time = now()
    deny(time >= record.issued && time < record.expires && active() && installationLocation(record.config) === record.binding)
  }
  const digests = new Set([record.previous,...record.builds.map(b => b.digest)])
  if (record.allowRollback && record.rollback) digests.add(record.rollback)
  const select = destination => {
    check()
    deny(destination === 'rollback' ? record.allowRollback : record.builds.some(b => b.jobId === destination))
  }
  const allow = (previous,destination,digest) => {
    select(destination)
    deny(digests.has(previous ?? null) && valid(digest))
    if (destination === 'rollback') deny(record.allowRollback && digests.has(digest))
    else deny(record.builds.some(b => b.jobId === destination && b.digest === digest))
  }
  check()
  return { grant,instance,config:record.config,expires:record.expires,head:record.head,check,select,allow }
}
export async function accessInstallation(grant,instance) {
  ensure(valid(grant) && idPattern.test(instance))
  const vault = await store().catch(() => undefined)
  const saved = await vault?.read(grant).catch(() => undefined)
  deny(saved)
  const record = JSON.parse(saved.payload)
  deny(record.instance === instance)
  const key = await prove(instance,grant)
  return installationScope(record,grant,instance,key,()=>vault.active(saved.receipt))
}
