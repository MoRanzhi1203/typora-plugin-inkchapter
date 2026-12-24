# 侧栏兼容

## 用户可见功能

完整包和模块组合包默认保留 Typora 的原生侧栏。文件、搜索和大纲仍由 Typora 管理，左侧不额外显示社区框架的竖排按钮。墨章优先读取已有的 `ui.ribbon` 偏好；只有显式设为 `true` 时才交由框架决定是否显示竖栏。

![同一篇示例中的左侧大纲、正文目录和带编号的标题](../illustrations/editor-outline.png)

*对照“采样设备”：大纲、正文目录和正文标题都显示 1.1。*

## 文件列表摘要

在 Typora 1.6.7 中，切换到左侧的文件列表，文件名下方会跳过文首 YAML，显示正文标题和首段文字。没有标题时，直接显示正文；没有 YAML 时沿用 Typora 的摘要。此行为在完整包和模块组合包中默认生效，与编辑区的文档属性是否折叠或隐藏无关。

如果原生摘要太短，墨章优先使用当前文稿已保存的内容。对当前文件夹内的 Markdown 文件，必要时只补读文件开头最多 16 KiB。无法确认 YAML 结束位置时摘要留空。此操作不改写文稿，也不改变文件名或排序。

## 预期表现

- 插件加载后，Typora 侧栏保持原样
- 无自定义 Ribbon 注入（无墨章 Logo 或其他自定义按钮）
- 侧栏标签页（文件/搜索/大纲）正常切换
- 侧栏 CSS 类名与原生 Typora 一致

## 启动时保持原生侧栏

社区框架 2.9.13 会先挂载左侧 Ribbon，再异步读取墨章。只在插件加载后隐藏 Ribbon，会让文件树和正文先右移 48 个 CSS 像素再移回。墨章本身的 style.css 在这段时间还未加载。

通过工程脚本启动的隔离预览会在启动 Typora 前，将现有启动样式放入隔离主题目录的 `base.user.css`。完整包、仅核心和其他模块组合共用这一步。若文件已存在，预览脚本保留其原文，缺少启动样式时请按下文追加。模块数量不影响开关；只有手动开启 Ribbon 后，墨章接管时才会让出竖栏位置。

正式安装的插件包不会改写用户主题。使用原生侧栏的 Windows 用户可以将 [启动样式](../../src/settings/sidebar-startup.css) 放到 Typora 主题目录的 `base.user.css` 中，再重启 Typora。没有该文件时复制并改名即可；已有文件时只在末尾追加一次，保留原有主题规则。此样式独立于插件包，普通插件升级无需重复安装。要移除时只删除这段样式。长期使用框架 Ribbon 的用户无需安装。

- 启动样式只在框架样式表出现后短暂保持原生布局。框架插入墨章样式表的同一帧就交还控制权，后续由 `ui.ribbon` 决定。若墨章未启用或启动失败，最多 3 秒后释放。未改写框架配置、窗口类或文稿。
- 实测环境：Typora 1.6.7（Chromium 112）、社区框架 2.9.13。需要浏览器支持 `:has()` 和容器样式查询；不支持时仍由墨章加载后的原有样式控制。
- 回归：用合成稿分别在文件树固定和收起状态冷启动，检查 Ribbon 挂载、墨章样式插入与 3 秒后这三个时点。原生模式的文件与大纲标签保持可见，侧栏不额外偏移，正文起点不出现 48px 往返。显式启用 Ribbon 时应在接管后显示竖栏；禁用墨章时应在超时后恢复框架布局。

## 历史验证记录

基于 Runtime 证据（已验证）：

**runtime-load.json 证据**（2026-08-02）:
```json
{
  "ribbonInjected": false,
  "ribbonEnableClass": false,
  "sidebarStructure": {
    "hasInfoPanelTabWrapper": true,
    "hasInfoPanelTabFile": true,
    "hasInfoPanelTabSearch": true,
    "hasInfoPanelTabOutline": true,
    "sidebarClasses": "stopselect dropmenu sidebar-menu open active-tab-files use-file-tree-style"
  }
}
```

**core.json 证据**:
```json
{
  "showRibbon": false
}
```

**代码层面**:
- `src/main.ts` 不注入自定义 Ribbon（无 `registerRibbon` 调用）
- `src/style.scss` 在该 2026-08-02 基线不含侧栏修改样式（803 行全部为编号和设置页样式）；2026-10 起新增**受 `body.inkchapter-ribbon-hidden` 命名空间约束**的 Ribbon 隐藏与侧栏宽度恢复样式（见「Ribbon 可见性」）
- `manifest.json` 中无 `showRibbon` 或 Ribbon 相关配置

**构建标识**: `inkchapter-sidebar-restored-v1` 明确记录侧栏恢复版本

## 两种安装方式

完整包和模块组合包都在“墨章 → 通用设置 → 宿主兼容”中默认勾选“关闭社区框架侧边栏”。取消勾选后按框架设置显示竖栏。已有的显示选择继续生效，无需启用导航或标题模块。两种安装方式都不改写框架设置。关闭墨章后，侧栏重新由框架控制。

- 完整包入口：`src/main.ts`；组合包入口：`src/modules/package-host.ts`。
- 共用显示规则：`src/settings/ribbon-visibility.ts` 和 `src/infrastructure/shared-chrome.scss`。

## 已知问题

- 启动时的布局跳动见上文「启动时保持原生侧栏」；Ribbon 可见性（LC-01 整窗冻结）见下节。

## Ribbon 可见性（`ui.ribbon`）与 LC-01 整窗冻结

- **根因（LC-01）**：旧实现用常驻 `document.body` class `MutationObserver`，回调反复 `classList.remove('typ-ribbon--enable')`，与框架写类形成"写—观察"反馈环，导致 Typora 整窗无响应；修复前会话无 flush、突然结束。
- **修复**：`applyRibbonVisibility()` 幂等且只写墨章自有类，值未变化时零 DOM 写入；**永不写框架类** `typ-ribbon--enable`，只读判断；模块内无观察器 / 定时器 / 监听。
- **移除长期观察器**：`main.ts` 不再注册 `MutationObserver`，也没有 `enforceRibbonVisibility`。
- **CSS 命名空间**：`body.inkchapter-ribbon-hidden` 下恢复原生侧栏 —— `--typ-ribbon-width: 0px`、隐藏 `.typ-ribbon`、`.info-panel-tab-wrapper{display:flex}`、`sidebar-content` top 64/54px（`src/infrastructure/shared-chrome.scss`）。
- **默认值**：`ui.ribbon=false`；`resolveRibbonHidden()` 仅显式 `true` 才使用 Ribbon，缺省 fail-native。
- **取证边界**：仅保留有界 `INKCHAPTER-UI-RESPONSIVE-HEARTBEAT` 与有写入时的 `INKCHAPTER-UI-RIBBON-STATE`，并声明 `ribbonObserverCount: 0`。
- **验证状态**：R1（整窗冻结消失）在台账记录为真机通过；R2–R10（双向切换、多次 onload/unload、`window.css` 数值契约）未逐项取证，且 `window.css` 契约测试在本机文件缺失时会 skip。台账见 ../roadmap/issue-and-error-ledger.md LC-01。
