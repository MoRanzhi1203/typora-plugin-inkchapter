/** Local developer tools run under the workspace owner's terminal authority, never through a document RPC. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { protocol, connectorLine, connectorVersion } from '../src/agent-bridge/protocol.ts'
import { SETTINGS_SCHEMA_VERSION } from '../src/core/settings-schema.ts'
import { requireModuleHost } from '../src/core/module-version.ts'
import { extensionId } from '../src/core/rule-extension.ts'
import { canonical, exists, regularBytes } from './installation-journal.mjs'
import { checkProject } from './extension.mjs'

export const root = path.resolve(fileURLToPath(new URL('../',import.meta.url)))
export const digest = bytes => createHash('sha256').update(bytes).digest('hex')
export const fingerprint = data => digest(JSON.stringify(data))
export function ensure(condition,code = 'INVALID_REQUEST') { if (!condition) throw Error(code) }
const git = (...args) => execFileSync('git',args,{ cwd: root, encoding: 'utf8', windowsHide: true, timeout: 10000,
  maxBuffer: 4 << 20, stdio: ['ignore','pipe','pipe'] }).trim()
const local = file => regularBytes(path.join(root,file),4 << 20)
const load = async file => JSON.parse(await local(file))

export async function directory(parent,name,create = false) {
  await canonical(parent)
  ensure(/^[a-z0-9][a-z0-9-]{0,80}$/.test(name))
  const dir = path.join(parent,name)
  if (create && !await exists(dir)) await mkdir(dir)
  await canonical(dir)
  return dir
}
export async function storage(kind,create = false) {
  const output = await directory(root,'artifacts',create)
  return directory(await directory(output,'development',create),kind,create)
}
export async function workspace() {
  await canonical(root)
  ensure(await realpath(process.cwd()) === root && path.resolve(git('rev-parse','--show-toplevel')) === root,'DEVELOPMENT_WORKSPACE_UNAVAILABLE')
  const [plugin,project,connector,catalog,pnpm,npm] = await Promise.all([
    load('src/manifest.json'),load('package.json'),load('tools/inkchapter-mcp/package.json'),load('src/modules/catalog.json'),
    local('pnpm-lock.yaml'),local('tools/inkchapter-mcp/package-lock.json')])
  ensure(connectorVersion === connector.version,'VERSION_INCOMPATIBLE')
  const head = git('rev-parse','HEAD'), branch = git('branch','--show-current')
  const dirty = !!git('status','--porcelain=v1','--untracked-files=all')
  return { root, branch, head, dirty, plugin, catalog, versions: { protocol, connectorVersion, settings: SETTINGS_SCHEMA_VERSION,
    sdk: 1, core: '1', node: process.version, packageManager: project.packageManager },
    locks: { 'pnpm-lock.yaml': digest(pnpm), 'tools/inkchapter-mcp/package-lock.json': digest(npm) },
    output: 'artifacts/development', target: 'isolated-profile', publication: false }
}
export function compatible(w,typora,framework,bridge,wire) {
  try { requireModuleHost(w.plugin,process.platform,typora,framework) } catch { throw Error('VERSION_INCOMPATIBLE') }
  ensure(connectorLine(bridge) && connectorLine(bridge) === connectorLine(connectorVersion) && wire === protocol,'VERSION_INCOMPATIBLE')
  return { typora, framework, bridge, wire, compatible: true }
}
let tracked
export async function locate(w,id) {
  let action, spec
  const prefix = id.split('.')[0]
  if (extensionId(prefix)) {
    const project = await checkProject(prefix)
    action = project.actions.find(row => row.id === id)
    spec = project.module
  } else {
    const { manifest } = await import('./architecture/capability-manifest.mjs')
    action = manifest.actions.find(row => row.id === id)
    spec = w.catalog.find(item => item.id === action?.moduleId)
  }
  ensure(action,'CAPABILITY_UNAVAILABLE')
  const extension = extensionId(prefix)
  const entry = extension ? action.ui : spec?.resources.find(file => file.endsWith('-entry.ts')) ?? 'src/modules/package-host.ts'
  tracked ??= new Set(git('ls-files','--','src','scripts').split('\n'))
  const tests = action.tests.map(file => file === 'tests/cases.json' && extension ? 'artifacts/extensions/' + prefix + '/' + file : file)
  const localTools = action.local ? [action.local.entry,action.local.service,'scripts/module-commands.mjs','scripts/development-candidate.mjs'] : []
  if (action.approvedLibrary) localTools.push(action.approvedLibrary.policy,'scripts/module-installation.mjs','scripts/installation-journal.mjs')
  const files = [...new Set([entry,action.service,...localTools,...(spec?.resources ?? []),...tests,...(extension ? [] : action.ui.map(item => item.file))])]
  for (const file of files) {
    ensure(tracked.has(file) || extension && file === 'artifacts/extensions/' + prefix + '/tests/cases.json','DEVELOPMENT_WORKSPACE_UNAVAILABLE')
    await local(file)
  }
  return { head: w.head, dirty: w.dirty, entry, files, settings: spec?.settings ?? [], assembly: extension ? { selection: entry } : { full: 'src/main.ts', selection: entry },
    action: { ...action, tests } }
}
