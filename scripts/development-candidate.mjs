import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { buildSelection } from './build-modules.mjs'
import { checkProject } from './extension.mjs'
import { inspectPackage } from './module-installation.mjs'
import { canonical, exists, regularBytes } from './installation-journal.mjs'
import { manage, moduleTransition, switchInstalled } from './module-manager.mjs'
import { directory, ensure, fingerprint, root, storage, workspace } from './development-workspace.mjs'
import { extensionId } from '../src/core/rule-extension.ts'

const save = (dir,name,value) => writeFile(path.join(dir,name),JSON.stringify(value,null,2) + '\n',{ flag: 'wx', flush: true })
const load = async (dir,name) => JSON.parse(await regularBytes(path.join(dir,name),2 << 20))
const same = (a,b) => ensure(fingerprint(a) === fingerprint(b),'STALE_PLAN')
const id = key => ensure(typeof key === 'string' && /^[a-f0-9]{64}$/.test(key))
function source(w) {
  ensure(!w.dirty && w.branch && !['main','master'].includes(w.branch),'CLEAN_DEVELOPMENT_BRANCH_REQUIRED')
  return { head: w.head, branch: w.branch, plugin: w.plugin, versions: w.versions, locks: w.locks }
}
async function definitions(w,selected) {
  ensure(Array.isArray(selected) && selected.length <= w.catalog.length + 1 && new Set(selected).size === selected.length)
  const extensions = selected.filter(extensionId)
  ensure(extensions.length <= 1 && selected.every(key => extensionId(key) || w.catalog.some(m => m.id === key)))
  const project = extensions.length ? await checkProject(extensions[0]) : null
  return project ? [project.spec] : []
}
async function output(jobId) {
  id(jobId)
  const dir = await directory(await storage('builds'),jobId)
  const record = await load(dir,'candidate.json')
  same(fingerprint(record),jobId)
  const folder = await directory(dir,'package')
  const { index } = await inspectPackage(folder,record.digest)
  same(record.resources,index.resources)
  same(record.requested,index.requested)
  same(record.modules,index.modules.map(({ id,version }) => ({ id,version })))
  same(record.extensions,index.extensions ?? [])
  return { dir, record }
}
async function current(w,jobId) {
  const { dir, record } = await output(jobId)
  same(source(w),record.source)
  same(await definitions(w,record.requested),record.extensions)
  return { dir, record }
}
export async function buildCandidate(w,selection) {
  const identity = source(w)
  const requested = selection === 'core' ? [] : selection.split(',').sort()
  const extensions = await definitions(w,requested)
  const built = await buildSelection(requested,extensions)
  const { index, data } = await inspectPackage(built.folder,built.digest)
  same(source(await workspace()),identity)
  same(await definitions(w,requested),extensions)
  const record = { schema: 1, run: randomUUID(), source: identity, requested, extensions, digest: built.digest,
    resources: index.resources, modules: index.modules.map(({ id,version }) => ({ id,version })),
    command: ['dev','build_candidate',selection] }
  const jobId = fingerprint(record)
  const dir = path.join(await storage('builds',true),jobId)
  await mkdir(dir)
  const folder = await directory(dir,'package',true)
  for (const [file,bytes] of data) await writeFile(path.join(folder,file),bytes,{ flag: 'wx', flush: true })
  await inspectPackage(folder,record.digest)
  await save(dir,'candidate.json',record)
  return { jobId, digest: built.digest, head: identity.head, modules: record.modules, state: 'BUILT' }
}

const checks = [
  ['node_modules/typescript/bin/tsc','--noEmit','-p','tsconfig.json'],
  ['scripts/test-scope.mjs','src/agent-bridge','src/modules','src/core','src/document-utilities/content-block-toolbar-controller.test.ts','--maxWorkers=4','--silent'],
  ['scripts/architecture/audit-dependencies.mjs','--check'],
  ['scripts/docs/verify-docs.mjs'],
]
const receipt = jobId => ({ jobId, checks, state: 'CHECKED' })
export async function verifyCandidate(w,jobId) {
  const { dir,record } = await current(w,jobId)
  if (await exists(path.join(dir,'checks.json'))) {
    same(await load(dir,'checks.json'),receipt(jobId))
    return receipt(jobId)
  }
  for (const [i,args] of checks.entries()) {
    try {
      execFileSync(process.execPath,args,{ cwd: root, windowsHide: true, timeout: 300000, stdio: ['ignore',2,2] })
    } catch { throw Error('CHECK_FAILED_' + (i+1)) }
  }
  const rebuilt = await buildSelection(record.requested,record.extensions)
  same(rebuilt.digest,record.digest)
  await current(await workspace(),jobId)
  await save(dir,'checks.json',receipt(jobId))
  return receipt(jobId)
}
export async function jobStatus(w,jobId) {
  const { dir,record } = await output(jobId)
  const checked = !!await exists(path.join(dir,'checks.json'))
  if (checked) same(await load(dir,'checks.json'),receipt(jobId))
  return { jobId, state: checked ? 'CHECKED' : 'BUILT', head: record.source.head, digest: record.digest,
    sameCommit: !w.dirty && w.head === record.source.head, modules: record.modules }
}

// No target-path parameter. Only previously created profiles inside this checkout can be switched.
export async function newProfile(w) {
  const profile = 'qa-' + randomUUID()
  const dir = path.join(await storage('profiles',true),profile)
  await mkdir(dir)
  const config = path.join(dir,'.typora')
  await mkdir(config)
  await directory(config,'plugins',true)
  await save(config,'plugins.json',{ [w.plugin.id]: true })
  await save(config,'core.json',{})
  await save(dir,'profile.json',{ profile, schema: 1, workspace: fingerprint(root) })
  await writeFile(path.join(dir,'Review.md'),'# Review\n\n关于人工智慧。\n\nA colour and coloured.\n\n~~~js\n' +
    Array.from({ length: 24 },(_,i) => 'const line' + i + ' = ' + i).join('\n') + '\n~~~\n',{ flag: 'wx' })
  return { profile, dir, config }
}
export async function profilePath(profile) {
  ensure(/^qa-[a-f0-9-]{36}$/.test(profile))
  const dir = await directory(await storage('profiles'),profile)
  same(await load(dir,'profile.json'),{ profile, schema: 1, workspace: fingerprint(root) })
  const config = path.join(dir,'.typora')
  await canonical(config)
  return config
}
export async function planSwitch(_,profile,operation,moduleId) {
  const plan = await switchInstalled(await profilePath(profile),moduleId,operation)
  return { profile,...plan }
}
export async function applySwitch(_,profile,operation,moduleId,token) {
  id(token)
  const result = await switchInstalled(await profilePath(profile),moduleId,operation,token)
  return { profile,...result }
}
export async function profileStatus(_,profile) {
  const config = await profilePath(profile)
  const result = await manage({ config, action: 'open' })
  if (result.recovery) return { profile, recovery: result.recovery }
  const { revision, installed, requested, previous, enabled, rollbackAvailable, verified } = result
  return { profile, revision, installed, requested, digest: previous ?? null, enabled, verified, rollbackAvailable,
    startup:result.startup,protectedRollback:result.protectedRollback,migrationBackup:result.migrationBackup }
}
// Historical verification is only for the installed/rollback digest; a new deployment
// still requires checkedOutput against the current clean workspace and extension set.
export async function checkedHistory(jobId) {
  const {dir,record}=await output(jobId)
  same(await load(dir,'checks.json'),receipt(jobId))
  return record
}
export async function checkedOutput(w,jobId) {
  const { dir,record } = await current(w,jobId)
  ensure(await exists(path.join(dir,'checks.json')),'CHECK_REQUIRED')
  same(await load(dir,'checks.json'),receipt(jobId))
  return { dir,record }
}
async function prepare(w,jobId,profile) {
  const { dir,record } = await checkedOutput(w,jobId)
  const config = await profilePath(profile)
  const state = await manage({ config, action: 'open' })
  ensure(!state.recovery,'RECOVERY_REQUIRED')
  const request = { config, revision: state.revision, selected: record.requested, extension: record.extensions[0] }
  const plan = await manage({ ...request, action: 'review' })
  same(plan.all,record.modules.map(m => m.id))
  same(plan.extensions ?? [],record.extensions)
  const stage = { jobId, profile, digest: record.digest, revision: state.revision, plan: plan.token }
  const token = fingerprint(stage)
  return { dir, request, plan, stage, token, state }
}
export async function stageCandidate(w,jobId,profile) {
  const { dir, plan, stage, token } = await prepare(w,jobId,profile)
  const file = token + '.stage.json'
  if (!await exists(path.join(dir,file))) await save(dir,file,stage)
  same(await load(dir,file),stage)
  return { ...stage, token, added: plan.added, removed: plan.removed, automatic: plan.automatic, state: 'STAGED' }
}
export async function activate(w,jobId,profile,token) {
  id(token)
  const item = await prepare(w,jobId,profile)
  same(token,item.token)
  same(await load(item.dir,token + '.stage.json'),item.stage)
  const result = await manage({ ...item.request, action: 'apply', token: item.plan.token },async build => {
    same(item.stage.digest,build.digest)
    await current(await workspace(),jobId)
    same(await profilePath(profile),item.request.config)
  })
  const status = await profileStatus(w,profile)
  ensure(result.digest === status.digest && result.digest === item.stage.digest,'READBACK_FAILED')
  return { jobId, ...status, state: 'INSTALLED_RESTART_REQUIRED' }
}
// The client selects an intent and an already checked local build, never a graph,
// package directory or profile path. Recompute both the intent and the stage on apply.
async function transition(w,profile,operation,moduleId,jobId) {
  const item = await prepare(w,jobId,profile)
  const { state, plan, stage } = item
  ensure(!state.previous || state.verified,'UNVERIFIED_INSTALLATION')
  const impact = moduleTransition(state,plan,operation,moduleId)
  const review = { ...stage, ...impact, head:w.head, state:'UPDATE_PENDING' }
  return { item, review, token:fingerprint(review) }
}
export async function planModule(w,profile,operation,moduleId,jobId) {
  const { item,review,token } = await transition(w,profile,operation,moduleId,jobId)
  const file = token + '.module.json'
  if (!await exists(path.join(item.dir,file))) await save(item.dir,file,review)
  same(await load(item.dir,file),review)
  return { ...review, token }
}
export async function applyModule(w,profile,operation,moduleId,jobId,token) {
  id(token)
  const current = await transition(w,profile,operation,moduleId,jobId)
  same(token,current.token)
  same(await load(current.item.dir,token + '.module.json'),current.review)
  const staged = await stageCandidate(w,jobId,profile)
  same(staged.token,current.item.token)
  const after = await activate(w,jobId,profile,staged.token)
  same(after.installed.map(m => m.id),current.review.installOrder)
  ensure(after.verified,'READBACK_FAILED')
  return { ...after, operation, moduleId, restartRequired:true,
    diskState:operation === 'uninstall' ? 'UNINSTALLED' : 'RESTART_REQUIRED' }
}
export async function previewMigration(_,profile) {
  return { profile,...await manage({action:'previewMigration',config:await profilePath(profile)}) }
}
export async function recoverMigration(_,profile,token) {
  id(token)
  return { profile,...await manage({action:'restoreMigration',config:await profilePath(profile),token}) }
}
export async function previewRollback(_,profile) {
  const config = await profilePath(profile)
  const { revision,recovery } = await manage({ action: 'open',config })
  ensure(!recovery,'RECOVERY_REQUIRED')
  const { token, digest, all } = await manage({ action: 'reviewRollback',config,revision })
  return { profile, revision, token, digest, all }
}
export async function rollback(w,profile,revision,token) {
  id(revision); id(token)
  const config = await profilePath(profile)
  const result = await manage({ action: 'rollback', config, revision, token })
  const status = await profileStatus(w,profile)
  ensure(result.digest === status.digest,'READBACK_FAILED')
  return { ...status, state: 'RESTORED_RESTART_REQUIRED' }
}
export async function recover(_,profile,token) {
  id(token)
  return manage({ action: 'recover', config: await profilePath(profile), token })
}
