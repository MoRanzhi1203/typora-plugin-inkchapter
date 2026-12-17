import { diagnostic, feedbackText, type Issue } from '../core/feedback-issue'

export interface ProtectionNotice { kind: string; title: string; detail: string; hint: string; action: string }

type State = 'running' | 'warning' | 'info' | 'success' | 'error' | 'cancelled'

/** One window, one status area. A handle may settle only its own row, once. */
export class TaskStatus {
  private area?: HTMLElement
  private readonly pending = new Set<() => void>()
  private readonly results = new Map<string, () => void>()
  private disposed = false

  private readonly local = new Set<() => void>()
  private visible = true
  private summary?: HTMLButtonElement
  private expanded = false

  foreground(visible:boolean) {
    this.visible = visible
    if (this.area) this.area.hidden = !visible
  }
  documentChanged() {
    for (const remove of this.local) remove()
  }
  info(message:string) { this.report(message) }
  warning(message:string) { this.begin('墨章').warning(message) }
  error(message:string) { this.report(message,'error') }
  issue(issue:Issue) { this.begin(issue.title, issue.scope).issue(issue) }

  private arrange() {
    const area = this.area
    if (!area) return
    const rows = Array.from(area.querySelectorAll<HTMLElement>('.inkchapter-task'))
    if (!rows.length) {
      area.remove(); this.area = this.summary = undefined; this.expanded = false
      return
    }
    if (rows.length > 2) {
      if (!this.summary) {
        const summary = this.summary = document.createElement('button')
        summary.type = 'button'
        summary.onclick = () => { this.expanded = !this.expanded; this.arrange() }
        area.prepend(summary)
      }
      const active = rows.filter(row => row.dataset.state === 'running').length
      this.summary.textContent = (this.expanded ? '收起' : '展开') + ' · ' + rows.length + ' 条消息' + (active ? '，' + active + ' 项进行中' : '')
      this.summary.setAttribute('aria-expanded',String(this.expanded))
    } else {
      this.summary?.remove(); this.summary = undefined; this.expanded = false
    }
    area.classList.toggle('is-expanded',this.expanded)
    const important = rows.find(row => row.dataset.state === 'error') ?? rows.find(row => row.dataset.state === 'running')
    for (const row of rows) row.hidden = !!this.summary && !this.expanded && row !== important && (important != null || row !== rows[rows.length-1]) && !row.contains(document.activeElement)
  }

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

  begin(title: string, scope:Issue['scope'] = 'document') {
    const row = document.createElement('div')
    row.className = 'inkchapter-task'
    const label = document.createElement('span')
    const close = document.createElement('button')
    close.type = 'button'
    close.textContent = '×'
    close.setAttribute('aria-label','关闭任务提示')
    close.onmousedown = event => event.preventDefault()
    row.append(label,close)
    let settled = false, hovered = false
    let key: string | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let lifetime = 0
    const remove = () => {
      settled = true
      clearTimeout(timer)
      this.pending.delete(remove); this.local.delete(remove)
      if (key && this.results.get(key) === remove) this.results.delete(key)
      row.remove(); this.arrange()
    }
    const schedule = () => {
      if (!settled || !lifetime || !row.isConnected) return
      clearTimeout(timer)
      if (!hovered && !row.contains(document.activeElement)) timer = setTimeout(remove,lifetime)
    }
    close.onclick = remove
    row.onmouseenter = () => { hovered = true; schedule() }
    row.onmouseleave = () => { hovered = false; schedule() }
    row.addEventListener('focusin',schedule)
    row.addEventListener('focusout',() => queueMicrotask(schedule))
    const show = (state: State, text: string, issue?:Issue) => {
      if (settled || this.disposed) return
      clearTimeout(timer)
      if (!this.area) {
        const area = this.area = document.createElement('div')
        area.className = 'inkchapter-tasks'
        area.hidden = !this.visible
        area.dataset.inkchapterUiRoot = 'true'
        area.setAttribute('role','status'); area.setAttribute('aria-live','polite')
        document.body.append(area)
      }
      if (!row.parentNode) this.area.append(row)
      if (state === 'running' && row.dataset.state === state && label.textContent === text) return
      row.dataset.state = state
      const message = feedbackText(text)
      label.textContent = message
      if (state !== 'running') {
        settled = true
        key = [scope,state,issue ? diagnostic(issue) : '',message].join(':')
        this.results.get(key)?.()
        this.results.set(key,remove)
        if (issue) {
          row.classList.add('ic-issue')
          const heading = document.createElement('strong')
          heading.textContent = message
          const detail = document.createElement('details')
          const summary = document.createElement('summary')
          summary.textContent = '技术详情'
          const copy = document.createElement('button')
          copy.type = 'button'; copy.textContent = '复制诊断'
          copy.onclick = async () => {
            try { await navigator.clipboard.writeText(diagnostic(issue)); copy.textContent = '已复制' }
            catch { copy.textContent = '复制失败，请手动选择' }
          }
          detail.append(summary,diagnostic(issue),copy)
          label.replaceChildren(heading)
          for (const line of [issue.explanation,issue.verified,issue.action]) if (line) {
            const p = document.createElement('div'); p.textContent = feedbackText(line); label.append(p)
          }
          label.append(detail)
          if (issue.retry) {
            const retry = document.createElement('button')
            retry.type = 'button'; retry.textContent = '重试'
            retry.onclick = () => { if (this.pending.has(remove)) { remove(); issue.retry?.() } }
            label.append(retry)
          }
        }
        lifetime = issue?.persistent || issue?.risk === 'critical' ? 0 : state === 'error' ? 8000 : 3800
        schedule()
      }
      this.arrange()
    }
    if (!this.disposed) {
      this.pending.add(remove)
      if (scope === 'document' || scope === 'object') this.local.add(remove)
      timer = setTimeout(() => show('running', title), 250)
    }
    return {
      progress: (text: string) => show('running', text),
      info: (text: string) => show('info', text),
      warning: (text: string) => show('warning', text),
      success: (text: string) => show('success', text),
      error: (text: string) => show('error', text),
      issue: (issue: Issue) => show(issue.risk === 'warning' ? 'warning' : 'error', issue.title, issue),
      cancel: (text = title + '已取消') => show('cancelled', text),
      close: () => { if (!settled) remove() },
    }
  }

  dispose(): void {
    this.disposed = true
    for (const remove of this.pending) remove()
  }
}
