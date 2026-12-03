# 墨章（InkChapter）动态编号诊断、安全修复及跨环境兼容性报告（R51–R64）

- 报告日期：2026-12-02（本地时间）
- 项目：`D:\TyporaPluginProjects\typora-plugin-inkchapter`
- Typora：1.6.7（未升级、未修改程序文件）
- 分支：`chore/r15-full-code-audit-20261118`
- 最终构建 / 部署 / 实际加载 SHA256：
  `0CCBE48BDB20EDFB500436B74BD996F6E98F901D5D01B0B8CC763EFCA0AB1186`

> 状态严格区分为 PASS / FAIL / DEGRADED / BLOCKED / NOT_VERIFIED / NOT_SUPPORTED。导出与光标/选区项未执行，不并入 PASS。

---

## 22.1 实际根因

### 根因一：`4.11` 被误判为「版本号」，没有进入校验链路

`heading-number-source-scanner` 的版本判定只看「是否存在 ≥10 的数字分量」，没有结合当前标题的**理论编号深度**：

- 理论编号 `4.1`（2 段），源码 `4.11`（2 段）→ 被当作 `3.14` 一类版本号 → `confidence=weak`；
- `heading-number-validation` 因此返回 `AMBIGUOUS`，而不是 `MISMATCH`；
- 冲突检查没有 `invalidSource` → 不产生诊断；
- 同时源码编号被视为「不可改写」，投影仍输出 `4.1`，最终可见文本为 `4.1 4.11 3D模型分析`。

### 根因二：遮罩规划器同样缺少理论编号上下文

`planHeadingSourceMasks()` 内部调用 `scanHeadingNumber(heading.text)` 时没有传入 `expectedLabel`，所以 `4.11` 仍是 weak/AMBIGUOUS → 不规划遮罩 → 错误前缀与投影同时可见。

### 根因三：自动保存会覆盖用户主动构造的错误编号

默认持久化为 `source + save + adaptive`。用户把 `4.1` 改成 `4.11` 后，如果保存触发自动同步，旧逻辑会直接改写回 `4.1`，用户无法用错误的编号验证诊断功能，违反 R58 §12.3「先诊断，再由用户修复」。

### 根因四：表格/代码题注名称只来自 sidecar 注册表

`caption-service` 的 `getSemanticNameForElement()` 对 table/code 只读 `CaptionRegistry`。Markdown 中已存在的 `代码 2-1 数据读取` 未被统一语义层接管：
- 渲染只显示 `代码 2-1`；
- 诊断记录 `semanticName=""`、`nameSource=CAPTION_REGISTRY`、`MISSING_NAME`。

### 根因五：公式验收期望与新的一级终止符约定不一致

`accept:formula-numbering` 仍断言一级标题编号为 `1`/`2`，而 R00–R35 已统一为 `1.`/`2.`。这是**验收脚本过期**，不是产品回归；已改为比较编号值本身。

---

## 22.2 实际修改

| 文件 | 修改 |
|---|---|
| `src/heading-numbering/heading-number-source-scanner.ts` | `isVersionLikeNumberText(text, expectedLabel)`：同深度（段数相同）的疑似编号一律视为章节号，`4.11` → 结构化识别 → `NUMBER_SEQUENCE_MISMATCH`；只有深度不同且含 ≥10 分量（`3.14`、`1.21.4`）才保持弱候选 |
| `src/heading-numbering/heading-number-source-mask.ts` | 遮罩扫描传入 `expectedLabel`，`4.11 / 4.1` 会规划遮罩并隐藏错误前缀 | <!-- historical-path -->
| `src/heading-numbering/heading-number-persistence.ts` | 新增 `autoRepairMismatch` 选项；`adaptive` 的自动保存/编辑同步只诊断、不覆盖用户写错的编号；`adopt/replace` 与显式命令保持自动修复 |
| `src/heading-numbering/numbering-persistence-service.ts` | `runSync` 对 `auto-edit` / `save` 触发且 policy 为 `adaptive` 时传 `autoRepairMismatch: false` |
| `src/document-utilities/document-diagnostics.ts` | `headingNumberDiagnosticTitle(code, reasons)`：诊断标题按结构化原因具体化（顺序错误 / 层级不足 / 父级错误 / …） |
| `src/document-utilities/document-diagnostic-heading-number-fix-v2.ts` | `HEADING_NUMBER_MISMATCH` 升级为 `AUTO_SAFE`，可进入「修复全部安全项」；歧义编号不会进入该 code |
| `src/heading-numbering/caption-service.ts` | 新增 `getSourceCaptionNames` 上下文；`getSemanticNameForElement` 与题注渲染在注册表无名称时回退到 Markdown 源码题注名称 |
| `src/main.ts` | 注入 `getSourceCaptionNames`（来自对象编号计划的 `detectedTitle`，按 markdown 缓存）；验收诊断 facts 增加 `titlesByCode` |
| `src/runtime/numbering-acceptance-runner.ts` | 新增真实 Typora 动态用例：`sequence-error-4-11`（诊断/标题/绑定/遮罩/单一可见）与 `sequence-error-repair`（4.11→4.1、兄弟标题不变、幂等） |
| `src/runtime/formula-numbering-acceptance-runner.ts` | 章节联动断言改为比较编号值（兼容 `1.` 终止符） |
| 测试 | 新增/更新：校验矩阵（`4.11` 顺序错误、`3.14`/`1.21.4` 歧义）、持久化矩阵、诊断绑定与标题、遮罩、批量修复、题注源码名称接管 |

---

## 22.3 当前核心案例（真实 Typora 1.6.7）

输入（用户主动改错）：

```markdown
### 4.11 3D模型分析
```

真实验收（`pnpm accept:numbering`，最终构建）：

| 断言 | 结果 | 证据 |
|---|---|---|
| 顺序错误诊断发布于 L11 | PASS | `sequence.diagnostic=True :: 11` |
| 诊断标题为「标题编号顺序错误」 | PASS | `sequence.title=True` |
| 诊断绑定到 3D模型分析 | PASS | `sequence.binding=True :: target=4.11 3D模型分析` |
| 源码错误编号保留 | PASS | `sequence.source-preserved=True :: 4.11 3D模型分析` |
| 遮罩生效 | PASS | `sequence.masked=True :: 1` |
| 只显示一套正确编号 | PASS | `sequence.visible-single=True :: composed=4.1 3D模型分析` |
| 不误报父级/兄弟 | PASS | `sequence.no-false-positive=True :: 11` |
| 修复只替换编号 | PASS | `sequence-repair.source=True`、`sibling-intact=True` |
| 修复后可见/幂等 | PASS | `sequence-repair.visible=True`、`idempotent=True` |
| 诊断定位与徽章同源 | PASS（R59） | 诊断 `location=canonical-node`，徽章/面板使用同一诊断对象 |

> 当前截图场景中「表格 A 显示表格 C 的诊断」已在 R36–R50 修复；本轮新增的 `4.11` 案例绑定到 `H3:idx:5`（3D模型分析），未绑定章节父标题或兄弟标题。

---

## 22.4 动态异常测试结果

| 场景 | 覆盖 | 结果 |
|---|---|---|
| 用户改错 `4.1 → 4.11`（顺序错误） | 真实 Typora 验收 + 单测矩阵 | PASS |
| 层级不足 `6. → 6.1` | 真实 Typora 验收（existing invalid step） | PASS |
| 层级过多 `4.1.3` | 单测（批量修复矩阵） | PASS |
| 父级错误 `3.2` | 单测（批量修复矩阵） | PASS |
| 同标题重复前缀 `4.1 4.1` | 单测 | PASS |
| 不同标题同名编号 | 单测（`withDuplicateReason`） | PASS |
| 版本号保护 `3.14` / `1.21.4` | 单测（AMBIGUOUS，不自动改写） | PASS |
| 用户删除编号 | 单测（自适应保存重新补全） | PASS |
| 自动保存不覆盖用户错误编号 | 单测（save/edit + adaptive） | PASS |
| 显式同步/批量修复仍可修复 | 单测 + 真实验收 | PASS |
| 批量安全修复 4 个错误标题 | 单测（`selectNonConflictingPlans`） | PASS |

---

## 22.5 对象题注兼容结果

| 项目 | 结果 | 证据 |
|---|---|---|
| 代码块已有源码题注 `代码 2-1 数据读取` | PASS | 新增用例：`getSemanticNameForElement` 返回 `数据读取`，渲染包含名称 |
| 表格源码题注 | PASS（同一路径） | `getSourceCaptionNames` 同时覆盖 table/code |
| 图片题注名称 | PASS（沿用 Markdown alt） | 既有 figure alt 路径不变 |
| 题注不得重复投影 | PASS | 对象验收 `failures=[]`；源码名称只作为语义名，不写第二份编号 |
| 脱离插件可读 | PASS | 源码题注行本身保留在 Markdown；渲染读取源码 |

---

## 22.6 多格式导出结果

| 格式 | 结果 | 说明 |
|---|---|---|
| PDF | BLOCKED | 无法触发原生导出 |
| DOCX | BLOCKED | 同上 |
| PNG | BLOCKED | 同上 |
| HTML / HTML without styles | BLOCKED | 同上 |
| 带编号 Markdown 副本 | PASS | 对象验收生成 `.numbered.md`，题注齐全 |

导出入口调查（R63 §17.4）实际结论：

- `@typora-community-plugin/core@2.9.6` 确实提供 `app.features.exporter` / `ExportManager`；
- 但其 API 仅有 `register(processor)`，处理器类型是 **HTML 导出后处理**（`HtmlExportProcessor` / `CodeblockExportProcessor`），**没有** `export()` / 触发 PDF/Word/PNG 的能力；
- `editor.export` 与 `File.export` 在 1.6.7 返回 `null`；
- Windows Computer Use 无法枚举/附着 Typora 窗口（`INVALID_TARGET`），原生「文件 → 导出」菜单无法自动化。

因此本轮没有生成任何 PDF/DOCX/PNG/HTML 文件，相关门禁一律 `BLOCKED`，不声称导出兼容性通过。

---

## 22.7 环境与测试证据

| 项目 | 结果 |
|---|---|
| `pnpm run typecheck` | PASS |
| `pnpm test` | 385 个测试文件 / 6512 个用例全部通过 |
| `pnpm build:dev` | PASS |
| `pnpm accept:numbering` | PASS，`failures=[]`（含 `sequence-error-4-11` / `sequence-error-repair`） |
| `pnpm accept:object-numbering` | PASS，`failures=[]` |
| `pnpm accept:formula-numbering` | PASS，`failures=[]` |
| 无插件环境 B | PASS（初始化隔离，见 R36–R50 报告；`test/vault-no-plugin` 仅生成 `hotkeys.json`） |
| 构建 / 部署 / 实际加载 SHA256 | `0CCBE48BDB20EDFB500436B74BD996F6E98F901D5D01B0B8CC763EFCA0AB1186`（三者一致） |
| 原始 fixture 保护 | 测试内 SHA256 前后比对通过；人工查看期间被 Typora 自动保存修改的 `18-comprehensive.md` 已恢复，并由测试守护 |

---

## 最终门禁（R51–R64）

| 指标 | 执行环境 | 场景 / 覆盖 | 失败 | 状态 |
|---|---|---|---|---|
| DYNAMIC_NUMBER_VALIDATION_MISSED_COUNT | 单测 + 真实 Typora | 4.11/6./4.1.3/3.2/4.7 | 0 | PASS |
| CONFIRMED_INVALID_NUMBER_WITHOUT_DIAGNOSTIC_COUNT | 单测 + 真实 Typora | 4.11、6. | 0 | PASS |
| NUMBER_SEQUENCE_MISMATCH_UNDETECTED_COUNT | 单测 + 真实 Typora | 4.11、4.7、6.2 | 0 | PASS |
| NUMBER_DEPTH_MISMATCH_UNDETECTED_COUNT | 单测 | 6.、4.1.3、6.1.1 | 0 | PASS |
| NUMBER_PARENT_MISMATCH_UNDETECTED_COUNT | 单测 | 3.2、5.1、8.3 | 0 | PASS |
| DUPLICATE_SOURCE_NUMBER_UNDETECTED_COUNT | 单测 | 4.1 4.1 / 同名编号 | 0 | PASS |
| SAFE_NUMBER_ERROR_WITHOUT_FIX_COUNT | 单测 + 真实 Typora | 单条 + 批量 4 条 | 0 | PASS |
| HEADING_VISIBLE_DUPLICATE_NUMBER_COUNT | 真实 Typora | composed 文本 | 0 | PASS |
| INVALID_SOURCE_NUMBER_PROJECTION_OVERLAP_COUNT | 真实 Typora + 单测 | 遮罩与投影互斥 | 0 | PASS |
| HEADING_DIAGNOSTIC_WRONG_TARGET_COUNT | 单测 + 真实 Typora | 表格 C、3D模型分析 | 0 | PASS |
| HEADING_DIAGNOSTIC_WRONG_LINE_COUNT | 单测 + 真实 Typora | L19 / L11 | 0 | PASS |
| HEADING_REPAIR_WRONG_TARGET_COUNT | 真实 Typora + 单测 | 只替换目标前缀 | 0 | PASS |
| STALE_DIAGNOSTIC_AFTER_REPAIR_COUNT | 真实 Typora | `repair.diagnostic-cleared` | 0 | PASS |
| VALID_SOURCE_NUMBER_FALSE_DIAGNOSTIC_COUNT | 单测 + 真实 Typora | 正确编号无诊断 | 0 | PASS |
| NUMBER_REPAIR_NON_IDEMPOTENT_COUNT | 真实 Typora + 单测 | 二次同步 UNCHANGED | 0 | PASS |
| UNAUTHORIZED_SOURCE_NUMBER_WRITE_COUNT | 单测 | render / detect-only / 自动保存 | 0 | PASS |
| ACTIVE_EDIT_SOURCE_OVERWRITE_COUNT | 单测 | adaptive 自动同步不覆盖 4.11 | 0 | PASS |
| SEMANTIC_NUMBER_PREFIX_MUTATION_COUNT | 单测 | 18 个语义前缀 | 0 | PASS |
| SEMANTIC_PREFIX_NUMBERING_EXCLUSION_COUNT | 单测 + fixture | 年份/3D/Python 3.12 可编号 | 0 | PASS |
| SOURCE_CAPTION_NAME_LOSS_COUNT | 单测 + 对象验收 | 代码/表格源码题注 | 0 | PASS |
| SOURCE_CAPTION_FALSE_MISSING_NAME_COUNT | 单测 | 源码名称 → 语义名 | 0 | PASS |
| CAPTION_DUPLICATE_PROJECTION_COUNT | 对象验收 | `failures=[]` | 0 | PASS |
| CAPTION_REPAIR_NAME_LOSS_COUNT | 对象验收 | 修复前后题注 | 0 | PASS |
| CODE_FENCE_MUTATION_COUNT | 单测 + 可移植性 | 代码围栏逐字 | 0 | PASS |
| FORMULA_DUPLICATE_TAG_COUNT | 公式验收 + 单测 | `\tag` 唯一 | 0 | PASS |
| INLINE_MATH_REGRESSION_COUNT | 单测 | `$a+b=c$` / `\tag` | 0 | PASS |
| EDITOR_CURSOR_CORRUPTION_COUNT | — | 未采集 | — | NOT_VERIFIED |
| EDITOR_SELECTION_CORRUPTION_COUNT | — | 未采集 | — | NOT_VERIFIED |
| PERSISTED_NUMBER_LOSS_COUNT | 真实 Typora | 磁盘 + 重开 | 0 | PASS |
| CROSS_EDITOR_NUMBER_LOSS_COUNT | 单测（源码级） | 普通编辑器往返 | 0 | PASS（真实编辑器未启动） |
| EXPORT_DUPLICATE_NUMBER_COUNT | — | 无导出产物 | — | BLOCKED |
| EXPORT_PERSISTED_NUMBER_LOSS_COUNT | — | 无导出产物 | — | BLOCKED |
| EXPORT_DOCUMENT_CONTENT_LOSS_COUNT | — | 无导出产物 | — | BLOCKED |
| EXPORT_PLUGIN_UI_LEAK_COUNT | — | 无导出产物 | — | BLOCKED |
| ORIGINAL_FIXTURE_MUTATION_COUNT | 单测 SHA256 | 19 个 portability fixture | 0 | PASS |

---

## 22.8 剩余限制

1. **PDF / DOCX / PNG / HTML 真实导出仍未执行**：宿主只暴露 HTML 后处理器注册，没有导出触发器；原生 GUI 无法被 Computer Use 附着。需要人工导出或提供可脚本化入口。
2. **光标 / 选区 / IME 安全未采集运行时断言**（撤销/重做已真实验证）。
3. **真实第三方编辑器未启动**：VS Code / Obsidian / GitHub / Pandoc 往返为源码级验证。
4. **外部编号引擎未验证**：Typora 主题 CSS 计数器、Pandoc 编号、Word 模板多级编号。
5. **Word 公式编号未验证**。
6. **无插件环境的视觉截图未取证**：初始化隔离已真实运行验证。

---

## 附：最终命令结果

```text
pnpm run typecheck        → PASS
pnpm test                 → 385 files / 6512 tests PASS
pnpm build:dev            → PASS
pnpm accept:numbering     → PASS（failures=[]）
pnpm accept:object-numbering → PASS（failures=[]）
pnpm accept:formula-numbering → PASS（failures=[]）
```

最终构建 / 部署 / 实际加载 SHA256 一致：
`0CCBE48BDB20EDFB500436B74BD996F6E98F901D5D01B0B8CC763EFCA0AB1186`。
