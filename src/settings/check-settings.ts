import type { SettingTab } from '@typora-community-plugin/core'
import type { InkChapterUiSettings } from './settings-model'
import { resolveHeadingChecks } from './independent-controls'

export function renderCheckSettings(tab: SettingTab, host: {
  read(): InkChapterUiSettings | undefined
  documentKey(): string | null
  patch(value: Partial<InkChapterUiSettings>): void
  refresh(): void
}) {
  const defaults = resolveHeadingChecks(host.read())
  const key = host.documentKey()
  tab.addSettingTitle('文档检测')
  const checkbox = (name: string, description: string, checked: boolean, change: (v: boolean) => void) => {
    tab.addSetting(s => {
      s.addName(name)
      s.addDescription(description)
      s.addCheckbox(cb => {
        cb.checked = checked
        cb.onchange = () => change(cb.checked)
      })
    })
  }
  checkbox('启用文档检测', '关闭后清除检测结果和警告。', defaults.enabled, v => host.patch({ diagnosticsEnabled: v }))
  const rules = [
    ['requireTitle', '检查文档题目', '检查首行和全文唯一的 H1。'],
    ['elevateHeadingIssues', '提高标题问题的警告级别', '标题跳级和空标题报错，疑似标题标记显示警告。'],
  ] as const
  for (const [rule, name, description] of rules) {
    checkbox(name, description, defaults[rule], v => host.patch({ [rule]: v }))
    if (!key) continue
    tab.addSetting(s => {
      s.addName('当前文档 · ' + name)
      s.addSelect(sel => {
        sel.add(new Option('跟随全局设置', 'inherit'))
        sel.add(new Option('开启', 'on'))
        sel.add(new Option('关闭', 'off'))
        const value = host.read()?.headingCheckOverrides?.[key]?.[rule]
        sel.value = value == null ? 'inherit' : value ? 'on' : 'off'
        sel.onchange = () => {
          if (host.documentKey() !== key) { host.refresh(); return }
          const overrides = { ...host.read()?.headingCheckOverrides }
          const local = { ...overrides[key] }
          if (sel.value === 'inherit') delete local[rule]
          else local[rule] = sel.value === 'on'
          if (Object.keys(local).length) overrides[key] = local
          else delete overrides[key]
          host.patch({ headingCheckOverrides: overrides })
        }
      })
    })
  }
}
