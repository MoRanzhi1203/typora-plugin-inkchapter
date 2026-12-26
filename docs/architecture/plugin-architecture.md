# 插件架构（Plugin Architecture）

> 本文件描述墨章 InkChapter 的**当前真实**分层、模块边界、生产入口与依赖关系。

## 标题编号的源码边界

![编辑与保存共用一条受保护的写入路径](../illustrations/write-path.svg)

完整包和独立标题模块共用 NumberingPersistenceService。绑定当前文件和编辑代次后，结构变化经统一规划器进入 SourceSession.commit；保存与题注合并。历史错号和混合稿缺号不因刷新被改写。历史记录只用于兼容和显式操作，不证明自动修改资格。独立包预览借用同一规划器；提交时复核租约、规则和磁盘，按完整标题树计算、限定已选行并比对每条补丁，复用编号事务和撤销历史。有效前缀的编辑保护分别绑定正文选区和宿主源码 CodeMirror，离开源码视图后核对结构。

大纲和正文目录沿用原生标题。关闭显示时 SourceHeadingView 以 cid 和 data-ref 绑定真实前缀的 Highlight 范围，不拆分可编辑节点。绑定期间监听 head 中的主题样式变化；只有隐藏编号或存在支持的主题计数器时才观察内容。重显且无需去重时断开内容观察器，切稿或卸载释放标记、样式和待执行帧。标题树发布提供层级与 cid 的结构信号，补足宿主未发出编辑事件的变级；普通正文输入不按帧重复重排。语义快照仍供题注、导航及诊断使用。普通导出不生成缺失标题前缀。

## 1. 运行形态

### 版本与诊断生命周期

安装管理器在计算计划前检查包及每个已装模块的版本，模块入口在注册服务、命令和宿主提示前检查平台、Typora 和框架最低版本。共用 core/module-version 的数值比较；同一版本按 alpha、beta、rc、正式版排序，未知格式不尝试降级。实际运行版本取自宿主，不由开发依赖推断。

诊断重算在同步调用内开启 diagnostic-scan-scope。仅对不小于 4096 字符的完全相同输入，按扫描函数复用平面行副本；最多四个扫描器，每组至多 8192 行。嵌套单独建表，异常和正常返回均释放。不得缓存诊断结论、对象归属或事务许可，也不得将带可变子对象的结果直接接入。文档状态方块不请求图片摘要；面板打开后按当前文档读取。

性能复核须记录候选、配置、文稿哈希、窗口与缩放，分别报告窗口出现、首个标题观测、输入至下一帧、切稿绘制、进程树私有内存和卸载后残留。带观察器的框架、原生无探针及内部计时构建分开记录；嵌套时间不可相加，单次结果不作提速承诺。

### 模块组合（开发分支）

在核心与目录之外，可选 formula 和 code-fold，例如 `pnpm run build:modules formula code-fold`。公式使用现有结构快照及 formula-snapshot-plan，复用正文公式适配器、用户标签识别和式号样式。独立包不加载通用图表题注控制器。代码块与图片的交互分别由 code-fence-toolbar 和 image-toolbar 持有，完整包由原控制器统一调度；纯文本复制与图片栅格化分别按消费者引入。完整样式按原级联顺序组合。

独立标题与公式按同一个已核验编辑器路径读取文档设置。modules/heading-scope 解析格式、层级、局部例外和跳号策略；heading-override-resolution 仅处理祖先关系，不启动标题设置、持久化或源码写入。公式使用 HeadingNumberingAuthority 生成本次对象定位所需的语义快照，切稿、关闭和卸载时失效。标题设置中可单独恢复保护选项的继承；提交前复核文档键和持久化设置，归属账本的正常刷新不使设置草稿失效。

独立标题页通过 heading-source-review 用当前 SourceSession 租约和 NumberingPersistenceService 事实生成计划。确认复核编辑器版本、设置、组合输入、锁和磁盘；写入仍走现有源码事务。显式接管和批量移除的归属回放以原生撤销命令为弱键，验证当前文档及代次、栈位置、前后摘要和归属，不保存整稿副本。独立入口复用正文根节点观察与编辑事件，补足原生重做漏发 edit；停用及切稿清理。批量差异首次最多显示 100 行。

题注分包：例如 `pnpm run build:modules table-caption`；另有 figure-caption、code-caption。每种只加载对应的 DOM 采集器和样式，共用 source-safety、文档章节快照、Markdown 对象扫描与编号语义，不要求 headings。Markdown 扫描仍需辨别图片引用，包含路径和对象解析，不代表安装了图片管理。诊断只读 caption-projection 的归属接口；完整包使用 caption-dom-adapter 装配三个采集器。

每个宿主共用一份 caption-runtime、一个对象持久化服务和一组投影观察，移除最后一个消费者时释放。导出按请求读取一次已安装题注快照。已存在的源码题注只附加排版，围栏本身不替换；代码设置页可为当前文档明确选择保存时写入代码题注或仅显示，沿用既有共享保存策略时不改写它。联合保存先规划标题、再规划题注，复核源码后只更新规划和完成时均启用的对象类型。侧车记录校验文档键，不能仅凭转义后的路径认领。

完整版仍由 `main.ts` 组合；社区插件只注册一个“墨章（InkChapter）”设置入口，由各业务提供子页。首次访问挂载，同一设置会话切换保留草稿。框架 2.9.x 的遮罩隐藏与标签切换是两条路径，前者通过仅观察本设置遮罩可见性的监听释放会话，后者用 onhide；卸载断开监听。

Node 24 下 `pnpm run build:modules core` 或 `pnpm run build:modules navigation` 在独立产物目录生成只包含所选闭包的包；不会改写 dist。目录清单见 src/modules/catalog.json。构建和宿主共用 core/module-runtime.ts 的精确版本解析，真实 esbuild 输入记录在包外 inputs.json；框架入口 modules/package-host.ts 仅接收所选工厂。目录和标题各自依赖 source-safety，不相互依赖。共享 shared-toc 控制器随末个使用者释放，目录插入命令只随 navigation 注册。settings-schema 与 document-key 仅提供配置版本与文档键，不导入业务预设。

本地桌面安装器 scripts/module-manager.py 只向 scripts/module-manager.mjs 传递选择、文档库目录和复核凭据。目录、程序清单、框架启用配置、墨章设置和模块目录共同约束方案；申请安装和实际交换前检查 Typora 已退出。新包的 requested 记录显式选择，modules 为必要依赖闭包。旧包只用作现状比对及回退，不从其中加载安装代码。主程序可在独立窗口内启停已装模块；当先前被阻止的依赖链恢复时，业务页等待显式启用，未启动的模块不注册页签。

`pnpm run verify:modules` 在临时配置目录检查资源、复现、失败及回退。scripts/module-installation.mjs 只接受可信构建端另行给出的摘要与固定文件集合，不解压 ZIP、不执行安装脚本。安装前必须核实目标为已停用的隔离配置；备份在插件扫描目录外。新旧包仅交换程序目录，不删除配置、快照、文稿或图库。框架按插件版本缓存入口；切换程序包须重启。

离线安装与恢复共用 installation-journal.mjs 的进程互斥。Windows 命名管道仅用作目录互斥，不提供命令入口。激活前持久化目标、备份名和新旧摘要，按 stage、previous、rejected 与固定目标的实际布局复核中断位置。恢复仅撤下匹配的未确认包，不从文档库接受外部备份路径。正常回滚另需上次本机安装记录与旧包一致、设置版本兼容；从未核验的既有程序不会仅凭自带摘要成为可选代码源。安装代次纳入方案身份，回到同一程序内容也不能重用旧方案。模块开关只控制已安装闭包内的能力，不能替代换包。

仅图库用 `library`，只在打开页面后访问有墨章标识的本地图片和索引，复用文件头识别，不含网络传输。标题单包 `headings` 复用 HeadingNumberingAuthority、heading-display-plan、NumberingPersistenceService、原生大纲与 TOC 适配器。大纲诊断标记通过完整控制器接入，不在标题单包初始化。标题例外解析按文档顺序维护不超过六级的祖先，文档归属只在确认同一编辑会话、模块和磁盘内容后提交。

完整版和有写入需求的独立包共用 `src/modules/source-session.ts`，只有完整版提供旧缩进迁移与旧标签移除授权。编辑锁未就绪时拒绝；停用取消未完成回读、定时刷新和围栏挂载观察。文件监听、恢复快照和用户主动调用的比较窗口复用原有保护服务。原生保存仍由 Typora 持有，不提供阻止原生覆盖的保证。

`SourceSession.commit` 将编辑器写入交给 `src/infrastructure/document-source-transaction.ts`。
租约关联渲染窗口、编辑器、文档、代际、修订和原文。标题与对象使用 `editSourceLines` 生成有原文校验的补丁；
保护区来自 `markdown-source-blocks.ts`。回读失败不回滚整篇。保存到磁盘、归属记录与编辑器状态分别判定。

M10 的 SourceDiskGuard 持有最后确认的基线。DocumentProtection 复用当前源码租约与按文件共享的监听，向 DocumentRecoveryStore 提交独立恢复记录。普通写入继续走磁盘校验；恢复计划须在 commitSource 最终授权处复核。ProtectionInteraction 只观察可见性、焦点、模态信号及工作区生命周期，返回前台时重新取样。TaskStatus 显示一条会话通知；DocumentRecoveryView 按需比较，不持有第二套版本状态。快照过程不进入原生保存或关闭路径。

`formula-numbering-adapter.ts` 在原生数学渲染外呈现编号。导出转换由 `numbered-docx.ts` 处理，文件创建由 `exclusive-export.ts` 处理。
图片预览、批量下载、工具栏和自动本地化统一调用 `resolveImagePlacement`。验收状态见[支持范围与已知限制](../roadmap/known-gaps-and-deferred-work.md)。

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

### UI01—UI02 / U02、U13：交互归属与入口清单（2026-12-18）

沿用 6fc799b 的 UI-01—54 编号，按触发入口计数，不按 DOM、提示文案或测试用例计数。M01—M13 为历史分组。路径相对 src。A 为墨章，框架 B 为自注册项，宿主 B 为 Typora 注入项，宿主 C 与系统 C 保留原事件及决定权。归属按原始入口，治理按当前实现。标题、类型与触发列一起表示具体界面。UI-23 由生产 drawer 注入。

- 共 62 类：墨章 42、框架 4、Typora 15、系统 1；统一 31（含历史合并及迁移）、有限样式适配 4、保留 27。本轮未删除独立入口（重复实现移除 0），提取公共样式不算移除。UI-48 与 UI-57 同容器，前者是阶段动画，后者有独立操作。
- 12 PASS、29 PARTIAL、5 BLOCKED、16 未覆盖。按行内具体交互判定，不是模块或发布签收。42 类有直接宿主证据（含历史、受控注入和部分状态），另 1 类只有结构测试，19 类未列直接证据。未单测不是通过。没有独立旧截图时 B 只表示 9be8396 的本行源码基线，不能推断视觉。— 表示未取得该项直接证据。
- 证据相对 artifacts：P/ 为 n13-host-UoSMgI/ui-scope3-n13-名称-dom.json 或该目录同名 PNG；S/ 为 n04-sync-J020Br/ui-名称-dom.json 或同目录截图；U/ 为 ui-host-0uDjIh/ui-名称-dom.json 或该目录同名 PNG；F 为该目录 delivery.json 所指的原生导出和 formats.json 只读对照。N/ 为 modular-T5JQZt/名称-dom.json 或同名 JSON。H/ 为唯一台账 UI13 的 hp-content-fold-ux-c-dQVIWQ 同名截图；image-end、overlap、history-diff 分别对应 vTtfl6、lOe9jN、d6tu0y，其他 H 短名按台账同名夹具（repair、diagnostic、image-ui、image-ime、copy、png-guard）查。T 为 infrastructure/host-guides.test.ts。† 表示注入；Night 为宿主样式加载，非永久改主题。每项限制与操作同列。

|入口|分域|归属|类型|原始文件/适配|触发|风险|形态或问题|生命周期|治理|核验点|修复前|修复后/复用|交互结果与限制|主题/DPI|状态|
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
|UI-01|公共|A|Progress|`document-utilities/task-status.ts`|任务开始/并发|普通|顶部逐条堆叠|任务→终态/卸载|统一|并发取消|H/expand|U/actions、layout†|四任务合并、取消、重试一次|浅125、深150†|PASS|
|UI-02|公共|A|Notice|`document-utilities/task-status.ts`|版本风险|安全|292px 右下|信号→复核/收起|保留|双框|H/overlap|U/layout†、H/overlap|注入冲突让位；真实覆盖未阻止|浅125†|PARTIAL|
|UI-03|公共|框架B|Toast|`main.ts`|命令结果|错误|框架通知与自有重复|命令→超时|统一|重复命令|B|—|未自然触发命令失败|未单测|未覆盖|
|UI-04|M01|框架B|Toast|`heading-numbering/heading-numbering-service.ts`|标题动作|普通|框架通知|动作→超时|统一|标题|B|—|标题状态已查，未逐条触发通知|未单测|未覆盖|
|UI-05|M02|框架B|Toast|`settings/heading-numbering-setting-tab.ts`|格式保存|警告|框架通知|保存→超时|统一|设置|B|—|待复测格式保存告警|未单测|未覆盖|
|UI-06|M01|A|Inline Feedback|`document-utilities/document-heading-diagnostic-marker-surface-v512-r9.ts`|标题异常|警告|正文左侧|重算/卸载|保留|定位|B|—|待复测正文左标|未单测|未覆盖|
|UI-07|M02|A|Panel|`settings/heading-numbering-setting-tab.ts`|编号与文档设置|普通|长表单|显示/隐藏|统一|窄窗|B|N/settings-a、S/custom-solo、key-final|全局/文档开关、保留模板、继承与释放；未穷举字段|浅125|PARTIAL|
|UI-08|M02|A|Panel|`settings/numbering-management-card.ts`|编号管理|普通|设置卡|重绘/隐藏|保留|持久化|B|—|已存编号复读，卡片未逐项点击|未单测|未覆盖|
|UI-09|M02|A|Menu|`settings/heading-numbering-setting-tab.ts`|格式操作|普通|卡片菜单|点外/关闭|统一|键盘|B|—|缺模板操作菜单键盘实测|未单测|未覆盖|
|UI-10|M02|宿主C|Native Dialog|`settings/heading-numbering-setting-tab.ts`|格式名/片段|普通|8处 prompt 阻塞|调用/返回|统一|命名校验|B|H/invalid|历史非法命名拒绝；非全部入口|未单测|PARTIAL|
|UI-11|M02|A|Dialog|`settings/heading-numbering-setting-tab.ts`|新增/选模板|普通|自建遮罩|取消/确认|统一|键盘|B|—|待复测选模板|未单测|未覆盖|
|UI-12|M02|A|Dialog|`settings/heading-numbering-setting-tab.ts`|删除/重置/放弃草稿|安全|Escape 监听可能滞留|确认/退出|统一|安全焦点|B|H/danger|历史危险默认取消；未执行删除|未单测|PARTIAL|
|UI-13|M03|A|Dialog|`heading-numbering/caption-dialog.ts`|题注命名|普通|独立输入|取消/确定|统一|IME|B|—|组合输入仅自动测试，缺题注实机|未单测|未覆盖|
|UI-14|M03|A|Menu|`heading-numbering/caption-context-menu.ts`|题注右键|普通|坐标越界风险|点击/点外|统一|窄窗|B|H/menu|代码题注菜单已见，缺窄窗键盘|未单测|PARTIAL|
|UI-15|M03|A|Inline Feedback|`heading-numbering/formula-numbering-adapter.ts`|公式编号|普通|公式旁|渲染/卸载|保留|导出|B|U/layout、F|两式号、四格式保留|浅125、深150|PASS|
|UI-16|M04|A|Menu|`heading-numbering/outline-toolbar-controller.ts`|大纲工具|普通|侧栏工具|菜单关闭/卸载|统一|侧栏|S/menu-before|S/menu-current、menu-dark-narrow.png|↓/End/Enter、Esc、严格/宽松、开关、收展 7→3，切回保持 3，展开 7，开菜单卸载；缩窗另有 ResizeObserver 告警|浅/深125|PASS|
|UI-17|M04|A|Tooltip|`document-utilities/document-utility-overlay-host.ts`|导航悬停|普通|title|离开/卸载|统一|滚动|B|—|历史提示检查，缺导航专项|未单测|未覆盖|
|UI-18|M04|宿主B|Menu|`document-utilities/document-view-context-menu.ts`|视图菜单注入|普通|宿主项|挂载/释放|保留|原项|B|—|右键未捕获原生扩展项，未逐项|未单测|未覆盖|
|UI-19|M04|宿主B|Inline Feedback|`navigation/toc-numbering-controller.ts`|正文目录|普通|编号投影|刷新/卸载|保留|复制|B|S/menu-current、headings-checkpoint|三处 6/6，切稿、折叠、复制、关闭/恢复与卸载；完整包八个门禁计数 0，分包核对 DOM|浅125|PASS|
|UI-20|M05|A|Dialog|`heading-numbering/typography-control.ts`|文档排版|普通|原生 HTML dialog|应用/关闭|统一|键盘|B|S/scope-final、typography.png|重复命令单实例、Esc 释放；未应用排版|浅125|PARTIAL|
|UI-21|M06|A|Panel|`document-utilities/document-hub-controller.ts`|检测中心|警告|360px 展开|展开/收起|统一|定位|B|H/hub|中心开关与侧栏恢复|未单测|PARTIAL|
|UI-22|M06|A|Badge|`document-utilities/document-status-indicator.ts`|检测/锁定|警告|状态方块|事件刷新|保留|未检查|U/before-guide|U/layout|原生引导及状态命中分离|浅100/125、深150|PASS|
|UI-23|M06|A|Popover|`document-utilities/document-utility-overlay-host.ts`|排序/筛选|普通|面板内 select|选择/重绘|保留|键盘|B|P/panel、focus、focus-group|排序↓、Tab、类型↓、分组空格、警告回车，重绘保持焦点；Esc 收起|浅125窄|PASS|
|UI-24|M06|A|Workspace|`document-utilities/document-diagnostic-fix-panel.ts`|修复预览|安全|面板内预览|重新预检/关闭|保留|过期|B|N/repair-ok-refresh|预检、过期拒绝及撤销|未单测|PARTIAL|
|UI-25|M06|A|Inline Feedback|`document-utilities/document-diagnostic-blank-marker-v1.ts`|空行|警告|渲染左侧|刷新/释放|保留|行数|B|H/repair|空行修复历史；未逐主题|未单测|PARTIAL|
|UI-26|M06|A|Inline Feedback|`document-utilities/document-diagnostic-document-end-newline-marker-v1.ts`|文末|警告|文末标记|刷新/释放|保留|换行|B|—|缺文末标记视觉|未单测|未覆盖|
|UI-27|M06|A|Inline Feedback|`document-utilities/document-diagnostic-locate-frame.ts`|定位|普通|目标框|定位/超时|保留|滚动|B|H/diagnostic|历史定位和替换拒绝|未单测|PARTIAL|
|UI-28|M07|A|Panel|`settings/image-management-setting-tab.ts`|图库与图床设置|安全|长表单|显示/隐藏|统一|认证|B|H/image-setup†|设置显示，认证仅注入|未单测|PARTIAL|
|UI-29|M07|A|Panel|`image-management/document-image-list.ts`|图片列表|普通|行操作|重绘/关闭|统一|图片中心|B|H/image-end|末行滚动和回收历史|未单测|PARTIAL|
|UI-30|M07|A|Panel|`document-utilities/document-hub-controller.ts`|文档图片|普通|面板滚动列表|切页/关闭|统一|窄窗|B|P/panel、image-last|658px 显示第 35 条及操作区，横向溢出 0，切检测移除列表；独立图库分页另计|浅125窄|PASS|
|UI-31|M07|宿主B|Menu|`image-management/image-context-menu-download.ts`|右键下载|普通|注入菜单|卸载|保留|原菜单|B|—|缺真实下载授权|未单测|BLOCKED|
|UI-32|M07|A|Popover|`document-utilities/image-edit-surface.ts`|宽度/图名|普通|紧凑工具|失焦/切稿|保留|拖动|B|H/image-ime、N/image-edit-solo|历史宽度与 IME，宿主保留|浅100、深窄 H|PARTIAL|
|UI-33|M07|A|Menu|`document-utilities/image-toolbar.ts`|图片操作|普通|锚点菜单|点外/换稿|保留|定位|B|H/image-ui|历史更多与原生编辑|浅100、深窄 H|PARTIAL|
|UI-34|M07|A|Tooltip|`document-utilities/image-edit-surface.ts`|图像操作|普通|title|离开/卸载|统一|悬停|B|—|未逐个图标悬停|未单测|未覆盖|
|UI-35|M08|A|Workspace|`image-management/image-project-migration-controller.ts`|项目迁移|安全|预检摘要与确认|预检/执行/回滚|统一|引用保护|B|—|缺真实目标迁移|未单测|未覆盖|
|UI-36|M08|宿主C|Native Dialog|`settings/image-management-setting-tab.ts`|切换图库|安全|同步确认|调用/返回|保留|拒绝|B|—|未替用户选择目标|未单测|未覆盖|
|UI-37|M08|宿主C|Native Dialog|`main.ts`|批量转换/磁盘及联网授权|安全|同步确认|调用/返回|保留|拒绝|B|—|未自动批准批量和联网|未单测|BLOCKED|
|UI-38|M08|A|Progress|`main.ts`|上传下载与转换|错误|延迟任务|任务/终态|统一|延迟取消|B|—|外部上传下载未授权|未单测|BLOCKED|
|UI-39|M09|A|Panel|`document-utilities/document-hub-controller.ts`|文档锁定|安全|面板分页|状态刷新|统一|拒写|B|N/nav-history|拒写与解除已有证据|未单测|PARTIAL|
|UI-40|M09|A|Tooltip|`document-utilities/document-hub-controller.ts`|锁定和检测入口|普通|title|离开/卸载|统一|焦点|B|P/panel、focus、diagnostics-narrow|状态、重新检测聚焦显示提示，End 到锁定、Home 返回、Esc 收起；未操作锁定确认|浅125窄|PARTIAL|
|UI-41|M10|A|Workspace|`document-utilities/document-recovery-view.ts`|版本核对|安全|分页比较|主动打开/过期|保留|过期拒绝|B|H/history-diff|主动比较单例、过期拒绝|未单测|PARTIAL|
|UI-42|M10|宿主C|Native Dialog|`document-utilities/document-recovery-view.ts`|恢复/导出/清理|安全|原生确认|返回后核验|保留|拒绝|B|—|未自动确认恢复清理|未单测|未覆盖|
|UI-43|M10|宿主C|Native Dialog|`document-utilities/document-protection-interaction.ts`|保存确认|安全|不可接管|焦点/复核|保留|人工分支|B|H/overlap|保存框出现，按钮分支待人工|未单测|BLOCKED|
|UI-44|M10|宿主C|Native Dialog|`document-utilities/document-protection-interaction.ts`|外改重载|安全|不可接管|焦点/复核|保留|人工分支|B|H/overlap|重载框出现，覆盖风险未消除|未单测|BLOCKED|
|UI-45|M11|A|Dialog|`heading-numbering/export-layout.ts`|导出版式|普通|HTML dialog|应用/关闭|统一|窄窗|B|S/scope-final、layout.png|真实命令打开，内容需滚动，取消后释放；未套用全部版式|浅125|PARTIAL|
|UI-46|M11|A|Progress|`infrastructure/png-capture.ts`|长图|错误|阶段状态|完成/失败|统一|分片|B|F、H/png-guard|历史分片、实际长图；阶段故障非自然|125|PARTIAL|
|UI-47|M11|A|Progress|`main.ts`|编号 Word|错误|延迟结果|完成/失败|统一|生成|B|F|实际 Word，未自然触发延迟失败|125|PARTIAL|
|UI-48|M11|宿主C|Progress|`infrastructure/host-guides.ts` / 原生 spinner|宿主导出|普通|原生状态|宿主负责|适配|四格式|U/full-joint|U/layout|原生五段真实进度|浅125|PASS|
|UI-49|M11|宿主C|Native Dialog|`infrastructure/png-capture.ts`|分片确认|警告|同步询问|取消/确定|保留|取消|B|—|未自动选分片确认|未单测|未覆盖|
|UI-50|M11|系统C|Native Dialog|`main.ts`|文件和目录选择|安全|系统窗口|结果回调|保留|取消|B|F|实际另存成功，非全部取消路径|125|PARTIAL|
|UI-51|M12|框架B|Panel|`settings/inkchapter-ui-setting-tab.ts`|社区设置宿主|普通|框架挂载|显示/隐藏|保留|卸载|B|U/empty|真实设置挂载和关闭|浅125|PARTIAL|
|UI-52|M12|A|Panel|`settings/inkchapter-ui-setting-tab.ts`|墨章界面设置|普通|设置页|显示/隐藏|统一|配置保留|B|N/full-services-comparison|历史三页切换；配置组合未全验|未单测|PARTIAL|
|UI-53|M13|A|Status|`document-utilities/code-fence-toolbar.ts`|复制代码|普通|按钮反馈|恢复/卸载|保留|完整复制|B|H/copy|历史完整复制，未覆盖本机剪贴板|未单测|PARTIAL|
|UI-54|M13|A|Tooltip|`document-utilities/code-fence-toolbar.ts`|代码折展与复制|普通|title|离开/卸载|统一|长短块|B|N/code-alone|按钮折展，未逐项悬停|未单测|PARTIAL|
|UI-55|公共|宿主C|链接和脚注引导|`infrastructure/host-guides.ts`|普通链接、文内锚点、脚注|普通|原生右上关闭被挡|原生关闭/偏好/重启|适配|跳转及返回|U/native-first、frame-guide、before-guide|U/after-125b、reopen、layout、ime|偏好、跳转、卸载及中文提交撤销；未见组合事件，未跟随外网链接|浅100/125、深150|PARTIAL|
|UI-56|公共|宿主C|带说明的同模板提示|`infrastructure/host-guides.ts`|其他带说明的编辑器引导|普通|误折叠正文|模板变化/释放|适配|保留说明|B/模板|T|仅自动保留说明，未自然触发|未单测|PARTIAL|
|UI-57|导出|宿主C|原生结果与操作|`infrastructure/host-guides.ts`|导出完成|普通|按钮可用性|原生动作/超时|适配|显示文件与关闭|U/full-joint|U/release、layout|成功与自动收起；未点击打开资源管理器|浅125|PARTIAL|
|UI-58|公共|A|模块管理与依赖反馈|`modules/package-host.ts`|尝试先停用前置模块|普通|技术标识不明确|重绘/设置关闭|统一|阻止无效切换|B/模块页|U/check-restored|实际依赖拒绝，非全链异常|浅125|PARTIAL|
|UI-59|检查|A|独立文档检查|`modules/check-view.ts`|打开设置、切换干净文档|普通|按钮穿透或不恢复|重算/停用|统一|模态让位|U/check-overlap|U/empty、check-restored|设置让位与恢复、无问题切稿|浅125|PASS|
|UI-60|图库|A|独立图库加载和空状态|`modules/library-entry.ts`|打开已标记的空图库|普通|区分无配置和零结果|异步会话/关闭|保留|零记录|N/library-local|U/empty、N/library-signature|空图库、历史筛选与释放|浅125|PASS|
|UI-61|公共|A|通用设置 · 宿主兼容|`settings/host-compatibility.ts`|屏蔽启动更新提醒|偏好覆盖|开关、版本、手动检查|启用/关闭/停用|统一|原生优先与三态恢复|—|HU/general-100、final-night-150、verification.json|完整包与纯核心包，限 Windows 1.6.7|浅100/125、深150|PASS|
|UI-62|公共|宿主C|原生更新窗口|`infrastructure/host-update-reminder.ts`|自动/手动检查|误关重要提示|独立窗口|宿主自行管理|保留|手动检查/隔离启动|HU/before|HU/uia-unchecked、final-manual、fallback-editor|仅 runner 识别自动启动页；不测试下载安装|浅125/150|PASS|

HU/ 为 artifacts/hu-native-wMBQG0/。完整包与模块核心共享通用页。配置由 Typora 主进程 setting.get / setting.put 读写 enableAutoUpdate；手动入口直接调用 updater.checkForUpdates(true)。恢复记录使用该 Electron 配置下 typora://app 的 localStorage（ranzhi.inkchapter.suppressHostStartupUpdateReminder.v1），保存原生三态之一或明确取消标记（off），Web Locks 串行化墨章的跨窗操作。无定时器、观察器、常驻进程或更新网络代理。普通退出保留原生选择；框架卸载走注册释放，离线删文件不触发回调。只可比对读取时的当前值，无法识别两次读取间改回同值的操作。

框架 Plugin.registerSettingTab → SettingsModal.addTab；只管理自身页，不清空共享 NoticeContainer。Typora 1.6.7 的 EditHelper.showHintOrWarning、导出进度和结果复用 body > content > .md-notification-container > #md-notification；原生类 ty-show-notification 控制显示，铃铛来自伪元素。infrastructure/host-guides.ts 按版本、直属关系及子树模板给原容器加临时标记，shared-chrome.scss 导入主题和屏幕样式。不匹配、富错误、系统确认回退。WeakMap 按容器计数，局部 MutationObserver 只看内容变化，末次释放断开并删标记；不读写偏好，不派发动作，不监听整页。

完整包与独立核心使用同一绑定和 installHints 委托。utils/ui-interaction.ts 管理按需遮罩、焦点、菜单键盘与提示。文档失效回收局部句柄，窗口级迁移独立。状态方块、图像与代码工具栏保留各自语义与布局。TaskStatus 仍负责普通任务及保护行，core/feedback-issue.ts 过滤诊断；任务基础样式独立于恢复面板。右侧预留导航，保护卡、独立检查或图片工具占位时引导上移，同时有任务则分栏，极窄时分行。不改宿主层级。设置页依赖反馈使用本地化模块名，检查入口随可见模态让位。窗口切换清除旧提示，保护继续复核。宿主保存、重载、Ctrl+S、文件选择和其他插件不接管；内容准备 Promise 不代表导出落盘。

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

## 标题编号显示与维护边界（2026-12-18）

标题编号由 `src/heading-numbering` 统一计算，正文、大纲和正文目录消费同一份有效标题结构。自动维护与视觉显示使用独立设置：

- `HeadingNumberingSettings.enabled`：控制源码编号的后续生成、更新和编辑保护；关闭不删除已有 Markdown 编号。
- `HeadingNumberingSettings.headingNumberingVisible`：控制正文、大纲和正文目录中的墨章编号投影；关闭只清理投影并保留源码与维护策略。
- `ui.bodyTocVisible`：只控制正文目录节点显示，不改变标题编号或侧边大纲。

显示开关不创建第二套编号引擎，也不接管 Typora 原生保存、折叠或目录状态。大纲工具菜单和全局命令分别调用维护、显示入口，共用 changeHeadingSwitch。两者仅为当前文档建立覆盖，文档键为空、与有效上下文不符或编辑器绑定冲突时停止；设置页显式全局配置仍独立。作用域保存负责一次刷新，命令不再重复刷新。配置迁移对缺失的 `headingNumberingVisible` 使用 `true`，文档覆盖可独立修改该字段。

## 9. 相关文档

- 身份与呈现权威：[identity-presentation-authorities.md](identity-presentation-authorities.md)
- 架构决策：[../decisions/](../decisions/)（ADR-001..005）
- 模块说明：[../modules/](../modules/)
- 运维：[../operations/](../operations/)
