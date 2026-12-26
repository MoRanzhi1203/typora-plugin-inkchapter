/** Local terminal only. This dispatch table is deliberately separate from the MCP tool surface. */
import { decision } from '../src/agent-bridge/protocol.ts'
import { randomUUID } from 'node:crypto'
import { checkProject, template } from './extension.mjs'
import { workspace, compatible, locate, ensure } from './development-workspace.mjs'

import { buildCandidate, verifyCandidate, jobStatus, newProfile } from './development-candidate.mjs'
import { localCommands, validModuleArgs } from './module-commands.mjs'

const commands = {
  build_candidate: [1,buildCandidate], verify_candidate: [1,verifyCandidate], job_status: [1,jobStatus],
  ...localCommands, new_profile:[0,newProfile],
  workspace_info: [0, async w => ({ ...w, commands: Object.keys(commands) })],
  resolve_capability: [1,locate],
  check_compatibility: [4,compatible],
  extension_template: [1,(_,id) => template(id)],
  check_extension: [1,(_,id) => checkProject(id)],
}

const [name,...args] = process.argv.slice(2)
const envelope = { requestId: randomUUID(), capabilityId: Object.hasOwn(commands,name) ? 'dev.' + name : 'dev', version: 1,
  target: name === 'library_plan' || name === 'library_apply' ? 'approved-library' : 'local-workspace' }
try {
  ensure(Object.hasOwn(commands,name))
  const [arity,run] = commands[name]
  ensure(args.length === arity && validModuleArgs(name,args) && args.every(a => a.length <= 512 && /^[a-zA-Z0-9][a-zA-Z0-9.,-]*$/.test(a)))
  const result = await run(await workspace(),...args)
  console.log(JSON.stringify({ ...envelope, status: 'OK', decision:decision(), result }))
} catch (error) {
  const code = ['HOST_RUNNING','PROFILE_REGISTRY_UNREADABLE'].includes(error.installerCode) ? error.installerCode :
    /^[A-Z][A-Z0-9_]{2,63}$/.test(error.message) ? error.message :
    error.code === 'ENOENT' ? 'DEVELOPMENT_WORKSPACE_UNAVAILABLE' : 'TASK_FAILED'
  console.log(JSON.stringify({ ...envelope, status: 'FAILED', decision:decision(code), code }))
  process.exitCode = 1
}
