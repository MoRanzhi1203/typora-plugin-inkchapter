/** Host preferences are shared by all vaults. A vault must never be able to
 * opt the user in by shipping a settings file. Keep the lease in the same
 * Chromium profile as Typora; never infer its path from APPDATA. */
const lease = 'ranzhi.inkchapter.suppressHostStartupUpdateReminder.v1'
// The same key holds either the original native value or an explicit opt-out, never both.
const optedOut = 'off'
const preference = 'enableAutoUpdate'
type NativeValue = boolean | undefined
type Invoke = (channel: string, ...args: unknown[]) => Promise<unknown>
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export type UpdateAction = 'suppress' | 'restore' | 'check'
export interface UpdateState { native: boolean | null; original: string | null; suppressed: boolean }
export class HostUpdateReminder {
  private disposed = false
  constructor(private invoke: Invoke, private store: Store, private locks: Pick<LockManager, 'request'>) {}

  private async read(): Promise<NativeValue> {
    const value = await this.invoke('setting.get', preference)
    if (typeof value !== 'boolean' && value !== undefined) throw Error('未知的 Typora 更新偏好')
    return value
  }

  private async put(value: NativeValue): Promise<void> {
    await this.invoke('setting.put', preference, value)
    if (await this.read() !== value) throw Error('Typora 更新偏好未生效')
  }

  /** Serialize startup, user actions and teardown, including across editor windows. */
  private change(enabled?: boolean | 'start', releasing = false): Promise<boolean> {
    return this.locks.request(lease, async () => {
      if (this.disposed && !releasing) return false
      const saved = this.store.getItem(lease)
      if (saved === optedOut && enabled !== true) return false
      const snapshot = saved === optedOut ? null : saved
      if (snapshot === null && !enabled) return false
      const current = await this.read()
      if (this.disposed && !releasing) return false
      return this.apply(snapshot, current, enabled === 'start' ? true : enabled, releasing)
    })
  }

  private async apply(snapshot: string | null, current: NativeValue, enabled?: boolean, releasing = false): Promise<boolean> {
    if (snapshot === null && !enabled) return false
    if (snapshot !== null) {
      if (!['default', 'true', 'false'].includes(snapshot)) throw Error('更新偏好记录无效')
      // The native UI wins. Never reassert an old choice on startup or unload.
      if (current !== false) {
        this.store.setItem(lease, optedOut)
        return false
      }
      if (enabled !== false) return true
      if (snapshot !== 'false') await this.put(snapshot === 'true' ? true : undefined)
      if (releasing) this.store.removeItem(lease)
      else this.store.setItem(lease, optedOut)
      return false
    }
    this.store.setItem(lease, current === undefined ? 'default' : String(current))
    if (current !== false) {
      try { await this.put(false) }
      catch (error) {
        // A lost IPC acknowledgement may follow a successful native write.
        if (await this.read() !== false) this.store.setItem(lease, optedOut)
        else return true
        throw error
      }
    }
    return true
  }

  private async sample(): Promise<UpdateState> {
    const native = await this.read() ?? null, saved = this.store.getItem(lease)
    const original = saved === optedOut ? null : saved
    if (this.disposed || original !== null && !['default','true','false'].includes(original)) throw Error('无法确认宿主设置')
    return { native, original, suppressed: original !== null && native === false }
  }
  /** A read never reconciles or drops a lease left behind by a native preference edit. */
  inspect() { return this.locks.request(lease,() => this.sample()) }

  /** One profile lock from the fresh sample through dispatch and native readback. */
  perform(action: UpdateAction, probe: () => Promise<void>, authorize: (state: UpdateState) => void) {
    return this.locks.request(lease,async () => {
      await probe()
      const state = await this.sample()
      authorize(state)
      if (action === 'check') await this.checkManually()
      else await this.apply(state.original,state.native ?? undefined,action === 'suppress')
      return this.sample()
    })
  }

  start() { return this.change('start') }
  status() { return this.change() }
  set(enabled: boolean) { return this.change(enabled) }
  async checkManually(): Promise<void> {
    if (!this.disposed) await this.invoke('updater.checkForUpdates', true)
  }
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    await this.change(false, true)
  }
}

export function hostUpdateReminder(version?: string): HostUpdateReminder | undefined {
  if (version !== '1.6.7' || process.platform !== 'win32') return
  try {
    const host = globalThis as { reqnode?: (name: string) => { ipcRenderer?: { invoke: Invoke } } }
    const ipc = host.reqnode?.('electron').ipcRenderer
    if (ipc?.invoke && navigator.locks) return new HostUpdateReminder(ipc.invoke.bind(ipc), localStorage, navigator.locks)
  } catch { /* Unsupported host: leave native settings untouched. */ }
}
