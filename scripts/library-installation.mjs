/** Bounded, offline, whole-combination changes for an explicitly approved library. */
import path from 'node:path'
import { accessInstallation } from './installation-grant.mjs'
import { checkedOutput } from './development-candidate.mjs'
import { ensure, fingerprint, workspace } from './development-workspace.mjs'
import { applyReviewedBuild, manage, requireOffline, rollbackReviewed } from './module-manager.mjs'

async function prepare(w,grant,instance,destination) {
  const access = await accessInstallation(grant,instance)
  ensure(access.head === w.head && !w.dirty,'STALE_PLAN')
  const {config} = access
  const state = await manage({ action:'open',config })
  ensure(!state.recovery,'RECOVERY_REQUIRED')
  ensure(!state.previous || state.verified,'UNVERIFIED_INSTALLATION')
  const request = { config,revision:state.revision }
  let build,plan,digest
  if (destination === 'rollback') {
    plan = await manage({ ...request,action:'reviewRollback' })
    digest = plan.digest
  } else {
    const {dir,record} = await checkedOutput(w,destination)
    digest = record.digest
    access.allow(state.previous,destination,digest)
    plan = await manage({ ...request,action:'review',selected:record.requested,extension:record.extensions[0] })
    ensure(fingerprint(plan.all) === fingerprint(record.modules.map(m => m.id)) &&
      fingerprint(plan.extensions ?? []) === fingerprint(record.extensions),'STALE_PLAN')
    build = { folder:path.join(dir,'package'),digest,ids:plan.all }
  }
  access.allow(state.previous,destination,digest)
  const review = { grant,destination,digest,previous:state.previous ?? null,expires:access.expires,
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
  ensure(item.token === token,'STALE_PLAN')
  const { access,state,plan,build,review } = item
  const authorize = () => access.allow(state.previous,destination,review.digest)
  const offline = async () => {
    await requireOffline()
    const current = await workspace()
    ensure(!current.dirty && current.head === access.head,'STALE_PLAN')
    authorize()
  }
  await offline()
  const result = build ? await applyReviewedBuild(state,plan,build,offline,authorize) :
    await rollbackReviewed(access.config,state.revision,plan.token,offline,authorize)
  const after = await manage({ action:'open',config:access.config })
  ensure(after.verified && after.previous === result.digest && result.digest === review.digest,'READBACK_FAILED')
  return { grant,destination,digest:after.previous,revision:after.revision,installed:after.installed,verified:true,
    state:'INSTALLED_RESTART_REQUIRED',restartRequired:true,rollbackAvailable:after.rollbackAvailable }
}
