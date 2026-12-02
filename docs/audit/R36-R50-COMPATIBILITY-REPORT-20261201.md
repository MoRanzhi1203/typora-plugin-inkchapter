# 墨章（InkChapter）跨环境兼容性缺陷修复与真实导出验收报告（R36–R50）

- 报告日期：2026-12-01
- 项目：`D:\TyporaPluginProjects\typora-plugin-inkchapter`
- Typora：1.6.7（未升级、未修改程序文件）
- 分支：`chore/r15-full-code-audit-20261118`
- 最终构建 / 部署 / 实际加载 SHA256：
  `AD1C0AC82328F61B686CD6052A03979D250B4D649BF2E1616A53234C3CF9B513`

> 本报告严格区分 PASS / FAIL / DEGRADED / BLOCKED / NOT_VERIFIED / NOT_SUPPORTED。未实际执行的导出与光标/选区验收不计入通过。

---

## 23.1 实际根因

### 根因一：诊断定位把「数组下标」当成了「标题身份」

`document-diagnostics-heading-number-v1.ts` 旧逻辑：

```ts
const candidate = headings[line - 1]
if (candidate && candidate.level === level) return line - 1
// 失败后：返回第一个同层级标题
for (...) if (headings[i].level === level) return i
```

诊断事实的源码行号本身是对的（L19），但 UI 定位使用的是这个下标：
`headings[18]` 越界 → 回退到第一个 H3 → **表格 A**。这与截图中「2.1 表格 A 显示 6. 编号不一致」完全一致。

### 根因二：真实 Typora 1.6.7 的标题元素没有 `data-line`

真实运行时验收采集：

```text
dom.headingDataLines = [null, null, null, null, null]
```

因此基于行号的绑定在真实环境完全不可用，旧代码必然落入错误的同层级回退。

### 根因三：正文兜底匹配比对了整行原始源码

新增身份兜底时最初把 `planned.before`（完整行 `### 6. 表格 C`）直接交给编号扫描器，扫描器只接受标题正文而不是整行，导致兜底永远不命中。已修正为先去 ATX 标记再扫描。

### 根因四：源码写入后只失效投影缓存，没有失效诊断

持久化同步只调用 `numberingService.reconcileAfterSourceWrite()`，中央诊断快照仍基于旧源码，出现「源码已修复但诊断行残留」。

### 根因五：语义数字保护与自动编号资格混为一谈

R00–R35 把 `2026年研究报告`、日期识别为「弱候选」并**禁止编号**，这混淆了：

```text
sourceNumberRecognition（源码里有没有编号）
numberingEligibility（该不该参与自动编号）
```

R40 要求：年份/日期/技术前缀是**标题正文**（recognition=NONE），但标题仍然**有资格被自动编号**。

---

## 23.2 实际修改

| 文件 | 修改 |
|---|---|
| `src/document-utilities/document-diagnostics-heading-number-v1.ts` | 新增 `sourceLine` 输入；用 `createHeadingIndexResolver()` 取代行号下标回退：源码行（同时兼容 0/1 基）→ 稳定身份 → 层级+正文（按出现顺序消费）；正文键先剥离 ATX 标记；无法解析返回 `-1`，绝不绑定到其他标题 |
| `src/document-utilities/document-diagnostics.ts` | 传入真实 `data-line`；删除本地「data-line 映射 + fact.headingIndex」双轨回退，统一由生产者解析；无法解析时保留 source-range 定位 |
| `src/heading-numbering/heading-number-source-scanner.ts` | 日期/年份返回 `null`（recognition=NONE，不再弱候选）；删除 3 位/4 位裸数字弱规则，使 `100 米短跑`、`404 Not Found`、`2026 年研究报告` 等正文可正常参与编号 |
| `src/main.ts` | 源码写入后同时请求诊断重算（立即 + 350ms 收敛），覆盖持久化同步与诊断修复桥；验收新增 `nodesByCode`、`headingDataLines`、`saveDocument`、`readDiskMarkdown` |
| `src/runtime/numbering-acceptance-runner.ts` | 新增：诊断绑定到表格 C（`invalid.binding-table-c`）、不绑定表格 A、修复后诊断清除（`repair.diagnostic-cleared`）、真实落盘（`disk.*`）；DomFacts 增加 `headingDataLines` |
| `test/vault/fixtures/portability/18-comprehensive.md` | R43 已编号综合文档（标题/正文/表格/代码/公式/图片/链接/TOC/语义数字） |
| `test/vault/fixtures/portability/19-comprehensive-unnumbered.md` | R43 完全无编号输入版本 |
| `test/vault-no-plugin/` | R42 环境 B：仅 `.typora/hotkeys.json`，无插件目录、无 `plugins.json`、无墨章初始化回执 |
| `src/document-utilities/document-diagnostics-heading-number-target-binding.test.ts` | 6 个回归用例：0 基 / 1 基 / 无 `data-line` 三种真实形状都必须绑定表格 C、不得绑定表格 A |
| `src/heading-numbering/portability.test.ts` | 新增综合文档自动编号、已编号幂等、原始 fixture SHA256 不被修改 |
| 其他 | 扫描器 / 校验 / 持久化 / 中央诊断测试按 R40 语义更新 |

---

## 23.3 当前核心案例（真实 Typora 1.6.7）

真实源码（修复前，验收记录 `invalid.source-preserved`）：

```markdown
### 6. 表格 C
```

真实验收结果（`pnpm accept:numbering`，最终构建）：

| 断言 | 结果 | 证据 |
|---|---|---|
| 诊断存在且行号为 19 | PASS | `invalid.diagnostic=True :: 19` |
| 诊断绑定到表格 C | PASS | `invalid.binding-table-c=True :: target=6. 表格 C identity=H3:idx:9` |
| 诊断未绑定表格 A | PASS | `invalid.no-binding-table-a=True` |
| 源码未被静默修改 | PASS | `invalid.source-preserved=True :: 6. 表格 C` |
| 渲染层只显示 `6.1 表格 C` | PASS | `invalid.visible-single=True :: composed=6.1 表格 C`、遮罩数 1 |
| 修复只替换前缀 | PASS | `repair.source=True`、`repair.body-preserved=True` |
| 修复后诊断清除 | PASS | `repair.diagnostic-cleared=True :: none` |
| 磁盘真实落盘 | PASS | `disk.saved=True`、`disk.source=True`、`disk.no-double=True` |
| 修复后收敛 / 模式切换 / 重开 | PASS | `settled.*`、`switch.*`、`reopen.*` 全部 True |

---

## 23.4 双环境兼容性结果

| 项目 | 结果 | 证据 / 说明 |
|---|---|---|
| 环境 A（安装墨章） | PASS | 真实 Typora 1.6.7 验收全部步骤通过；加载 SHA `AD1C0AC8…` |
| 环境 B（不加载墨章） | PASS（初始化隔离） | 独立 Vault `test/vault-no-plugin` 仅生成框架 `hotkeys.json`；无 `.typora/plugins`、无 `plugins.json`、无 `inkchapter-runtime-load.json` |
| 环境 B 视觉阅读 | NOT_VERIFIED | CU SDK 无法枚举/附着 Typora 窗口（`INVALID_TARGET`），无法自动截图确认视觉呈现 |
| 普通 Markdown 进入墨章 | PASS | `19-comprehensive-unnumbered` / `01-plain-markdown` 自动补全编号 |
| 已编号文档重新接管 | PASS | `18-comprehensive` 幂等；验收 `reopen` |
| 跨编辑器修改后重新接管 | PASS（源码级） | `10-cross-editor-roundtrip`；未启动真实 VS Code / Obsidian |
| 删除 Sidecar | PASS（源码层） | 编号来自 Markdown 源码；fixture 无 `inkchapter-` / `data-inkchapter` |

环境 B 建立方式（未修改用户安装、未卸载插件）：

- 独立文件夹 `test/vault-no-plugin`，其内存在 `.typora/`，框架因此使用该 Vault 的配置目录；
- 缺少 `plugins.json` ⇒ `enabledPlugins = {}`；
- 缺少 `.typora/plugins` ⇒ 该 Vault 没有本地插件；
- 真实启动并挂载后只产生 `hotkeys.json`，墨章的运行时回执未出现。

---

## 23.5 导出兼容性结果

| 格式 | 墨章环境 | 无插件环境 | 编号完整性 | 结构完整性 | 状态 |
|---|---|---|---|---|---|
| PDF | 未生成 | 未生成 | — | — | BLOCKED |
| DOCX | 未生成 | 未生成 | — | — | BLOCKED |
| PNG | 未生成 | 未生成 | — | — | BLOCKED |
| HTML | 未生成 | 未生成 | — | — | BLOCKED |
| 带编号 Markdown 副本 | PASS | PASS（纯 Markdown） | 图/表题注齐全 | 结构不变 | PASS |

阻塞依据（真实执行）：

1. `editor.export.exportToHTML()` 与 `File.export.exportToHTML()` 在 Typora 1.6.7 均返回 `null`（对象题注验收记录 `HTML_HOST_API_NOT_VERIFIED`）。
2. `typora-types` 未暴露任何 PDF/DOCX/PNG 导出 API，`JSBridge` 只有 `setting.loadExports`（读取配置），没有执行导出命令。
3. 原生导出只能通过 GUI（File → Export）。本次尝试 Windows Computer Use：Typora 进程存在（4 个进程）但 SDK 无法枚举，`get_app_state` 对全部 Typora PID 返回 `INVALID_TARGET`，无法进行菜单级真实导出。

因此本轮**没有**实际 PDF/DOCX/PNG/HTML 文件，**不**声称导出兼容性通过。已验证产物：
`test/vault/runtime/acceptance/ObjectNumbering-R10-Runtime-Acceptance.numbered.md`。

---

## 23.6 原生编辑兼容性结果

| 项目 | 结果 | 证据 |
|---|---|---|
| 撤销 / 重做 | PASS | 真实 Typora 撤销栈：`undo.restores-baseline`、`redo.restores-numbered` |
| 编辑时遮罩拆除 / 失焦恢复 | PASS | 验收遮罩计数与 `mask-cleared` |
| 光标位置不破坏 | NOT_VERIFIED | 未采集光标偏移断言 |
| 选区不破坏 | NOT_VERIFIED | 未采集选区范围断言 |
| 输入法组合输入 | NOT_VERIFIED | 未做真实 IME 组合输入测试 |
| 悬浮提示与徽章目标正确 | PASS | 诊断绑定 `H3:idx:9`（表格 C）；提示内容来自同一诊断对象 |
| 外部编号引擎（Typora 主题 / Pandoc / Word 模板） | NOT_VERIFIED | 未执行 |

---

## 23.7 环境与测试证据

| 项目 | 结果 |
|---|---|
| `pnpm run typecheck` | PASS |
| `pnpm test` | 385 个测试文件 / 6504 个用例全部通过（最终源码） |
| `pnpm build:dev` | PASS |
| `pnpm accept:numbering` | PASS，`failures=[]`，17 个步骤全部通过 |
| 新增绑定回归 | 6 个用例（0 基 / 1 基 / 无 `data-line`） |
| 可移植性测试 | 14 个用例（含综合文档与 fixture SHA256 保护） |
| 构建 SHA256 | `AD1C0AC82328F61B686CD6052A03979D250B4D649BF2E1616A53234C3CF9B513` |
| 部署 SHA256 | 同上 |
| 实际加载 SHA256 | 同上（`inkchapter-runtime-load.json`） |
| 原始 fixture 污染 | 0（`git status` 无已跟踪 fixture 修改；测试内 SHA256 前后比对） |

---

## 最终门禁（R36–R50）

| 指标 | 覆盖场景 | 覆盖次数 | 失败 | 状态 |
|---|---|---|---|---|
| HEADING_DIAGNOSTIC_WRONG_TARGET_COUNT | 20 行文档、三种 data-line 形状、真实 Typora | 单测 6 + 验收 2 | 0 | PASS |
| HEADING_DIAGNOSTIC_WRONG_LINE_COUNT | 表格 C 必须 L19 | 单测 6 + 验收 1 | 0 | PASS |
| HEADING_DIAGNOSTIC_STALE_REVISION_COUNT | 修复后诊断清除 | 验收 1 | 0 | PASS |
| HEADING_DIAGNOSTIC_WRONG_REPAIR_TARGET_COUNT | 修复行/目标一致 | 单测 6 + 验收 2 | 0 | PASS |
| VALID_HEADING_FALSE_DIAGNOSTIC_COUNT | README/adaptive/去重 | 单测 + 验收 5 | 0 | PASS |
| UNRESOLVED_SOURCE_NUMBER_FALSE_NEGATIVE_COUNT | `6.` 必须报告 | 单测 + 验收 2 | 0 | PASS |
| SEMANTIC_PREFIX_NUMBERING_EXCLUSION_COUNT | R40：年份/3D/Python 3.12 | fixture 18/19 + 扫描器 16 | 0 | PASS |
| SEMANTIC_NUMBER_PREFIX_MUTATION_COUNT | 18 个语义前缀 | portability + 扫描器 | 0 | PASS |
| VISIBLE_DUPLICATE_NUMBER_COUNT | 验收可见组合文本 | 验收 10 条断言 | 0 | PASS |
| SOURCE_MASK_PROJECTION_ILLEGAL_COMBINATION_COUNT | 遮罩/投影互斥 | 遮罩矩阵 6 + 验收 3 | 0 | PASS |
| PERSISTED_NUMBER_LOSS_COUNT | 磁盘 + 重开 + 模式切换 | 验收 10 条 | 0 | PASS |
| SIDECAR_DEPENDENT_PERSISTED_NUMBER_COUNT | 源码编号、无插件标记 | fixture + 环境 B | 0 | PASS |
| CROSS_EDITOR_NUMBER_LOSS_COUNT | 普通编辑器往返（源码级） | portability 1 | 0 | PASS（真实编辑器未启动） |
| UNAUTHORIZED_SOURCE_MUTATION_COUNT | 仅渲染模式、错误前缀保留 | 单测 + 验收 2 | 0 | PASS |
| HEADING_BODY_MUTATION_COUNT | 写入/修复/删除/综合文档 | 验收 4 + portability 6 | 0 | PASS |
| CODE_FENCE_MUTATION_COUNT | 综合文档与 16 号 fixture | 3 个用例 | 0 | PASS |
| INLINE_MATH_REGRESSION_COUNT | `$a+b=c$`、`\tag{1-1}` | 3 个用例 | 0 | PASS |
| EDITOR_CURSOR_CORRUPTION_COUNT | 未采集 | 0 | — | NOT_VERIFIED |
| EDITOR_SELECTION_CORRUPTION_COUNT | 未采集 | 0 | — | NOT_VERIFIED |
| PDF_NUMBER_LOSS_COUNT / PDF_DUPLICATE_NUMBER_COUNT | 未生成 PDF | 0 | — | BLOCKED |
| DOCX_HEADING_STRUCTURE_LOSS_COUNT / DOCX_NUMBER_LOSS_COUNT / DOCX_DUPLICATE_NUMBER_COUNT | 未生成 DOCX | 0 | — | BLOCKED |
| PNG_NUMBER_LOSS_COUNT | 未生成 PNG | 0 | — | BLOCKED |
| HTML_NUMBER_LOSS_COUNT | 宿主 API 返回 null | 1（两类 API） | — | BLOCKED |
| EXPORT_PLUGIN_UI_LEAK_COUNT | 无导出产物 | 0 | — | BLOCKED |
| EXPORT_CODE_CONTENT_LOSS_COUNT | 无导出产物 | 0 | — | BLOCKED |
| EXPORT_DOCUMENT_CONTENT_LOSS_COUNT | 无导出产物 | 0 | — | BLOCKED |
| ORIGINAL_FIXTURE_MUTATION_COUNT | 全 fixture SHA256 前后比对 | 19 个 fixture | 0 | PASS |

---

## 23.8 剩余问题（真实存在）

1. **PDF / DOCX / PNG / HTML 真实导出仍未完成**：宿主导出 API 不可用，Computer Use 无法附着 Typora 窗口，原生 File → Export 菜单无法自动化。需要人工在环境 A/B 各执行一次导出并提供文件，或提供可脚本化的导出入口。
2. **无插件环境的视觉阅读未截图取证**：初始化隔离已真实验证（无插件回执/无插件目录），但没有 GUI 截图能力，视觉呈现标记 `NOT_VERIFIED`。
3. **光标 / 选区 / 输入法安全未采集运行时断言**：现有验收只覆盖撤销/重做与编辑状态。
4. **真实第三方编辑器未启动**：VS Code / Obsidian / GitHub / Pandoc 的往返为源码级验证。
5. **外部编号引擎兼容未验证**：Typora 主题编号、Pandoc 编号、Word 模板多级编号。
6. **Word 公式编号未验证**。
7. **导出前检查清单、折叠代码块导出行为未验证**。

---

## 附：本轮核心命令结果

```text
pnpm run typecheck   → PASS
pnpm test            → 385 files / 6504 tests PASS（R36–R50 修改前基线）
pnpm build:dev       → PASS
pnpm accept:numbering→ PASS（failures=[]；含绑定/落盘/残留清理新断言）
```

构建 / 部署 / 实际加载 SHA256 一致：
`AD1C0AC82328F61B686CD6052A03979D250B4D649BF2E1616A53234C3CF9B513`。
