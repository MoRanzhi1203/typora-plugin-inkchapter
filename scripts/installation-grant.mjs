/** Desktop-owned provisioning. The developer dispatcher only gets the use side. */
import { execFile,execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { promisify } from 'node:util'
import { ClientTrust } from '../src/agent-bridge/client-trust.ts'
import { writeFileSync } from 'node:fs'
import { identity,readVerified } from '../src/agent-bridge/local-target.ts'
import { instanceDigest, verifyInstance } from '../src/agent-bridge/instance-proof.ts'
import { connectorLine, connectorVersion, idPattern } from '../src/agent-bridge/protocol.ts'
import { installationProtection } from '../src/infrastructure/windows-user-protection.ts'
import { digest, directory, ensure, fingerprint, root } from './development-workspace.mjs'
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
// The batch card authorizes verified builds of this workspace, not a change
// of issuer. Compare the trust/build boundary, not the whole MCP directory.
const guarded = ['scripts/installation-grant.mjs','scripts/installation-journal.mjs','scripts/library-installation.mjs',
  'scripts/module-installation.mjs','scripts/module-manager.mjs','scripts/module-manager.py','scripts/module-commands.mjs',
  'scripts/developer.mjs','scripts/development-workspace.mjs','scripts/development-candidate.mjs','scripts/settings-migration.mjs',
  'scripts/qa-trust.mjs','scripts/setup-qa.mjs','scripts/installer-desktop.mjs','scripts/build-agent.mjs','scripts/build-modules.mjs',
  'scripts/extension.mjs','scripts/rule-packages.mjs','scripts/test-scope.mjs','scripts/architecture','scripts/docs',
  'tools/inkchapter-broker','tools/inkchapter-review','tools/inkchapter-mcp/setup.mjs',
  'tools/inkchapter-mcp/direct-batch.mjs','tools/inkchapter-mcp/direct-batch-review.mjs',
  'package.json','build.js','src/infrastructure/windows-user-protection.ts',
  ...['client-trust','instance-proof','task-grant','authority','access-presets','session','local-target'].map(file=>'src/agent-bridge/'+file+'.ts')]
const git = (...args) => execFileSync('git',['--no-replace-objects',...args],{cwd:root,encoding:'utf8',windowsHide:true,
  stdio:['ignore','pipe','pipe'],timeout:10000,maxBuffer:4<<20})
const object = (head,file) => git('show',head+':'+file)
// Bounded transitions of the independent guard itself. These are hashes of
// the protected source set only; never an installation digest or a grant ID.
const previousGuard = '2792523e32d7f480746c9aff0f886a40ead6e7536bc6ed0819853952673a436d'
const compatibleGuard = '8bdc1818f4008eccdf7febec01f690bbd4a7e01c9bfab33350c8924fd734e931'
const directGuard = '8268100897a526e3d762d32b8602f747c6c13a89d871432aa8b787d4f1d76579'
function guard(head) {
  const file='scripts/installation-grant.mjs'
  const tree=git('ls-tree','-r',head,'--',...guarded).split('\n').filter(line=>!line.endsWith('\t'+file))
  const policy=object(head,file).replace(/^const (previousGuard|compatibleGuard) = '[a-f0-9]{64}'$/gm,'const $1')
  const schema=object(head,'src/agent-bridge/protocol.ts').replace(/^export const connectorVersion = '\d+\.\d+\.\d+'$/m,'export const connectorVersion')
  return fingerprint([tree,policy,schema])
}
const lock='tools/inkchapter-mcp/package-lock.json'
function connector(head) {
  const pkg=JSON.parse(object(head,'tools/inkchapter-mcp/package.json'))
  const raw=object(head,lock),npm=JSON.parse(raw),version=pkg.version
  deny(connectorLine(version) && npm.version===version && npm.packages[''].version===version)
  pkg.version=npm.version=npm.packages[''].version=''
  return { version, dependencies:fingerprint([pkg,npm]),hashes:[digest(raw),digest(raw.replace(/\r?\n/g,'\r\n'))] }
}
export function checkBuildSource(record,w) {
  deny(!w.dirty && record.source.branch===w.branch && [record.head,w.head].every(head=>/^[0-9a-f]{40}$/.test(head)))
  try {
    git('merge-base','--is-ancestor',record.head,w.head)
    const before=guard(record.head),after=guard(w.head)
    deny(before===after || !!record.clientReceipt && (
      before===previousGuard && after===directGuard ||
      (before===previousGuard || before===directGuard) && after===compatibleGuard))
    const old=connector(record.head),next=connector(w.head)
    deny(next.version===w.versions.connectorVersion && next.hashes.includes(w.locks[lock]) && old.dependencies===next.dependencies)
    if (!record.clientReceipt) {
      git('diff','--quiet',record.head,w.head,'--','scripts','tools/inkchapter-mcp')
      return deny(origin(w)===record.source.origin && old.version===next.version)
    }
    deny(connectorLine(old.version)===connectorLine(next.version))
    // Recreate the original sealed fingerprint. Only the connector's own
    // patch metadata may vary; tool versions, other locks and protocol cannot.
    deny(old.hashes.some(hash=>origin({...w,locks:{...w.locks,[lock]:hash},
      versions:{...w.versions,connectorVersion:old.version}})===record.source.origin))
  } catch { deny(false) }
}


// A source receipt is subordinate to the original deployment and client revisions.
// It cannot select a destination, create an installation grant or change its scope.
const migrationPurpose='inkchapter-qa-protected-source/1'
const migrationKey=(binding,boundary)=>fingerprint([migrationPurpose,binding,boundary])
const parentId=(saved,record)=>fingerprint([saved.receipt,record.clientReceipt,saved.payload])
const migrations=()=>new ClientTrust(path.join(process.env.LOCALAPPDATA,'inkchapter-install-grants','ClientTrust'),installationProtection)

async function sourcePlan(jobId) {
  const {workspace}=await import('./development-workspace.mjs')
  const w=await workspace(), {record:build}=await checkedOutput(w,jobId)
  const vault=await store(), clients=new ClientTrust(path.join(process.env.LOCALAPPDATA,'InkChapter'))
  const rows=[]
  for (const receipt of vault.list()) {
    const saved=await vault.read(receipt.fingerprint),record=JSON.parse(saved.payload)
    if (record.purpose!==continuousPurpose || !record.clientReceipt) continue
    const {clientReceipt,config,instance,binding,key}=record
    const active=()=>vault.active(saved.receipt) && clients.active(clientReceipt) && !clients.paused(clientReceipt)
    const scope=installationScope(record,receipt.fingerprint,instance,await prove(instance,receipt.fingerprint),active)
    deny(key===clientReceipt.fingerprint && record.source.profile===await verifiedProfile(config) && record.allowRollback)
    const data=JSON.parse((await clients.document(key)).payload),[version,client]=JSON.parse(data.context)
    deny(version==='direct-v1' && ['codex','trae','dsh'].includes(client) && data.automation==='unattended-test' &&
      data.preset==='develop' && data.root===path.dirname(config) && data.launch.document===path.join(data.root,'Review.md') &&
      !rows.some(row=>row.client===client || row.key===key || row.binding!==binding || row.config!==config))
    rows.push({client,key,config,binding,record,parent:parentId(saved,record),check:scope.check})
  }
  deny(rows.length===3)
  rows.sort((a,b)=>a.client.localeCompare(b.client))
  const {config,binding}=rows[0],state=await manage({action:'open',config})
  deny(!state.recovery && state.verified && valid(state.previous) && state.rollbackAvailable)
  const rollback=await manage({action:'reviewRollback',config,revision:state.revision})
  const folder=path.dirname(config),file=path.join(folder,'checked-'+state.previous+'.json')
  const old=await checkedHistory(JSON.parse(readVerified(file,256,folder).toString('utf8')).jobId)
  deny(old.digest===state.previous && origin(old.source)===origin(w))
  for (const row of rows) checkBuildSource(row.record,old.source)
  const base=old.source.head,head=w.head,boundary=guard(head)
  git('merge-base','--is-ancestor',base,head)
  const files=git('diff','--no-renames','--name-only',base,head,'--').trim().split('\n')
  const session='src/agent-bridge/session.ts'
  deny(files.includes(session) && files.every(name=>[session,'src/agent-bridge/persistent-grant.test.ts',
    'scripts/installation-grant.mjs','scripts/qa-trust.mjs','scripts/setup-qa.mjs','scripts/verify-qa-trust.mjs',
    'tools/inkchapter-review/Program.cs'].includes(name)) && guard(base)!==boundary)
  const changes=files.map(name=>({name,before:digest(object(base,name)),after:digest(object(head,name))}))
  const plan={purpose:migrationPurpose,base,head,boundary,changes,binding,branch:w.branch,origin:origin(w),
    jobId,digest:build.digest,previous:state.previous,revision:state.revision,rollback:rollback.digest,
    parents:rows.map(({client,parent})=>({client,parent}))}
  const key=migrationKey(binding,boundary),storehouse=migrations()
  deny(!await storehouse.read(key))
  const current=()=>{
    for (const row of rows) row.check()
    return git('rev-parse','HEAD').trim()===head && git('branch','--show-current').trim()===w.branch &&
      !git('status','--porcelain=v1','--untracked-files=all').trim()
  }
  deny(current())
  return {plan,rows,key,storehouse,current,config}
}

// Only the independent desktop command can issue this single atomic batch receipt.
export async function migrateQaSource(jobId,checkOnly=false) {
  deny(typeof checkOnly==='boolean' && valid(jobId))
  const {reviewSource,transaction}=await import('./qa-trust.mjs')
  const {plan,rows,config}=await sourcePlan(jobId)
  const summary={head:plan.head,base:plan.base,boundary:plan.boundary,changes:plan.changes,
    digest:plan.digest,clients:rows.map(row=>row.client)}
  if (checkOnly) return {...summary,state:'REVIEW_REQUIRED'}
  reviewSource(rows,plan,config)
  const {plan:next,key,storehouse,current}=await sourcePlan(jobId)
  deny(fingerprint(plan)===fingerprint(next))
  return transaction(async undo=>{
    const payload=JSON.stringify(plan),receipt=await storehouse.save(key,payload,current)
    undo.push(()=>deny(storehouse.revoke(receipt)))
    deny((await storehouse.read(key))?.payload===payload && current())
    return {...summary,state:'SOURCE_REVIEWED'}
  })
}

// Resolve only a sealed source baseline. Retain the original policy for historical
// builds; both baselines go through the same unmodified source checks.
async function sourceVerifier(saved,record,checks) {
  if (!record.clientReceipt) return source=>checkBuildSource(record,source)
  const vault=migrations(),cache=new Map()
  return async source=>{
    deny(/^[a-f0-9]{40}$/.test(source.head))
    const boundary=guard(source.head),key=migrationKey(record.binding,boundary)
    if (!cache.has(key)) {
      const signed=await vault.read(key)
      let baseline=record
      if (signed) {
        const plan=JSON.parse(signed.payload)
        deny(plan.purpose===migrationPurpose && plan.binding===record.binding && plan.boundary===boundary &&
          plan.branch===record.source.branch && plan.parents.some(row=>row.parent===parentId(saved,record)) &&
          valid(plan.origin) && /^[a-f0-9]{40}$/.test(plan.head) && guard(plan.head)===boundary)
        git('merge-base','--is-ancestor',record.head,plan.head)
        checks.push(()=>vault.active(signed.receipt))
        baseline={...record,head:plan.head,source:{...record.source,origin:plan.origin}}
      }
      cache.set(key,baseline)
    }
    checkBuildSource(cache.get(key),source)
  }
}

// Resolve future builds only on the use side, never from caller-supplied hashes or paths.
async function bindContinuous(record,w,destination,verifySource) {
  deny(record.source.profile===await verifiedProfile(record.config))
  await verifySource(w)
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
    deny(historical.digest===digest)
    await verifySource(historical.source)
  }
  const builds=[]
  if (destination!=='rollback') {
    const {record:build}=await checkedOutput(w,destination)
    deny(build.source.head===w.head && origin(build.source)===origin(w))
    builds.push({jobId:destination,digest:build.digest})
    const file=path.join(path.dirname(record.config),'checked-'+build.digest+'.json')
    try {writeFileSync(file,JSON.stringify({jobId:destination}),{flag:'wx',mode:0o600})}
    catch (error) {
      if (error.code!=='EEXIST') throw error
      const saved=JSON.parse(readVerified(file,256,path.dirname(record.config)).toString('utf8'))
      const prior=await checkedHistory(saved.jobId)
      deny(prior.digest===build.digest)
      await verifySource(prior.source)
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
  const checks=[]
  const active=()=>checks.every(check=>check()) && vault.active(saved.receipt) && (!clients || (record.clientReceipt.fingerprint===key &&
    clients.active(record.clientReceipt) && !clients.paused(record.clientReceipt)))
  const scope=installationScope(record,grant,instance,key,active)
  if (record.purpose!==continuousPurpose) return scope
  const bound=await bindContinuous(record,w,destination,await sourceVerifier(saved,record,checks))
  scope.check()
  return installationScope(bound,grant,instance,key,active)
}
