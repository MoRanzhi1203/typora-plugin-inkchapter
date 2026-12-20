/** Local terminal only. This dispatch table is deliberately separate from the MCP tool surface. */
import { randomUUID } from 'node:crypto'
import { checkProject, template } from './extension.mjs'
import { workspace, compatible, locate, ensure } from './development-workspace.mjs'

import { buildCandidate, verifyCandidate, jobStatus, newProfile, profileStatus, stageCandidate,
  activate, previewRollback, rollback, recover, planModule, applyModule, planSwitch, applySwitch } from './development-candidate.mjs'

const commands = {
  build_candidate: [1,buildCandidate], verify_candidate: [1,verifyCandidate], job_status: [1,jobStatus],
  switch_plan: [3,planSwitch], switch_apply: [4,applySwitch],
  module_plan: [4,planModule], module_apply: [5,applyModule],
  new_profile: [0,newProfile], profile_status: [1,profileStatus], stage_candidate: [2,stageCandidate],
  activate_candidate: [3,activate], preview_rollback: [1,previewRollback], rollback_candidate: [3,rollback], recover: [2,recover],
  workspace_info: [0, async w => ({ ...w, commands: Object.keys(commands) })],
  resolve_capability: [1,locate],
  check_compatibility: [4,compatible],
  extension_template: [1,(_,id) => template(id)],
  check_extension: [1,(_,id) => checkProject(id)],
}

const [name,...args] = process.argv.slice(2)
const envelope = { requestId: randomUUID(), capabilityId: Object.hasOwn(commands,name) ? 'dev.' + name : 'dev', version: 1, target: 'local-workspace' }
try {
  ensure(Object.hasOwn(commands,name))
  const [arity,run] = commands[name]
  ensure(args.length === arity && args.every(a => a.length <= 512 && /^[a-zA-Z0-9][a-zA-Z0-9.,-]*$/.test(a)))
  const result = await run(await workspace(),...args)
  console.log(JSON.stringify({ ...envelope, status: 'OK', result }))
} catch (error) {
  const code = error.installerCode === 'PROFILE_REGISTRY_UNREADABLE' ? error.installerCode :
    /^[A-Z][A-Z0-9_]{2,63}$/.test(error.message) ? error.message :
    error.code === 'ENOENT' ? 'DEVELOPMENT_WORKSPACE_UNAVAILABLE' : 'TASK_FAILED'
  console.log(JSON.stringify({ ...envelope, status: 'FAILED', code }))
  process.exitCode = 1
}
