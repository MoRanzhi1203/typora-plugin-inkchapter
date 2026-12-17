import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rmdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { resolveModules } from '../src/core/module-runtime.ts'

const id = 'ranzhi.inkchapter'
const assets = ['main.js', 'manifest.json', 'style.css']
const receipt = 'installation.json'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const exists = file => lstat(file).catch(e => { if (e.code !== 'ENOENT') throw e })
async function canonical(dir) {
  if (!path.isAbsolute(dir) || path.resolve(dir) !== dir || await realpath(dir) !== dir || !(await lstat(dir)).isDirectory()) throw Error('安装目录不是规范的本地目录')
}

/** The digest comes from this build's trusted report, never the supplied package.
 * A closed file set deliberately rejects archives, subdirectories and install hooks. */
export async function inspectPackage(folder, digest) {
  await canonical(folder)
  const files = await readdir(folder, { withFileTypes: true })
  const allowed = [...assets, receipt]
  if (files.length !== allowed.length || files.some(f => !f.isFile() || !allowed.includes(f.name))) throw Error('安装资源清单不匹配')
  const data = new Map()
  for (const file of allowed) {
    const target = path.join(folder, file)
    if (await realpath(target) !== target || !(await lstat(target)).isFile()) throw Error('资源路径异常')
    data.set(file, await readFile(target))
  }
  if (sha(data.get(receipt)) !== digest) throw Error('安装清单摘要错误')
  const index = JSON.parse(data.get(receipt)), manifest = JSON.parse(data.get('manifest.json'))
  if (index.id !== id || manifest.id !== id || index.version !== manifest.version || index.abi !== '1') throw Error('版本或插件标识不一致')
  const ids = index.modules.map(m => m.id)
  const selected = index.requested ?? ids // Before explicit selections, preserve every installed module.
  if (!Array.isArray(selected) || selected.some(key => typeof key !== 'string') || new Set(selected).size !== selected.length) {
    throw Error('安装选择无效或重复')
  }
  const resolved = resolveModules(index.modules, selected, '1', new Set(['workspace', 'editor']))
  if (resolved.length !== ids.length || resolved.some((item, i) => item.id !== ids[i])) throw Error('安装清单与必要依赖不一致')
  if (Object.keys(index.resources).length !== assets.length || assets.some(file => sha(data.get(file)) !== index.resources[file])) throw Error('程序资源摘要错误')
  return { index, data }
}

/** Offline framework profile. The caller owns the stopped profile and the trusted
 * old/new build identities. No recursive removal or writes under data/ or the vault. */
export async function installSelection(options) {
  await canonical(options.config)
  const lock = path.join(options.config, '.inkchapter-install.lock')
  try { await mkdir(lock) } catch (e) {
    if (e.code === 'EEXIST') throw Error('另一次安装尚未结束，请检查安装状态。')
    throw e
  }
  try { return await swapPackage(options) } finally { await rmdir(lock) }
}

async function swapPackage({ config, source, digest, previous, verify, beforeSwap }) {
  const plugins = path.join(config, 'plugins'), target = path.join(plugins, id)
  await canonical(plugins)
  const { data } = await inspectPackage(source, digest)
  const installed = await exists(target)
  if (installed) await inspectPackage(target, previous)
  else if (previous) throw Error('已安装版本不存在')
  for (const entry of await readdir(plugins, { withFileTypes: true })) {
    if (entry.name === id) continue
    if (entry.isSymbolicLink()) throw Error('插件目录包含链接')
    if (!entry.isDirectory()) continue
    const file = path.join(plugins, entry.name, 'manifest.json')
    if (await exists(file) && JSON.parse(await readFile(file)).id === id) throw Error('检测到重复墨章安装')
  }
  const backup = await mkdtemp(path.join(config, '.inkchapter-install-'))
  const stage = path.join(backup, 'stage'), old = path.join(backup, 'previous')
  await mkdir(stage)
  for (const [name, bytes] of data) await writeFile(path.join(stage, name), bytes, { flag: 'wx' })
  await inspectPackage(stage, digest)
  await beforeSwap?.()
  await canonical(config)
  await canonical(plugins)
  if (!installed && await exists(target)) throw Error('安装目标已变化，请重新检查')
  if (installed) {
    await inspectPackage(target, previous)
    await rename(target, old)
  }
  let swapped = false
  try {
    await rename(stage, target)
    swapped = true
    const { index } = await inspectPackage(target, digest)
    if (verify) {
      await verify(index)
      await inspectPackage(target, digest)
    }
    return { target, digest, previous: installed ? old : null }
  } catch (failure) {
    try {
      if (swapped) await rename(target, path.join(backup, 'rejected'))
      if (installed) { await rename(old, target); await inspectPackage(target, previous) }
    } catch (rollback) { throw new AggregateError([failure, rollback], '安装回退失败，请从备份恢复：' + backup) }
    throw failure
  }
}
