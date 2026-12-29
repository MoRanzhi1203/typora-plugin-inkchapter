# HNS 标题编号统一状态验收台账

以下为 HNS-P08 历史冻结记录。当前行为和验收结果以 [HNS 2.0 验收台账](hns2-heading-lifecycle-acceptance.md) 为准。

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
|0 基线和真实复现|PASS|已核对安装包和 Typora 1.6.7，真实复现隐藏编号仍占约 31 像素。后续报告的深层缺号和恢复维护漏重排也均以旧候选在宿主中复现。|
|1 配置及语义|PASS|完整包与模块包已移除预期编号投影。正文和大纲以宿主读到的 Markdown 编辑缓冲为准。|
|2 模式与竞态|PASS|24 条自动化转换路径和 20 条真实菜单路径通过，涵盖两种双开关顺序。适配层在计算中停用及关闭后立即重开时均拒绝旧计划。|
|3 零占位隐藏|PASS|正文和原生大纲的零占位、还原、Ctrl+A 无泄漏、拖选无泄漏及原生标题编辑和撤销已分别验证。|
|4 诊断和菜单|PASS|已停止发布「手工编号」，保留旧标识供兼容。四种折叠状态、已应用配置同步、12 个诊断样本各四种模式的实机验证均通过。HNS-P08 的徽章几何专项已复验。|
|5 生命周期与持久化|PASS|组合包两个模块各通过 20 轮实机启停，两开关连续 100 次切换。真实宿主已验证文档切换、多个窗口隔离、标题结构变化、中文候选与恢复事务隔离、原生撤销重做和 Ctrl+S。|
|6 四格式和全量门禁|PASS|四格式宿主验收、Agent 构建、生产包、全量自动化和现有编号预算通过。400 标题的实测存在不同方向的耗时变化，见下方记录。|
|7 工程和冻结|PASS|HNS-P08 候选在 `8b2b357` 冻结，历史与工作树隐私检查无命中。|
|8 安装与预览|READY_FOR_USER_REVIEW|经用户授权保存原预览稿后重启。全局 Typora 1.6.7 实际加载了 HNS-P08，保留一个全局预览窗口。其他未保存窗口保持原样。|

## 根因与实现索引

|问题|确认的原因|实现位置|
|---|---|---|
|HNS-P01|旧界面可把推算中的编号显示成真实前缀，历史调用顺序又能影响延迟写入|`src/heading-numbering/numbering-persistence-service.ts`、`src/heading-numbering/heading-numbering-service.ts`、`src/modules/headings-entry.ts`|
|HNS-P02|透明高亮保留编号和分隔符宽度，选区可重新绘制编号文字|`src/heading-numbering/source-heading-view.ts`、`src/heading-numbering/heading-labels.scss`、`src/heading-numbering/native-web-blocks.ts`|
|HNS-P03|诊断把「维护关闭」误当成来源证据|`src/heading-numbering/heading-number-conflict-check.ts`、`src/document-utilities/document-diagnostics-heading-number-v1.ts`、`src/document-utilities/document-diagnostics.ts`|
|HNS-P04|设置草稿、当前文档的有效配置和运行状态需要明确边界|`src/heading-numbering/heading-numbering-scope-store.ts`、`src/modules/heading-preferences.ts`、`src/settings/heading-numbering-setting-tab.ts`|
|HNS-P05|菜单应只注册活动模块的贡献。导航独立打包时误引入编号模块目录中的共享界面|`src/infrastructure/outline-toolbar-controller.ts`、`src/infrastructure/native-outline-fold.ts`、`src/modules/navigation.ts`|
|HNS-P06|H4–H6 源码原本无前缀，被识别为混合稿旧缺号。重新开启维护时，允许补齐原稿尚未编号的更深层级|`src/heading-numbering/numbering-persistence-service.ts`|
|HNS-P07|重新开启维护时，以停用期间编辑后的状态覆盖了停用前的有效编号记录，剩余原第 2 章失去自动重排依据|同一事务按停用前记录重排仍然唯一且原文未改的标题，并保留手动改号与历史错号|
|HNS-P08|重新显示标题编号后，文档检测徽章仍采用隐藏编号时的坐标。Typora 1.6.7 实机复现徽章侵入标题约 60.5 像素|显示属性变化后通过现有诊断布局版本重新测量，保持诊断事实和 Markdown 不变|

## HNS-P08 验证

- `artifacts/hns/badge-toggle-before.log` 记录旧全局候选真实复现。隐藏时徽章间距约 7.55 像素，恢复显示后徽章侵入约 60.52 像素。
- `artifacts/hns/badge-toggle-after.log` 记录修复后真实 Typora 1.6.7 的两轮切换。隐藏和恢复显示的间距约为 7.55 及 8.48 像素，编辑缓冲区和磁盘都未改变。
- `artifacts/hns/badge-toggle-both.log` 复验 H2 顺序错误徽章和 H6 层级跳级徽章。另外重跑 20 条开关转换路径、连续 100 次开关切换和四种格式导出，均通过。
- 自动化用例在只改变 body 显示属性、标题原文不变时检查徽章几何和布局版本。专项 28 项通过。
- HNS-P08 候选入口 SHA-256 为 `fef7c01f9d3c7947a15cc5f7bba35ea4566938020437b13b7c9eb9eb7fef7fac`。安装包 SHA-256 为 `415d9f7235f784ffcb41d361b2aa3a1279ded2e0ce64d44bbd04c0c984729758`。
- 全量通过 509 个文件、8,960 项测试，另有 1 项跳过。类型检查、架构、文档、生产构建、工作树、安装包和 Git 历史隐私检查均通过。
- `artifacts/hns/badge-global-deploy.log` 与 `artifacts/hns/badge-global-preview.log` 核实三个部署资源、原配置及清单未改和全局候选加载一致性。原安装备份位于 `artifacts/deploy-backup-2026-12-29T01-10-08-792Z`（UTC）。

## 续验凭证

最初复现 HNS-P06 和 HNS-P07 的完整包入口 SHA-256 为 `a46ab1e4db59c69ae156feca024969d3b3be20dac6397f70988b18365bb18e8a`。两项修复后为 `294f1e4581209bcc977c248e8559f3a139435f8cb892dc129e904d0e371f9aab`。加入恢复事务的输入法保护后为 `048fa0538c0759ff2342e1aaf3b9dad4f94f5982c10ec69659fc850aab7be3b2`。以 `artifacts/r01` 工作树为起点，实机明细保留在忽略目录。

|凭证|结果|
|---|---|
|`artifacts/hp-heading-focus-baseline-5_c28hvc`|旧安装基线。隐藏前后保留约 31 像素偏移。|
|`artifacts/hp-heading-focus-candidate-gl1929zz`|当前完整包。20 条菜单路径、100 次切换、原生标题插入及撤销、正文和大纲零占位、编辑缓冲与磁盘不变。|
|`artifacts/hp-heading-focus-candidate-9sft9oqc`|当前完整包。HTML、PNG、PDF、DOCX 均通过，原稿哈希不变。|
|`artifacts/hp-heading-focus-candidate-g4y0azr_`|当前完整包。真实鼠标从 H2 选到 H3，隐藏编号没有宽度、没有进入可见选区。保留实机截图。|
|`artifacts/hns/optimized-modules-host.log`|组合包。标题编号与导航两个模块各连续启停 20 轮，大纲入口与分隔线未重复。|
|`artifacts/hp-heading-focus-candidate-bstumng3`|前一构建的中文输入。截图记录候选词，输入原生提交后保留源码编号且可撤销。未捕获可信 `compositionstart`，此证据不等于完整 IME 竞态验收。|
|`artifacts/hns/stable-t3.log`|前一候选的全量回归。509 个测试文件通过，8,951 项通过、1 项跳过。类型检查、架构、文档与隐私均通过。早前 Windows 用户保护测试的 30 秒超时未重现。|
|`artifacts/hp-heading-focus-candidate-3vt5ry33`|前一候选的真实诊断，12 个样本各覆盖四种模式。当前标题快照就绪后核对正确编号、错号和前缀来源，编辑缓冲与磁盘均不变。|
|`artifacts/hns/resume-before.log`|在前一候选的真实 Typora 1.6.7 中停用维护，通过宿主编辑事务删除第 1 章，再从大纲菜单恢复维护。原第 2 章未重排，H4–H6 仍无编号。|
|`artifacts/hns/resume-visible-final.log`、`artifacts/hns/resume-hidden-final.log`|修复后在显示和隐藏两种状态下恢复维护均成功。原第 2 章与下级顺延，H2–H6 源码、正文及大纲一致。原生撤销和重做通过。Ctrl+S 写入预期编号及现有代码题注，围栏原文未变。两个测试窗口均已关闭。|
|`artifacts/hns/resume-matrix.log`|修复后对已完整编号的样本重跑四模式矩阵，20 条转换路径及连续 100 次切换通过。编辑缓冲与磁盘无漂移。|
|`artifacts/hns/resume-exports.log`|修复后重新核对隐藏编号时的 HTML、PNG、PDF 和 DOCX 导出，四种格式及来源不变断言通过。|
|`artifacts/hns/resume-ime-native.log`|修复后在真实 Typora 的标题行用系统输入法键入拼音，候选窗口可见，候选阶段缓冲区不变，确认中文和撤销均通过。未捕获宿主转发的可信 `compositionstart`，尚不能证明组合事件与自动维护竞争已覆盖。|
|`artifacts/hns/resume-t3.log`|修复后 509 个测试文件通过，8,958 项通过、1 项跳过。类型、架构、文档、工作树隐私均通过。|
|`artifacts/hns/resume-pack.log`|修复后生产构建、ZIP 校验与包隐私通过。|
|`artifacts/hns/resume-history-retry.log`|使用本机 Gitleaks 8.30.1 审计 759 个提交，历史隐私检查 8,808 个对象，未命中。|
|`artifacts/hns/resume-perf-base.log`、`artifacts/hns/resume-perf-next.log`|400 标题的串行对照中，标题就绪约 1,842→2,394 ms，隐藏中位数 282→313 ms，恢复显示中位数 275→331 ms。旧版隐藏保留布局占位，候选执行零占位渲染。项目现有编号规划预算通过，宿主时延仍需复核。|
|`artifacts/hns/resume-ime-race-focus.log`|修复焦点门禁前的失败复现。物理键盘开始组合输入后保留编辑器焦点并调用恢复维护，编号写回中断未提交的中文候选。|
|`artifacts/hns/resume-ime-race-verified.log`|增加正文焦点门禁后，保留焦点期间恢复编号待办，物理键盘中文确认成功。离开正文后准确补号，撤销只撤回编号，中文保留，磁盘不变。未收到可信组合事件时同样通过。|
|`artifacts/hns/resume-focus-visible.log`、`artifacts/hns/resume-focus-hidden.log`|最终候选重跑显示及隐藏下的暂停、删除、恢复、撤销、重做、原生大纲和 Ctrl+S，均通过。|
|`artifacts/hns/resume-focus-matrix.log`、`artifacts/hns/resume-focus-modules-host.log`|最终候选重跑 20 条切换路径和 100 次连续切换。组合包重跑设置双向同步、两个模块 20 轮启停、文档切换、源码模式及原生折叠。|
|`artifacts/hns/resume-focus-exports.log`、`artifacts/hns/resume-focus-pack.log`|最终候选四格式实机导出、生产构建及包隐私通过。|
|`artifacts/hns/resume-focus-t3.log`|最终候选 509 个测试文件通过，8,959 项通过、1 项跳过。类型检查、架构、文档及工作树隐私通过。|
|`artifacts/hns/resume-focus-diagnostics.log`、`artifacts/hns/resume-focus-drag.log`|最终候选诊断矩阵及真实鼠标拖选复验通过。|
|`artifacts/hns/resume-focus-numbering-perf.log`|3 项编号规划性能断言通过，包括 3,000 标题规划在 3 秒内和二次无变更规划在 1.5 秒内。HNS 未修改原有解析、编号引擎或持久化规划器。|
|`artifacts/hns/focus-perf-old-repeat.log`、`artifacts/hns/focus-perf-new-repeat.log`|400 标题真实宿主串行对照。旧版→候选的进程启动到插件回执 4,245→4,210 ms，标题就绪 2,018→2,081 ms，隐藏和显示中位数 326→327 ms、285→338 ms，标题编辑 14→11 ms，大纲更新 468→536 ms，Ctrl+S 落盘 753→773 ms，切回文档 837→965 ms。单对样本为观测值，没有把差异解释为稳定的百分比。|
|`artifacts/hns/focus-modules-old-timed.log`、`artifacts/hns/focus-modules-new-timed.log`|组合包在相同探针中的两个模块各 20 轮操作耗时约 7.31→7.07 秒。包含等候宿主渲染稳定的时间。|
|`artifacts/hns/resume-focus-outline-host.log`|最终完整包实机通过配置继承、原生折叠、增删及调整标题级别、源码模式和两窗口独立状态。|
|`artifacts/hns/resume-focus-history.log`|最终候选历史审计。761 个提交由 Gitleaks 8.30.1 扫描，历史隐私检查 8,812 个对象，均无命中。|
|`artifacts/hns/hns-global-deploy.log`、`artifacts/hns/hns-global-preview.log`|通过全局运行回执定位已安装的墨章子目录，只替换三个程序资源。核对备份和写入摘要，保留原全局配置与清单。真正运行的 Typora 只初始化墨章一次，加载摘要和候选相同。|

上一轮已部署安装包的 SHA-256 为 `712528addc83ca5f9c5e41b685f18a55f7ce2ee23518fe8aa11200abd1e35f99`。该轮回滚目录为 `artifacts/deploy-backup-2026-12-28T20-13-07-241Z`。目录名由安装脚本按 UTC 生成，不包含全局设置或用户文稿。真实 Typora 中保留的演示文档为 `InkChapter-HNS-Preview.md`。专项分支为 `fix/hns-heading-numbering-state`。未合并主分支，未发布正式版本。
