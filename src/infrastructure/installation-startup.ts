import type { Buffer } from 'buffer'
import { createHash } from 'crypto'
import * as fileSystem from 'fs'
import * as path from 'path'
import * as os from 'os'
import type { ModuleRuntime } from '../core/module-runtime'

const fs = fileSystem.promises
const sha = (bytes: string | Buffer) => createHash('sha256').update(typeof bytes === 'string' ? bytes : new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength)).digest('hex')
async function read(file: string, limit: number) {
  const entry = await fs.lstat(file)
  if (!entry.isFile() || entry.nlink !== 1 || entry.size > limit || await fs.realpath(file) !== file) throw Error('INVALID_RECEIPT')
  const bytes = await fs.readFile(file)
  if (bytes.length !== entry.size) throw Error('STALE_RECEIPT')
  return bytes
}

// A one-shot observation, never authority to install, access documents or skip disk checks.
// Only an installer-owned generation can receive a receipt. Copied/unmanaged packages do nothing.
export async function observeStartup(folder: string, runtime: Pick<ModuleRuntime,'order'|'state'>, live: () => boolean) {
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA : os.homedir()
  if (!base || !path.isAbsolute(base) || !path.isAbsolute(folder) || folder.startsWith('\\\\') ||
      path.resolve(folder) !== folder || path.basename(folder) !== 'ranzhi.inkchapter') return false
  const config = path.dirname(path.dirname(folder)), store = path.join(base,'.inkchapter-installer')
  if (path.basename(config) !== '.typora' || path.basename(path.dirname(folder)) !== 'plugins' ||
      await fs.realpath(folder) !== folder || await fs.realpath(store) !== store || store.startsWith(config + path.sep)) return false
  const stat = await fs.lstat(config,{ bigint:true })
  if (!stat.isDirectory()) return false
  const key = sha(String(stat.dev) + ':' + stat.ino)
  const head = path.join(store,key + '.verified')
  const bytes = await read(head,4096), item = JSON.parse(bytes.toString('utf8')), token = sha(bytes)
  if (item.schema !== 1 || item.key !== key || item.config !== sha(config)) return false
  const file = path.join(store,token + '.started')
  try { await fs.lstat(file); return false } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  const receipt = await read(path.join(folder,'installation.json'),1 << 20)
  if (sha(receipt) !== item.next) return false
  const index = JSON.parse(receipt.toString('utf8'))
  if (index.id !== path.basename(folder) || !Array.isArray(index.modules) || index.modules.length !== runtime.order.length ||
      runtime.order.some(({id,version},i) => id !== index.modules[i].id || version !== index.modules[i].version)) return false
  if (sha(await read(path.join(folder,'main.js'),32 << 20)) !== index.resources['main.js'] ||
      sha(await read(head,4096)) !== token || !live()) return false
  for (const spec of runtime.order) {
    const state = runtime.state(spec.id)
    if (state !== 'active' && state !== 'busy' && state !== 'disabled' && !(spec.activation === 'task' && state === 'enabled')) return false
  }
  await fs.writeFile(file,JSON.stringify({ schema:1,token,digest:item.next }),{ flag:'wx',mode:0o600 })
  return true
}

export function watchStartup(folder: string | undefined,runtime: ModuleRuntime,ready: () => boolean) {
  let live = true
  const timer = setTimeout(() => {
    if (live && folder) void observeStartup(folder,runtime,() => live && ready()).catch(() => { /* leave unconfirmed */ })
  },2500)
  return () => { live = false; clearTimeout(timer) }
}
