/** Supplement SourceSession's document listener. Never store key or composition text.
 * Some hosts synthesize compositionend; require a subsequent native boundary in that case. */
export class InputGuard {
  revision=0
  private lastActivity=0
  get recent() {return this.lastActivity!==0 && performance.now()-this.lastActivity<900}
  private pending = new Map<Element, 'active' | 'ending' | 'process'>()
  private names = ['compositionstart','compositionupdate','compositionend','beforeinput','input','keydown','keyup','pointerdown','cut','paste','drop','wheel']
  private observe = (e: Event) => {
    if (!(e.target instanceof Element)) return
    const root = e.target.closest('#write, #typora-source')
    if (!root) return
    if (e.isTrusted) {this.revision++;this.lastActivity=performance.now()}
    const key = e as KeyboardEvent, input = e as InputEvent
    const wasPending = this.pending.has(root)
    if (e.type === 'compositionend') {
      if (e.isTrusted) this.pending.delete(root)
      else if (this.pending.has(root)) this.pending.set(root, 'ending')
    } else if (e.type === 'compositionstart' || e.type === 'compositionupdate' || input.isComposing ||
        input.inputType === 'insertCompositionText' || input.inputType === 'deleteCompositionText') this.pending.set(root, 'active')
    else if (e.type === 'keydown' && (key.keyCode === 229 || key.key === 'Process')) {
      if (!this.pending.has(root)) this.pending.set(root, 'process')
    } else if (e.isTrusted && input.isComposing === false && this.pending.get(root) !== 'active' &&
        (e.type === 'input' || (e.type === 'keyup' && this.pending.get(root) === 'ending'))) this.pending.delete(root)
    // An isolated isComposing or Process signal can arrive and disappear between two polls.
    if (!wasPending && this.pending.has(root)) this.onPending?.()
  }
  constructor(private onPending?: () => void) { for (const name of this.names) window.addEventListener(name, this.observe, true) }
  get blocked() {
    for (const root of this.pending.keys()) if (!root.isConnected) this.pending.delete(root)
    return !!this.pending.size
  }
  dispose() {
    for (const name of this.names) window.removeEventListener(name, this.observe, true)
    this.pending.clear()
  }
}
