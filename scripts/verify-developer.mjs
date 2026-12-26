import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { manifest } from './architecture/capability-manifest.mjs'
import { compatible, locate, workspace } from './development-workspace.mjs'

const w = await workspace()
const libraryActions = []
for (const row of manifest.actions) {
  const resolved = await locate(w,row.id)
  assert.ok(resolved.files.includes(row.service))
  assert.ok(resolved.entry.endsWith('.ts'))
  assert.equal(resolved.action.status,row.status)
  assert.deepEqual(resolved.action.tests,row.tests)
  if (row.approvedLibrary) {
    libraryActions.push(row.id)
    const route = row.approvedLibrary
    assert.equal(row.status,'CALLABLE')
    assert.equal(row.tool,null)
    assert.equal(row.transport.protocol,'local-cli/1')
    assert.equal(row.transport.command,'library_apply')
    assert.equal(route.preview.command,'library_plan')
    assert.equal(route.target,'approved-library')
    assert.ok(row.permissions.includes(route.authority) && resolved.files.includes(route.policy))
    assert.equal(row.permissions.includes('allowRollback'),row.id === 'module.rollback')
    assert.equal(route.fixed?.destination === 'rollback',row.id === 'module.rollback')
    assert.deepEqual(row.inputSchema.required,['grant','instance','destination','token'])
    assert.equal(row.inputSchema.additionalProperties,false)
    assert.ok(row.outputSchema.required.includes('verified'))
  }
  if (row.local) {
    assert.ok(resolved.files.includes(row.local.service) && resolved.files.includes(row.local.entry))
    assert.equal(row.local.target,'isolated-profile')
    assert.equal(row.local.apply.inputSchema.additionalProperties,false)
    assert.ok(row.local.apply.args.includes('token'))
    assert.ok(!row.local.apply.args.includes('config'))
  }
}
assert.deepEqual(libraryActions.sort(),['module.install','module.remove','module.rollback','module.update'])
const fold = await locate(w,'code.fold.set')
assert.ok(fold.files.includes('src/modules/code-fold-entry.ts'))
assert.ok(fold.files.includes('src/document-utilities/code-fence-toolbar.ts'))
assert.ok(fold.files.includes('src/main.ts'))
assert.ok(fold.settings.includes('ui.codeBlockPreviewLines'))
await assert.rejects(locate(w,'unknown.operation'),/CAPABILITY_UNAVAILABLE/)
const args = [w.plugin.minAppVersion,w.plugin.minCoreVersion,w.versions.connectorVersion,w.versions.protocol]
if (process.platform === 'win32') {
  assert.ok(compatible(w,...args).compatible)
  const patch=args[2].replace(/\d+$/,n=>String(Number(n)+1))
  assert.ok(compatible(w,args[0],args[1],patch,args[3]).compatible)
}
for (const i of [0,1,2,3]) {
  const bad = [...args]
  bad[i] = '0.0.0'
  assert.throws(() => compatible(w,...bad),/VERSION_INCOMPATIBLE/)
}
const profile = 'qa-' + '0'.repeat(36), digest = '0'.repeat(64)
const rejected = [['preview_migration','outside'],['restore_migration',profile,'unsafe'],['authorize'],['issueAuthority'],['library_plan',digest,'fake',digest],
  ['library_plan',digest,'1'.repeat(32),'file.exe'],['library_apply',digest,'1'.repeat(32),'rollback','bad'],
  ['switch_plan',profile,'uninstall','headings'],['switch_apply',profile,'disable','headings','x'],
  ['module_plan',profile,'install','bad.name',digest],['module_plan',profile,'execute','headings',digest],
  ['constructor'],['workspace_info','extra'],['resolve_capability','../package.json'],
  ['profile_status','qa-fake'],['stage_candidate','..','qa-123'],['job_status','invalid'],['run','node'],['activate_candidate','cmd'],
  ['module_plan','qa-not-a-profile','install','headings','../../candidate'],['module_apply','x','install','navigation','123','none']]
for (const input of rejected) {
  const child = spawnSync(process.execPath,['scripts/developer.mjs',...input],{ encoding: 'utf8', windowsHide: true, timeout: 15000 })
  assert.equal(child.status,1)
  const result = JSON.parse(child.stdout)
  assert.equal(result.code,'INVALID_REQUEST')
  assert.equal(result.decision,'DENY')
  if (input[0].startsWith('library_')) assert.equal(result.target,'approved-library')
  assert.ok(!child.stdout.includes(w.root) && !child.stderr)
}
console.log(JSON.stringify({ located: manifest.actions.length, rejectedInputs: rejected.length, incompatible: 4 }))
