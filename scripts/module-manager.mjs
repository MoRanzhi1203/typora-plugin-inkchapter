/** Local desktop installer. The UI can supply a target and module IDs, never code or a package path. */
import { backupMigration, restoreMigration } from './settings-migration.mjs'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { ruleSpec } from '../src/core/rule-extension.ts'
import { selectedRules, ruleReceipt } from './rule-packages.mjs'
import { meetsVersion } from '../src/core/module-version.ts'
import { moduleImpact, resolveModules } from '../src/core/module-runtime.ts'
import { commitSettings } from '../src/infrastructure/settings-transaction.ts'
import { sampleDisk } from '../src/infrastructure/document-version-io.ts'
import { SETTINGS_SCHEMA_VERSION } from '../src/core/settings-schema.ts'
import { regularBytes, withInstaller } from './installation-journal.mjs'
import { inspectPackage, installSelection, recoveryStatus, recoverInstallation } from './module-installation.mjs'

const catalog = JSON.parse(await readFile(new URL('../src/modules/catalog.json', import.meta.url), 'utf8'))
const manifest = JSON.parse(await readFile(new URL('../src/manifest.json', import.meta.url), 'utf8'))
const sha = data => createHash('sha256').update(data).digest('hex')
const digest = value => sha(JSON.stringify(value))
const isObject = x => x && typeof x === 'object' && !Array.isArray(x)
const stat = file => lstat(file).catch(e => { if (e.code !== 'ENOENT') throw e })
async function regular(file, directory = false) {
  const entry = await lstat(file)
  if ((directory ? !entry.isDirectory() : !entry.isFile()) || await realpath(file) !== file) throw Error('不支持链接或非规范的配置路径。')
}
async function jsonFile(file) {
  await regular(file)
  const bytes = await regularBytes(file, 16 << 20)
  let data
  try { data = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')) } catch { throw Error('无法解析 ' + path.basename(file) + '，未修改配置。') }
  if (!isObject(data)) throw Error('配置格式无效：' + path.basename(file))
  return { data, hash: sha(bytes) }
}

async function settingsVersion(config) {
  const dir = path.join(config, 'data'), file = path.join(dir, manifest.id + '.json')
  if (!await stat(dir)) return null
  await regular(dir, true)
  if (!await stat(file)) return null
  const { data, hash } = await jsonFile(file)
  if (!isObject(data.settings) || (data.version !== undefined && (!Number.isInteger(data.version)
      || data.version < 0 || data.version > SETTINGS_SCHEMA_VERSION))) throw Error('不兼容的墨章配置，请使用匹配的版本。')
  return hash
}

async function snapshot(config, head) {
  if (!path.isAbsolute(config) || path.basename(config) !== '.typora' || path.resolve(config) !== config || config.startsWith('\\\\')) {
    throw Error('请选择本机文档库的 .typora 文件夹。')
  }
  await regular(config, true)
  const plugins = path.join(config, 'plugins'), target = path.join(plugins, manifest.id)
  await regular(plugins, true)
  const registry = await jsonFile(path.join(config, 'plugins.json')).catch(error => {
    // Keep the local UI diagnostic while returning a path-free, actionable CLI error.
    error.installerCode = 'PROFILE_REGISTRY_UNREADABLE'
    throw error
  })
  const settings = await settingsVersion(config)
  for (const entry of await readdir(plugins, { withFileTypes: true })) {
    if (entry.name === manifest.id) continue
    if (entry.isSymbolicLink()) throw Error('插件目录包含链接。')
    if (!entry.isDirectory()) continue
    const file = path.join(plugins, entry.name, 'manifest.json')
    if (await stat(file) && (await jsonFile(file)).data.id === manifest.id) throw Error('该库已有其他位置的墨章，请先在框架中核对安装位置。')
  }
  let previous, installed = [], requested = [], extensions = []
  if (await stat(target)) {
    await regular(target, true)
    const receipt = path.join(target, 'installation.json')
    if (!await stat(receipt)) throw Error('此目录不是模块安装包。请保留原安装，选择独立文档库。')
    // Pin the existing program solely for drift detection and rollback. It is never a source of new code.
    previous = (await jsonFile(receipt)).hash
    const { index } = await inspectPackage(target, previous)
    if (!meetsVersion(manifest.version, index.version)) throw Error('已安装的墨章版本较新或无法识别，请使用匹配的安装管理器。')
    installed = index.modules.map(({ id, version }) => ({ id, version }))
    requested = index.requested ?? installed.map(m => m.id)
    extensions = index.extensions ?? []
    const known = catalog.concat(extensions.map(ruleSpec))
    for (const item of installed) {
      const next = known.find(m => m.id === item.id)
      if (!next) throw Error('现有安装含此版本未识别的模块，请使用对应版本更新。')
      if (!meetsVersion(next.version, item.version)) throw Error(next.name + '已安装版本较新或无法识别，已停止更新。')
    }
  }
  const revision = digest({ config, previous, registry: registry.hash, settings, manifest, catalog, generation: head?.token })
  const verified = !!previous && head?.next === previous && head.settingsSchema === SETTINGS_SCHEMA_VERSION
  const rollbackAvailable = verified && head.rollback === true && !!head.old && head.old !== previous
  const startup = !verified ? 'UNVERIFIED' : head.started ? 'STARTED' : 'UNCONFIRMED'
  const protectedRollback = rollbackAvailable && !!head.protectPrevious && !head.started
  return { config, previous, installed, requested, extensions, revision, settings, registry: registry.hash, verified, rollbackAvailable,
    startup, protectedRollback, migrationBackup:verified && !!head.migration,
    enabled: registry.data[manifest.id] === true }
}

export function selectionPlan(state, selection, definitions = state.extensions ?? []) {
  if (!Array.isArray(selection) || selection.some(s => typeof s !== 'string') || new Set(selection).size !== selection.length) {
    throw Error('请选择有效且不重复的模块。')
  }
  const requested = [...selection].sort()
  const extensions = selectedRules(requested,definitions.filter(r => requested.includes(r.id)))
  const all = resolveModules(catalog.concat(extensions.map(ruleSpec)), requested, '1', new Set(['workspace', 'editor'])).map(m => m.id)
  const old = state.installed.map(m => m.id)
  return { requested, all, automatic: all.filter(k => !requested.includes(k)),
    added: all.filter(k => !old.includes(k)), removed: old.filter(k => !all.includes(k)),
    ...ruleReceipt(extensions), token: digest({ revision: state.revision, requested, all, extensions }) }
}

/** Narrow a complete reviewed bundle delta to one explicit operation. A package
 * change cannot silently add/remove unrelated selections or update other versions. */
export function moduleTransition(state, plan, operation, moduleId) {
  const old = new Map(state.installed.map(m => [m.id,m.version]))
  const known = catalog.concat((plan.extensions ?? []).map(ruleSpec))
  const expected = new Set(state.requested)
  if (!['install','uninstall','update'].includes(operation) || typeof moduleId !== 'string') throw Error('INVALID_REQUEST')
  if (operation === 'install') {
    if (old.has(moduleId) || !plan.added.includes(moduleId)) throw Error('MODULE_NOT_ADDED')
    expected.add(moduleId)
  } else {
    if (!old.has(moduleId)) throw Error('MODULE_NOT_INSTALLED')
    if (operation === 'uninstall') {
      if (!expected.delete(moduleId) || plan.all.includes(moduleId)) throw Error('MODULE_REQUIRED')
    }
  }
  if (digest([...expected].sort()) !== digest(plan.requested)) throw Error('UNRELATED_SELECTION')
  const next = resolveModules(known,plan.requested,'1',new Set(['workspace','editor']))
  if (digest(next.map(m => m.id)) !== digest(plan.all)) throw Error('STALE_PLAN')
  const updates = next.filter(m => old.has(m.id) && old.get(m.id) !== m.version)
    .map(m => ({ id:m.id, from:old.get(m.id), to:m.version }))
  if (updates.some(m => !meetsVersion(m.to,m.from) || operation !== 'update' || m.id !== moduleId)) throw Error('UNRELATED_UPDATE')
  if (operation === 'update' && !updates.length) throw Error('VERSION_UNCHANGED')
  if (operation !== 'uninstall' && plan.removed.length || operation === 'uninstall' && plan.added.length) throw Error('UNRELATED_SELECTION')
  return { operation, moduleId, requested:plan.requested, added:plan.added, automatic:plan.automatic, updates,
    removed:plan.removed, stopOrder:state.installed.map(m => m.id).reverse(), installOrder:plan.all,
    previous:state.previous ?? null, rollbackPoint:state.verified ? state.previous : null,
    restartRequired:true, settings:'PRESERVE', documents:'UNTOUCHED' }
}

export async function requireOffline() {
  if (process.platform !== 'win32') throw Error('此安装包仅支持 Windows。')
  const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const { stdout } = await promisify(execFile)(ps, ['-NoProfile', '-NonInteractive', '-Command',
    "[System.Diagnostics.Process]::GetProcessesByName('Typora').Length"], { windowsHide: true, timeout: 10000 })
  if (stdout.trim() !== '0') throw Object.assign(Error('请先保存文档并退出所有 Typora 实例，再应用更改。'),{installerCode:'HOST_RUNNING'})
}

// Recovery uses the installed receipt, not a potentially newer workspace dependency graph.
// Do not expose raw settings in the review, including on malformed configurations.
async function switchReview(config,head,moduleId,operation) {
  const state = await snapshot(config,head)
  if (!state.verified) throw Error('UNVERIFIED_INSTALLATION')
  if (!['enable','disable'].includes(operation)) throw Error('INVALID_REQUEST')
  const { index } = await inspectPackage(path.join(config,'plugins',manifest.id),state.previous)
  if (!index.modules.some(m => m.id === moduleId)) throw Error('MODULE_NOT_INSTALLED')
  const file = path.join(config,'data',manifest.id + '.json')
  const sample = state.settings ? sampleDisk(file) : null
  if (sample && (sample.version.sha !== state.settings || sample.version.encoding !== 'utf8')) throw Error('CONFIG_CONFLICT')
  const raw = sample ? JSON.parse(sample.bytes.toString('utf8')) : { version:SETTINGS_SCHEMA_VERSION,settings:{} }
  if (raw.version !== SETTINGS_SCHEMA_VERSION) throw Error('SETTINGS_MIGRATION_REQUIRED')
  const flags = raw.settings.moduleEnabled === undefined ? {} : raw.settings.moduleEnabled
  if (!isObject(flags) || Object.values(flags).some(value => typeof value !== 'boolean')) throw Error('CONFIG_CONFLICT')
  const { installOrder,disableOrder } = moduleImpact(index.modules,moduleId)
  const enable = operation === 'enable'
  const steps = (enable ? installOrder : disableOrder).filter(key => (flags[key] !== false) !== enable)
  const review = { operation,moduleId,steps,revision:state.revision,digest:state.previous,restartRequired:true,
    pluginEnabled:state.enabled,source:'verified-installation' }
  const token = digest({ review,version:sample?.version ?? null })
  const next = { ...raw,settings:{ ...raw.settings,moduleEnabled:{ ...flags,...Object.fromEntries(steps.map(key => [key,enable])) } } }
  return { plan:{...review,token}, before:JSON.stringify(raw), after:JSON.stringify(next) }
}

export async function switchInstalled(config,moduleId,operation,token,assertOffline = requireOffline) {
  return withInstaller(config,async journal => {
    if (await journal.read()) throw Error('RECOVERY_REQUIRED')
    const head = await journal.head()
    const { plan,before,after } = await switchReview(config,head,moduleId,operation)
    if (token === undefined) return plan
    if (token !== plan.token) throw Error('STALE_PLAN')
    if (!plan.steps.length) return { ...plan,state:'UNCHANGED' }
    await assertOffline(config)
    const fresh = await switchReview(config,await journal.head(),moduleId,operation)
    if (fresh.plan.token !== token) throw Error('STALE_PLAN')
    commitSettings(config,before,after,() => {})
    const result = await switchReview(config,await journal.head(),moduleId,operation)
    if (result.plan.steps.length || result.plan.digest !== plan.digest || result.before !== after) throw Error('CONFIG_UNCONFIRMED')
    return { ...plan,state:'SETTINGS_VERIFIED_RESTART_REQUIRED',nextRevision:result.plan.revision }
  })
}

async function current(config) {
  return withInstaller(config, async journal => {
    if (await journal.read()) throw Error('请先恢复尚未完成的安装。')
    const head = await journal.head()
    return { state: await snapshot(config, head), head }
  })
}

// The caller chooses a reviewed transition, never a folder or a replacement digest.
async function rollbackPlan(state, head) {
  if (!state.rollbackAvailable) throw Error('当前安装没有可核验的上一个版本。')
  const folder = path.join(state.config, head.backup, 'previous')
  const { index } = await inspectPackage(folder, head.old)
  const ids = index.modules.map(m => m.id)
  const plan = selectionPlan(state, index.requested ?? ids, index.extensions ?? [])
  if (digest(ids) !== digest(plan.all)) throw Error('旧包与当前依赖契约不兼容。')
  const build = { folder, ids, digest: head.old }
  const preview = { ...plan, rollback: true, version: index.version, digest: head.old,
    modules: index.modules.map(({ id, version }) => ({ id, version })),
    token: digest({ rollback: head.token, plan: plan.token }) }
  return { plan, build, preview }
}

export async function rollbackReviewed(config, revision, token, assertOffline, authorize) {
  const { state, head } = await current(config)
  if (state.revision !== revision) throw Error('安装目录或设置已变动，请重新打开文档库。')
  const { plan, build, preview } = await rollbackPlan(state, head)
  if (token !== preview.token) throw Error('回滚方案已失效。')
  return applyReviewedBuild(state, plan, build, assertOffline, authorize)
}

export async function manage(request, verifyBuild) {
  const { action, config } = request
  if (action === 'recover') return recoverInstallation(config, request.token, requireOffline)
  if (action === 'previewMigration') return restoreMigration(config)
  if (action === 'restoreMigration') {
    if (typeof request.token !== 'string') throw Error('INVALID_REQUEST')
    return restoreMigration(config,request.token,requireOffline)
  }
  const pending = await recoveryStatus(config)
  if (pending) {
    if (action === 'open') return { config, recovery: pending }
    throw Error('请先恢复尚未完成的安装。')
  }
  if (action === 'rollback') return rollbackReviewed(config, request.revision, request.token, requireOffline)
  const { state, head } = await current(config)
  if (action === 'open') return { catalog: catalog.concat(state.extensions.map(ruleSpec)), manifest, ...state }
  if (request.revision !== state.revision) throw Error('安装目录或设置已变动，请重新打开文档库。')
  if (action === 'reviewRollback') return (await rollbackPlan(state, head)).preview
  let definitions = state.extensions
  if (request.extension !== undefined) {
    // This installer accepts a closed data object only. Rebuild using local trusted code.
    const [rule] = selectedRules([request.extension?.id], [request.extension])
    const old = definitions.find(e => e.id === rule.id)
    if (!Array.isArray(request.selected) || !request.selected.includes(rule.id)) throw Error('请明确选择要安装的扩展。')
    if (old && (!meetsVersion(rule.version,old.version) || old.version === rule.version && digest(old) !== digest(rule))) {
      throw Error('扩展更新必须提高版本号，降级请使用已验证的回滚点。')
    }
    definitions = [...definitions.filter(e => e.id !== rule.id),rule]
  }
  const plan = selectionPlan(state, request.selected, definitions)
  if (action === 'review') return plan
  if (action !== 'apply' || plan.token !== request.token) throw Error('选择已更改，请重新检查依赖。')
  await requireOffline()
  const { buildSelection } = await import('./build-modules.mjs')
  const build = await buildSelection(plan.requested,plan.extensions)
  await verifyBuild?.(build)
  return applyReviewedBuild(state, plan, build, requireOffline)
}

/** Also used by the isolated installation gate with its own stopped-profile assertion. */
export async function applyReviewedBuild(state, plan, build, assertOffline, authorize) {
  const { config } = state
  if (selectionPlan(state, plan.requested, plan.extensions ?? []).token !== plan.token) throw Error('安装方案已失效。')
  if (digest(build.ids) !== digest(plan.all)) throw Error('构建结果与预览不一致，已停止安装。')
  const result = await installSelection({ config, source: build.folder, digest: build.digest, previous: state.previous, authorize,
    backupSettings: checkpoint => backupMigration(config,checkpoint,state.settings,plan.all.includes('headings')),
    async beforeSwap(head) {
      await assertOffline(config)
      if ((await snapshot(config, head)).revision !== state.revision) throw Error('安装期间目录或设置发生变化，未换包。')
    },
    async verify(index) {
      if (digest(index.extensions ?? []) !== digest(plan.extensions ?? [])) throw Error('扩展内容与预览不符。')
      const after = await snapshot(config)
      if (after.settings !== state.settings || after.registry !== state.registry || after.previous !== build.digest || digest(after.requested) !== digest(plan.requested)) {
        throw Error('安装复核失败，已请求回退。')
      }
    },
  })
  return { digest: result.digest, backup: result.previous, enabled: state.enabled, ids: build.ids }
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  try {
    const chunks = []
    for await (const data of process.stdin) chunks.push(data)
    const result = await manage(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    console.log(JSON.stringify({ result }))
  } catch (e) {
    const reason = e.code === 'ENOENT' ? '缺少配置或程序文件，请核对 .typora 目录与项目依赖。'
      : ['EACCES', 'EPERM', 'EBUSY'].includes(e.code) ? '目标被占用或不可写，请检查文档库权限。' : e.message
    console.log(JSON.stringify({ error: reason }))
    process.exitCode = 1
  }
}
