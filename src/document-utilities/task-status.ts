export interface ProtectionNotice { kind: string; title: string; detail: string; hint: string; action: string }

type State = 'running' | 'info' | 'success' | 'error' | 'cancelled'

/** One window, one status area. A handle may settle only its own row, once. */
export class TaskStatus {
  private area?: HTMLElement
  private readonly pending = new Set<() => void>()
  private readonly results = new Map<string, () => void>()
  private disposed = false

  /** Existing services report a single terminal result, without a start event. */
  report(message: string, kind: 'info' | 'error' = 'info'): void {
    const task = this.begin('墨章')
    if (kind === 'error') task.error(message)
    else task.info(message)
  }

  /** Sticky document protection is separate from transient task completion and never takes focus. */
  protection(initial: ProtectionNotice, open: () => void, dismiss: () => void, retry: () => void) {
    const row = document.createElement('div')
    row.className = 'inkchapter-task ic-protection'
    row.dataset.inkchapterUiRoot = 'true'
    row.setAttribute('role','status')
    const heading = document.createElement('div'), title = document.createElement('strong')
    const icon = document.createElementNS('http://www.w3.org/2000/svg','svg')
    const shape = document.createElementNS(icon.namespaceURI,'path')
    icon.setAttribute('viewBox','0 0 24 24'); icon.setAttribute('aria-hidden','true')
    shape.setAttribute('d','M12 2 3 6v6q1 6 9 10 8-4 9-10V6Z M12 7v6m0 3v1')
    icon.append(shape)
    const detail = document.createElement('div'), hint = document.createElement('small'), actions = document.createElement('div')
    const close = () => { row.remove(); this.pending.delete(close) }
    const defer = () => { close(); dismiss() }
    const button = (label:string,fn:()=>void) => {
      const b = document.createElement('button')
      b.type='button'; b.textContent=label; b.onmousedown=e=>e.preventDefault(); b.onclick=fn
      return b
    }
    const hide=button('×',defer); hide.setAttribute('aria-label','收起通知')
    heading.append(icon,title,hide)
    const primary=button('',open), later=button('稍后处理',defer), again=button('重试保护',retry)
    actions.append(again,primary,later)
    row.append(heading,detail,hint,actions)
    const update = (notice:ProtectionNotice) => {
      row.dataset.kind=notice.kind
      title.textContent=notice.title; detail.textContent=notice.detail; hint.textContent=notice.hint
      primary.textContent=notice.action; again.hidden=notice.kind!=='failed'; later.hidden=!again.hidden
      actions.hidden=notice.kind==='protecting'
    }
    update(initial)
    if (!this.disposed) { this.pending.add(close); document.body.append(row) }
    return { update, close }
  }

  begin(title: string) {
    const doc = document
    const row = doc.createElement('div')
    row.className = 'inkchapter-task'
    const label = doc.createElement('span')
    const close = doc.createElement('button')
    close.type = 'button'
    close.textContent = '×'
    close.setAttribute('aria-label', '关闭任务提示')
    close.onmousedown = event => event.preventDefault()
    row.append(label, close)
    let settled = false
    let resultKey: string | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const remove = () => {
      settled = true
      clearTimeout(timer)
      this.pending.delete(remove)
      if (resultKey && this.results.get(resultKey) === remove) this.results.delete(resultKey)
      row.remove()
      if (!this.area?.childElementCount) {
        this.area?.remove()
        this.area = undefined
      }
    }
    close.onclick = remove
    const show = (state: State, text: string) => {
      if (settled || this.disposed) return
      clearTimeout(timer)
      if (!this.area) {
        this.area = doc.createElement('div')
        this.area.className = 'inkchapter-tasks'
        this.area.setAttribute('data-inkchapter-ui-root', 'true')
        this.area.setAttribute('role', 'status')
        this.area.setAttribute('aria-live', 'polite')
        doc.body.append(this.area)
      }
      if (!row.parentNode) this.area.append(row)
      row.dataset.state = state
      const message = text.replace(/^墨章[：:]\s*/, '')
      label.textContent = message
      label.title = message
      if (state !== 'running') {
        settled = true
        // Repeated shortcuts can finish with the same hint. Keep only the
        // newest result and its timeout, never displace a running operation.
        resultKey = state + ':' + message
        this.results.get(resultKey)?.()
        this.results.set(resultKey, remove)
        timer = setTimeout(remove, state === 'error' ? 8000 : 3800)
      }
    }
    if (!this.disposed) {
      this.pending.add(remove)
      timer = setTimeout(() => show('running', title), 250)
    }
    return {
      progress: (text: string) => show('running', text),
      info: (text: string) => show('info', text),
      success: (text: string) => show('success', text),
      error: (text: string) => show('error', text),
      cancel: (text = title + '已取消') => show('cancelled', text),
      close: () => { if (!settled) remove() },
    }
  }

  dispose(): void {
    this.disposed = true
    for (const remove of this.pending) remove()
  }
}
