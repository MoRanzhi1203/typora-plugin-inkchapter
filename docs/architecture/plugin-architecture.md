# 插件架构（Plugin Architecture）

> 本文件描述墨章 InkChapter 的**当前真实**分层、模块边界、生产入口与依赖关系。

## 1. 运行形态

`main.writeSource` 将编辑器写入交给 `src/infrastructure/document-source-transaction.ts`。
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
| Settings Tab | `src/settings/heading-numbering-setting-tab.ts` | `registerSettingTab(...)` | 随插件 |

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

## 9. 相关文档

- 身份与呈现权威：[identity-presentation-authorities.md](identity-presentation-authorities.md)
- 架构决策：[../decisions/](../decisions/)（ADR-001..005）
- 模块说明：[../modules/](../modules/)
- 运维：[../operations/](../operations/)
