import * as fs from 'fs'
import * as path from 'path'

export const fileKey = (file: string) => process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file)
type Signal = (kind: 'change' | 'rename' | 'error' | 'ready') => void
interface Pool { listeners: Set<Signal>; watcher?: fs.FSWatcher; timer?: ReturnType<typeof setTimeout>; failures: number }
const active = new Map<string, Pool>()

/** One directory handle per bound path within a renderer. No recursive watch or idle polling. */
export function watchDocument(file: string, listener: Signal): () => void {
  const key = fileKey(file)
  const pool: Pool = active.get(key) ?? { listeners: new Set(), failures: 0 }
  const notify = (kind: Parameters<Signal>[0]) => {
    for (const fn of [...pool.listeners]) if (pool.listeners.has(fn)) fn(kind)
  }
  const connect = () => {
    if (active.get(key) !== pool) return
    pool.timer = undefined
    const failed = () => {
      if (active.get(key) !== pool || pool.timer) return
      const handle = pool.watcher
      pool.watcher = undefined
      handle?.close()
      if (pool.failures++ < 3) pool.timer = setTimeout(connect, 100 * pool.failures)
      notify('error')
    }
    try {
      const handle = fs.watch(path.dirname(file), { persistent: false }, (event, name) => {
        if (pool.watcher !== handle || (name && fileKey(path.join(path.dirname(file), String(name))) !== key)) return
        pool.failures = 0
        notify(event === 'rename' ? 'rename' : 'change')
      })
      pool.watcher = handle
      handle.on('error', () => { if (pool.watcher === handle) failed() })
      handle.on('close', () => { if (pool.watcher === handle) failed() })
      if (pool.failures) notify('ready')
    } catch { failed() }
  }
  pool.listeners.add(listener)
  if (!active.has(key)) { active.set(key, pool); connect() }
  return () => {
    pool.listeners.delete(listener)
    if (pool.listeners.size || active.get(key) !== pool) return
    active.delete(key)
    clearTimeout(pool.timer)
    pool.watcher?.close()
    pool.watcher = undefined
  }
}

export function documentWatchStats(file: string) {
  const pool = active.get(fileKey(file))
  return { handles: Number(!!pool?.watcher), sessions: pool?.listeners.size ?? 0, retries: Number(!!pool?.timer) }
}
