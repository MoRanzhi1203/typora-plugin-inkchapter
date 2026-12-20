/** Shared by local command dispatch and the public capability inventory. No path,
 * executable, shell fragment, settings object or dependency graph is a valid argument. */
import { planSwitch, applySwitch, planModule, applyModule, stageCandidate, activate,
  previewRollback, rollback, recover, profileStatus, previewMigration, recoverMigration } from './development-candidate.mjs'

import { libraryPlan, libraryApply } from './library-installation.mjs'

const profile = { type:'string',pattern:'^qa-[a-f0-9-]{36}$' }
const digest = { type:'string',pattern:'^[a-f0-9]{64}$' }
const library = { grant:digest, instance:{type:'string',pattern:'^[a-f0-9]{32}$'},
  destination:{type:'string',pattern:'^(?:[a-f0-9]{64}|rollback)$'} }
const moduleId = { type:'string',pattern:'^[a-z][a-z0-9-]{0,95}$' }
const change = { profile,operation:{ type:'string',enum:['install','uninstall','update'] },moduleId,jobId:digest }
const toggle = { profile,operation:{ type:'string',enum:['enable','disable'] },moduleId }
const fields = types => ({ type:'object', required:Object.keys(types), properties:Object.fromEntries(
  Object.entries(types).map(([k,type]) => [k,{type}])) })
const review = { profile:'string',token:'string',digest:'string',revision:'string' }
const applied = { profile:'string',digest:'string',state:'string',installed:'array',verified:'boolean' }
const command = (run,properties,output) => ({ run,args:Object.keys(properties),
  inputSchema:{type:'object',properties,required:Object.keys(properties),additionalProperties:false},outputSchema:fields(output) })
export const moduleCommands = {
  library_plan: command(libraryPlan,library,{grant:'string',destination:'string',digest:'string',revision:'string',token:'string',
    installed:'array',nextModules:'array',updates:'array',added:'array',removed:'array',
    installOrder:'array',stopOrder:'array',expires:'integer',restartRequired:'boolean'}),
  library_apply: command(libraryApply,{...library,token:digest},{grant:'string',destination:'string',digest:'string',
    revision:'string',installed:'array',state:'string',verified:'boolean'}),
  switch_plan: command(planSwitch,toggle,{...review,steps:'array',restartRequired:'boolean'}),
  switch_apply: command(applySwitch,{...toggle,token:digest},{...review,steps:'array',state:'string'}),
  module_plan: command(planModule,change,{...review,installOrder:'array',stopOrder:'array',added:'array',removed:'array',updates:'array'}),
  module_apply: command(applyModule,{...change,token:digest},{...applied,diskState:'string',operation:'string'}),
  stage_candidate: command(stageCandidate,{jobId:digest,profile},{...review,added:'array',removed:'array'}),
  activate_candidate: command(activate,{jobId:digest,profile,token:digest},applied),
  preview_migration: command(previewMigration,{profile},{profile:'string',digest:'string',token:'string'}),
  restore_migration: command(recoverMigration,{profile,token:digest},{profile:'string',state:'string',restartRequired:'boolean'}),
  preview_rollback: command(previewRollback,{profile},{...review,all:'array'}),
  rollback_candidate: command(rollback,{profile,revision:digest,token:digest},applied),
  recover: command(recover,{profile,token:digest},{restored:['string','null'],restartRequired:'boolean'}),
  profile_status: command(profileStatus,{profile},{profile:'string'}),
}
export const localCommands = Object.fromEntries(Object.entries(moduleCommands).map(([name,c]) => [name,[c.args.length,c.run]]))
export function validModuleArgs(name,values) {
  if (!Object.hasOwn(moduleCommands,name)) return true
  const {args,inputSchema} = moduleCommands[name]
  return values.length === args.length && args.every((key,i) => {
    const field = inputSchema.properties[key], value = values[i]
    return typeof value === 'string' && (field.enum ? field.enum.includes(value) : new RegExp(field.pattern).test(value))
  })
}
