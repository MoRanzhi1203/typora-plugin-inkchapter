# HNS 标题编号统一状态验收台账

## 冻结语义

模块启用决定服务、命令和装饰能否运行。停用时取消未提交任务，解除装饰和保护，保留配置及原文。

|状态|自动维护|显示|源码自动写入|正文与大纲|
|---|---|---|---|---|
|S00|关|关|否|隐藏实际编号|
|S01|关|开|否|显示已有编号|
|S10|开|关|是|隐藏实际编号|
|S11|开|开|是|显示已提交到编辑缓冲区的编号|

不发布未提交的预期编号。显示开关不改源码、维护及诊断。不以源码已编号或维护关闭推断用户手工输入，也不以编号来源衡量正确性。正常编号不报错。源码模式始终保留真实 Markdown。关闭维护只取消未提交事务。相同内容、版本、配置和模块状态应得到同样的渲染与诊断。

## 基线

R0–R1 历史冻结点 `0a614bc1b334`。HNS 基于已在本地与 origin 核对的 R1.9 提交 `213ceeaba752` 及其后的未提交菜单和编号焦点成果。主工作树的无关改动不纳入。恢复材料保存在候选工作树的忽略目录 `artifacts/hns`。

|门禁|状态|证据与余项|
|---|---|---|
|0 基线和真实复现|IN_PROGRESS|用户六张截图已确认选择泄漏、空占位和诊断误报。已核对安装包对应 CSS 和诊断分支。已在隔离 Typora 1.6.7 用真实安装包复现普通标题前缀及分隔符占 31.24 px，关闭显示后仍保留原布局。无源码和磁盘变更。其余样本及交互待验。|
|1 配置及语义|IN_PROGRESS|完整包与模块包已移除预期编号投影。正文和大纲以宿主所读源码为准。|
|2 模式与竞态|IN_PROGRESS|24 条自动化转换路径和 20 条真实菜单路径通过，涵盖两种双开关顺序。两项在设置中同时应用的原子路径由自动化用例覆盖。计算中停用及关闭后立即重开均拒绝旧计划。|
|3 零占位隐藏|IN_PROGRESS|隔离宿主验证了保留原生内联容器的节点可使前缀宽度为零且快照不变。候选正文与可见原生大纲零占位、还原、源码哈希及无虚拟编号均通过。物理键盘脚本在隐藏和显示对照均未完成正文编辑，继续核对原生焦点。|
|4 诊断和菜单|IN_PROGRESS|已停止发布「手工编号」，保留旧标识供兼容。真实宿主验证实际折叠的四种分支状态，以及菜单和设置只同步已应用的配置。诊断组合仍需实机补齐。|
|5 生命周期与持久化|IN_PROGRESS|组合包两个模块各通过 20 轮实机启停，两开关共连续 100 次切换。真实宿主已验证多窗口折叠状态隔离、文档切换、标题结构变化和编号事务撤销重做。零占位下的 IME、选区和键盘验收仍待补齐。|
|6 四格式和全量门禁|IN_PROGRESS|已构建且包隐私门禁通过。关闭编号显示的合成样本在同一 Typora 候选成功导出 HTML、PNG、PDF 和 DOCX，校验文件签名、摘要和源文哈希。PNG 成功复验时保留 Windows 正常主目录，用独立 Typora 配置隔离。PNG 与旧安装基线字节一致。DOCX 使用本机已安装的 Pandoc 3.2。|
|7 工程和冻结|TODO|文档、隐私、Git 和证据|
|8 安装与预览|TODO|门禁通过后备份和全局部署，保留一个预览窗口|

## 根因与实现索引

|问题|确认的原因|实现位置|
|---|---|---|
|HNS-P01|旧界面可把推算中的编号显示成真实前缀，历史调用顺序又能影响延迟写入|`src/heading-numbering/numbering-persistence-service.ts`、`src/heading-numbering/heading-numbering-service.ts`、`src/modules/headings-entry.ts`|
|HNS-P02|透明高亮保留编号和分隔符宽度，选区可重新绘制编号文字|`src/heading-numbering/source-heading-view.ts`、`src/heading-numbering/heading-labels.scss`、`src/heading-numbering/native-web-blocks.ts`|
|HNS-P03|诊断把「维护关闭」误当成来源证据|`src/heading-numbering/heading-number-conflict-check.ts`、`src/document-utilities/document-diagnostics-heading-number-v1.ts`、`src/document-utilities/document-diagnostics.ts`|
|HNS-P04|设置草稿、当前文档的有效配置和运行状态需要明确边界|`src/heading-numbering/heading-numbering-scope-store.ts`、`src/modules/heading-preferences.ts`、`src/settings/heading-numbering-setting-tab.ts`|
|HNS-P05|菜单应只注册活动模块的贡献。导航独立打包时误引入编号模块目录中的共享界面|`src/infrastructure/outline-toolbar-controller.ts`、`src/infrastructure/native-outline-fold.ts`、`src/modules/navigation.ts`|

## 续验凭证

当前完整包入口 SHA-256 为 `a46ab1e4db59c69ae156feca024969d3b3be20dac6397f70988b18365bb18e8a`。以 `artifacts/r01` 工作树为起点，实机明细保留在忽略目录。

|凭证|结果|
|---|---|
|`artifacts/hp-heading-focus-baseline-5_c28hvc`|旧安装基线。隐藏前后保留约 31 像素偏移。|
|`artifacts/hp-heading-focus-candidate-gl1929zz`|当前完整包。20 条菜单路径、100 次切换、原生标题插入及撤销、正文和大纲零占位、编辑缓冲与磁盘不变。|
|`artifacts/hp-heading-focus-candidate-9sft9oqc`|当前完整包。HTML、PNG、PDF、DOCX 均通过，原稿哈希不变。|
|`artifacts/hp-heading-focus-candidate-g4y0azr_`|当前完整包。真实鼠标从 H2 选到 H3，隐藏编号没有宽度、没有进入可见选区。保留实机截图。|
|`artifacts/hns/optimized-modules-host.log`|组合包。标题编号与导航两个模块各连续启停 20 轮，大纲入口与分隔线未重复。|
|`artifacts/hp-heading-focus-candidate-bstumng3`|前一构建的中文输入。截图记录候选词，输入原生提交后保留源码编号且可撤销。未捕获可信 `compositionstart`，此证据不等于完整 IME 竞态验收。|
|`artifacts/hns/stable-t3.log`|当前源码全量重跑完成。509 个测试文件通过，8,951 项通过、1 项跳过。类型检查、架构、文档与隐私均通过。早前 Windows 用户保护测试的 30 秒超时未重现。|

不会将本机路径或原始运行证据纳入 Git。阶段状态仍为 `IN_PROGRESS`，尚未执行全局部署。
