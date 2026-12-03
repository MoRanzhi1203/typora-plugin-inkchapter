# R139–R154 跨文档一致性 / 真实原始文档 / 状态语义验收报告

- 日期：2026-12-03
- 范围：R139–R154（跨文档、跨目录、原始文档、状态颜色与文案）
- 结论：**PASS**（原始综合 / 正常 / 错误三份文档均通过只读运行态验收）

## 1. 本轮结论摘要

| 项目 | 结果 |
|---|---|
| 原始 `fixtures/portability/18-comprehensive.md` | PASS，绿色「检测通过」，0 重复投影，0 编号诊断 |
| 原始 `runtime/acceptance/R105-status-normal.md` | PASS，绿色「检测通过」，0 重复投影，0 编号诊断 |
| 原始 `runtime/acceptance/R105-status-error.md`（本体，非副本） | PASS，红色「1 项错误」，0 重复投影，1 条结构化诊断，修复按钮存在 |
| 同内容不同路径副本（`.user-runtime.md`） | 与原始错误文档行为签名一致 |
| 状态颜色语义（R148） | 通过 = 绿色 `rgb(64, 144, 107)`；蓝色仅检测中 |
| 全量单元测试 | 385 文件 / 6519 用例通过 |
| 六项既有验收 | numbering / diagnostic-badges / object-numbering / formula-numbering / blank / release-regression 全部 PASS |
| 构建一致性 | 构建 = 部署 = 实际加载 |

最终构建：`dist/main.js` SHA256 `B8F36FC8FFF5A1C2F7D43EC333E650DFC3E6A974EFE30BF600332A5C51342AD9`；
`dist/style.css` SHA256 `E3DD286BDB846B94A4A1C6C995311358FCB7358D615AAD1870D28FF246EEEC42`。

## 2. R139–R147：原始文档与跨文档对照

### 2.1 采集方式

新增 `pnpm accept:cross-document`（`scripts/run-cross-document-acceptance.mjs`）：

- 复用只读 `user-runtime` 探针，**不写配置、不替换内容、不修复**。
- `--doc=<vault 相对路径>` 直接打开**原始文档本体**，不创建副本。
- 每次探针使用独立应用窗口（先关闭已有 Typora），避免复用窗口导致运行器未初始化。
- 采集真实 `::before` 计算样式、`data-inkchapter-heading-number`、标题文本、
  结构化诊断（代码 / 标题 / 行号 / 原因 / 修复能力）、状态色块与会话设置层。

### 2.2 对照结果

| 文档 | 模式 | 重复投影 | 编号诊断行 | 诊断标题 | 状态 | 颜色 | 修复按钮 |
|---|---|---|---|---|---|---|---|
| `fixtures/portability/18-comprehensive.md` | clean | 0 | — | — | GREEN | `rgb(64, 144, 107)` | — |
| `runtime/acceptance/R105-status-normal.md` | clean | 0 | — | — | GREEN | `rgb(64, 144, 107)` | — |
| `runtime/acceptance/R105-status-error.md`（原始） | error | 0 | 21 | 标题编号顺序错误 | RED | `rgb(199, 83, 94)` | 存在 |
| `runtime/acceptance/R105-status-error.user-runtime.md`（副本） | error | 0 | 21 | 标题编号顺序错误 | RED | `rgb(199, 83, 94)` | 存在 |

跨文档门禁全部为 0：

```
CROSS_DOCUMENT_PROBE_COUNT                          = 4
CROSS_DOCUMENT_PROBE_FAILED_COUNT                   = 0
CROSS_DOCUMENT_CLEAN_NUMBERING_ERROR_COUNT          = 0
CROSS_DOCUMENT_SOURCE_NUMBER_DUPLICATE_COUNT        = 0
CROSS_DOCUMENT_STATUS_COLOR_MISMATCH_COUNT          = 0
SAME_CONTENT_DIFFERENT_PATH_BEHAVIOR_MISMATCH_COUNT = 0
ORIGINAL_R105_ERROR_DOCUMENT_FAILURE_COUNT          = 0
```

### 2.3 对用户观察到的「原始 R105 异常」的结论

- 在当前构建下，**原始 R105 错误文档本体**没有任何重复投影：
  7 个标题的 `numberAttr` 均为空、`::before` 为空；错误标题保留真实
  `4.1111111 3D模型分析`，只发布 1 条「标题编号顺序错误」，行号 21，原因
  `NUMBER_SEQUENCE_MISMATCH`，修复按钮可用。
- 原始文档与同内容副本的行为签名完全一致，说明问题不是文件名/路径特例。
- 历史异常最可能来自旧构建（R127–R138 修复前）或未重启的旧窗口；本轮已证明：
  同一构建、同一真实配置下三份原始文档一致正确。
- 本轮未发现任何文档级覆盖、目录级特例或结构依赖（不要求 TOC/图片/表格/公式存在）。

## 3. R148–R151：状态颜色与文案变更

| 语义 | 旧行为 | 新行为 |
|---|---|---|
| 0 error / 0 warning | 蓝色 `#4f7cac` | 绿色 `#40906b`，文案「检测通过」 |
| 仅提示 | 蓝色 + 计数 | 绿色「检测通过 · N 项提示」 |
| 检测中 / 复检 | 与正常同色 | 蓝色 `#4f7cac`，文案「检测中…」 |
| 未检测 / 关闭 / 待重检 | 灰色，文案混杂 | 灰色 `#969da7`，固定文案 |
| warning | `#d49a26` | `#d49c24` |
| error | `#d24d57` | `#c7535e` |
| 空列表 | 「未发现问题」 | 「检测通过」 |

主要修改文件：

- `src/document-utilities/document-status-indicator.ts`：新增 `CHECKING`；绿色通过；
  文案与调色板；`GRAY` 细分。
- `src/document-utilities/document-utility-overlay-host.ts`：toolbar aria/title 与抽屉空态。
- `src/document-utilities/document-hub-controller.ts`：概览行按同一状态视图输出。
- `src/style.scss`：`--ink-doc-warning` / `--ink-doc-error`。
- `src/runtime/numbering-acceptance-runner.ts`：`PASSED_GREEN_RGB` / `isPassedGreen`，
  验收断言与文案。
- `src/runtime/release-regression-runner.ts`：T05/T17/T23 改为绿色通过。
- 相关测试更新为绿色/新色值/新文案。

修复后状态链保持：红 → 权威复检 → 绿；不出现灰色或残留红色；
`DEFERRED_FIX_TRANSACTION`、零诊断快照与权威复检逻辑未改变。

## 4. R152–R154：隔离与跨文档验收

- 文档级状态（`documentOverrides`、ownership、题注 sidecar）只影响所属文档；
  探针显示的 `documentKey` 与实际活动文档一致。
- 同内容不同路径行为签名一致。
- 正常与错误文档切换后的计数、诊断行、颜色整体替换（由既有 release-regression
  T01–T28 与 user-runtime 探针共同覆盖）。
- 新增门禁 `accept:cross-document`，并写入
  `docs/specs/PRODUCT-BEHAVIOR-BASELINE.md` §3 与 §12。

## 5. 验证记录

| 验证 | 结果 |
|---|---|
| `pnpm run typecheck` | PASS |
| `pnpm test` | 385 文件 / 6519 用例 PASS |
| `pnpm run build:dev` | PASS，已部署到 `test/vault/.typora/plugins/dist` |
| `pnpm accept:numbering` | PASS（含 adaptive、dedupe off、序列错误、红→绿） |
| `pnpm accept:diagnostic-badges` | PASS |
| `pnpm accept:object-numbering` | PASS（9 题注、0 重复；HTML 导出未验证） |
| `pnpm accept:formula-numbering` | PASS（28 步） |
| `pnpm accept:blank` | PASS（单项/一键/撤销/重做） |
| `pnpm accept:release-regression` | PASS（T01–T28；T24–T25 本轮 PASS） |
| `pnpm accept:user-runtime` | PASS |
| `pnpm accept:cross-document` | PASS（4 探针） |
| 配置指纹 / 原始 fixture 哈希 | 无净变化（各门禁为 0） |

## 6. 证据

- `docs/audit/evidence/R139-R154/document-comparison/cross-document-gate.json`
- `docs/audit/evidence/R139-R154/document-comparison/{doc-comprehensive,doc-normal,doc-error-original,doc-error-copy}/`
- `docs/audit/evidence/R139-R154/settings-provenance/settings-summary.json`
- `docs/audit/evidence/R139-R154/diagnostic-status/status-summary.json`
- `docs/audit/evidence/R139-R154/before/`（R127–R138 上一轮运行态证据）
- `docs/audit/evidence/R139-R154/controlled-experiments/`（release-regression 连续 T01–T28 门禁）
- `docs/audit/evidence/R139-R154/numbering-paths/`（numbering 验收含 adaptive / dedupe off）
- `docs/audit/evidence/R139-R154/after/`（本轮跨文档门禁）
- `docs/audit/evidence/R139-R154/final-delivery/`（最终重启与运行时收据）

## 7. 未验证项（如实记录）

- 未取得桌面截图；UI 视觉仅以计算样式、DOM 属性与验收报告为依据。
- PDF / DOCX / PNG / HTML 导出未在真机重新验证（既有验收仅覆盖 Markdown 导出副本）。
- 多窗口人工交互未做键盘级人工复测；跨文档隔离由顺序探针与既有回归覆盖。

## 8. 已知非本轮问题

- `pnpm docs:verify` 当前仍报告 5 处 `DOC_MISSING_CODE_PATH_COUNT`：旧报告
  （R00–R35 / R51–R64 / R79–R92）引用已删除的
  `src/heading-numbering/heading-number-source-mask.ts` 及其测试。本轮未改动这些旧报告， <!-- historical-path -->
  该失败与本轮编号/状态修复无关。
- 证据目录中的 `editor-markdown.md` 会被文档校验器计入「重复权威文档」统计；这是
  验收证据副本的固有现象（R127–R138 已存在），不影响产品行为。
