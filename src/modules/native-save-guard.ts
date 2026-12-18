type NativeSave = (saveAs?: boolean, automatic?: boolean, switching?: boolean) => Promise<unknown>

/** Typora's ordinary save command runs before the non-cancellable will-save
 * notification and before markSaved(). Return its native failure value, never
 * mark the buffer clean or redirect the destination. Save As remains native. */
export function guardNativeSave(host: { saveUseNode?: NativeSave }, allow: () => boolean, warn: () => void) {
  const original = host.saveUseNode
  if (typeof original !== 'function') return () => {}
  let active = true
  const guarded: NativeSave = function (this: unknown, ...args) {
    if (active && !args[0]) {
      let allowed = false
      try { allowed = allow() } catch { /* unbound editor or unreadable disk */ }
      if (!allowed) {
        warn()
        return Promise.resolve(false)
      }
    }
    return original.apply(this, args)
  }
  host.saveUseNode = guarded
  return () => {
    active = false
    if (host.saveUseNode === guarded) host.saveUseNode = original
  }
}
