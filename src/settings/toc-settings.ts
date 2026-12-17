import { SettingTab } from '@typora-community-plugin/core'
import type { TocNavigationSettings } from '../navigation/toc-numbering-lifecycle'

export interface TocPreferences {
  read(): TocNavigationSettings | undefined
  documentKey?(): string | null
  patch(next: TocNavigationSettings): void
  refresh(): void
}

export function renderTocPreferences(tab: SettingTab, host: TocPreferences, labels = true): void {
  const ui = host.read() ?? {}
  const checkbox = (title: string, description: string, value: boolean | undefined, change: (v: boolean) => void) => {
    tab.addSetting(s => {
      s.addName(title)
      s.addDescription(description)
      s.addCheckbox(cb => {
        cb.checked = typeof value === 'boolean' ? value : true
        cb.onchange = () => change(cb.checked)
      })
    })
  }
  tab.addSettingTitle('正文目录')
  checkbox(
    '显示正文目录',
    '控制文档中已有的 Typora 原生 [TOC] 目录块。关闭时保留目录源码和原生结构，可重新开启或在源码模式中编辑；不影响左侧大纲及标题编号。',
    ui.bodyTocVisible,
    v => host.patch({ bodyTocVisible: v }),
  )
  const key = host.documentKey?.()
  if (key) tab.addSetting(s => {
    s.addName('当前文档的正文目录')
    s.addDescription('仅影响编辑器显示，保留 [TOC] 源码。导出内容由导出设置决定。')
    s.addSelect(sel => {
      sel.add(new Option('跟随全局设置', 'inherit'))
      sel.add(new Option('显示', 'show'))
      sel.add(new Option('隐藏', 'hide'))
      const local = ui.bodyTocOverrides?.[key]
      sel.value = typeof local !== 'boolean' ? 'inherit' : local ? 'show' : 'hide'
      sel.onchange = () => {
        if (key !== host.documentKey?.()) { host.refresh(); return }
        const next = { ...host.read()?.bodyTocOverrides }
        if (sel.value === 'inherit') delete next[key]
        else next[key] = sel.value === 'show'
        host.patch({ bodyTocOverrides: next })
      }
    })
  })
  if (labels) checkbox(
    '目录编号同步',
    '仅控制墨章给原生目录链接添加的标题编号投影。关闭后仍保留 Typora 原生目录、跳转及折叠。',
    ui.bodyTocNumberingEnabled,
    v => host.patch({ bodyTocNumberingEnabled: v }),
  )
}
