import * as path from 'path'
import { batch } from '../resources/batch'
import { Documents, markdown } from '../resources/documents'
import type { Host } from '../resources/documents'
import { associate, inspectRemote, planAssets } from '../resources/assets'
import type { PublicUpload } from '../resources/assets'
import { documentKey } from '../resources/libraries'
import type { DocumentRow } from '../resources/libraries'
import type { Delivery } from '../resources/model'
import { Sync } from '../resources/sync'
import { button, element, labels, message, select } from './document-library'
import type { LibraryCenter } from './document-library'

export interface DocumentHost extends Host {
  current():string
  gallery():string | undefined
  publish:PublicUpload
  folder():Promise<string|null>
  reveal(file:string):Promise<void>
  external(url:string):void
}
const join = (folder:string,name:string) => folder ? folder+'/'+name : name
const leaf = (row:DocumentRow) => path.posix.basename(row.path)
export function attachDocuments(center:LibraryCenter,host:DocumentHost) {
  const { service,controls,detail,notice } = center
  const docs = new Documents(service,host), sync = new Sync(docs)
  const close = () => detail.replaceChildren()
  const back = () => button('返回',close)
  const preview = (title:string,text:string) => {
    const section = element('section')
    section.append(element('strong',title),element('pre',text))
    return section
  }
  function confirm(text:string,run:(signal:AbortSignal)=>Promise<void>) {
    detail.replaceChildren(element('p',text),button('确认执行',() => { close(); center.run(run) }),back())
  }
  function many<T>(items:T[],name:(item:T)=>string,perform:(item:T,signal:AbortSignal)=>Promise<void>,report?:HTMLElement) {
    return async (signal:AbortSignal) => {
      const result = await batch(items,signal,item => perform(item,signal),p => {
        notice.textContent = '共 '+p.total+' · 成功 '+p.successful.length+' · 失败 '+p.failed.length+' · 跳过 '+p.skipped.length
      })
      let summary = notice.textContent
      if (!report && !signal.aborted && center.library) {
        try { await center.load(center.folder,signal) } catch { summary += ' · 刷新失败' }
      }
      if (report) detail.replaceChildren(report)
      else center.selection.clear()
      center.render()
      notice.textContent = summary
      if (result.failed.length || result.skipped.length) {
        const retry = [...result.failed.map(x => x.item),...result.skipped]
        detail.replaceChildren(...(report ? [report] : []),...result.failed.map(x => element('p',name(x.item)+' · '+message(Error(x.reason)))),
          element('p','先核对恢复记录和目标版本。重试不会跳过版本校验。'),
          button('重试未完成项',() => confirm('再次执行 '+retry.length+' 项操作？',many(retry,name,perform,report))),back())
      } else if (report) detail.append(back())
    }
  }
  function upload(files:string[]) {
    const lib = center.library
    if (!lib || !files.length) return
    const plans = files.map(file => ({ file,plan:planAssets(markdown(docs.local(file)),file,host.gallery()) }))
    const folder = element('input'), strategy = select({ original:'保留原引用',project:'同步项目资源',public:'使用已连接公开图床',
      embedded:'生成内嵌副本',text:'仅上传正文' },'original')
    folder.value = center.folder
    folder.placeholder = '相对库根目录'
    const box = element('section')
    box.append(element('strong','公开上传 · '+lib.owner+'/'+lib.repository+' · '+lib.branch+'/'+lib.root),
      element('p','仅使用已保存版本。保留引用或仅上传正文时，本地图片可能不可用。内嵌副本包含同库当前分支或当前提交的位图，其他外链仍需联网。所有上传内容均可公开访问。'),folder,strategy)
    for (const { file,plan } of plans) {
      const missing = plan.rows.filter(r => !r.image && r.link.form !== 'url').length
      box.append(element('p',path.basename(file)+' · '+plan.rows.length+' 图 · '+missing+' 项不可用 · '+
        plan.rows.filter(r => r.link.form === 'absolute').length+' 个绝对路径'))
    }
    box.append(button('检查目标',() => center.run(async signal => {
      const destination = folder.value.trim(), delivery = strategy.value as Delivery
      const store = await service.remote(lib,signal)
      const jobs = []
      for (const { file,plan } of plans) {
        const target = join(destination,path.basename(file))
        const expected = (await store.stat(target))?.version
        jobs.push({ file,plan,target,expected })
      }
      confirm('确认公开上传至 '+lib.name+'（'+lib.owner+'/'+lib.repository+' · '+lib.branch+'）？'+
        jobs.map(j => (j.expected?' 更新已有 ':' 新建 ')+j.target).join('，')+'。'+strategy.selectedOptions[0].text,
        many(jobs,j => j.target,async (j,s) => { await docs.upload({ lib,file:j.target,expected:j.expected },j.file,j.plan,delivery,s,host.publish) }))
    })),back())
    detail.replaceChildren(box)
  }
  async function versions(row:DocumentRow,signal:AbortSignal,page = 1) {
    const { store,items } = await sync.versions(row,signal,page)
    const section = element('section')
    for (const item of items) {
      section.append(button(item.date.slice(0,10)+' · '+item.message,() => center.run(async s => {
        const old = await sync.historical(row,store,item), now = markdown(await docs.content(row,s))
        detail.replaceChildren(preview('历史 · '+item.commit.slice(0,10),old),preview('列表版本',now),
          button('下载此版',() => center.run(async () => {
            const folder = await host.folder()
            if (folder) await sync.historical(row,store,item,folder)
          })),button('恢复此版',() => confirm('以历史内容新增一次公开提交，不覆盖本地工作副本。',async next => {
            await sync.restore(row,store,item,next)
            await center.load(center.folder,next)
          }),service.get(row.library).writable ? '' : '只读仓库'),back())
      })))
    }
    if (page > 1) section.append(button('上一页',() => center.run(s => versions(row,s,page-1))))
    if (items.length === 20) section.append(button('下一页',() => center.run(s => versions(row,s,page+1))))
    section.append(back())
    detail.replaceChildren(section)
  }
  async function conflict(row:DocumentRow) {
    const copy = await sync.conflict(row)
    detail.replaceChildren(preview('共同基准',copy.base),preview('本地',copy.local),preview('远端',copy.remote))
    if (copy.merged !== undefined) detail.append(preview('逐行合并预览',copy.merged))
    for (const key of ['local','remote','merged'] as const) {
      if (copy[key] === undefined) continue
      const title = { local:'用本地更新远端',remote:'用远端更新本地',merged:'将合并结果写入两端' }[key]
      detail.append(button(title,() => confirm(title+'？三份原始内容保留在恢复区。',async s => {
        await sync.resolve(row,key,s,copy)
        await center.load(center.folder,s)
      })))
    }
    detail.append(back())
  }
  function move(rows:DocumentRow[]) {
    const libs = service.list(), target = select(Object.fromEntries(libs.map(l => [l.id,l.name+' · '+l.owner+'/'+l.repository])),center.library?.id)
    const field = element('input')
    field.value = rows.length === 1 ? rows[0].path : center.folder
    field.placeholder = rows.length === 1 ? '目标相对路径（含文件名）' : '目标目录'
    const prepare = (copyOnly:boolean) => {
      const lib = service.get(target.value), input = field.value.trim()
      const jobs = rows.map(row => ({ row,file:rows.length === 1 ? input : join(input,leaf(row)) }))
      confirm((copyOnly?'公开复制到 ':'公开复制并校验后删除源文档，目标为 ')+lib.name+' / '+input+'，共 '+rows.length+' 项。保留源图片。',
        many(jobs,x => x.file,async ({ row,file },s) => { await docs.move(row,{ lib,file },s,copyOnly) }))
    }
    const copy = button('复制',() => prepare(true)), move = button('移动或重命名',() => prepare(false))
    const update = () => {
      const blocked = !service.get(target.value).writable
      copy.disabled = blocked
      move.disabled = blocked || rows.some(row => !service.get(row.library).writable)
      copy.title = blocked ? '目标库只读' : '复制'
      move.title = move.disabled ? '源库和目标库都需要写权限' : '移动或重命名'
    }
    target.onchange = update
    update()
    detail.replaceChildren(target,field,copy,move,back())
  }
  center.actions = () => {
    const rows = Array.from(center.selection.values()), row = rows[0], lib = center.library
    const one = rows.length === 1 ? '' : '请仅选择一篇文档'
    const some = rows.length ? '' : '请先选择文档'
    const readOnly = rows.some(item => !service.get(item.library).writable) ? '所选文档包含只读仓库' : ''
    const deleted = rows.some(item => item.state === 'deleted') ? '远端文档已删除，工作副本保留在本机' : ''
    const writable = lib?.writable ? '' : '请先刷新并确认公开仓库写权限'
    const file = element('input')
    file.type = 'file'
    file.multiple = true
    file.accept = '.md'
    file.hidden = true
    file.onchange = () => center.run(async () => {
      const paths = Array.from(file.files ?? [],x => (x as File & { path?:string }).path)
      if (paths.some(x => !x)) throw Error('INVALID_PATH')
      upload(paths as string[])
    })
    const open = button('打开',() => center.run(async s => { await docs.open(row,s); center.close() }),one)
    const download = button('下载',() => center.run(async s => {
      const folder = await host.folder()
      if (folder) await many(rows,leaf,async (item,signal) => { await docs.download(item,signal,folder) })(s)
    }),some || deleted)
    const synch = button('同步',() => confirm('确认同步以下公开目标？已保存的本地修改会公开提交，双端变化将暂停。'+
      rows.map(item => {
        const target = service.get(item.library)
        return target.owner+'/'+target.repository+' · '+target.branch+' / '+join(target.root,item.path)
      }).join('、'),many(rows,leaf,async (item,s) => {
      const status = await sync.sync(item,s)
      if (status === 'conflict' || status === 'remote' || status === 'deleted') throw Error('CONFLICT')
    })),some || deleted || (rows.some(x => !docs.work(x))?'请先打开为工作副本':''))
    const history = button('版本',() => center.run(s => versions(row,s)),one)
    const change = button('移动 / 改名',() => move(rows),some || deleted)
    const remove = button('删除',() => confirm('删除 '+rows.map(x => service.get(x.library).name+'/'+x.path).join('、')+
      ' 的远端文档？保留所有图片和本地工作副本。',many(rows,leaf,(x,s) => docs.remove(x,s))),some || deleted || readOnly)
    const more = button('更多',() => {
      const work = docs.work(row)
      const link = (copy:boolean) => center.run(async signal => {
        const url = (await docs.current(row,signal)).store.link(row.path)
        if (copy) await navigator.clipboard.writeText(url)
        else host.external(url)
      })
      detail.replaceChildren(button('查看冲突',() => center.run(() => conflict(row)),work?.conflict ? '' : '没有冲突副本'),
        button('复制链接',() => link(true)),button('在 GitHub 查看',() => link(false)),
        button('本地位置',() => center.run(() => host.reveal(docs.location(work!))),work ? '' : '尚无工作副本'),
        button('移除缓存',() => center.run(async () => {
          await service.index.evict(documentKey(service.get(row.library),row.path))
          row.cached = false
          center.render()
        })),back())
    },one)
    const inspect = button('检查资源',() => {
      const info = element('section')
      const names = new Map(service.list().map(lib => [lib.id,lib.name]))
      const title = (item:DocumentRow) => (names.get(item.library) ?? '已解除管理')+' / '+item.path
      center.run(many(rows,title,async (item,signal) => {
        const { lib,store } = await docs.current(item,signal)
        const work = docs.work(item)
        const state = work ? (await sync.inspect(item,signal)).state : item.state
        const [rev] = await store.history(item.path,1)
        item.modified = rev && Date.parse(rev.date)
        if (item.modified) await service.rememberDate(item,item.modified)
        item.state = state
        const text = markdown(await docs.content(item,signal))
        const plan = await inspectRemote(text,item.path,store,signal)
        await associate(service.index,item.id,lib,item.path,plan,'original')
        const refs = plan.rows
        item.images = refs.length
        info.append(element('strong',title(item)+' · '+labels[state]+' · '+refs.length+' 图'))
        for (const { link } of refs) {
          const state = link.remote ? '已验证' : link.available ? '内嵌' : link.form === 'url' ? '外部地址未加载' : '不可用'
          info.append(element('p',link.reference+' · '+state+(link.duplicate?' · 重复引用':'')))
        }
      },info))
    },some || deleted)
    controls.replaceChildren(file,button('上传当前稿',() => center.run(async () => upload([host.current()])),writable),
      button('选择文件',() => file.click(),writable),open,download,synch,history,inspect,change,more,remove)
  }
  center.actions()
  return docs
}
