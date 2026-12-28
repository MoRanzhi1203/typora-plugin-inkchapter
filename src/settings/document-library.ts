import { errorCode, operationError } from '../resources/index'
import { filterDocuments } from '../resources/libraries'
import type { DocumentRow, Libraries, Library, LibraryInput } from '../resources/libraries'

export const labels = {
  untracked:'未同步', clean:'已同步', local:'本地修改', remote:'远端修改', both:'双方修改', syncing:'同步中',
  failed:'同步失败', conflict:'冲突', offline:'离线', deleted:'远端删除',
}
const errors:Record<string,string> = {
  GITHUB_AUTH:'请核对凭据或本机 GitHub CLI 登录。', GITHUB_LIMIT:'请求受限，请稍后重试。',
  GITHUB_BRANCH:'分支不存在。', GITHUB_DIRECTORY:'请选择已有根目录。', GITHUB_REPOSITORY:'仓库不可访问。',
  LOCAL_CONFLICT:'本地文件或配置已有变化，已保留原件。', REMOTE_CONFLICT:'远端版本已变化，请先刷新并比较。',
  REMOTE_READ_ONLY:'仓库只读或未获写入授权。', CANCELLED:'已取消，请核对已完成的步骤。',
  VISIBILITY_CHANGED:'仅支持已核实的公开仓库。', OFFLINE:'本目录暂无离线缓存。', INVALID_PATH:'路径不安全或越界。',
  UNSAVED:'请先在 Typora 保存并确认当前文档。', UNSAFE_CONTENT:'检测到凭据、私有路径或不安全内容，操作已停止。',
  HOST_PATH_LIMIT:'图片或文档路径超出宿主限制。请缩短目录、选择较深的库根或下载到更短的路径。',
  ASSET_MISSING:'缺少关联图片。同步不会自动公开新图片，请确认后用“同步项目资源”上传。', BUSY:'另一个操作仍在进行，请查看恢复记录。',
  GITHUB_WRITE_UNKNOWN:'写入结果不明，请先刷新核对。', STALE_PLAN:'内容或配置已变化，请重新选择。',
}
export function message(e:unknown) {
  const code = errorCode(e)
  return errors[code] ?? '操作未完成（' + code + '）。请核对连接、权限和文件状态。'
}
export function element<K extends keyof HTMLElementTagNameMap>(tag:K,text = '') {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}
export function button(title:string, fn:()=>void, disabled = '') {
  const b = element('button',title)
  b.type = 'button'
  b.disabled = !!disabled
  b.title = disabled || title
  b.onclick = fn
  return b
}
export function select(options:Record<string,string>,value = '') {
  const field = element('select')
  for (const [id,text] of Object.entries(options)) {
    const option = element('option',text)
    option.value = id
    field.append(option)
  }
  field.value = value
  return field
}
type Task = (signal:AbortSignal)=>Promise<void>
export class LibraryCenter {
  readonly root = element('aside')
  readonly controls = element('div')
  readonly detail = element('div')
  readonly selection = new Map<string,DocumentRow>()
  readonly notice = element('output')
  private readonly selector = element('select')
  private readonly search = element('input')
  private readonly state = select({ '':'所有状态',...labels })
  private readonly sort = select({ name:'文件名',modified:'最近修改' },'name')
  private readonly crumbs = element('div')
  private readonly list = element('div')
  private readonly count = element('span')
  private readonly tools = element('div')
  private operation?:AbortController
  private start = 0
  private offline = false
  rows:DocumentRow[] = []
  folders:string[] = []
  folder = ''
  library?:Library
  actions?:()=>void
  constructor(readonly service:Libraries, private closed:()=>void) {
    this.root.className = 'ic-document-library'
    this.root.setAttribute('aria-label','Markdown 文档库')
    const title = element('div'), top = element('div'), filters = element('div'), footer = element('div')
    title.className = 'ic-doc-title'
    this.crumbs.className = 'ic-doc-path'
    footer.className = 'ic-doc-footer'
    this.search.type = 'search'
    this.search.placeholder = '搜索名称或路径'
    this.selector.setAttribute('aria-label','文档库')
    this.state.setAttribute('aria-label','同步状态')
    this.sort.setAttribute('aria-label','排序')
    this.notice.setAttribute('role','status')
    this.list.className = 'ic-doc-rows'
    this.detail.className = 'ic-doc-detail'
    this.controls.className = 'ic-doc-actions'
    title.append(element('strong','Markdown 文档库'),button('恢复记录',() => this.recovery()),button('关闭',() => this.close()))
    top.append(this.selector,button('添加',() => this.configure()),this.tools)
    filters.append(this.search,this.state,this.sort)
    for (const field of [this.search,this.state,this.sort]) field.oninput = () => { this.start = 0; this.render() }
    this.sort.onchange = () => {
      if (this.sort.value !== 'modified' || this.offline || !this.library) return
      this.run(signal => this.loadDates(signal))
    }
    this.selector.onchange = () => this.choose(this.selector.value)
    footer.append(this.count,button('清空选择',() => { this.selection.clear(); this.render() }),
      button('取消任务',() => this.operation?.abort()))
    this.root.append(title,top,filters,this.crumbs,this.list,this.controls,this.detail,footer,this.notice)
    this.root.onkeydown = e => { e.stopPropagation(); if (e.key === 'Escape') this.detail.childElementCount ? this.detail.replaceChildren() : this.close() }
    document.body.append(this.root)
    document.body.classList.add('ic-documents-open')
    this.choose(this.service.list()[0]?.id)
  }
  close() {
    this.operation?.abort()
    this.root.remove()
    document.body.classList.remove('ic-documents-open')
    this.selection.clear()
    this.closed()
  }
  run(task:Task) {
    if (this.operation) { this.notice.textContent = '请等待当前操作完成，或取消任务。'; return }
    const operation = this.operation = new AbortController()
    this.root.setAttribute('aria-busy','true')
    this.notice.textContent = '处理中…'
    void task(operation.signal).catch(e => { this.notice.textContent = message(Error(operationError(e,operation.signal))) }).finally(() => {
      this.operation = undefined
      if (!this.root.isConnected) return
      this.root.removeAttribute('aria-busy')
      if (this.notice.textContent === '处理中…') this.notice.textContent = '操作完成'
      this.actions?.()
    })
  }
  private choose(id?:string) {
    const libs = this.service.list()
    this.library = libs.find(lib => lib.id === id)
    this.search.value = ''
    this.state.value = ''
    this.sort.value = 'name'
    this.selector.replaceChildren()
    for (const lib of libs) {
      const option = element('option',lib.name+' · '+lib.owner+'/'+lib.repository)
      option.value = lib.id
      this.selector.append(option)
    }
    this.selector.value = id ?? ''
    this.folder = ''
    this.offline = false
    this.rows = []
    this.folders = []
    this.detail.replaceChildren()
    this.start = 0
    this.render()
    if (this.library) this.notice.textContent = '选择刷新连接 GitHub，或读取离线目录。'
  }
  private configure(old?:Library) {
    const form = element('form')
    const fields = { name:'文档库名称', owner:'所有者', repository:'公开仓库', branch:'分支（留空检测）', root:'已有根目录（留空为仓库根）' }
    const inputs = new Map<string,HTMLInputElement>()
    for (const [id,title] of Object.entries(fields)) {
      const field = element('input'), label = element('label',title)
      field.value = old?.[id as keyof typeof fields] ?? ''
      field.required = !['root','branch'].includes(id)
      label.append(field)
      inputs.set(id,field)
      form.append(label)
    }
    const auth = select({ anonymous:'匿名只读',cli:'本机 GitHub CLI',stored:'已配置的同仓凭据' },old?.auth ?? 'anonymous')
    const submit = element('button','测试连接并保存')
    form.append(auth,submit,button('取消',() => this.detail.replaceChildren()))
    form.onsubmit = e => {
      e.preventDefault()
      const values = Object.fromEntries(Array.from(inputs,([key,input]) => [key,input.value.trim()]))
      this.run(async signal => {
        const lib = await this.service.configure({ ...values,auth:auth.value } as LibraryInput,signal,old?.id)
        this.selection.clear()
        this.choose(lib.id)
        await this.load('',signal)
      })
    }
    this.detail.replaceChildren(form)
    inputs.get('name')?.focus()
  }
  private recovery() {
    const { operations,data } = this.service.index.read()
    const box = element('section')
    box.append(element('strong','恢复记录'),element('p','先确认其他窗口已停止，再刷新并核对目标。确认记录不会重放写入或删除副本。'))
    for (const item of operations.filter(o => o.state !== 'complete')) {
      const row = element('p',item.kind+' · '+new Date(item.started).toLocaleString()+' · '+(item.error ?? '未结束')+' · '+item.done.join('、'))
      row.append(button('已核对',() => this.run(async () => { await this.service.index.acknowledge(item.id); this.recovery() })))
      box.append(row)
    }
    for (const work of data.work) box.append(element('p',this.service.index.storage.resolve(work.file)))
    box.append(button('返回',() => this.detail.replaceChildren()))
    this.detail.replaceChildren(box)
  }
  private async loadDates(signal:AbortSignal) {
    const lib = this.library, rows = this.rows
    if (!lib || this.offline || this.sort.value !== 'modified' ||
        !rows.some(row => !row.modified && row.state !== 'deleted')) return
    const store = await this.service.remote(lib,signal)
    for (const row of rows) {
      if (this.rows !== rows || signal.aborted || this.sort.value !== 'modified') return
      if (row.modified || row.state === 'deleted') continue
      if (store.head !== row.head) throw Error('REMOTE_CONFLICT')
      const [revision] = await store.history(row.path,1)
      if (!revision) continue
      const modified = Date.parse(revision.date)
      await this.service.rememberDate(row,modified)
      row.modified = modified
    }
    this.render()
  }
  async load(folder:string,signal:AbortSignal,offline = false) {
    const lib = this.library
    if (!lib) throw Error('NOT_CONNECTED')
    const page = await this.service.browse(lib,folder,signal,offline)
    if (this.library !== lib || signal.aborted || !this.root.isConnected) return
    this.library = this.service.get(lib.id)
    this.offline = offline
    for (const [key,item] of this.selection) {
      if (item.library !== lib.id || item.path.split('/').slice(0,-1).join('/') !== folder) continue
      const fresh = page.rows.find(row => row.id === item.id && row.path === item.path)
      if (fresh && fresh.version === item.version) this.selection.set(key,fresh)
      else this.selection.delete(key)
    }
    this.rows = page.rows
    this.folders = page.folders
    this.folder = folder
    this.start = 0
    this.notice.textContent = offline ? '离线快照，写入前需重新核验。' : '已刷新 · '+new Date().toLocaleTimeString()
    this.render()
    await this.loadDates(signal)
  }
  render() {
    const lib = this.library
    this.tools.replaceChildren()
    this.crumbs.replaceChildren()
    this.list.replaceChildren()
    this.count.textContent = '跨库已选 '+this.selection.size
    this.actions?.()
    if (!lib) { this.list.append(element('p','添加公开 GitHub 仓库，开始管理 Markdown 文档。')); return }
    this.tools.append(button('编辑',() => this.configure(lib)),button('解除',() => {
      this.detail.replaceChildren(element('p','仅解除管理，保留远端文件和本地工作副本。'),button('确认解除',() => this.run(async () => {
        await this.service.detach(lib)
        this.selection.clear()
        this.choose(this.service.list()[0]?.id)
      })))
    }))
    const open = (dir:string) => this.run(signal => this.load(dir,signal,this.offline))
    const where = element('span',lib.branch+' / '+[lib.root,this.folder].filter(Boolean).join('/')+' · 公开 · '+(lib.writable?'可写':'只读'))
    where.title = where.textContent ?? ''
    this.crumbs.append(button('上级',() => open(this.folder.split('/').slice(0,-1).join('/')),this.folder ? '' : '已在库根目录'),
      where,button('刷新',() => this.run(s => this.load(this.folder,s))),button('离线',() => this.run(signal => this.load(this.folder,signal,true))))
    const rows = filterDocuments(this.rows,this.search.value,this.state.value,this.sort.value === 'name'?'name':'modified')
    for (const name of this.folders) this.list.append(button('目录 / '+name,() => open([this.folder,name].filter(Boolean).join('/'))))
    if (!rows.length) this.list.append(element('p','当前列表没有匹配的 Markdown 文档。'))
    for (const row of rows.slice(this.start,this.start+60)) {
      const key = JSON.stringify([row.library,row.path])
      const line = element('label'), check = element('input'), name = element('span',row.path.split('/').pop())
      check.type = 'checkbox'
      check.checked = this.selection.has(key)
      check.onchange = () => {
        if (check.checked) this.selection.set(key,row)
        else this.selection.delete(key)
        this.count.textContent = '跨库已选 '+this.selection.size
        this.actions?.()
      }
      line.oncontextmenu = e => {
        e.preventDefault()
        this.selection.clear()
        this.selection.set(key,row)
        this.render()
        this.controls.querySelector('button')?.focus()
      }
      line.title = lib.name+' / '+row.path
      const status = element('span',labels[row.state])
      status.dataset.state = row.state
      line.append(check,name,status,element('small',[row.size+' B',row.version.slice(0,8),row.cached?'已缓存':'未缓存',
        row.images === undefined ? '图片待检查' : row.images+' 图',row.modified ? new Date(row.modified).toLocaleString() : '时间待查'].join(' · ')))
      this.list.append(line)
    }
    if (rows.length > 60) this.list.append(button('上一页',() => { this.start -= 60; this.render() },this.start ? '' : '首页'),
      button('下一页',() => { this.start += 60; this.render() },this.start+60 < rows.length ? '' : '末页'))
  }
}
