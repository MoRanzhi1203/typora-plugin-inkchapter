# 插件架构（Plugin Architecture）

> 本文件描述墨章 InkChapter 的**当前真实**分层、模块边界、生产入口与依赖关系。

## 1. 运行形态

### 模块组合（开发分支）

在核心与目录之外，可选 formula 和 code-fold，例如 `pnpm run build:modules formula code-fold`。公式使用现有结构快照及 formula-snapshot-plan，复用正文公式适配器、用户标签识别和式号样式。独立包不加载通用图表题注控制器。代码块与图片的交互分别由 code-fence-toolbar 和 image-toolbar 持有，完整包由原控制器统一调度；纯文本复制与图片栅格化分别按消费者引入。完整样式按原级联顺序组合。

完整版仍由 `main.ts` 组合；社区插件只注册一个“墨章（InkChapter）”设置入口，由各业务提供子页。首次访问挂载，同一设置会话切换保留草稿。框架 2.9.x 的遮罩隐藏与标签切换是两条路径，前者通过仅观察本设置遮罩可见性的监听释放会话，后者用 onhide；卸载断开监听。

Node 24 下 `pnpm run build:modules core` 或 `pnpm run build:modules navigation` 在独立产物目录生成只包含所选闭包的包；不会改写 dist。目录清单见 src/modules/catalog.json。构建和宿主共用 core/module-runtime.ts 的精确版本解析，真实 esbuild 输入记录在包外 inputs.json；框架入口 modules/package-host.ts 仅接收所选工厂。目录和标题各自依赖 source-safety，不相互依赖。共享 shared-toc 控制器随末个使用者释放，目录插入命令只随 navigation 注册。settings-schema 与 document-key 仅提供配置版本与文档键，不导入业务预设。

`pnpm run verify:modules` 在临时配置目录检查资源、复现、失败及回退。scripts/module-installation.mjs 只接受可信构建端另行给出的摘要与固定文件集合，不解压 ZIP、不执行安装脚本。安装前必须核实目标为已停用的隔离配置；备份在插件扫描目录外。新旧包仅交换程序目录，不删除配置、快照、文稿或图库。框架按插件版本缓存入口；切换程序包须重启。模块开关只控制已安装闭包内的能力，不能替代换包。

仅图库用 `library`，只在打开页面后访问有墨章标识的本地图片和索引，复用文件头识别，不含网络传输。标题单包 `headings` 复用 HeadingNumberingAuthority、heading-display-plan、NumberingPersistenceService、原生大纲与 TOC 适配器。大纲诊断标记通过完整控制器接入，不在标题单包初始化。标题例外解析按文档顺序维护不超过六级的祖先，文档归属只在确认同一编辑会话、模块和磁盘内容后提交。

完整版和有写入需求的独立包共用 `src/modules/source-session.ts`，只有完整版提供旧缩进迁移与旧标签移除授权。编辑锁未就绪时拒绝；停用取消未完成回读、定时刷新和围栏挂载观察。文件监听、恢复快照和用户主动调用的比较窗口复用原有保护服务。原生保存仍由 Typora 持有，不提供阻止原生覆盖的保证。

`SourceSession.commit` 将编辑器写入交给 `src/infrastructure/document-source-transaction.ts`。
租约关联渲染窗口、编辑器、文档、代际、修订和原文。标题与对象使用 `editSourceLines` 生成有原文校验的补丁；
保护区来自 `markdown-source-blocks.ts`。回读失败不回滚整篇。保存到磁盘、归属记录与编辑器状态分别判定。

M10 的 SourceDiskGuard 持有最后确认的基线。DocumentProtection 复用当前源码租约与按文件共享的监听，向 DocumentRecoveryStore 提交独立恢复记录。普通写入继续走磁盘校验；恢复计划须在 commitSource 最终授权处复核。ProtectionInteraction 只观察可见性、焦点、模态信号及工作区生命周期，返回前台时重新取样。TaskStatus 显示一条会话通知；DocumentRecoveryView 按需比较，不持有第二套版本状态。快照过程不进入原生保存或关闭路径。

`formula-numbering-adapter.ts` 在原生数学渲染外呈现编号。导出转换由 `numbered-docx.ts` 处理，文件创建由 `exclusive-export.ts` 处理。
图片预览、批量下载、工具栏和自动本地化统一调用 `resolveImagePlacement`。验收状态见[核心升级台账](../roadmap/core-upgrade.md)。

### 代码块工具栏与原生折叠边界

`ContentBlockToolbarController` 在当前文档的每个有效围栏视图上持有唯一折叠状态。两端按钮和批量命令共用准入、光标保护与状态提交；超过首批 80 个围栏继续按可见性挂载，显式批量操作可按需访问未挂载围栏。仅已绑定文档可折叠，身份变化、节点更换、文件切换和卸载清除旧状态。CodeMirror 只裁剪可视区，源码读取与复制仍由原有围栏定位器负责。

图片只保留原有操作条；不再扫描、测量或分组其他对象以决定折叠。原生标题、章节、目录、大纲不在此控制器的写入范围。导出只在副本移除工具栏与代码预览标记，打印不套用屏幕裁剪。用户 HTML 和 details 不做迁移。

- 类型：Typora 社区插件（user-level / global community plugin）。
- 框架：`@typora-community-plugin/core` `^2.7.7`（`package.json` devDependencies）。
- 清单：`src/manifest.json`
  - `id = ranzhi.inkchapter`
  - `version = 0.1.0-alpha.1`
  - `minAppVersion = 1.6.0`，`minCoreVersion = 2.9.0`
  - `platforms = ["win32"]`
- 打包入口：`src/main.ts`（`export default class extends Plugin<InkChapterSettings>`）。

## 2. 分层与职责

| 层 | 目录 | 职责 |
|---|---|---|
| 生命周期 / 装配 | `src/main.ts` | `onload`/`onunload`、命令注册、服务初始化与依赖装配；当前还承载较多业务回调及 UI 接线，约 5,606 行，属于渐进拆分重点 |
| 编号 / 题注 / 公式 / 排版 | `src/heading-numbering/**` | 标题编号引擎、题注系统、公式投影、段落/标题排版、大纲编号 |
| 文档工具（诊断/锁定/导航） | `src/document-utilities/**` | Authoring-shell 诊断、定位、Drawer、编辑锁定、滚动导航、空白警告呈现 |
| Typora/DOM 适配 | `src/infrastructure/**` | `heading-dom-adapter.ts`、`typora-adapter.ts`：集中隔离 Typora API 与 DOM 访问 |
| 运行时审计 / 路径权威 | `src/runtime/**` | 加载审计、路径权威、bootstrap 溯源及验收运行器 |
| 设置 | `src/settings/**` | `settings-model.ts`、`default-settings.ts`、`heading-numbering-setting-tab.ts` |
| 核心公共能力 | `src/core/**`、`src/utils/**` | 通用日志、文件审计 sink、构建身份、统一时间戳及跨域基础能力 |
| 样式 | `src/style.scss` | 唯一样式源（构建期编译为 `style.css`） |

## 3. 生产入口点（Production Entry Points）

`src/main.ts` 装配并持有以下服务（均可释放）：

| 服务 | 生产文件 | 装配位置 | 释放 |
|---|---|---|---|
| `HeadingNumberingService` | `src/heading-numbering/heading-numbering-service.ts` | `main.ts` `onload`（`new HeadingNumberingService(ctx, adapter)`） | `onunload` → `dispose()` |
| `HeadingDomAdapter` | `src/infrastructure/heading-dom-adapter.ts` | 注入 `HeadingNumberingService` | 随服务 |
| `CaptionService` | `src/heading-numbering/caption-service.ts` | `main.ts` `captionService.start()` | `onunload` → `dispose()` |
| `DocumentNumberingCoordinator` | `src/heading-numbering/document-numbering-coordinator.ts` | `main.ts`，把 heading snapshot 生命周期接到 caption 重算 | `register(() => dispose())` |
| `CaptionContextMenu` | `src/heading-numbering/caption-context-menu.ts` | `main.ts` `attach()` | `onunload` → `dispose()` |
| `DocumentUtilities` | `src/document-utilities/document-utilities.ts`（工厂 `createDocumentUtilities`） | `main.ts` `mount()` | `onunload` → `dispose()` |
| `DocumentViewContextMenu` | `src/document-utilities/document-view-context-menu.ts` | `main.ts` `attach()` | `register` + `onunload` |
| `TabCloseVisibilityEnhancer` | `src/document-utilities/document-utility-tab-close-visibility.ts` | `main.ts` `attach()` | `register` + `onunload` |
| Settings Tab | `src/settings/inkchapter-settings-home.ts` | `registerSettingTab(...)` | 随插件 |

## 4. 依赖方向

```text
main.ts
  ├─ infrastructure/heading-dom-adapter.ts (DOM 适配)
  ├─ heading-numbering/*        (业务：编号 / 题注 / 公式 / 排版 / 大纲)
  ├─ document-utilities/*       (呈现与只读诊断，挂载在 #write 之外)
  ├─ runtime/*                  (宿主运行审计 + 路径权威)
  ├─ core/*                     (公共日志与基础能力)
  ├─ settings/*                 (设置模型 + 设置页)
  └─ style.scss
```

静态依赖审计（`node scripts/architecture/audit-dependencies.mjs --check`）当前覆盖 339 个非测试
生产 TypeScript 文件：718 组文件依赖包含可执行导入，运行时 SCC 为 0；类型依赖并入后有
1 个 SCC。`core/forensic-log-sink.ts` 是 fail-open 的可选文件审计服务，业务模块只依赖其公共记录 API；
构建身份及时间戳均由 `core/` 提供。静态结果不能覆盖动态服务获取、事件回调、DOM 写入或文件副作用。

`infrastructure` 的适配器通过 `main.ts` 组合根接入业务能力，不反向依赖 UI/呈现层。
剪贴板图片资源策略现由组合根显式注入；资源解析的唯一实现仍由原有图片工具模块维护。

document-utilities 只发布 document 域诊断；宿主运行身份与路径权威由 runtime/* 承载，
通用审计记录则由 core/* 提供。二者经 src/document-utilities/diagnostic-domain-v1.ts 分离（见
docs/diagnostics/DOCUMENT-DIAGNOSTICS-VNEXT-GAP-LEDGER.md §1）。

## 5. 命令注册（`main.ts`）

标题编号：`inkchapter.heading.toggle` / `.renumber` / `.toggle-structure-mode`（及 `@deprecated` 的 `.toggle-level-one`）。
标题覆盖：`inkchapter.heading.unnumber-current` / `.number-current` / `.inherit-current` / `.batch-unnumber-from-here` / `.batch-number-from-here` / `.unnumber-subtree` / `.restore-subtree` / `.clear-overrides`。
段落缩进（诊断）：`inkchapter.paragraph.force-indent-current` / `.force-flush-current` / `.auto-indent-current`。
大纲：`inkchapter.outline.probe` / `.dump-dom` / `.sync`。
运行时审计：`inkchapter.audit.copy` / `.clear` / `.snapshot`；状态：`inkchapter.check-status`。

## 6. 设置持久化

- 使用框架 `PluginSettings`（`main.ts` 内 `registerSettings`），默认值来自 `src/settings/default-settings.ts`（含 `schemaVersion`）。
- `main.ts` 内执行幂等的内联 schema 迁移：`levelRange`、`specialNumbering`、`formatLibrary`、`caption`。
- 分层作用域模型见 [ADR-005](../decisions/ADR-005-document-global-effective-settings.md)；文档级键由 `generateDocumentKey()`（`src/heading-numbering/heading-numbering-scope-store.ts`）按 vault 相对路径派生。

## 7. 全局加载与路径权威

- `src/runtime/inkchapter-path-authority.ts` 拆分 install / workspace / vault / document 根，绝不硬编码用户路径；`resolveInkChapterPathAuthority` 产出 `pluginLoadMode = 'global' | 'test-vault' | 'unknown'` 与硬门禁标签 `GLOBAL_LOAD_HARD_GATE_LABELS`。
- 用户级全局插件对任意 Markdown 路径都应加载（不依赖本地 `.typora`）；`main.ts` 在模块求值期即调用 `recordInkChapterBootstrap(...)`。
- 详见 [operations/build-and-deploy.md](../operations/build-and-deploy.md) 与 [modules/plugin-lifecycle-and-global-loading.md](../modules/plugin-lifecycle-and-global-loading.md)。

## 8. 构建与测试

- 构建：`build.js` 是唯一构建 authority（esbuild；`node build.js`=dev，`node build.js --prod`=生产），样式经 `esbuild-sass-plugin` 编译；dev 模式调用 `installDevPlugin()` 并重启 Typora。
- 打包：`pack.js`（`pnpm run pack`）。
- 类型：`tsconfig.json`（严格）；测试：`vitest`（`vitest.config.ts`，`pnpm test`）。
- 部署脚本：`scripts/deploy-test-vault.ps1`；文档校验：`scripts/docs/verify-docs.mjs`；诊断文档生成：`scripts/document-diagnostics/*.mjs`。运行时验证已迁移为审计日志 + `runtime/evidence/`（旧 `verify-typora-*.ps1` 与 `restart-typora-test-vault.ps1` 已移除）。

### UI01—UI02：交互归属与入口清单（2026-12-17）

按存档 6fc799b 的独立入口族计数，同一入口的不同状态、文案、命令别名或测试桩不重复计数；不是 DOM 节点数。M01—M13 列为本次按实际职责检索的分组，非新增模块或历史编号权威。路径相对 src，UI-23 由生产 drawer 注入；独立 hub 的筛选弹层为兼容实现。归属为变更前：A 墨章、B 只操作自己注册的页/项或投影、C 保持原生；“合并”计入共享实现，“迁移”包含套用局部样式/焦点，不和保留重复计数。末列是验证方法，不是通过声明。

|入口|分域|归属|类型|文件|触发|风险|形态或问题|生命周期|处置|核验|
|---|---|---|---|---|---|---|---|---|---|---|
|UI-01|公共|A|Progress|`document-utilities/task-status.ts`|任务开始/并发|普通|顶部逐条堆叠|任务→终态/卸载|合并|并发取消|
|UI-02|公共|A|Notice|`document-utilities/task-status.ts`|版本风险|安全|292px 右下|信号→复核/收起|保留|双框|
|UI-03|公共|框架B|Toast|`main.ts`|命令结果|错误|框架通知与自有重复|命令→超时|迁移|重复命令|
|UI-04|M01|框架B|Toast|`heading-numbering/heading-numbering-service.ts`|标题动作|普通|框架通知|动作→超时|迁移|标题|
|UI-05|M02|框架B|Toast|`settings/heading-numbering-setting-tab.ts`|格式保存|警告|框架通知|保存→超时|迁移|设置|
|UI-06|M01|A|Inline Feedback|`document-utilities/document-heading-diagnostic-marker-surface-v512-r9.ts`|标题异常|警告|正文左侧|重算/卸载|保留|定位|
|UI-07|M02|A|Panel|`settings/heading-numbering-setting-tab.ts`|编号与文档设置|普通|长表单|显示/隐藏|迁移|窄窗|
|UI-08|M02|A|Panel|`settings/numbering-management-card.ts`|编号管理|普通|设置卡|重绘/隐藏|保留|持久化|
|UI-09|M02|A|Menu|`settings/heading-numbering-setting-tab.ts`|格式操作|普通|卡片菜单|点外/关闭|迁移|键盘|
|UI-10|M02|宿主C|Native Dialog|`settings/heading-numbering-setting-tab.ts`|格式名/片段|普通|8处 prompt 阻塞|调用/返回|合并|命名校验|
|UI-11|M02|A|Dialog|`settings/heading-numbering-setting-tab.ts`|新增/选模板|普通|自建遮罩|取消/确认|合并|键盘|
|UI-12|M02|A|Dialog|`settings/heading-numbering-setting-tab.ts`|删除/重置/放弃草稿|安全|Escape 监听可能滞留|确认/退出|合并|安全焦点|
|UI-13|M03|A|Dialog|`heading-numbering/caption-dialog.ts`|题注命名|普通|独立输入|取消/确定|迁移|IME|
|UI-14|M03|A|Menu|`heading-numbering/caption-context-menu.ts`|题注右键|普通|坐标越界风险|点击/点外|迁移|窄窗|
|UI-15|M03|A|Inline Feedback|`heading-numbering/formula-numbering-adapter.ts`|公式编号|普通|公式旁|渲染/卸载|保留|导出|
|UI-16|M04|A|Menu|`heading-numbering/outline-toolbar-controller.ts`|大纲工具|普通|侧栏工具|菜单关闭/卸载|迁移|侧栏|
|UI-17|M04|A|Tooltip|`document-utilities/document-utility-overlay-host.ts`|导航悬停|普通|title|离开/卸载|合并|滚动|
|UI-18|M04|宿主B|Menu|`document-utilities/document-view-context-menu.ts`|视图菜单注入|普通|宿主项|挂载/释放|保留|原项|
|UI-19|M04|宿主B|Inline Feedback|`navigation/toc-numbering-controller.ts`|正文目录|普通|编号投影|刷新/卸载|保留|复制|
|UI-20|M05|A|Dialog|`heading-numbering/typography-control.ts`|文档排版|普通|原生 HTML dialog|应用/关闭|迁移|键盘|
|UI-21|M06|A|Panel|`document-utilities/document-hub-controller.ts`|检测中心|警告|360px 展开|展开/收起|迁移|定位|
|UI-22|M06|A|Badge|`document-utilities/document-status-indicator.ts`|检测/锁定|警告|状态方块|事件刷新|保留|未检查|
|UI-23|M06|A|Popover|`document-utilities/document-utility-overlay-host.ts`|排序/筛选|普通|面板内 select|选择/重绘|保留|键盘|
|UI-24|M06|A|Workspace|`document-utilities/document-diagnostic-fix-panel.ts`|修复预览|安全|面板内预览|重新预检/关闭|保留|过期|
|UI-25|M06|A|Inline Feedback|`document-utilities/document-diagnostic-blank-marker-v1.ts`|空行|警告|渲染左侧|刷新/释放|保留|行数|
|UI-26|M06|A|Inline Feedback|`document-utilities/document-diagnostic-document-end-newline-marker-v1.ts`|文末|警告|文末标记|刷新/释放|保留|换行|
|UI-27|M06|A|Inline Feedback|`document-utilities/document-diagnostic-locate-frame.ts`|定位|普通|目标框|定位/超时|保留|滚动|
|UI-28|M07|A|Panel|`settings/image-management-setting-tab.ts`|图库与图床设置|安全|长表单|显示/隐藏|迁移|认证|
|UI-29|M07|A|Panel|`image-management/document-image-list.ts`|图片列表|普通|行操作|重绘/关闭|迁移|图片中心|
|UI-30|M07|A|Panel|`document-utilities/document-hub-controller.ts`|文档图片|普通|面板分页|切页/关闭|迁移|窄窗|
|UI-31|M07|宿主B|Menu|`image-management/image-context-menu-download.ts`|右键下载|普通|注入菜单|卸载|保留|原菜单|
|UI-32|M07|A|Popover|`document-utilities/image-edit-surface.ts`|宽度/图名|普通|紧凑工具|失焦/切稿|保留|拖动|
|UI-33|M07|A|Menu|`document-utilities/image-toolbar.ts`|图片操作|普通|锚点菜单|点外/换稿|保留|定位|
|UI-34|M07|A|Tooltip|`document-utilities/image-edit-surface.ts`|图像操作|普通|title|离开/卸载|合并|悬停|
|UI-35|M08|A|Workspace|`image-management/image-project-migration-controller.ts`|项目迁移|安全|预检摘要与确认|预检/执行/回滚|迁移|引用保护|
|UI-36|M08|宿主C|Native Dialog|`settings/image-management-setting-tab.ts`|切换图库|安全|同步确认|调用/返回|保留|拒绝|
|UI-37|M08|宿主C|Native Dialog|`main.ts`|批量转换/磁盘及联网授权|安全|同步确认|调用/返回|保留|拒绝|
|UI-38|M08|A|Progress|`main.ts`|上传下载与转换|错误|延迟任务|任务/终态|合并|延迟取消|
|UI-39|M09|A|Panel|`document-utilities/document-hub-controller.ts`|文档锁定|安全|面板分页|状态刷新|迁移|拒写|
|UI-40|M09|A|Tooltip|`document-utilities/document-hub-controller.ts`|锁定和检测入口|普通|title|离开/卸载|合并|焦点|
|UI-41|M10|A|Workspace|`document-utilities/document-recovery-view.ts`|版本核对|安全|分页比较|主动打开/过期|保留|过期拒绝|
|UI-42|M10|宿主C|Native Dialog|`document-utilities/document-recovery-view.ts`|恢复/导出/清理|安全|原生确认|返回后核验|保留|拒绝|
|UI-43|M10|宿主C|Native Dialog|`document-utilities/document-protection-interaction.ts`|保存确认|安全|不可接管|焦点/复核|保留|人工分支|
|UI-44|M10|宿主C|Native Dialog|`document-utilities/document-protection-interaction.ts`|外改重载|安全|不可接管|焦点/复核|保留|人工分支|
|UI-45|M11|A|Dialog|`heading-numbering/export-layout.ts`|导出版式|普通|HTML dialog|应用/关闭|迁移|窄窗|
|UI-46|M11|A|Progress|`infrastructure/png-capture.ts`|长图|错误|阶段状态|完成/失败|合并|分片|
|UI-47|M11|A|Progress|`main.ts`|编号 Word|错误|延迟结果|完成/失败|合并|生成|
|UI-48|M11|宿主C|Progress|`heading-numbering/numbered-native-export.ts`|宿主导出|普通|原生状态|宿主负责|保留|四格式|
|UI-49|M11|宿主C|Native Dialog|`infrastructure/png-capture.ts`|分片确认|警告|同步询问|取消/确定|保留|取消|
|UI-50|M11|系统C|Native Dialog|`main.ts`|文件和目录选择|安全|系统窗口|结果回调|保留|取消|
|UI-51|M12|框架B|Panel|`settings/inkchapter-ui-setting-tab.ts`|社区设置宿主|普通|框架挂载|显示/隐藏|保留|卸载|
|UI-52|M12|A|Panel|`settings/inkchapter-ui-setting-tab.ts`|墨章界面设置|普通|设置页|显示/隐藏|迁移|配置保留|
|UI-53|M13|A|Status|`document-utilities/code-fence-toolbar.ts`|复制代码|普通|按钮反馈|恢复/卸载|保留|完整复制|
|UI-54|M13|A|Tooltip|`document-utilities/code-fence-toolbar.ts`|代码折展与复制|普通|title|离开/卸载|合并|长短块|

框架源码映射中 Plugin.registerSettingTab → SettingsModal.addTab，SettingTab 只提供页容器；NoticeContainer 则直接挂 body，并把各插件提示放在同一容器。只迁出自己的调用，不清空框架容器。原生保存/重载、文件选择、其他插件与顶部宿主提示无可证明的安全接管点。原生 HTML/PDF 仅跟随已有 exportToHTML 的内容准备 Promise；结束不代表文件校验。保存函数与 Ctrl+S 未接管。

共享策略：业务层提供事实、阶段及已核实状态；core/feedback-issue.ts 只输出允许的诊断字段。窗口内 TaskStatus 维护唯一普通任务区及独立保护行；后台任务与前台可见性分离。文档失效清理局部句柄，窗口级图库迁移独立。utils/ui-interaction.ts 管理按需输入遮罩、焦点、菜单键盘与提示委托。现有状态方块、轻量图像工具及代码工具栏保留自己的语义与布局。引入的 CSS 仅适用于墨章外壳，不进入排版模板。

### 专项模块与宿主边界复核（2026-12-17）

本表按 P35 业务问题映射主责，非目录重划，也不改变上面 UI 入口的历史分组。跨域文件只计一次；表格与代码的大量行为在共享适配器中。生产 TS 含声明、空行与注释，不含测试及 SCSS；测试列为直接运行时导入本组的测试文件数，可交叠，不代表覆盖率。文件映射与逐行访问见专项证据 modules.json。

|主责|文件|行|跨组出边|测试|接口、状态和生命周期|
|---|---:|---:|---:|---:|---|
|M01|19|6123|9|40|结构与语义｜heading-structure、markdown-source-blocks；文档代次驱动重建，DOM 标题由适配层读取|
|M02|57|37856|84|102|编号｜numbering-engine、caption-service；按有效全局/文档设置计算，统一快照投影，切稿失效|
|M03|10|7592|9|21|段落｜paragraph-indent-manager；注册编辑事件、维护段落身份，交统一事务提交并按代次释放|
|M04|20|8124|14|27|导航｜toc-numbering-controller、outline-numbering-controller；消费标题快照，刷新宿主目录并释放监听|
|M05|16|3628|20|23|图片交互｜image-properties、image-edit-surface；绑定当前引用、设置和事务，切稿/隐藏撤销定位|
|M06|41|12018|11|46|图库与迁移｜image-asset-index、image-project-migration；按库解析路径与凭据，任务期间才访问资源|
|M07|1|89|2|1|表格｜word-html-table 为表格专用适配；编辑归宿主，题注、排版与导出复用 M02/M11/M12|
|M08|3|736|2|4|代码样式与复制｜content-block-toolbar-code-source、content-block-clipboard；读取当前围栏全文，不用预览文本|
|M09|9|3214|19|13|数学｜formula-semantic-planner、formula-projection-controller；章节设置和编号快照驱动 MathJax 投影，离稿释放|
|M10|98|41499|53|155|检测与保护｜document-protection、document-source-transaction；版本/锁定校验，按会话关闭监视，保留恢复快照|
|M11|6|1717|3|13|版式｜document-typography、typography-control；设置驱动作用域样式，主题与停用时清理|
|M12|13|2649|13|13|导出｜numbered-native-export、png-capture；按请求处理，宿主导出桥按生命周期注册，失败清临时资源|
|M13|2|2614|4|3|代码折叠｜content-block-toolbar-controller；单围栏渲染态与行数设置，卸载解绑定，不写入源文|
|shared|58|66993|206|149|共享与组合｜main、settings、runtime、宿主上下文、交互层及多域面板；管理服务注册与反注册|

353 个 TS 文件和一份主样式。静态边 988，按语法运行时 800、仅类型 188；按实际顶层目录跨区 283，运行时循环 0，含类型有一组 heading-numbering-snapshot ↔ numbering-fast-path。97 个文件命中 1,400 个宿主、浏览器或全局标识符候选（含局部同名和重复读取），另有 16 处动态调用候选；不是 1,400 个独立宿主 API。main.ts 为 6,261 行、115 个内部运行时直接依赖，本轮未改动它。组合入口仍承担设置解析、事件转发与交互编排，overlay host 仍集中大量跨域状态。

编号规则、结构扫描、版本比较与事务计划可在 Node 测试；窗口/编辑器身份、物理路径、宿主提交、焦点、布局与导出桥仍需适配。业务结果经 TaskStatus、feedback-issue、ui-interaction 负责去重、任务和反馈；图片、诊断、版本比较仍各自负责专用视图及释放。框架页、原生确认、系统选择器保持原归属。配置、身份和保护随实例启动，投影视开关启用，比较、图库 I/O 和导出按操作触发；同包加载不等于所有服务都延迟构造。运行时无环不足以证明可独立部署；跨宿主复用前仍需显式分离文档会话、存储与编辑器端口。

PNG 长图拼接按顺序解码单片、经一个 zlib 流输出多个 IDAT，逐块校验 CRC 后写入。保留尺寸、滤镜、像素和失败拒绝约束；输入压缩分片、当前解码片、结果仍有占用。空回调观察 content 也能在侧栏切换时触发布局警告；未屏蔽错误或移除导航依赖。

## 9. 相关文档

- 身份与呈现权威：[identity-presentation-authorities.md](identity-presentation-authorities.md)
- 架构决策：[../decisions/](../decisions/)（ADR-001..005）
- 模块说明：[../modules/](../modules/)
- 运维：[../operations/](../operations/)
