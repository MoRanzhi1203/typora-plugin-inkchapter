import { display, outline, Refusal, sameDocument } from './document'
import type { SourcePort } from './document'
import { purposes } from './assignments'
import type { Purpose } from './assignments'
import { messages } from './protocol'
import type { Bridge } from './bridge'

export function element<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, value = '') {
  const node = document.createElement(tag)
  node.textContent = value
  parent.appendChild(node)
  return node
}
export function button(parent: HTMLElement, label: string, act: () => void) {
  const b = element(parent, 'button', label)
  b.type = 'button'
  b.onclick = event => { if (event.isTrusted) act() }
  return b
}
function option(select: HTMLSelectElement, value: string, label: string) {
  element(select, 'option', label).value = value
}
export function dispatchDialog(bridge: Bridge, port: SourcePort, blocked: () => boolean, preferred?: string) {
  const sessions = bridge.sessions
  const ready = sessions?.list().filter(p => p.connected && p.listening) ?? []
  const lease = port.read(), range = document.getSelection()
  const selected = lease.root && range?.rangeCount === 1 && !range.isCollapsed &&
    lease.root.contains(range.getRangeAt(0).commonAncestorContainer) ? range.toString() : ''
  const dialog = document.createElement('dialog')
  dialog.className = 'inkchapter-agent agent-dispatch'
  dialog.setAttribute('aria-label', '交给 Agent 分析')
  element(dialog,'h3','交给 Agent 分析')
  element(dialog,'p',display(lease) + ' · 当前窗口')
  const agent = element(element(dialog,'label','接收会话'), 'select')
  for (const p of ready) option(agent, p.id, p.client.name + ' · ' + p.session.slice(0,8) + (p.inboxOnly ? ' · 仅本次范围' : ' · 已有正文权限'))
  if (preferred && ready.some(p => p.id === preferred)) agent.value = preferred
  if (!ready.length) option(agent,'','等待连接 · 请先在新会话中接收任务')
  const kind = element(element(dialog,'label','任务与范围'), 'select')
  for (const key of Object.keys(purposes) as Purpose[]) option(kind,key,purposes[key])
  if (selected) kind.value = 'selection'
  const sections = element(dialog,'select')
  sections.setAttribute('aria-label','选择章节')
  sections.hidden = true
  const note = element(element(dialog,'label','补充要求（可选）'),'textarea')
  note.rows = 2; note.maxLength = 600
  const tip = element(dialog,'p','仅向选定的接收会话发送下方预览。外部客户端可能转交云端模型。修改、传输和导出仍需另行授权与确认。')
  const preview = element(dialog,'pre'); preview.hidden = true
  let revision = '', owner = '', composing = false
  note.addEventListener('compositionstart', () => { composing = true })
  note.addEventListener('compositionupdate', () => { composing = true })
  note.addEventListener('compositionend', e => { if (e.isTrusted) composing = false })
  note.addEventListener('beforeinput', e => { if (e.isComposing) composing = true })
  function invalidate() {
    if (owner) sessions?.discardPreview(owner)
    revision = owner = ''; preview.textContent = ''; preview.hidden = true; send.disabled = true
    sections.hidden = kind.value !== 'section'
    if (!sections.hidden && !sections.options.length) {
      try { outline(lease.markdown).forEach((n,i) => option(sections,String(i),n.line + ' · ' + n.title.slice(0,90))) }
      catch { tip.textContent = messages.LIMIT_EXCEEDED }
    }
  }
  function close() {
    if (owner) sessions?.discardPreview(owner)
    dialog.close(); dialog.remove(); dialog.replaceChildren()
  }
  function failure(e: unknown) { tip.textContent = messages[e instanceof Refusal ? e.code : 'INTERNAL_ERROR'] }
  const actions = element(dialog,'div')
  actions.className = 'agent-dispatch-actions'
  const review = button(actions,'预览任务', () => {
    invalidate()
    if (!sessions || !agent.value || composing) return
    try {
      const draft = sessions.prepare(agent.value,kind.value as Purpose,lease,note.value,selected,sections.selectedIndex)
      owner = agent.value; revision = draft.revision
      tip.textContent = '即将发送 ' + draft.payload.length + ' 个字符及任务要求。请核对接收会话和内容，外部客户端可能使用云端模型。'
      preview.textContent = [purposes[kind.value as Purpose],draft.note,draft.payload].join('\n')
      preview.hidden = false; send.disabled = false
    } catch (e) { failure(e) }
  })
  review.disabled = !ready.length
  const send = button(actions,'确认发送', () => {
    if (!sessions || !revision || composing) return
    const approved = revision
    // Keep focus inside the modal while the native input probe is in flight.
    review.focus()
    send.disabled = true
    bridge.input(state => {
      if (!dialog.open || revision !== approved) return
      try {
        if (state !== 'CLEAR' || blocked() || composing || !document.hasFocus() || document.hidden || !dialog.contains(document.activeElement)) throw new Refusal('IME_ACTIVE')
        if (bridge.sessions !== sessions) throw new Refusal('HOST_OFFLINE')
        sessions.dispatch(owner,approved); close()
        port.feedback?.('已排队，等待所选 Agent 接收。可在联通页查看或取消。',false)
      } catch (e) { invalidate(); failure(e) }
    })
  })
  send.disabled = true
  button(actions,'复制任务说明', () => {
    navigator.clipboard.writeText(purposes[kind.value as Purpose] + '\n' + note.value).then(() => {
      tip.textContent = '已复制说明，不含文稿，未发送。'
    }, () => { tip.textContent = '复制失败，请手动复制说明。' })
  })
  button(actions,'取消',close)
  dialog.oncancel = e => { e.preventDefault(); close() }
  for (const control of [agent,kind,sections,note]) control.oninput = invalidate
  document.body.appendChild(dialog); dialog.showModal()
  return { dialog, close, current() {
    try {
      const live = port.read()
      return sessions === bridge.sessions && sameDocument(live,lease) && live.revision === lease.revision && live.markdown === lease.markdown
    } catch { return false }
  } }
}
