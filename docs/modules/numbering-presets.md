# 编号预设

## 用户可见功能

格式库提供九种内置预设，可按当前文档或全局范围应用。已隐藏的系统格式不会出现在常用列表。操作步骤见[标题编号](../features/heading-numbering.md)。

![同一份内容，按任务选择编号风格](../illustrations/styles.svg)

九个系统预设：
1. 十进制层级（decimal-hierarchical）
2. 中文章节（chinese-chapter）
3. 党政公文四级（chinese-outline）
4. 学术论文（academic-paper）
5. 章—节—条款（chapter-section-clause）
6. 附录层级（appendix-hierarchical）
7. 全罗马层级（roman-hierarchical）
8. 罗马混合层级（roman-mixed）
9. 字母混合层级（letter-mixed）

## 实现与验证

[类型与预设列表](../../src/heading-numbering/heading-types.ts)区分内置标识和自定义格式。[预设定义](../../src/heading-numbering/presets.ts)提供各级样式；[设置工作台](../../src/settings/heading-numbering-setting-tab.ts)通过格式卡片和菜单选取范围，调用 applyPresetToScope。更改全局默认前先确认本稿有没有覆盖。切换样式不等于把编号写入源码。

检查效果时，在副本中准备两级以上的标题，分别核对是否将一级标题纳入编号、当前级是否显示上级编号、同级计数和子级重启。罗马数字层级与混合层级不是同一套规则。不要只凭卡片上的示例判断正文序号。自定义组合见[多级格式](custom-multilevel-format.md)，保存与继承见[文档级设置](document-scoped-settings.md)。
