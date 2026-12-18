type NativeSave = (saveAs?: boolean, automatic?: boolean, switching?: boolean) => Promise<unknown>

type NativeSync = (...args: unknown[]) => unknown

/** Typora 1.6.7 calls sync() synchronously after the non-cancellable will-save
 * listeners. An undefined snapshot exits before validation, markSaved and the
 * native write queue. This is NOT a conditional write: the recovery await and
 * the asynchronous writer are still outside the renderer's veto boundary. */
export function guardNativeSave(
  host: { saveUseNode?: NativeSave; sync?: unknown; bundle?: { filePath?: string | null } },
  allow: (switching: boolean, synchronized: boolean) => boolean,
  warn: () => void,
  track?: (result: Promise<unknown>) => void,
) {
  const original = host.saveUseNode
  if (typeof original !== 'function') return () => {}
  let active = true
  const guarded: NativeSave = function (this: unknown, ...args) {
    if (!active) return original.apply(this, args)
    const path = host.bundle?.filePath
    const permitted = (synchronized: boolean) => {
      try { return path === host.bundle?.filePath && allow(args[2] === true, synchronized) }
      catch { return false }
    }
    if (!permitted(false)) {
      warn()
      return Promise.resolve(false)
    }
    if (typeof host.sync !== 'function') return original.apply(this, args)
    const sync = host.sync as NativeSync
    let scoped = true, refused = false
    const checked: NativeSync = function (this: unknown, ...params) {
      const snapshot = sync.apply(this, params)
      if (scoped && active && !params.length && snapshot !== undefined && (refused || !permitted(true))) {
        refused = true
        return undefined
      }
      return snapshot
    }
    // Keep the hook local to this stack, never across an await or a document switch.
    host.sync = checked
    let result: Promise<unknown>
    try { result = original.apply(this, args) }
    finally {
      scoped = false
      if (host.sync === checked) host.sync = sync
    }
    if (!refused) {
      track?.(result)
      return result
    }
    warn()
    return result.then(() => false)
  }
  host.saveUseNode = guarded
  return () => {
    active = false
    if (host.saveUseNode === guarded) host.saveUseNode = original
  }
}
