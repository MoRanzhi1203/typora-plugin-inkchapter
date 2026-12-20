import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rename, statfs, writeFile } from 'node:fs/promises'
import { canonical, exists, regularBytes, withInstaller } from './installation-journal.mjs'
import path from 'node:path'
import { inspectRules } from './rule-packages.mjs'
import { resolveModules } from '../src/core/module-runtime.ts'

const id = 'ranzhi.inkchapter'
const baseAssets = ['main.js', 'manifest.json', 'style.css']
const receipt = 'installation.json'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const limits = { 'upload-cli.cjs': 8 << 20, 'main.js': 32 << 20, 'style.css': 4 << 20, 'manifest.json': 64 << 10, 'installation.json': 1 << 20 }

/** The digest comes from this build's trusted report, never the supplied package.
 * A closed file set deliberately rejects archives, subdirectories and install hooks. */
export async function inspectPackage(folder, digest) {
  await canonical(folder)
  const files = await readdir(folder, { withFileTypes: true })
  const uploader = files.some(f => f.name==='upload-cli.cjs')
  const assets = uploader ? [...baseAssets,'upload-cli.cjs'] : baseAssets
  const allowed = [...assets, receipt]
  if (files.length !== allowed.length || files.some(f => !f.isFile() || !allowed.includes(f.name))) throw Error('安装资源清单不匹配')
  const data = new Map()
  for (const file of allowed) {
    const target = path.join(folder, file)
    data.set(file, await regularBytes(target, limits[file]))
  }
  if (sha(data.get(receipt)) !== digest) throw Error('安装清单摘要错误')
  const index = JSON.parse(data.get(receipt)), manifest = JSON.parse(data.get('manifest.json'))
  if (index.id !== id || manifest.id !== id || index.version !== manifest.version || index.abi !== '1') throw Error('版本或插件标识不一致')
  const ids = index.modules.map(m => m.id)
  if (uploader && (!ids.includes('image-edit') || !ids.includes('github'))) throw Error('上传适配器缺少模块依赖')
  const selected = index.requested ?? ids // Before explicit selections, preserve every installed module.
  if (!Array.isArray(selected) || selected.some(key => typeof key !== 'string') || new Set(selected).size !== selected.length) {
    throw Error('安装选择无效或重复')
  }
  inspectRules(index)
  const resolved = resolveModules(index.modules, selected, '1', new Set(['workspace', 'editor']))
  if (resolved.length !== ids.length || resolved.some((item, i) => item.id !== ids[i])) throw Error('安装清单与必要依赖不一致')
  if (Object.keys(index.resources).length !== assets.length || assets.some(file => sha(data.get(file)) !== index.resources[file])) throw Error('程序资源摘要错误')
  return { index, data }
}

/** Offline framework profile. The caller owns the stopped profile and the trusted
 * old/new build identities. No recursive removal or writes under data/ or the vault. */
export async function installSelection(options) {
  return withInstaller(options.config, async journal => {
    if (await journal.read()) throw Error('有未完成的安装，请先恢复。')
    return swapPackage(options, journal)
  })
}

// A crash may occur on either side of any rename, including during a recovery.
// Infer progress from the directory layout; never execute code from a backup.
async function probe(config, item) {
  await canonical(config)
  const backup = path.join(config, item.backup), plugins = path.join(config, 'plugins')
  await canonical(backup)
  await canonical(plugins)
  const target = path.join(plugins, id), old = path.join(backup, 'previous')
  const rejected = path.join(backup, 'rejected'), stage = path.join(backup, 'stage')
  const moved = !!await exists(old), active = !!await exists(target)
  const staged = !!await exists(stage), withdrawn = !!await exists(rejected)
  if (staged && withdrawn || moved && !item.old) throw Error('异常安装布局，保留现场。')
  if (moved) await inspectPackage(old, item.old)
  if (staged) await inspectPackage(stage, item.next)
  if (withdrawn) await inspectPackage(rejected, item.next)
  const original = !!item.old && !moved
  if (original && !active || (staged || withdrawn) !== (!active || original)) throw Error('安装布局与记录不符，保留现场。')
  if (active) await inspectPackage(target, original ? item.old : item.next)
  return { target, old, rejected, moved, withdraw: active && !original,
    phase: withdrawn ? 'REVERTING' : staged ? moved ? 'PREVIOUS_MOVED' : 'STAGED' : 'UNCONFIRMED' }
}

export async function recoveryStatus(config) {
  return withInstaller(config, async journal => {
    const item = await journal.read()
    if (!item) return null
    const { phase } = await probe(config, item)
    return { phase, token: item.token, previous: item.old, candidate: item.next }
  })
}

export async function recoverInstallation(config, token, assertOffline, checkpoint) {
  return withInstaller(config, async journal => {
    const item = await journal.read()
    if (!item || item.token !== token) throw Error('恢复计划已失效。')
    await assertOffline(config)
    const { target, old, rejected, withdraw, moved } = await probe(config, item)
    if (withdraw) {
      await rename(target, rejected)
      await checkpoint?.('WITHDRAWN')
    }
    if (moved) await rename(old, target)
    if (item.old) await inspectPackage(target, item.old)
    else if (await exists(target)) throw Error('首次安装回退复核失败。')
    await journal.finish(item, 'recovered')
    return { restored: item.old, restartRequired: true }
  })
}

async function swapPackage({ config, source, digest, previous, verify, beforeSwap, checkpoint, authorize, backupSettings }, journal) {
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
    if (await exists(file) && JSON.parse(await regularBytes(file, limits['manifest.json'])).id === id) throw Error('检测到重复墨章安装')
  }
  const prior = await journal.head()
  if (prior?.protectPrevious && !prior.started && prior.old !== digest) throw Error('STARTUP_UNCONFIRMED')
  const disk = await statfs(config,{ bigint:true })
  const required = [...data.values()].reduce((total,bytes) => total + BigInt(bytes.length),0n)
  if (disk.bavail * disk.bsize < required + 1048576n) throw Error('INSUFFICIENT_SPACE')
  const backup = await mkdtemp(path.join(config, '.inkchapter-install-'))
  const stage = path.join(backup, 'stage'), old = path.join(backup, 'previous')
  await mkdir(stage)
  for (const [name, bytes] of data) await writeFile(path.join(stage, name), bytes, { flag: 'wx', flush: true })
  await inspectPackage(stage, digest)
  await beforeSwap?.(await journal.head())
  const migration = await backupSettings?.(journal.migrationTarget(path.basename(backup)))
  // A protected checkpoint can require a slow account operation. Check the
  // stopped host, live grant and configuration again before taking the journal.
  if (migration) await beforeSwap?.(await journal.head())
  await canonical(config)
  await canonical(plugins)
  if (!installed && await exists(target)) throw Error('安装目标已变化，请重新检查')
  const item = await journal.begin(backup, previous, digest, migration)
  let moved = false, swapped = false
  try {
    await checkpoint?.('STAGED')
    if (installed) {
      await inspectPackage(target, previous)
      await authorize?.('withdraw')
      await rename(target, old)
      moved = true
      await checkpoint?.('PREVIOUS_MOVED')
    }
    await authorize?.('activate')
    await rename(stage, target)
    swapped = true
    await checkpoint?.('UNCONFIRMED')
    const { index } = await inspectPackage(target, digest)
    if (verify) {
      await verify(index)
      await inspectPackage(target, digest)
    }
    await authorize?.('confirm')
    await journal.finish(item, 'verified')
    return { target, digest, previous: installed ? old : null }
  } catch (failure) {
    try {
      if (swapped) {
        await canonical(target)
        const rejected = path.join(backup, 'rejected')
        if (await exists(rejected)) throw Error('暂存目录已占用。')
        await rename(target, rejected)
      }
      if (moved) {
        await inspectPackage(old, previous)
        if (await exists(target)) throw Error('安装目标已变化。')
        await rename(old, target)
      }
      if (installed) await inspectPackage(target, previous)
      else if (await exists(target)) throw Error('首次安装回退复核失败。')
      await journal.finish(item, 'rejected')
    } catch (rollback) {
      throw Object.assign(new AggregateError([failure, rollback], '安装回退失败，请从备份恢复：' + backup),
        { recoveryToken:item.token })
    }
    throw failure
  }
}
