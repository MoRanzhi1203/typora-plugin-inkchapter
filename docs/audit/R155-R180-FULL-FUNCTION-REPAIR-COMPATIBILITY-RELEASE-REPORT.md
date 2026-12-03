# R155–R180 全功能缺陷修复、验收可信性与最终交付报告

- 日期：2026-12-03
- 最终构建：`C8097AF111CDCF5F0ADC7222F588482C262250DCBE60564F6986388444E2CBBE`
- 最终样式：见 `docs/audit/evidence/R155-R180/final-delivery/`
- 结论：**核心编号 / 诊断 / 状态语义 PASS；导出、输入法、外部编辑器 NOT_VERIFIED**

## 1. 结论摘要

| 项目 | 状态 | 证据 |
|---|---|---|
| 原始综合文档编号与检测 | PASS（绿色检测通过，0 重复投影） | `window-runtime/real-window-comprehensive.json` |
| 原始 R105 正常文档 | PASS（绿色检测通过，0 重复投影） | `window-runtime/real-window-normal.json` |
| 原始 R105 错误文档 | PASS（红色 1 项错误，0 重复投影，顺序错误 + 修复按钮） | `window-runtime/real-window-error-bound.json` |
| 同内容不同路径 | PASS（行为签名一致） | `final-delivery/final-cross-document-gate.json` |
| 验收探针可信性 | 已修复（惰性 vaultRoot、内容绑定、真实窗口守卫） | `src/runtime/user-runtime-runner.ts` |
| 逐窗口构建证明 | 已新增 | `.typora/window-runtime/*.json` |
| 全量单元测试 | PASS：385 文件 / 6519 用例 | `regression/regression-summary.json` |
| 八项运行时验收 | 全部 PASS | 同上 |
| `docs:verify` | PASS | 同上 |
| PDF/DOCX/PNG/HTML 导出 | NOT_VERIFIED | `exports/status.json` |
| 中文输入法 / 真实选区 | NOT_VERIFIED | `editor-interaction/status.json` |
| 无墨章 Typora / VS Code / Obsidian / Pandoc / Word | NOT_VERIFIED | `compatibility/status.json` |

## 2. 实际根因（有证据的部分 / 未确认的部分分开写）

### 2.1 已确认：验收机制确实可能“看不见”用户窗口

此前多轮 PASS 与截图矛盾，已定位到验收工具本身的三个真实缺陷：

1. **探针可能永久失活**：`installUserRuntimeRunner` / `installReleaseRegressionRunner` /
   `installNumberingAcceptanceRunner` 在 onload 时捕获 `vaultRoot`，若 vault 服务尚未
   就绪则直接返回 no-op，之后永不重试。表现为请求文件存在但永远没有报告。
2. **探针可能连错窗口**：Typora 同一进程存在隐藏服务渲染器（无 `#write`）与真实编辑
   渲染器。仅凭“某个渲染器应答”会把隐藏窗口的空结果当作产品结果。
3. **仅按路径匹配不够**：多窗口/多标签切换时 `workspace.activeFile` 可能滞后，
   一个后台窗口可能替前台文档应答。

修复：

- `vaultRoot` 改为**每次触发惰性解析**（`getVaultRoot`）。
- 应答前要求 `#write` 中真实存在标题。
- 新增 `expectHeading`：目标文档首个标题不匹配时不应答，确保观察的是**渲染了该内容的
  真实窗口**。
- 新增逐渲染器回执 `.typora/window-runtime/<rendererId>.json`，记录实际加载构建。

### 2.2 已确认：旧窗口会继续运行旧构建

Typora 的渲染器生命周期长于磁盘部署。部署新 `dist/main.js` 后，已打开的窗口仍然执行
旧代码。最终交付前已关闭全部窗口、以最终构建重新启动，并由窗口回执证明所有窗口均为
`C8097AF1…E2CBBE`。

### 2.3 未确认：用户截图中 `1 1.` / `4.1 4.1111111` 的具体产生窗口

- 在最终构建的真实编辑窗口中，三份原始文档的标题 `outerHTML` 只含 Typora 原生
  `<span md-inline="plain">`，`data-inkchapter-heading-number` 为空，`::before`
  计算样式为空。
- 因此当前构建不存在“源码编号 + 插件投影”的重复呈现。
- 历史截图对应的具体旧窗口已无法取证（窗口关闭）。按 R156，这一事实如实保留，
  没有制造“修复前证据”。
- 额外机制（`::after`、主题计数器）未在真实 DOM 中发现编号内容；本轮不将其写成
  已确认根因。

## 3. 本轮实际代码修改

| 文件 | 修改 | 目的 |
|---|---|---|
| `src/runtime/user-runtime-runner.ts` | 惰性 vaultRoot、`force`/`expectHeading`、窗口身份、`outerHTML` 审计、真实窗口守卫 | R156/R157/R159/R176 |
| `src/runtime/release-regression-runner.ts` | 惰性 vaultRoot | R176 |
| `src/runtime/numbering-acceptance-runner.ts` | 惰性 vaultRoot、`getVaultRoot`/`readWindowFacts`/`headingOuterHtml` 接口 | R176/R159 |
| `src/main.ts` | 渲染器初始化计数、窗口回执、window facts、`outerHTML` | R157/R159/R177 |
| `scripts/audit-typora-window.mjs` | 新增 CDP 只读窗口审计（环境不支持时降级） | R156/R157 |
| `scripts/docs/verify-docs.mjs` | `<!-- historical-path -->` 支持、证据目录排除重复统计 | R178 |
| `docs/specs/PRODUCT-BEHAVIOR-BASELINE.md` | 新增 §13 | R180 |

未修改编号引擎的语义，未加入文件名/路径特例，未改用户全局或文档级配置，未改原始
fixture。

## 4. 真实窗口验收记录（最终构建）

采集方式：请求文件 + 插件只读探针；不调用 `recheck`、不替换内容、不写设置；
以 `expectHeading` 绑定真实渲染内容；结果写入
`docs/audit/evidence/R155-R180/window-runtime/`。

| 文档 | 状态 | 重复投影 | 编号诊断 | 说明 |
|---|---|---|---|---|
| `18-comprehensive.md` | GREEN `rgb(64,144,107)` | 0 | 无 | 标题 9 个，H1 无编号 |
| `R105-status-normal.md` | GREEN `rgb(64,144,107)` | 0 | 无 | 7 个标题 |
| `R105-status-error.md` | RED `rgb(199,83,94)` | 0 | 1 条（行 21，顺序错误） | 修复按钮可用 |

同内容不同路径副本与原始错误文档的行为签名完全一致。

## 5. 回归与验收

```
pnpm run typecheck      PASS
pnpm test               PASS 385 files / 6519 tests
pnpm run build:dev      PASS
pnpm docs:verify        PASS
pnpm accept:numbering             PASS
pnpm accept:diagnostic-badges     PASS
pnpm accept:object-numbering      PASS
pnpm accept:formula-numbering     PASS
pnpm accept:blank                 PASS
pnpm accept:release-regression    PASS
pnpm accept:user-runtime          PASS
pnpm accept:cross-document        PASS
```

配置与 fixture：

- 原始三份文档 SHA256 未变化。
- 已清理 `runtime/acceptance/*` 的测试 `documentOverrides`。
- 验收期间设置指纹恢复，`TEST_SETTINGS_LEAK_COUNT = 0`。

## 6. 兼容性与导出

- 持久化编号是普通 Markdown 文本，磁盘源文件已核实无重复、无插件依赖。
- 仅渲染模式未持久化的编号只在本插件运行时可见，这是明确边界。
- 本轮**未生成** PDF / DOCX / PNG / HTML 文件，因此不判定真实导出通过。
- 无墨章 Typora、VS Code、Obsidian、Pandoc、Word 模板/公式编号均未实测。

## 7. 剩余未验证事项

1. PDF / DOCX / PNG / HTML 真实导出与视觉检查。
2. 无墨章 Typora 打开持久化文档后的编辑与再接管。
3. 第三方 Markdown 编辑器（VS Code / Obsidian）可读性。
4. Pandoc、Word 模板编号、Word SEQ 域公式编号。
5. 真实中文输入法组合输入、鼠标拖选、键盘选区、多窗口人工交互。
6. 历史截图对应的旧窗口已关闭，无法还原其具体构建状态。

以上均记为 `NOT_VERIFIED`，不汇总为通过。

## 8. 证据目录

```
docs/audit/evidence/R155-R180/
├── issue-inventory/        历史缺陷台账
├── before/                 修改前进程/回执/配置/fixture 哈希/截图
├── window-runtime/         真实窗口审计、逐窗口回执、最终加载回执
├── settings/               验收后配置快照
├── controlled-experiments/ release-regression 连续回归门禁
├── numbering-provenance/   numbering 验收（adaptive / dedupe off）
├── diagnostics/            三份原始文档真实状态汇总
├── editor-interaction/     NOT_VERIFIED 说明
├── compatibility/          兼容性状态
├── exports/                导出状态（NOT_VERIFIED）
├── regression/             测试与验收汇总
└── final-delivery/         最终构建、跨文档门禁、逐文档报告
```
