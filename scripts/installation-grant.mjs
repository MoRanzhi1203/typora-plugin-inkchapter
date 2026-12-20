/** Desktop-owned provisioning. The developer dispatcher only gets the use side. */
import { execFile,execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { promisify } from 'node:util'
import { ClientTrust } from '../src/agent-bridge/client-trust.ts'
import { writeFileSync } from 'node:fs'
import { identity,readVerified } from '../src/agent-bridge/local-target.ts'
import { instanceDigest, verifyInstance } from '../src/agent-bridge/instance-proof.ts'
import { connectorVersion, idPattern } from '../src/agent-bridge/protocol.ts'
import { installationProtection } from '../src/infrastructure/windows-user-protection.ts'
import { directory, ensure, fingerprint, root } from './development-workspace.mjs'
import { checkedHistory,checkedOutput,profilePath } from './development-candidate.mjs'
import { manage } from './module-manager.mjs'

const random = () => randomBytes(16).toString('hex')
const valid = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const continuousPurpose='inkchapter-qa-installation/1'
const untilRevoked=8640000000000000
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
function origin(w) {
  deny(w.branch && !['main','master'].includes(w.branch))
  return fingerprint([root,w.branch,w.locks,w.versions,w.plugin.id])
}
async function verifiedProfile(config) {
  const profile=path.basename(path.dirname(config))
  deny(config===await profilePath(profile))
  return profile
}
export async function reviewAuthority(w,{config,instance,jobs,allowRollback,future=false}) {
  deny(typeof future==='boolean')
  const source=future?{profile:await verifiedProfile(config),branch:w.branch,origin:origin(w)}:undefined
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
  const review = { purpose:future?continuousPurpose:purpose,...(source && {source}),binding,instance,key,head:w.head,previous:state.previous ?? null,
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
  return saveAuthority(review,request)
}

// The only batch issuer runs the native review itself. There is no external approval argument.
export async function issueQaBatch(files,checkOnly=false) {
  deny(typeof checkOnly==='boolean')
  const {setupQaBatch}=await import('./qa-trust.mjs')
  return setupQaBatch(files,checkOnly,async ({review,request},clientReceipt,undo)=>{
    const { workspace } = await import('./development-workspace.mjs')
    deny(review.source && review.key===clientReceipt.fingerprint &&
      (await reviewAuthority(await workspace(),request)).reviewId===review.reviewId)
    const {grant}=await saveAuthority(review,request,clientReceipt)
    undo.push(()=>revokeAuthority(grant))
  })
}

async function saveAuthority(review,request,clientReceipt) {
  const grant = randomBytes(32).toString('hex'),issued = Date.now(),expires = review.source ? untilRevoked : issued + lifetime
  const {config} = request
  const record = { ...review,grant,issued,expires,config,...(clientReceipt && {clientReceipt}) }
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
  const future=record?.purpose===continuousPurpose
  deny((future ? record.expires===untilRevoked && valid(record.source?.origin) && typeof record.source.profile==='string' &&
      /^qa-[a-f0-9-]{36}$/.test(record.source.profile) : record?.purpose===purpose && !record.source && record.expires-record.issued===lifetime) && valid(grant) && record.grant === grant && record.instance === instance &&
    valid(key) && key === record.key && idPattern.test(instance) && Number.isSafeInteger(record.issued) &&
    Number.isSafeInteger(record.expires) &&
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
// Resolve future builds only on the use side, never from caller-supplied hashes or paths.
async function bindContinuous(record,w,destination) {
  deny(!w.dirty && record.source.profile===await verifiedProfile(record.config) && record.source.origin===origin(w))
  const descendant=head=>{
    deny(/^[0-9a-f]{40}$/.test(head) && /^[0-9a-f]{40}$/.test(record.head))
    const check={cwd:root,windowsHide:true,stdio:'ignore',timeout:10000}
    execFileSync('git',['merge-base','--is-ancestor',record.head,head],check)
    // Changes to the trust authority or verification toolchain need a fresh independent review.
    execFileSync('git',['diff','--quiet',record.head,head,'--','scripts','tools/inkchapter-broker','tools/inkchapter-review','tools/inkchapter-mcp',
      'package.json','build.js','src/infrastructure/windows-user-protection.ts','src/agent-bridge/client-trust.ts',
      'src/agent-bridge/instance-proof.ts','src/agent-bridge/task-grant.ts','src/agent-bridge/authority.ts','src/agent-bridge/session.ts'],check)
  }
  descendant(w.head)
  const state=await manage({action:'open',config:record.config})
  deny(!state.recovery && (!state.previous || state.verified))
  const known=new Set([record.previous,record.rollback,...record.builds.map(item=>item.digest)])
  const rollback=record.allowRollback && state.rollbackAvailable ?
    (await manage({action:'reviewRollback',config:record.config,revision:state.revision})).digest : null
  for (const digest of [state.previous,rollback]) if (digest && !known.has(digest)) {
    // The local receipt is a lookup hint. Verify the referenced build, source, tests and bytes again.
    const file=path.join(path.dirname(record.config),'checked-'+digest+'.json')
    deny(valid(digest))
    const {jobId}=JSON.parse(readVerified(file,256,path.dirname(record.config)).toString('utf8'))
    const historical=await checkedHistory(jobId)
    deny(historical.digest===digest && origin(historical.source)===record.source.origin)
    descendant(historical.source.head)
  }
  const builds=[]
  if (destination!=='rollback') {
    const {record:build}=await checkedOutput(w,destination)
    deny(build.source.head===w.head && origin(build.source)===record.source.origin)
    builds.push({jobId:destination,digest:build.digest})
    const file=path.join(path.dirname(record.config),'checked-'+build.digest+'.json')
    try {writeFileSync(file,JSON.stringify({jobId:destination}),{flag:'wx',mode:0o600})}
    catch (error) {
      if (error.code!=='EEXIST') throw error
      const saved=JSON.parse(readVerified(file,256,path.dirname(record.config)).toString('utf8'))
      const prior=await checkedHistory(saved.jobId)
      deny(prior.digest===build.digest && origin(prior.source)===record.source.origin)
      descendant(prior.source.head)
    }
  }
  return {...record,head:w.head,previous:state.previous ?? null,rollback,builds}
}
export async function accessInstallation(grant,instance,w,destination) {
  ensure(valid(grant) && idPattern.test(instance))
  const vault = await store().catch(() => undefined)
  const saved = await vault?.read(grant).catch(() => undefined)
  deny(saved)
  const record = JSON.parse(saved.payload)
  deny(record.instance === instance)
  const key = await prove(instance,grant)
  const clients=record.clientReceipt && new ClientTrust(path.join(process.env.LOCALAPPDATA,'InkChapter'))
  const active=()=>vault.active(saved.receipt) && (!clients || (record.clientReceipt.fingerprint===key &&
    clients.active(record.clientReceipt) && !clients.paused(record.clientReceipt)))
  const scope=installationScope(record,grant,instance,key,active)
  if (record.purpose!==continuousPurpose) return scope
  const bound=await bindContinuous(record,w,destination)
  scope.check()
  return installationScope(bound,grant,instance,key,active)
}
