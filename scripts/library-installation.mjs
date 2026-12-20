/** Bounded, offline, whole-combination changes for an explicitly approved library. */
import path from 'node:path'
import { recoverInstallation } from './module-installation.mjs'
import { accessInstallation } from './installation-grant.mjs'
import { checkedOutput } from './development-candidate.mjs'
import { ensure, fingerprint, workspace } from './development-workspace.mjs'
import { applyReviewedBuild, manage, requireOffline, rollbackReviewed } from './module-manager.mjs'

async function prepare(w,grant,instance,destination) {
  const access = await accessInstallation(grant,instance,w,destination)
  ensure(access.head === w.head && !w.dirty,'STALE_PLAN')
  return reviewLibraryChange(access,destination,async () => {
    const {dir,record} = await checkedOutput(w,destination)
    return { folder:path.join(dir,'package'),record }
  })
}

// Internal transaction boundary. The dispatcher only exposes libraryPlan/Apply.
export async function reviewLibraryChange(access,destination,load) {
  access.select(destination)
  const {config,grant,instance} = access
  const state = await manage({ action:'open',config })
  ensure(!state.recovery,'RECOVERY_REQUIRED')
  ensure(!state.previous || state.verified,'UNVERIFIED_INSTALLATION')
  const request = { config,revision:state.revision }
  let build,plan,digest,nextModules
  if (destination === 'rollback') {
    ensure(state.rollbackAvailable,'NO_RECOVERY_POINT')
    plan = await manage({ ...request,action:'reviewRollback' })
    nextModules = plan.modules
    digest = plan.digest
  } else {
    const {folder,record} = await load()
    nextModules = record.modules
    digest = record.digest
    access.allow(state.previous,destination,digest)
    plan = await manage({ ...request,action:'review',selected:record.requested,extension:record.extensions[0] })
    ensure(fingerprint(plan.all) === fingerprint(record.modules.map(m => m.id)) &&
      fingerprint(plan.extensions ?? []) === fingerprint(record.extensions),'STALE_PLAN')
    build = { folder,digest,ids:plan.all }
  }
  access.allow(state.previous,destination,digest)
  ensure(digest !== state.previous,'PACKAGE_UNCHANGED')
  const versions = new Map(state.installed.map(m => [m.id,m.version]))
  const updates = nextModules.filter(m => versions.has(m.id) && versions.get(m.id) !== m.version)
    .map(m => ({ id:m.id,from:versions.get(m.id),to:m.version }))
  const review = { nextModules,updates,grant,destination,digest,previous:state.previous ?? null,expires:access.expires,
    installed:state.installed,
    revision:state.revision,requested:plan.requested,automatic:plan.automatic,added:plan.added,removed:plan.removed,
    stopOrder:state.installed.map(m => m.id).reverse(),installOrder:plan.all,rollbackPoint:state.verified ? state.previous : null,
    state:'UPDATE_PENDING',restartRequired:true,settings:'PRESERVE',documents:'UNTOUCHED' }
  return { access,state,plan,build,review,token:fingerprint([review,plan.token,instance]) }
}
export async function libraryPlan(w,grant,instance,destination) {
  const {review,token} = await prepare(w,grant,instance,destination)
  return { ...review,token }
}
export async function libraryApply(w,grant,instance,destination,token) {
  const item = await prepare(w,grant,instance,destination)
  return commitLibraryChange(item,token,async () => {
    await requireOffline()
    const current = await workspace()
    ensure(!current.dirty && current.head === item.access.head,'STALE_PLAN')
  })
}

export async function finishRecovery(access,previous,candidate,token,offline) {
  const {config}=access
  const {recovery}=await manage({action:'open',config})
  ensure(previous && recovery?.token===token && recovery.previous===previous && recovery.candidate===candidate,'RECOVERY_REQUIRED')
  const result=await recoverInstallation(config,token,async()=>{
    await offline()
    access.allow(previous,'rollback',previous)
  })
  const after=await manage({action:'open',config})
  ensure(result.restored===previous && after.verified && after.previous===previous,'RECOVERY_REQUIRED')
}

export async function commitLibraryChange(item,token,checkOffline) {
  ensure(item.token === token,'STALE_PLAN')
  const { access,state,plan,build,review } = item
  const {grant,destination} = review
  const authorize = () => access.allow(state.previous,destination,review.digest)
  const offline = async () => {
    await checkOffline(access.config)
    authorize()
  }
  await offline()
  let result
  try {
    result = build ? await applyReviewedBuild(state,plan,build,offline,authorize) :
      await rollbackReviewed(access.config,state.revision,plan.token,offline,authorize)
  } catch (error) {
    // The primary transaction already tried to unwind. Only finish its own
    // interrupted journal, never another install or an unconfirmed startup.
    if (!build || !state.verified || !state.previous || !error.recoveryToken) throw error
    await finishRecovery(access,state.previous,review.digest,error.recoveryToken,offline)
    throw Error('INSTALLATION_ROLLED_BACK')
  }
  const after = await manage({ action:'open',config:access.config })
  ensure(after.verified && after.previous === result.digest && result.digest === review.digest &&
    fingerprint(after.installed) === fingerprint(review.nextModules),'READBACK_FAILED')
  return { grant,destination,digest:after.previous,revision:after.revision,installed:after.installed,verified:true,
    state:'INSTALLED_RESTART_REQUIRED',restartRequired:true,rollbackAvailable:after.rollbackAvailable }
}
