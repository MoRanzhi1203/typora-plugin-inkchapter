import { SettingTab } from '@typora-community-plugin/core'
import type { InkChapterSettingsHome } from '../settings/inkchapter-settings-home'
import type { SourceSession } from '../modules/source-session'
import type { SourcePort } from './document'
import { captureEditorView } from '../infrastructure/typora-adapter'
import { agentWriter, observeHistory } from './writer'
import { Bridge, installation } from './bridge'
import './page.scss'

function text(parent: HTMLElement, tag: string, value: string) {
  const node = document.createElement(tag)
  node.textContent = value
  parent.appendChild(node)
  return node
}
function button(parent: HTMLElement, label: string, act: () => void) {
  const b = text(parent, 'button', label) as HTMLButtonElement
  b.type = 'button'
  b.onclick = event => { if (event.isTrusted) act() }
  return b
}
const risk = '外部客户端可能将获准内容发送至第三方云端模型。名称由客户端自报，请仅在本人刚发起连接时授权。'
class AgentPage extends SettingTab {
  get name() { return 'Agent 联通' }
  private visible = false
  private prompt?: HTMLDialogElement
  private restoreView?: () => void
  constructor(private bridge: Bridge) {
    super()
    bridge.update = () => this.refresh()
  }
  onshow() { this.visible = true; this.refresh() }
  onhide() { this.visible = false }
  dispose() {
    this.bridge.update = () => {}
    this.prompt?.remove()
    this.bridge.stop()
    this.containerEl.replaceChildren()
  }
  private refresh() {
    const bridge = this.bridge, sessions = bridge.sessions, all = sessions?.list() ?? []
    const reviewPeer = all.find(p => p.review)
    const review = reviewPeer?.review
    const pending = review ? undefined : all.find(p => p.pending)
    const target = review?.revision ?? pending?.id
    const scroll = this.prompt?.querySelector('.agent-changes')?.scrollTop ?? 0
    if (this.prompt && this.prompt.dataset.peer !== target) {
      this.prompt.close()
      this.prompt.remove()
      this.prompt = undefined
      if (!target) { this.restoreView?.(); this.restoreView = undefined }
    }
    if (sessions && reviewPeer && review && !this.prompt) {
      this.restoreView ??= captureEditorView()
      const { id, label, document: name } = reviewPeer
      const { revision, groups } = review
      const dialog = this.prompt = document.createElement('dialog')
      dialog.className = 'inkchapter-agent agent-review'
      dialog.dataset.peer = revision
      dialog.setAttribute('aria-label', '确认正文修改')
      text(dialog, 'h3', '核对本次修改 · ' + name)
      text(dialog, 'p', label + ' · 本窗口 · ' + new Date(review.expiresAt).toLocaleTimeString() + ' 前有效')
      text(dialog, 'p', '提案说明：' + review.summary.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ')).className = 'agent-summary'
      const info = review.diagnostics == null ? '原稿诊断未核实' : '原稿诊断 ' + review.diagnostics + ' 条'
      text(dialog, 'p', info + ' · 预检未发现冲突，确认时复核。仅修改编辑器，不主动保存。')
      const rows = text(dialog, 'div', '')
      rows.className = 'agent-changes'
      let plus = 0, minus = 0
      groups.forEach(({ changes, selected }, index) => {
        const row = text(rows, 'div', '')
        const line = text(row, 'label', '')
        const box = document.createElement('input')
        box.type = 'checkbox'; box.checked = selected
        box.onchange = e => { if (e.isTrusted) sessions.select(id, revision, index) }
        line.appendChild(box)
        text(line, 'span', ' 第 ' + changes[0].line + ' 行 · ' + (changes[0].section || '正文') + (changes.length > 1 ? '（整组）' : ''))
        for (const change of changes) {
          const show = (sign: string, value: string) => {
            const lines = value ? value.split(/\r\n|\n|\r/) : []
            if (value.endsWith('\n') || value.endsWith('\r')) lines.pop()
            const out = text(row, 'pre', sign + ' ' + (value ? value.replace(/\r/g, '␍').replace(/\n/g, '↵\n').replace(/\t/g, '⇥') : '（空）'))
            out.className = sign === '+' ? 'agent-plus' : 'agent-minus'
            return selected ? lines.length : 0
          }
          text(row, 'small', '位置 ' + change.start + '–' + change.end)
          minus += show('−', change.before); plus += show('+', change.after)
        }
      })
      const actions = text(dialog, 'div', '')
      text(actions, 'span', '已选 ' + review.selectedChanges + ' 处 · −' + minus + ' 行 / +' + plus + ' 行 ')
      const deny = () => sessions.approve(id, revision, false)
      button(actions, '拒绝修改', deny)
      button(actions, '撤销连接', () => sessions.drop(id))
      button(actions, '确认应用所选', () => sessions.approve(id, revision, true)).disabled = !review.selectedChanges
      dialog.oncancel = e => { e.preventDefault(); deny() }
      document.body.appendChild(dialog)
      dialog.showModal()
      rows.scrollTop = scroll
    }
    if (pending && sessions && !this.prompt) {
      const dialog = this.prompt = document.createElement('dialog')
      dialog.className = 'inkchapter-agent'
      dialog.dataset.peer = pending.id
      text(dialog, 'h3', '允许本次连接访问当前文档？')
      text(dialog, 'p', pending.label + ' · 本窗口 · ' + pending.document)
      text(dialog, 'p', '仅本次连接，最长 15 分钟，切稿即失效。正文包含全文及其中的链接。检查包含大纲、章节与诊断。')
      text(dialog, 'p', '允许提案包含正文及检查。每次修改仍须在此窗口预览并另行确认。')
      text(dialog, 'p', risk)
      const deny = () => sessions.decide(pending.id, 'deny')
      button(dialog, '拒绝', deny)
      button(dialog, '仅正文', () => sessions.decide(pending.id, 'read'))
      button(dialog, '正文及检查', () => sessions.decide(pending.id, 'inspect'))
      button(dialog, '允许提案', () => sessions.decide(pending.id, 'propose'))
      dialog.oncancel = e => { e.preventDefault(); deny() }
      document.body.appendChild(dialog)
      dialog.showModal()
    }
    if (!this.visible) return
    const el = this.containerEl
    el.classList.add('inkchapter-agent')
    el.replaceChildren()
    const info = installation(), running = !!sessions || bridge.state === 'starting'
    const state = pending ? '等待授权' : all.some(p => p.connected) ? '已连接' :
      ({ ready: '等待连接', disabled: '已关闭', starting: '正在启动', failed: '连接异常，请检查安装和运行环境' })[bridge.state]
    text(el, 'h3', 'Agent 联通 · ' + state)
    text(el, 'p', risk)
    if (info) text(el, 'p', '本机连接程序 ' + info.version + ' · 协议兼容 · 本窗口有效')
    else text(el, 'p', '未安装或版本不兼容。请安装 Node.js、.NET 8 和配套连接程序至 %LOCALAPPDATA%\\InkChapter\\AgentBridge。')
    button(el, running ? '关闭联通' : '开启联通', () => running ? bridge.stop() : bridge.start()).disabled = !info && !running
    if (!sessions) return
    button(el, '测试本机通道', () => bridge.ping())
    if (bridge.test) text(el, 'span', bridge.test)
    text(el, 'p', '将下面配置复制到本机 Codex，重新加载 MCP 后调用 get_active_document 请求配对。重开联通需更新窗口标识。')
    text(el, 'pre', bridge.config)
    button(el, '复制 Codex 配置', () => {
      navigator.clipboard.writeText(bridge.config).then(() => text(el, 'span', '已复制'), () => text(el, 'span', '请手动复制'))
    })
    for (const peer of all.filter(p => p.connected)) {
      const row = text(el, 'p', peer.label + ' · ' + peer.document + (peer.propose ? ' · 可提案，逐次审批' : peer.inspect ? ' · 正文及检查' : ' · 仅正文') +
        ' · 已连接 ' + Math.floor((Date.now() - peer.started) / 1000) + ' 秒 ')
      button(row, '撤销', () => sessions.drop(peer.id))
    }
    const details = text(el, 'details', '') as HTMLDetailsElement
    text(details, 'summary', '本次联通记录（仅内存，最近 100 条）')
    details.ontoggle = () => {
      if (!details.open) return
      details.querySelector('pre')?.remove()
      text(details, 'pre', sessions.audit.map(a => [new Date(a.time).toLocaleTimeString(), a.session.slice(0,8), a.action, a.result, a.ms + 'ms'].join(' ')).join('\n'))
    }
    button(details, '清空记录', () => { sessions.audit.length = 0; this.refresh() })
  }
}

export function addAgentPage(home: InkChapterSettingsHome, source: SourceSession, facts: Omit<SourcePort, 'read'>) {
  const page = new AgentPage(new Bridge({ ...facts, writer: agentWriter(source, facts.refresh),
    captions: () => source.captionPrefixes(),
    observeHistory: () => observeHistory(source),
    feedback: (message, warning) => warning ? source.tasks.warning(message) : source.tasks.info(message),
    read() {
      const b = source.binding()
      if (!b.activePath || b.activePath !== b.editorPath || b.mismatch) throw Error('DOCUMENT_UNBOUND')
      const lease = source.lease()
      if (lease.key !== b.activePath || !lease.root?.isConnected || typeof lease.markdown !== 'string') throw Error('DOCUMENT_UNBOUND')
      return lease
    } }))
  const remove = home.addPage({ id: 'agent-bridge', title: page.name, secondary: true, view: page })
  return () => { page.dispose(); remove() }
}
