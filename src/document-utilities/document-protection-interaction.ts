/** M10 foreground eligibility only. Never owns a save, a reload or a document version. */
export class ProtectionInteraction {
  private timer?: ReturnType<typeof setTimeout>
  private readonly observer: MutationObserver
  private suspended = false
  private disposed = false
  private classes = ''
  constructor(private readonly refresh: () => boolean, private readonly render: () => void,
    private readonly modalClosed?: () => void) {
    this.classes = this.signals()
    this.observer = new MutationObserver(() => {
      const next = this.signals()
      if (next === this.classes) return
      const closed = this.classes.includes('modal-open') && !next.includes('modal-open')
      this.classes = next
      if (closed) this.modalClosed?.()
      this.resume()
    })
    this.observer.observe(document.body,{attributes:true,attributeFilter:['class']})
    window.addEventListener('blur',this.suspend)
    window.addEventListener('beforeunload',this.suspend)
    window.addEventListener('pagehide',this.suspend)
    window.addEventListener('focus',this.resume)
    window.addEventListener('pageshow',this.resume)
    document.addEventListener('visibilitychange',this.resume)
  }
  private signals() {
    return ['modal-open','typora-sourceview-on'].filter(name=>document.body.classList.contains(name)).join(':')
  }
  private ready() {
    return !this.disposed && document.visibilityState === 'visible' && document.hasFocus() && !this.signals() &&
      !document.querySelector('#common-dialog.in, dialog[open]:not([data-inkchapter-ui-root])')
  }
  get available() { return !this.suspended && this.ready() }
  readonly suspend = () => {
    clearTimeout(this.timer); this.timer=undefined
    this.suspended=true
    if (!this.disposed) this.render()
  }
  readonly resume = () => {
    if (this.disposed) return
    this.suspend()
    // Wait for the host to settle. Revalidate before releasing the foreground, even if the status string did not change.
    if (!this.ready()) return
    this.timer=setTimeout(()=>{
      this.timer=undefined
      if (!this.ready() || !this.refresh() || !this.ready()) return
      this.suspended=false
      this.render()
    },120)
  }
  dispose() {
    this.disposed=true; clearTimeout(this.timer); this.timer=undefined
    this.observer.disconnect()
    window.removeEventListener('blur',this.suspend)
    window.removeEventListener('beforeunload',this.suspend)
    window.removeEventListener('pagehide',this.suspend)
    window.removeEventListener('focus',this.resume)
    window.removeEventListener('pageshow',this.resume)
    document.removeEventListener('visibilitychange',this.resume)
  }
}
