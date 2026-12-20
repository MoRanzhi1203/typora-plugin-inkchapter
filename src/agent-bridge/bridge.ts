import { execFile,spawn } from 'child_process'
import { instanceDigest,verifyInstance } from './instance-proof'
import type { Invitation } from './quick-access'
import type { ChildProcessWithoutNullStreams } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import type { SourcePort } from './document'
import { connectorLine, connectorVersion, frameLimit, protocol, structural, controlsView, taskNeedsInputCheck } from './protocol'
import { opaque } from './document'
import { DirectService } from './direct-service'
import { ClientTrust } from './client-trust'
import { Sessions } from './session'
import { configuration } from './agents'
import type { AgentId } from './agents'

export function installation() {
  const root = process.env.LOCALAPPDATA
  if (!root || !/^[a-z]:[\\/]/i.test(root)) return null
  const folder = path.join(root, 'InkChapter', 'AgentBridge')
  const exe = path.join(folder, 'InkChapterBroker.exe'), entry = path.join(folder, 'inkchapter-mcp.cjs')
  try {
    const manifest = path.join(folder, 'connector.json')
    if (fs.realpathSync.native(manifest).toLowerCase() !== manifest.toLowerCase() || fs.statSync(manifest).size > 1024) return null
    const info = JSON.parse(fs.readFileSync(manifest, 'utf8'))
    if (info.protocol !== protocol || !connectorLine(info.version) || connectorLine(info.version) !== connectorLine(connectorVersion)) return null
    for (const file of [exe, entry, ...['dll','deps.json','runtimeconfig.json'].map(ext => path.join(folder, 'InkChapterBroker.' + ext))]) {
      if (fs.realpathSync.native(file).toLowerCase() !== file.toLowerCase() || !fs.statSync(file).isFile()) return null
    }
    return { exe, entry, version: info.version as string }
  } catch { return null }
}
export class Bridge {
  private releaseHistory?: () => void
  private probes = new Map<string, (state: string) => void>()
  input(reply: (state: string) => void, retry = true) {
    const id = opaque()
    if (!this.child || !this.sessions || !process.ppid || this.probes.size >= 16) return reply('UNKNOWN')
    // A background timer can be throttled. Check the actual age even if the timeout has not fired.
    const started = Date.now(), focused = document.hasFocus(), hidden = document.hidden
    let moved = false
    const changed = () => { moved = true }
    window.addEventListener('blur',changed)
    window.addEventListener('focus',changed)
    document.addEventListener('visibilitychange',changed)
    const timer = setTimeout(() => this.probes.get(id)?.('UNKNOWN'), 1500)
    this.probes.set(id, state => {
      clearTimeout(timer)
      this.probes.delete(id)
      window.removeEventListener('blur',changed)
      window.removeEventListener('focus',changed)
      document.removeEventListener('visibilitychange',changed)
      const age = Date.now() - started
      if (state !== 'CLEAR') return reply(state)
      if (age < 0 || age >= 1500) return reply('UNKNOWN')
      // Never carry a clear result across a focus transition, or retry ACTIVE/UNKNOWN.
      if (moved || focused !== document.hasFocus() || hidden !== document.hidden) {
        if (retry) return this.input(reply,false)
        return reply('UNKNOWN')
      }
      reply('CLEAR')
    })
    this.write('INPUT ' + process.ppid + ' ' + id)
  }
  private inbox = new Map<string, unknown[]>()
  private forget(id: string) {
    this.inbox.delete(id)
    for (const [key, slot] of this.reservations) if (slot.id === id) this.reservations.delete(key)
  }
  // A probe may finish after another frame or a disconnect. Keep FIFO order per pipe.
  private enqueue(owner: Sessions, id: string, message: unknown) {
    const queue = this.inbox.get(id)
    if (queue) {
      if (queue.length >= 16) { this.forget(id); owner.drop(id, 'LIMIT_EXCEEDED') }
      else queue.push(message)
      return
    }
    const pending = [message]
    this.inbox.set(id, pending)
    const next = () => {
      if (this.inbox.get(id) !== pending || owner !== this.sessions) return
      if (!pending.length) { this.inbox.delete(id); return }
      const value = pending[0], tool = (value as { tool?: unknown } | null)?.tool
      const deliver = (state: string) => {
        if (this.inbox.get(id) !== pending || owner !== this.sessions) return
        try { owner.receive(id, value, state === 'CLEAR') } catch { owner.drop(id, 'INVALID_REQUEST') }
        pending.shift(); next()
      }
      const args = (value as { args?: unknown } | null)?.args
      if (taskNeedsInputCheck(tool) || structural(tool,args) || controlsView(tool,args) || typeof tool === 'string' && /^inkchapter_(propose_edits|propose_replacement|propose_diagnostic_fixes|execute_operation|undo_document|redo_document|plan_dispatch|read_dispatch|dispatch_assignment|change_paragraph_indent|set_document_lock|change_export_layout|change_typography|change_typography_template|apply_host_settings|apply_modules|change_settings|change_template|change_workflow|plan_close_tabs|close_tabs|reveal_file|plan_open_document|open_document|plan_document_file|create_document|save_document_as|save_document|request_apply|apply_resource_transfer|propose_resource_transfer|apply_image_scope|index_library|plan_image_conversion|execute_image_conversion|execute_image_placement|create_inline_share|cancel_window_images|execute_image_download|execute_document_image_download|execute_image_localization|execute_image_upload|create_repository_file|update_repository_file|publish_repository_share|create_share_manifest|export_document|apply_recovery|export_recovery|delete_recovery|query_gallery)$/.test(tool)) this.input(deliver)
      else deliver('CLEAR')
    }
    next()
  }
  private reservations = new Map<string, { id: string; reply: (ok: boolean) => void }>()
  private child?: ChildProcessWithoutNullStreams
  private timer?: ReturnType<typeof setInterval>
  private deadline = 0
  sessions?: Sessions
  state: 'disabled' | 'starting' | 'ready' | 'failed' = 'disabled'
  private endpoint?: { entry: string; route: string }
  get additionalWindow() { return this.endpoint && '--window=' + this.endpoint.route }
  configuration(id: AgentId,instance?:string) {
    return this.endpoint ? configuration(id, this.endpoint.entry, this.endpoint.route,instance) : ''
  }
  test = ''
  update = () => {}
  private service?:DirectService
  constructor(private port: SourcePort) {}
  listen() {
    const install=installation()
    if (!install) return
    try {
      this.service=new DirectService(path.dirname(path.dirname(install.exe)),this.port,
        ()=>{if (!this.child) this.start()},()=>this.stop())
      this.service.watch()
    } catch {this.service?.dispose();this.service=undefined}
  }
  get standby() {return this.service?.standby===true}
  toggle(enable:boolean) {
    try {
      if (!this.service) this.listen()
      this.service?.toggle(enable)
      if (enable) this.start();else this.stop()
    } catch {this.stop(true)}
  }
  dispose() {this.service?.dispose();this.stop()}
  async copyAccess(invite:Invitation) {
    const endpoint=this.endpoint,sessions=this.sessions,install=installation()
    if (!endpoint || !sessions || !install || install.entry!==endpoint.entry) return false
    const instance=opaque(),hello={host:endpoint.route,instance,challenge:opaque(),label:'local-setup',version:install.version}
    const proof=await new Promise<string>(resolve=>{
      execFile(install.exe,['prove',instance,instanceDigest(hello)],
        {windowsHide:true,cwd:path.dirname(install.exe),timeout:5000,maxBuffer:1024,encoding:'utf8'},
        (err,stdout)=>resolve(err?'':stdout))
    })
    const fingerprint=verifyInstance(hello,proof)
    if (!fingerprint || this.sessions!==sessions || this.endpoint!==endpoint) return false
    await navigator.clipboard.writeText(configuration(invite.client,endpoint.entry,endpoint.route,instance))
    return this.sessions===sessions && this.endpoint===endpoint && sessions.registerAccess(invite,fingerprint)
  }
  start() {
    if (this.child) return
    const install = installation()
    if (!install) return this.stop(true)
    this.state = 'starting'
    this.update()
    let child: ChildProcessWithoutNullStreams
    try { child = spawn(install.exe, ['serve'], { windowsHide: true, cwd: path.dirname(install.exe) }) }
    catch { return this.stop(true) }
    this.child = child
    const fail = () => { if (this.child === child) this.stop(true) }
    child.on('error', fail)
    child.stdin.on('error', fail)
    child.stdout.on('error', fail)
    child.stderr.resume()
    child.on('exit', code => { if (this.child === child) this.stop(code !== 0 || !this.sessions) })
    let buffer = ''
    child.stdout.setEncoding('utf8').on('data', (part: string) => {
      if (this.child !== child) return
      buffer += part
      while (buffer.includes('\n')) {
        const i = buffer.indexOf('\n'), line = buffer.slice(0, i)
        buffer = buffer.slice(i + 1)
        if (!this.sessions) {
          const match = /^READY 1\.4 ([0-9a-f]{32})$/.exec(line)
          if (!match) return fail()
          this.deadline = 0
          this.state = 'ready'
          this.endpoint = { entry: install.entry, route: match[1] }
          try { this.releaseHistory = this.port.observeHistory?.() } catch { return fail() }
          let trust:ClientTrust|undefined
          try { trust=new ClientTrust(path.dirname(path.dirname(install.exe))) } catch { /* optional local persistence unavailable */ }
          this.sessions = new Sessions({ ...this.port, exitIsolated:(exe,data)=>{
            if (path.relative(process.execPath,exe) || process.env.INKCHAPTER_QA_DATA!==data) throw Error('ISOLATION_REQUIRED')
            window.close()
          }, inputClear: () => new Promise(resolve => this.input(state => resolve(state === 'CLEAR'))) }, {
            trust,ping: reply => this.ping(reply),
            update: () => this.update(), close: id => {
              this.forget(id)
              this.write(id + ' -')
            },
            release: id => this.write('RELEASE ' + id),
            reserve: (id, keys, reply) => {
              const request = opaque()
              this.reservations.set(request, { id, reply })
              this.write(['RESERVE', id, request, ...keys].join(' '))
            },
            send: (id, message) => {
              const json = JSON.stringify(message)
              this.write(id + ' ' + (Buffer.byteLength(json) <= frameLimit ? json : '-'))
            },
          }, match[1])
          this.update()
        } else if (line.startsWith('INPUT ')) {
          const [, id, state] = line.split(' ')
          this.probes.get(id)?.(state)
        } else if (line.startsWith('RESERVED ')) {
          const [, key, status] = line.split(' ')
          const slot = this.reservations.get(key)
          this.reservations.delete(key)
          slot?.reply(status === 'OK')
        } else if (line === 'PONG') {
          this.deadline = 0
          this.test = '本机通道响应正常'
          for (const reply of this.pings.splice(0)) reply()
          this.update()
        } else {
          if (!/^[0-9a-f]{32} /.test(line)) return fail()
          const id = line.slice(0, 32), json = line.slice(33)
          if (json === '-') { this.forget(id); this.sessions.drop(id, 'CANCELLED', true) }
          else {
            try { this.enqueue(this.sessions, id, JSON.parse(json)) }
            catch { this.sessions?.drop(id, 'INVALID_REQUEST') }
          }
        }
        if (this.child !== child) return
      }
      if (buffer.length > 4200) fail()
    })
    this.deadline = Date.now() + 6000
    this.timer = setInterval(() => {
      if (this.deadline && Date.now() >= this.deadline) return fail()
      this.sessions?.tick()
    }, 1000)
  }
  private write(line: string) {
    if (!this.child) return
    if (this.child.stdin.writableLength > frameLimit * 2) return this.stop(true)
    this.child.stdin.write(line + '\n')
  }
  private pings: (() => void)[] = []
  ping(reply?: () => void) {
    if (!this.sessions || !this.child || this.pings.length >= 8) return false
    if (reply) this.pings.push(reply)
    if (this.deadline) return true
    this.deadline = Date.now() + 3000
    this.write('PING')
    return true
  }
  stop(failed = false) {
    const child = this.child
    this.child = undefined
    this.endpoint = undefined
    this.test = ''
    this.state = failed ? 'failed' : 'disabled'
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.releaseHistory?.()
    this.releaseHistory = undefined
    this.inbox.clear()
    this.reservations.clear()
    this.pings.length = 0
    for (const done of this.probes.values()) done('UNKNOWN')
    this.sessions?.transportClosed()
    this.sessions = undefined
    child?.stdin.destroy()
    if (child?.pid && child.exitCode == null) child.kill()
    this.update()
  }
}
