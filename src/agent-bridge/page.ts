import { SettingTab } from '@typora-community-plugin/core'
import type { InkChapterSettingsHome } from '../settings/inkchapter-settings-home'
import type { SourceSession } from '../modules/source-session'
import type { SourcePort } from './document'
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
    const pending = all.find(p => p.pending)
    if (this.prompt && this.prompt.dataset.peer !== pending?.id) {
      this.prompt.close()
      this.prompt.remove()
      this.prompt = undefined
    }
    if (pending && sessions && !this.prompt) {
      const dialog = this.prompt = document.createElement('dialog')
      dialog.className = 'inkchapter-agent'
      dialog.dataset.peer = pending.id
      text(dialog, 'h3', '允许读取当前文档？')
      text(dialog, 'p', pending.label + ' · 本窗口 · ' + pending.document)
      text(dialog, 'p', '仅本次连接，最长 15 分钟，切稿即失效。正文包含全文及其中的链接。检查包含大纲、章节与诊断。')
      text(dialog, 'p', risk)
      const deny = () => sessions.decide(pending.id, 'deny')
      button(dialog, '拒绝', deny)
      button(dialog, '仅正文', () => sessions.decide(pending.id, 'read'))
      button(dialog, '正文及检查', () => sessions.decide(pending.id, 'inspect'))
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
      const row = text(el, 'p', peer.label + ' · ' + peer.document + (peer.inspect ? ' · 正文及检查' : ' · 仅正文') +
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
  const page = new AgentPage(new Bridge({ ...facts, read() {
    const b = source.binding()
    if (!b.activePath || b.activePath !== b.editorPath || b.mismatch) throw Error('DOCUMENT_UNBOUND')
    const lease = source.lease()
    if (lease.key !== b.activePath || !lease.root?.isConnected || typeof lease.markdown !== 'string') throw Error('DOCUMENT_UNBOUND')
    return lease
  } }))
  const remove = home.addPage({ id: 'agent-bridge', title: page.name, secondary: true, view: page })
  return () => { page.dispose(); remove() }
}
