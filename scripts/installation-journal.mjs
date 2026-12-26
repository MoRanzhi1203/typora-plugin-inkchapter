import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, rmdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { SETTINGS_SCHEMA_VERSION } from '../src/core/settings-schema.ts'
import os from 'node:os'
import path from 'node:path'

const sha = value => createHash('sha256').update(value).digest('hex')
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
export const exists = file => lstat(file).catch(e => { if (e.code !== 'ENOENT') throw e })
export async function canonical(dir) {
  if (!path.isAbsolute(dir) || path.resolve(dir) !== dir || dir.startsWith('\\\\') || await realpath(dir) !== dir || !(await lstat(dir)).isDirectory()) throw Error('安装目录不是规范的本地目录')
}
export async function regularBytes(file, limit) {
  const entry = await lstat(file)
  if (!entry.isFile() || entry.nlink !== 1 || entry.size > limit || await realpath(file) !== file) throw Error('资源路径、链接或大小异常')
  const data = await readFile(file)
  if (data.length !== entry.size) throw Error('读取时资源发生变化')
  return data
}

// The kernel releases the transport on process exit. Never break a lock based on a PID or a timeout.
// There is no request protocol: the endpoint is only an exclusive, per-directory mutex.
export async function withInstaller(config, run) {
  await canonical(config)
  if (path.basename(config) !== '.typora') throw Error('请选择 .typora 文件夹。')
  const stat = await lstat(config, { bigint: true })
  const key = sha(String(stat.dev) + ':' + stat.ino)
  const name = 'inkchapter-install-' + key
  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : process.platform === 'linux' ? '\0' + name : null
  if (!endpoint) throw Error('安装器不支持当前平台。')
  const server = createServer(client => client.destroy())
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen({ path: endpoint, exclusive: true }, resolve)
    })
  } catch { throw Error('另一次安装尚未结束或无法锁定安装目录。') }
  try {
    const base = process.platform === 'win32' ? process.env.LOCALAPPDATA : os.homedir()
    await canonical(base)
    const store = path.join(base, '.inkchapter-installer')
    if (!await exists(store)) await mkdir(store, { recursive: true, mode: 0o700 })
    await canonical(store)
    if (store.startsWith(config + path.sep)) throw Error('安装记录必须独立于目标配置目录。')
    return await run(journal(config, store, key))
  } finally { await new Promise(resolve => server.close(resolve)) }
}

// Only the installer account holds the trusted pre-swap receipt, outside the selected vault.
// The vault marker prevents a second account or an older installer from ignoring a pending swap.
function journal(config, store, key) {
  const current = path.join(store, key + '.pending')
  const marker = path.join(config, '.inkchapter-install.lock')
  const head = path.join(store, key + '.verified')
  async function load(file) {
    const bytes = await regularBytes(file, 4096)
    const item = JSON.parse(bytes)
    if (item.schema !== 1 || item.config !== sha(config) || item.key !== key || !digest(item.next)
      || !(item.old === null || digest(item.old)) || typeof item.backup !== 'string'
      || !/^\.inkchapter-install-[a-zA-Z0-9]{6}$/.test(item.backup)) throw Error('安装记录与目标不符，已停止恢复。')
    return { ...item, token: sha(bytes) }
  }
  return {
    async read() {
      if (!await exists(current)) {
        if (await exists(marker)) throw Error('另一次安装未结束或缺少原账户恢复记录，请保留备份。')
        return null
      }
      if (await exists(marker)) await canonical(marker)
      return load(current)
    },
    async head() {
      if (!await exists(head)) return null
      const item = await load(head)
      let started = false
      try {
        const file = path.join(store,item.token + '.started')
        const proof = JSON.parse(await regularBytes(file,512))
        started = proof.schema === 1 && proof.token === item.token && proof.digest === item.next
      } catch { /* missing, linked or unreadable evidence cannot confirm a startup */ }
      return { ...item,started }
    },
    migrationTarget(name) {
      if (!/^\.inkchapter-install-[a-zA-Z0-9]{6}$/.test(name)) throw Error('INVALID_REQUEST')
      const scope = sha(JSON.stringify([key,config,name]))
      return { scope,file:path.join(store,scope + '.migration') }
    },
    async begin(backup, old, next, migration) {
      const prior = await this.head()
      const rollback = !!old && prior?.next === old && prior?.settingsSchema === SETTINGS_SCHEMA_VERSION
      // Keep the last observed good package reachable until its successor has started.
      if (prior?.protectPrevious && !prior.started && (!rollback || prior.old !== next)) throw Error('STARTUP_UNCONFIRMED')
      const item = { schema: 1, protectPrevious:rollback && prior.started && old !== next, key, config: sha(config), backup: path.basename(backup), old: old ?? null, next,
        rollback, migration, settingsSchema: SETTINGS_SCHEMA_VERSION }
      const temp = path.join(store, key + item.backup + '.tmp')
      await writeFile(temp, JSON.stringify(item), { flag: 'wx', flush: true, mode: 0o600 })
      await rename(temp, current)
      await mkdir(marker)
      return this.read()
    },
    async finish(item, outcome) {
      if ((await this.read())?.token !== item.token) throw Error('安装记录已变化。')
      const archive = outcome === 'verified' ? head : path.join(store, key + item.backup + '.' + outcome)
      if (archive !== head && await exists(archive)) throw Error('安装归档冲突。')
      if (await exists(marker)) await rmdir(marker)
      await rename(current, archive)
    },
  }
}
