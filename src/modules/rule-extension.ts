import { SettingTab } from '@typora-community-plugin/core'
import type { PackageFeature } from './package-host'
import { requireSource } from './source-safety-entry'
import { ruleActions } from './rule-actions'

/** Build-time data becomes an ordinary, explicitly selected ModuleScope. */
export function ruleFeature(input: unknown): PackageFeature {
  return ({ home }, scope) => {
    const { session } = requireSource(scope)
    const ready = () => !scope.signal.aborted && !session.disposed && !session.binding().mismatch &&
      !!session.binding().editorPath && !document.body.classList.contains('typora-sourceview-on')
    const { spec, scan, plan, check, fix } = ruleActions(input,ready,() => session.lease().markdown,() => session.captionPrefixes())
    scope.expose(check)
    scope.expose(fix)
    class Rules extends SettingTab {
      get name() { return spec.name }
      onhide() { this.containerEl.replaceChildren() }
      onshow() {
        this.onhide()
        this.addSettingTitle(spec.name)
        const status = document.createElement('p'), list = document.createElement('div')
        const button = (title: string, run: () => void) => {
          const b = document.createElement('button')
          b.textContent = title
          b.type = 'button'
          b.onclick = e => { if (e.isTrusted && ready()) run() }
          return b
        }
        const render = (offset: number) => {
          list.replaceChildren()
          if (!ready()) { status.textContent = '请先打开正文。'; return }
          try {
            const lease = session.lease(), hits = scan(lease.markdown)
            status.textContent = '普通正文 · ' + spec.rules.length + ' 条规则 · ' + hits.length + ' 处可检查'
            for (const { row } of hits.slice(offset,offset+30)) {
              const line = document.createElement('p')
              line.textContent = '第 ' + row.line + ' 行，第 ' + row.column + ' 列 · ' + row.before + ' → ' + row.after + '　'
              line.append(button('修正此处',() => {
                if (!session.isCurrent(lease) || session.isSourceWriteBlocked() || session.composing) {
                  status.textContent = '文稿已变化或不可编辑，请重新检查。'; return
                }
                try {
                  session.commit(plan(lease.markdown,row.match).next,'diagnostic',lease)
                  render(0)
                } catch { status.textContent = '未确认修正结果，请核对正文与磁盘。' }
              }))
              list.append(line)
            }
            if (offset) list.append(button('上一页',() => render(offset-30)))
            if (hits.length > offset+30) list.append(button('下一页',() => render(offset+30)))
          } catch { status.textContent = '无法检查，请核对文档状态或缩小范围。' }
        }
        this.containerEl.append(button('重新检查',() => render(0)),status,list)
        render(0)
      }
    }
    scope.own(home.addPage({ id: spec.id, title: spec.name, view: new Rules() }))
  }
}
