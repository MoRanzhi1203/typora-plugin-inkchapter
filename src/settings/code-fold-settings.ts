import type { SettingTab } from '@typora-community-plugin/core'
import type { InkChapterUiSettings } from './settings-model'

type FoldSettings = Pick<InkChapterUiSettings, 'codeBlockPreviewLines' | 'codeBlockAutoExpandOnEdit'>
export function renderCodeFoldSettings(tab: SettingTab, ui: FoldSettings, patch: (next: Partial<FoldSettings>) => void) {
  tab.addSettingTitle('内容块工具栏')
  tab.addSetting(s => {
    s.addName('代码块折叠预览行数')
    s.addDescription(
      '只对超过该行数的代码块生效（短代码始终完整显示）。折叠后保留代码高亮与缩进，'
      + '底部保留 20px 渐隐；顶部和底边箭头可随时展开全部或收起至预览。复制始终复制完整代码。',
    )
    s.addSelect(sel => {
      sel.add(new Option('预览 10 行（默认）', '10'))
      sel.add(new Option('预览 5 行', '5'))
      sel.value = String(ui.codeBlockPreviewLines)
      sel.onchange = () => patch({
        codeBlockPreviewLines: sel.value === '5' ? 5 : 10,
      })
    })
  })
  checkbox(
    '编辑代码时自动展开',
    '开启：在折叠代码块内修改文本（输入字符、空格 / Tab、删除、粘贴）时，自动完整展开。'
      + '关闭：折叠状态下编辑不会自动展开，只能通过顶部或底边箭头或文档检测栏定位展开。'
      + '仅点击、选中或移动光标始终不会改变折叠状态。',
    ui.codeBlockAutoExpandOnEdit,
    v => patch({ codeBlockAutoExpandOnEdit: v }),
  )

  function checkbox(name: string, description: string, checked: boolean, change: (v: boolean) => void) {
    tab.addSetting(s => {
      s.addName(name)
      s.addDescription(description)
      s.addCheckbox(cb => { cb.checked = checked; cb.onchange = () => change(cb.checked) })
    })
  }
}
