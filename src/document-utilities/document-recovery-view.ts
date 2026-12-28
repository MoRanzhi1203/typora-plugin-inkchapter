import { Buffer } from 'buffer'
import * as path from 'path'
import { decodeSnapshot, describe, documentId } from '../infrastructure/document-version-io'
import { exportRecoveryCopy, type RecoveryEntry, type Source } from '../infrastructure/document-recovery-store'
import type { TaskStatus, ProtectionNotice } from './task-status'
import type { DocumentProtection } from './document-protection'

const labels: Record<Source,string> = { local:'编辑缓冲区', disk:'磁盘原件', base:'同步基线', before:'处理前', result:'处理方案' }
export function protectionNotice(service: DocumentProtection): ProtectionNotice | null {
  const status=service.failure ? 'failed' : service.status
  const notice=(title:string,detail:string,hint:string,action='查看详情'):ProtectionNotice=>({kind:status,title,detail,hint,action})
  const verified=service.backedUp, both=verified && !!service.active?.record.parts.disk
  if (status==='protecting') return notice('正在保护文档版本','正在保存检测到的版本，请暂缓保存。','备份尚未完成。')
  if (status==='failed') return notice('文档版本保护失败','请勿覆盖原件，先另存当前编辑。',service.unverified?.length ? '未核验：'+service.unverified.map(role=>labels[role]).join('、') : '未能确认完整备份，请核对恢复记录。')
  if (status==='overwritten') return notice('检测到版本覆盖',service.changed?'先前磁盘版本已被替换，当前有新编辑。':'当前内容已同步，先前磁盘版本已被替换。',both?'外部版本已保留，可进行恢复。':'外部版本尚未通过复核。','查看恢复版本')
  if (status==='recoverable') return notice('有待核对的恢复记录',service.changed?'当前有新编辑，先前版本仍待处理。':'先前版本仍待处理，请核对当前内容。',verified?'恢复记录已通过核验。':'请先核验历史记录。','查看恢复版本')
  if (status==='pending-save') return notice('等待保存',service.changed?'编辑已变化，请重新比较后再保存。':'请核对编辑内容后使用原生保存。','编辑器与磁盘一致后解除保护。')
  if (status==='external' && !service.changed) return notice('文件已更新','当前文件已被外部程序修改。',both?'已保留外部版本。':'外部版本待核验。','查看变化')
  if (status==='conflict'||status==='external') return notice('文档版本冲突',service.changed?'当前编辑已变化，请重新核对。':'当前编辑与磁盘文件存在不同修改。',both?'双方版本已备份。':'最新版本尚待核验，请暂缓保存。','比较版本')
  if (status==='unverified') return notice('编辑版本待核对','编辑缓冲区与磁盘原件不同，尚未建立同步基线。',both?'已保留两份版本，请比较后处理。':'请暂缓覆盖原件，先另存编辑内容。','比较版本')
  if (status==='missing'||status==='identity'||status==='unknown') return notice('文件状态异常',status==='missing'?'文件已移动或删除。':status==='identity'?'文件身份已变化。':'无法确认当前磁盘内容。',verified?'已保留采样时的编辑版本。':'请先另存编辑内容。')
  if (service.watcherFailed) return notice('文件监听暂不可用','保存前仍将核对磁盘版本。','无法保证及时发现外部修改。')
  return null
}
function element<K extends keyof HTMLElementTagNameMap>(name: K, text = '', className = '') {
  const node = document.createElement(name)
  node.textContent = text; node.className = className
  return node
}
function button(text: string, action: () => void) {
  const b = element('button',text); b.type = 'button'; b.onclick = action
  return b
}

/** Bounded lookahead aligns insertions/deletions. Never split the entire document or create a DOM per line. */
export function diffPage(a: string, b: string, start = [0,0], raw = false) {
  function windowAt(s: string, from: number) {
    const rows: Array<{ end: number; raw: string }> = []
    for (let i = from; i < s.length && rows.length < 90;) {
      const e = s.indexOf('\n',i), end = e < 0 ? s.length : e+1
      rows.push({end,raw:s.slice(i,end)})
      i = end
    }
    return rows
  }
  const x = windowAt(a,start[0]), y = windowAt(b,start[1]), left: string[] = [], right: string[] = []
  const abbreviated = [...x,...y].some(row=>row.raw.length>600)
  const display = (s:string) => !raw && s.length > 600 ? s.slice(0,96)+' … ['+s.length+' 字符，已折叠]' : s.replace(/\r?\n$/, '') + (!s.endsWith('\n') ? ' ⟨无末换行⟩' : '')
  let i = 0, j = 0
  while ((i < x.length || j < y.length) && left.length < 70) {
    const l = x[i]?.raw, r = y[j]?.raw
    if (l === r) { left.push('  '+display(l)); right.push('  '+display(r)); i++; j++; continue }
    const del = x.slice(i+1,i+12).findIndex(v=>v.raw === r), add = y.slice(j+1,j+12).findIndex(v=>v.raw === l)
    const remove = r === undefined || (del >= 0 && (add < 0 || del <= add))
    const insert = l === undefined || (!remove && add >= 0)
    left.push(insert ? '' : (remove ? '− ' : '~ ')+display(l))
    right.push(remove ? '' : (insert ? '+ ' : '~ ')+display(r))
    if (!insert) i++
    if (!remove) j++
  }
  const next = [x[i-1]?.end ?? start[0], y[j-1]?.end ?? start[1]]
  return { abbreviated, left:left.join('\n'), right:right.join('\n'), next, more:next[0]<a.length || next[1]<b.length }
}

export class DocumentRecoveryView {
  private card?: ReturnType<TaskStatus['protection']>
  private dialog?: HTMLElement
  private hidden = ''
  private session = -1
  private shownEpoch = -1
  private disposed = false
  private busy = false
  private noticeKey = ''
  constructor(private service: DocumentProtection, private tasks: TaskStatus,
    private pick: () => Promise<string | null>, private confirm: (message:string) => boolean,
    private available: () => boolean = () => true) {}

  private label() { return '文档保护 · '+(protectionNotice(this.service)?.title ?? (this.service.warning?'请核对版本':'正常')) }
  private clear() { this.card?.close(); this.card = undefined }
  update() {
    if (this.disposed) return
    if (this.session !== this.service.session) {
      this.close(); this.clear(); this.session = this.service.session; this.hidden = ''
    }
    const notice = protectionNotice(this.service)
    for (const node of Array.from(document.querySelectorAll<HTMLElement>('.ic-protection-entry'))) {
      const label = this.label()
      if (node.title === label) continue
      node.title = label
      node.setAttribute('aria-label', label)
    }
    const available=this.available()
    if (this.dialog) {
      this.dialog.hidden=!available
      const note=this.dialog.querySelector('.ic-recovery-note')
      if (note && this.shownEpoch!==this.service.revision) {
        note.textContent='版本已变化，当前比较已过期。请刷新差异后再处理。'
        this.dialog.dataset.stale='true'
      }
    }
    if (!notice || !available || this.dialog) { this.clear(); if (!notice) this.hidden=''; return }
    if (notice.kind==='protecting' && this.hidden) return
    this.noticeKey = [this.session,this.service.recovery?.record.id,notice.kind].join(':')
    if (this.hidden===this.noticeKey) { this.clear(); return }
    if (this.card) this.card.update(notice)
    else this.card = this.tasks.protection(notice,()=>{
      const status=this.service.status
      this.open(status==='overwritten'||status==='recoverable'?this.service.recovery:undefined)
    },()=>{ this.hidden=this.noticeKey; this.card=undefined },()=>{ if(this.available())this.service.revalidate(true) })
  }
  hub() {
    const b = button(this.label(),()=>this.open())
    b.className = 'ic-protection-entry'
    return b
  }
  private close() {
    this.dialog?.remove(); this.dialog?.replaceChildren(); this.dialog = undefined
    this.busy=false
  }
  dispose() { this.disposed=true; this.close(); this.clear() }

  open(entry?: RecoveryEntry, refresh=false) {
    if (this.disposed || !this.available() || this.busy) return
    if (this.dialog && !refresh && !entry) { this.dialog.focus({preventScroll:true}); return }
    if (this.service.currentFile && !this.service.revalidate()) return
    if (this.disposed || !this.available()) return
    this.close(); this.clear(); this.shownEpoch=this.service.revision
    const later=()=>{ if (this.dialog===panel) { this.hidden=this.noticeKey; this.close(); this.update() } }
    const panel = this.dialog = element('section','','ic-recovery')
    panel.tabIndex=-1
    panel.setAttribute('role','dialog'); panel.setAttribute('aria-label','文档版本与恢复'); panel.dataset.inkchapterUiRoot = 'true'
    const header = element('div','','ic-recovery-header'), note = element('div',this.label()+' · '+(protectionNotice(this.service)?.hint ?? '版本与恢复'),'ic-recovery-note')
    const body = element('div','','ic-recovery-body')
    header.append(element('strong',path.basename(this.service.currentFile)||'文档版本与恢复'),button('刷新差异',()=>this.open(undefined,true)),button('恢复记录',()=>history()),button('关闭',later))
    panel.append(header,note,body)
    panel.onkeydown = e => { e.stopPropagation(); if (e.key === 'Escape' && !e.isComposing) later() }
    document.body.append(panel)
    const fail = (error:unknown) => {
      note.textContent = error instanceof Error && error.message === 'SOURCE_READBACK_FAILED'
        ? 'Typora 未能完整恢复这个版本。请勿覆盖原件，可以先选择「另存两个版本」。'
        : '版本、权限或完整性检查未通过。请重新比较，勿覆盖原件。'
    }
    const safe = (fn:()=>void) => () => { if (this.dialog === panel && !this.busy && this.available()) try { fn() } catch (error) { fail(error) } }
    const history = safe(()=>{
      body.replaceChildren()
      const records = this.service.store.list()
      if (records.interrupted || records.damaged) body.append(element('p','存在未完成或损坏的记录，原文件已保留。'))
      const rows = [...records.partials, ...records.entries]
      if (!rows.length) body.append(element('p','暂无已提交的恢复记录。'))
      let from = 0
      const page = () => {
        const group = rows.slice(from,from+30)
        from += group.length
        for (const item of group) {
          const row = element('div','','ic-recovery-actions'), r = item.record
          row.append(button((item.incomplete?'未完成 · 仅导出':item.resolved?'已解决':'未解决')+' · '+r.name+' · '+new Date(r.created).toLocaleString(),()=>this.open(item)))
          if (item.resolved) row.append(button('删除记录',safe(()=>{
            if (!this.confirm('仅删除这条已解决记录的恢复副本？此操作无法撤销。')) return
            this.service.store.remove(item); history()
          })))
          body.append(row)
        }
        if (from < rows.length) { const more = button('继续查看',()=>{ more.remove(); page() }); body.append(more) }
      }
      page()
    })
    const copies = async (items: Array<[Source,Buffer]>) => {
      if (this.busy || !this.available() || this.dialog!==panel) return
      this.busy=true
      try {
        const dir = await this.pick()
        if (this.dialog !== panel || !dir || !this.confirm('在所选目录创建独立 Markdown 副本：'+dir+'？相对图片、附件和链接以新目录为基准，可能需要重新定位。')) return
        if (this.dialog !== panel || this.disposed) return
        const result: string[] = []
        for (const [role,data] of items) {
          result.push(path.basename(exportRecoveryCopy(dir,role,data)))
          note.textContent = '已导出：'+result.join('、')
        }
      } catch { note.textContent = '副本导出未全部完成，请核对所选目录。' }
      finally { if(this.dialog===panel)this.busy=false }
    }
    const columns = (a:string,b:string,first:string,second:string) => {
      const view = element('div'), controls = element('div','','ic-recovery-actions')
      const left = element('pre'), right = element('pre'), grid = element('div','','ic-versions')
      let offset=0,line=1,previous=0,context=0
      while (offset<Math.min(a.length,b.length)) {
        if (a.charCodeAt(offset)!==b.charCodeAt(offset)) break
        if (a.charCodeAt(offset)===10) { context=previous; previous=offset+1; line++ }
        offset++
      }
      const pages = [[0,0,1,1]]
      if (a!==b && context>0) pages.push([context,context,line-1,line-1])
      let raw=false
      grid.append(element('strong',first),element('strong',second),left,right)
      const sync=(from:HTMLElement,to:HTMLElement)=>{ if(to.scrollTop!==from.scrollTop)to.scrollTop=from.scrollTop }
      left.onscroll=()=>sync(left,right); right.onscroll=()=>sync(right,left)
      const draw = () => {
        const start=pages[pages.length-1], result = diffPage(a,b,start,raw)
        const render=(node:HTMLElement,text:string,num:number)=>{
          node.replaceChildren()
          for(const row of text.split('\n')) {
            const marked=/^[+−~]/.test(row)
            const el=element(marked?'mark':'span',row?String(num++).padStart(4)+'  '+row:'')
            if(marked)el.dataset.diff=row[0]==='+'?'add':row[0]==='−'?'remove':'change'
            node.append(el,'\n')
          }
          return num
        }
        const next=[...result.next,render(left,result.left,start[2]),render(right,result.right,start[3])]
        left.scrollTop = right.scrollTop = 0
        controls.replaceChildren(element('span','− 删除 / + 新增 / ~ 修改'))
        if (pages.length>1) controls.append(button('上一页',()=>{pages.pop();draw()}))
        if (result.more) controls.append(button('下一页',()=>{pages.push(next);draw()}))
        if (raw||result.abbreviated) controls.append(button(raw?'收起长行':'查看本页原文',()=>{raw=!raw;draw()}))
      }
      draw(); view.append(controls,grid); body.append(view)
    }
    const resolve = (preview: ReturnType<DocumentProtection['preview']>, next: string, action: string) => {
      if (this.busy || this.dialog!==panel || panel.dataset.stale || !this.available()) return
      this.busy=true
      try {
      if (!this.confirm(action+' · 目标：'+preview.lease.key+'。将保护现有版本并更新当前编辑缓冲区；原生保存可能覆盖外部修改。继续？')) return
      if (this.dialog!==panel || panel.dataset.stale || this.disposed || !this.available()) return
      const plan = this.service.prepare(preview,next,entry)
      if (this.dialog!==panel || this.disposed || !this.available()) return
      const outcome = this.service.apply(plan)
      this.close()
      if(outcome!=='resolved')this.update()
      } finally { if(this.dialog===panel)this.busy=false }
    }
    const current = safe(()=>{
      const preview = this.service.preview(), { lease,disk } = preview
      this.shownEpoch=preview.epoch
      const actions = element('div','','ic-recovery-actions')
      const actual = disk.bytes.toString('utf8')
      const oldBase=this.service.guard.base?.sha
      body.replaceChildren(element('p',path.basename(lease.key)+' · 当前采样 '+new Date().toLocaleString()+' · 磁盘 '+disk.version.encoding+' / '+disk.version.eol+' · '+disk.bytes.length+' B'),actions)
      actions.append(button('保留当前编辑',safe(()=>resolve(preview,lease.markdown,'保留当前编辑'))),
        button('加载磁盘版本',safe(()=>resolve(preview,decodeSnapshot(disk.bytes),'用磁盘版本替换当前编辑'))),
        button('另存两个版本',()=>void copies([['local',Buffer.from(lease.markdown)],['disk',disk.bytes]])),
        button('手动合并',safe(()=>{
          if (body.querySelector('textarea')) return
          const area = element('textarea'); area.spellcheck = false
          area.value = lease.markdown
          const initial = area.value
          const apply = button('确认合并',safe(()=>{
            const eol = describe(lease.markdown).eol
            if (eol === 'CR' || eol === 'mixed') throw Error('UNSUPPORTED_TEXT')
            const next = initial === area.value ? lease.markdown : eol === 'CRLF' ? area.value.replace(/\n/g,'\r\n') : area.value
            resolve(preview,next,'采用手动合并内容')
          }))
          actions.after(area,apply)
        })))
      const active = this.service.active
      if (active) actions.append(button('查看已保护版本',()=>this.open(active)))
      if (this.service.guard.baseBytes) actions.append(button('查看同步基线',safe(()=>{
        const bytes = this.service.guard.baseBytes
        if (!bytes || oldBase!==this.service.guard.base?.sha) throw Error('NO_BASE')
        body.replaceChildren(); columns(bytes.toString('utf8'),lease.markdown,'同步基线','编辑缓冲区')
      })))
      else body.append(element('small','无可验证的共同基线'))
      columns(lease.markdown,actual,'当前编辑版本','磁盘版本')
      actions.append(button('暂不处理',later)); body.append(actions)
    })
    if (!entry) {
      if (!this.service.currentFile) { history(); return }
      current()
      if (!body.childElementCount) history()
      return
    }
    const r = entry.record
    if (!entry.incomplete && !entry.resolved && this.service.currentFile && documentId(this.service.currentFile) === r.document) {
      body.append(button('保留当前内容并处理此记录',safe(()=>{
        const target = this.service.preview()
        resolve(target,target.lease.markdown,'确认保留当前编辑并处理这条历史冲突记录')
      })))
    }
    body.append(element('p',r.name+' · '+(entry.resolved?'已解决':'未解决')+' · '+new Date(r.created).toLocaleString()))
    for (const role of Object.keys(r.parts) as Source[]) {
      const part = r.parts[role]!, row = element('div','','ic-recovery-actions')
      const status = element('span',labels[role]+' · '+part.size+' B · '+part.encoding+' / '+part.eol+' · 待核验')
      const load = () => {
        try {
          const bytes = this.service.store.read(entry,role)
          status.textContent = labels[role]+' · '+part.size+' B · '+part.encoding+' / '+part.eol+' · 完整'
          return bytes
        } catch (e) { status.textContent = labels[role]+' · 损坏或不可读'; throw e }
      }
      row.append(status,button('预览',safe(()=>{
        const bytes = load()
        const peer = role === 'local' && r.parts.disk ? 'disk' : 'local'
        body.querySelector('.ic-versions')?.parentElement?.remove()
        if (entry.incomplete) columns(bytes.toString('utf8'),' ',labels[role],'未完成 · 仅供核验及导出')
        else columns(bytes.toString('utf8'),this.service.store.read(entry,peer).toString('utf8'),labels[role],labels[peer])
      })),button('导出',safe(()=>void copies([[role,load()]]))))
      if (!entry.incomplete) row.append(button('恢复至当前文档',safe(()=>{
        const target = this.service.preview(), bytes = load()
        const text = role === 'disk' || role === 'base' ? decodeSnapshot(bytes) : bytes.toString('utf8')
        const different = documentId(target.lease.key) !== r.document
        if (different && !this.confirm('原路径不同。确认将此快照恢复到当前打开的另一文档？')) return
        resolve(target,text,'恢复 '+r.name+' 的'+labels[role])
      })))
      body.append(row)
    }
  }
}
