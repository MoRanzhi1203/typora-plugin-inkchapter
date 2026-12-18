type NativeSave = (saveAs?: boolean, automatic?: boolean, switching?: boolean) => Promise<unknown>

/** Typora's ordinary save command runs before the non-cancellable will-save
 * notification and before markSaved(). Return its native failure value, never
 * mark the buffer clean or redirect the destination. Save As can write the
 * original before showing the picker, so it needs the same preflight. */
export function guardNativeSave(host: { saveUseNode?: NativeSave }, allow: (switching: boolean) => boolean, warn: () => void) {
  const original = host.saveUseNode
  if (typeof original !== 'function') return () => {}
  let active = true
  const guarded: NativeSave = function (this: unknown, ...args) {
    if (active) {
      let allowed = false
      try { allowed = allow(args[2] === true) } catch { /* unbound editor or unreadable disk */ }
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
