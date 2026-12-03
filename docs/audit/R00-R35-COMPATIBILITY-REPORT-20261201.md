# 墨章（InkChapter）跨环境兼容性、编号持久化与多格式导出专项重构 — 最终兼容性报告

- 报告日期：2026-12-01
- 分支：`chore/r15-full-code-audit-20261118`
- Typora 版本：1.6.7（`D:\Typora\Typora.exe`）
- 运行模式：真实 Typora + 社区框架运行时验收（非模拟）
- 结论边界：本文只陈述实际执行过的场景。未执行、宿主未暴露 API 或环境无法隔离的项目，一律标记 `NOT_VERIFIED` / `NOT_SUPPORTED`，不计入“完整兼容性通过”。

---

## 38.1 架构修改结果

### 38.1.1 原有编号架构存在的问题

1. **编号只存在于渲染层**：编号由 CSS 伪元素 / 装饰节点投影，Markdown 源码没有任何编号。文档离开墨章（普通 Typora、VS Code、Obsidian、GitHub、Pandoc）后编号全部丢失。
2. **已有手工编号与投影叠加**：源码已有 `## 1.1 研究背景` 时，渲染层仍会再投影一套编号，出现 `1.1 1.1 研究背景`。
3. **错误源码编号被静默接管**：旧识别逻辑只要看到“数字 + 分隔符”就当作可接管编号。`### 6. 表格 C`（结构上应为 `6.1`）被当成正确编号直接采用，随后投影又叠加，形成 `6.1 6. 表格 C` / `6.1 6.1 表格 C`。
4. **源码写入后投影缓存未失效**：修复源码 `6. → 6.1` 后，旧的投影计划仍被复用，Typora 显示 `6.1 6.1 表格 C`。
5. **识别与校验混在一起**：识别（这是不是一个编号）与校验（这个编号是否正确）没有分离，无法区分“语义数字前缀”“版本号”“日期”和真正的章节号。
6. **一级编号终止符不一致**：一级显示为 `1`，与文档中常见的 `1.` 规范不一致。

### 38.1.2 重复编号反复发生的真实原因

| 现象 | 根因 | 修复机制 |
|---|---|---|
| `1.1 1.1 标题` | 投影未识别源码已有正确编号 | 校验为 `VALID` 时抑制投影，直接接管源码编号 |
| `6.1 6. 表格 C` | 错误前缀被当作 `VALID` 接管，同时投影仍输出理论编号 | 校验为 `MISMATCH` 后源码编号不再被认作有效；渲染层用可逆遮罩隐藏错误前缀，只显示理论编号 `6.1` |
| `6.1 6.1 标题`（修复后） | 源码写入后 `lastSnapshot / renderedStates / renderedProjections / lastProjectionTextSignature` 未失效 | 所有源码写入路径统一调用 `reconcileAfterSourceWrite()`，清缓存、递增 generation、立即刷新并追加 350ms 尾部刷新 |
| 错误编号与投影同时可见 | 遮罩与投影各自独立决策 | 遮罩应用成功才允许结构性投影；遮罩应用失败则抑制投影，绝不双显 |
| 编辑时编号跳动/无法输入 | 装饰在聚焦、选区或 IME 组合期间改写 DOM | 编辑/选中状态下拆掉遮罩并抑制投影，失焦后再恢复 |

### 38.1.3 源码持久化与渲染投影的最终职责划分

- **标准 Markdown 是编号的唯一可移植载体**。源码编号是跨环境的真实来源。
- **源码优先级最高**：源码编号通过校验为 `VALID` 时，渲染层不再投影。
- **投影只是编辑辅助**：仅在源码没有可用编号时投影；错误源码编号在“仅渲染”模式下通过可逆遮罩隐藏，且不修改源码。
- **源码写入只走编辑器事务**：使用 `File.reloadContent(..., preserveUndo)`，不做不受控磁盘覆盖；唯一的磁盘写入是“带编号副本”（强制 `.numbered.md` 后缀），绝不覆盖原文件。
- **可视化状态唯一**：同一标题同一时刻只会有一套编号可见（源码编号、遮罩+投影、纯投影三者互斥）。

### 38.1.4 跨环境兼容性实现方式

1. **向内兼容**：普通无编号 Markdown 打开后，由统一引擎计算编号；在持久化授权范围内补全源码编号。
2. **向外兼容**：源码持久化后，编号就是标题正文的一部分，无插件环境可直接阅读。
3. **双向兼容**：文档在普通编辑器中修改后重新打开，扫描器重新识别、校验、接管并重算，不依赖任何 sidecar 才能显示编号。
4. **新安装默认自动持久化**（R06）：`storageMode = source`、`syncTiming = save`、`existingNumberPolicy = adaptive`。已有用户显式保存过的配置不会被静默覆盖（`normalizeSettings()` 对合法持久化字段优先保留）。

### 38.1.5 编号接管与同步的真实代码路径

```
Markdown 源码
  → heading-number-persistence.parseMarkdownHeadings()          解析标题（跳过代码块 / front matter）
  → heading-number-source-scanner.scanHeadingNumber()            识别旧编号（grammar + confidence）
  → heading-number-validation.validateHeadingSourceNumber()      校验 VALID / MISMATCH / AMBIGUOUS / NONE
  → heading-number-source-mask.planHeadingSourceMasks()          仅 MISMATCH 且可安全替换时规划遮罩
  → heading-number-persistence.planHeadingNumberPersistence()    决定 write / preserve / remove / ownership
  → numbering-persistence-service.runSync()                      编辑器事务写入 + onSourceNumberWritten()
  → heading-numbering-service.reconcileAfterSourceWrite()        清理投影缓存并重算
  → heading-dom-adapter.applySourceNumberMasks()                 渲染层遮罩（可逆、聚焦即拆）
```

### 38.1.6 多格式导出适配方式（如实说明）

- 提供**带编号 Markdown 副本**导出：`plan.nextMarkdown` 写入 `*.numbered.md`，不覆盖原文件。
- 尝试复用 Typora 宿主导出 API：`typora-types` 声明 `editor.export.exportToHTML(options)`，旧构建可能把同一能力挂在 `File.export`。运行时已同时探测两者。
- 实测 Typora 1.6.7 下该 API 返回 `null`（对象题注验收记录 `exportFacts.html = null`，断言详情 `HTML_HOST_API_NOT_VERIFIED`）。因此 PDF / DOCX / PNG / HTML 的“真实导出文件检查”本次**未能执行**，状态为 `NOT_VERIFIED`，详见 38.4 与 38.6。

---

## 38.2 实际文件修改

### 新增文件

| 文件 | 作用 |
|---|---|
| `src/heading-numbering/heading-number-validation.ts` | 结构化编号校验（VALID / MISMATCH / AMBIGUOUS / NONE 与原因码） |
| `src/heading-numbering/heading-number-source-mask.ts` | 可逆源码遮罩规划（纯函数） | <!-- historical-path -->
| `src/heading-numbering/heading-number-style-detection.ts` | 文档已有编号样式识别（自适应文档风格） |
| `src/heading-numbering/heading-number-validation.test.ts` | 校验矩阵 11 例 |
| `src/heading-numbering/heading-number-source-mask.test.ts` | 遮罩规划矩阵 6 例 | <!-- historical-path -->
| `src/heading-numbering/heading-number-style-detection.test.ts` | 样式识别 8 例 |
| `src/heading-numbering/numbering-formatter.test.ts` | 编号格式化 4 例 |
| `src/heading-numbering/portability.test.ts` | Markdown 可移植性 / 跨编辑器 / 大文档回归 11 例 |
| `test/vault/fixtures/portability/01~17-*.md` | R28 可移植性 fixture（17 个） |
| `test/vault/fixtures/heading-adaptive/01~16-*.md` + `runtime-workspace/` | 自适应 / 错误编号运行时 fixture 与可变副本 |

### 修改文件（关键）

| 文件 | 修改要点 |
|---|---|
| `src/heading-numbering/heading-number-source-scanner.ts` | 日期 / 年份弱识别（`2026.11.16`、`2026年研究报告` 不再被加编号）；弱候选永不自动改写 |
| `src/heading-numbering/heading-number-persistence.ts` | 校验结果接入 ownership / 可见编号；`MISMATCH` 报告 `unresolved` 而不是静默接管 |
| `src/heading-numbering/heading-numbering-service.ts` | 新增 `reconcileAfterSourceWrite()`；遮罩与投影互斥；`focusout` 尾部刷新；校验审计事件 |
| `src/heading-numbering/numbering-persistence-service.ts` | 源码写入成功后触发 `onSourceNumberWritten`；写入事务保持 `preserveUndo` |
| `src/infrastructure/heading-dom-adapter.ts` | `applySourceNumberMasks()` / `clearSourceNumberMasks()` / TreeWalker 文本节点包裹；编辑与选区时跳过 |
| `src/heading-numbering/heading-number-conflict-check.ts` | 冲突检查改用结构化校验原因 |
| `src/heading-numbering/numbering-formatter.ts` | 一级编号终止符统一为 `1.` |
| `src/heading-numbering/presets.ts` | 预设终止符与 `1.` 约定一致 |
| `src/heading-numbering/numbering-persistence-settings.ts` | **默认值变更**：`storageMode: source`、`syncTiming: save`；合法旧值保留 |
| `src/settings/numbering-management-card.ts` | 持久化模式 / 同步时机说明与入口 |
| `src/settings/heading-numbering-setting-tab.ts` | 设置页接线 |
| `src/main.ts` | 持久化服务接线、诊断修复后缓存失效、验收 DOM facts（maskCount / projectedLabels / blurEditorFocus）、`exportHtml` 同时探测 `editor.export` 与 `File.export` |
| `src/runtime/numbering-acceptance-runner.ts` | 新增错误编号遮罩 / 修复 / 收敛 / 模式切换 / 重开、大纲一致性等验收步骤 |
| `src/style.scss` | `.inkchapter-heading-source-mask { display: none !important; }` |

### 配置字段与数据模型变化

- `numberingPersistence.global.storageMode`：`render | source | export`，默认由 `render` 调整为 `source`。
- `numberingPersistence.global.syncTiming`：`manual | edit | save`，默认由 `manual` 调整为 `save`。
- `numberingPersistence.global.existingNumberPolicy`：默认 `adaptive`（未变）。
- 新增校验结果模型：`status`（`NONE | NO_EXPECTED | VALID | MISMATCH | AMBIGUOUS`）+ `reasons`（`NUMBER_DEPTH_INSUFFICIENT`、`NUMBER_DEPTH_EXCESSIVE`、`NUMBER_PARENT_MISMATCH`、`NUMBER_SEQUENCE_MISMATCH`、`NUMBER_DUPLICATE`、`NUMBER_FORMAT_MISMATCH`、`MULTIPLE_SOURCE_NUMBER_PREFIXES`、`NUMBER_RECOGNITION_AMBIGUOUS`）。
- 验收 DOM facts 新增 `projectedLabels`、`maskCount`。

### 旧配置迁移方式

- 配置仍为 `schemaVersion: 1`，`normalizeNumberingPersistenceConfig()` 对每个字段单独校验：
  - 已有合法 `storageMode` / `syncTiming` / `existingNumberPolicy` → 原样保留（不静默变更已有用户配置）。
  - 字段缺失或非法 → 使用新的默认值。
- ownership 账本结构未变，旧数据可直接读取。
- Markdown 本身不写入任何 sidecar 元数据；删除 sidecar 不影响已持久化编号的显示。

### 测试文件与脚本

- 全量：`pnpm test`（Vitest，包含新增可移植性测试）。
- 类型：`pnpm run typecheck`。
- 构建：`pnpm build:dev`。
- 真实 Typora 验收：`pnpm accept:numbering`、`pnpm accept:object-numbering`。
- 未新增独立导出脚本（宿主未暴露可用导出 API，见 38.4）。

---

## 38.3 Markdown 兼容性矩阵

| 场景 | 实际执行 | 结果 | 限制 |
|---|---|---|---|
| 普通无编号文档 | portability `01-plain-markdown.md`；验收 `adaptive-readme` | PASS：补全 `1.` / `2.1` / `2.2`，不产生重复 | 需要保存同步或手动同步后源码才持久化 |
| 已有正确编号文档 | portability `02-correct-numbering.md`；验收 `dedupe` | PASS：`1 目录结构` 规范化为 `1. 目录结构`，不叠加投影 | 无 |
| 错误编号文档 | portability `03-invalid-numbering.md`；验收 `invalid-source-number` | PASS：`6. 表格 C` 源码保持、遮罩显示 `6.1`；显式同步后写为 `6.1` | 仅渲染模式下需用户执行同步才能持久化 |
| 部分编号文档 | portability `04-partial-numbering.md` | PASS：缺失编号补全，已有正确编号保留 | 无 |
| 混合编号文档 | portability `05-mixed-numbering.md`；验收 `adaptive-document-style` | PASS：标题正文全保留，无双重前缀 | 插件风格下统一为插件编号；文档风格需显式选择 |
| 中文编号文档 | portability `06-chinese-numbering.md`；扫描器中文语法用例 | PASS：识别 `一、` / `第一章` / `（一）` / `第一条`，正文不丢 | `plugin` 风格会改写为阿拉伯编号；`document` 风格保留原样式 |
| 英文 / 罗马编号文档 | portability `07-english-numbering.md`；扫描器用例 | PASS：`Chapter 1` / `Section 1.1` / `A.` / `(a)` / `IV.` 正文保留 | `Chapter` 前缀不作为可改写编号（保守，不下结论） |
| 语义数字前缀 | portability `08-semantic-number-prefix.md`；扫描器 16 例 | PASS：`2026年`、日期、`3D`、`5G`（fixture 覆盖 `2.5D`）、`3.14`、`100/404`、`IPv6` 等正文不丢 | `2026年研究报告` 现为弱候选：保留原文且不编号 |
| 行内 Markdown 格式 | portability `09-inline-formatting.md` | PASS：粗体 / 斜体 / 行内代码 / 链接 / 行内公式 / Emoji 保留 | 无 |
| 代码块 / 表格 / 公式标签 | portability `16-full-document.md` | PASS：代码围栏数量不变、表格单元不变、`\tag{1-1}` 不变 | 无 |
| 跨编辑器修改后重新接管 | portability `10-cross-editor-roundtrip.md` | PASS（源码级模拟）：缺失编号补全，正文不变 | 未实际启动 VS Code / Obsidian |
| 221 标题大文档 | portability `17-large-document.md` | PASS：221 → 221 个标题，无重复前缀 | 性能门禁未做毫秒级基准 |
| 原生 Typora 渲染 | `pnpm accept:numbering`（真实 Typora 1.6.7） | PASS：21 个验收步骤全部断言通过 | 见 38.5 |
| 删除 Sidecar | portability `11~15` 检查无 `data-inkchapter` / `inkchapter-`；验收 `reopen` | PASS：编号来自源码，不依赖 sidecar | 未单独删除用户目录 sidecar 做对照实验 |

---

## 38.4 多格式导出结果

| 格式 | 墨章环境 | 原生环境 | 编号完整性 | 结构完整性 |
|---|---|---|---|---|
| PDF | NOT_VERIFIED | NOT_VERIFIED | NOT_VERIFIED | NOT_VERIFIED |
| DOCX | NOT_VERIFIED | NOT_VERIFIED | NOT_VERIFIED | NOT_VERIFIED |
| PNG | NOT_VERIFIED | NOT_VERIFIED | NOT_VERIFIED | NOT_VERIFIED |
| HTML | NOT_VERIFIED | NOT_VERIFIED | NOT_VERIFIED | NOT_VERIFIED |
| 带编号 Markdown 副本 | PASS | PASS（可被任意编辑器读取） | 图/表题注齐全 | 文件结构不变 |

- 已验证产物：`test/vault/runtime/acceptance/ObjectNumbering-R10-Runtime-Acceptance.numbered.md`（对象题注验收生成，10 条图/表题注）。
- HTML 探针：`test/vault/runtime/acceptance/object-numbering-acceptance-last-run.json` 中 `exportFacts.html = null`，断言 `export.html-materialised` 详情为 `HTML_HOST_API_NOT_VERIFIED`。已同时探测 `editor.export.exportToHTML` 与 `File.export.exportToHTML`，Typora 1.6.7 均未返回字符串。
- 未生成 PDF / DOCX / PNG 文件；未提供截图或文件结构检查结果，原因见 38.6。**不将“源码可持久化”扩大表述为“所有导出格式已验证”。**

---

## 38.5 测试结果

| 项目 | 实际结果 |
|---|---|
| 类型检查 `pnpm run typecheck` | PASS（`tsc --noEmit`，无错误） |
| 全量测试 `pnpm test` | PASS：384 个测试文件，6495 个用例全部通过（耗时 148.79s） |
| 可移植性测试 | PASS：`portability.test.ts` 11 例 |
| 新增校验 / 遮罩 / 样式 / 格式化测试 | PASS：11 + 6 + 8 + 4 例 |
| 真实 Typora 验收 `pnpm accept:numbering` | PASS：`verdict=PASS`，`failures=[]`，21 个步骤全部通过（含错误编号遮罩、修复、收敛、模式切换、重开、大纲一致性、撤销/重做） |
| 对象题注验收 `pnpm accept:object-numbering` | PASS：`verdict=PASS`，`failures=[]`（含撤销/重做、带编号副本导出） |
| 无插件环境测试 | NOT_VERIFIED：用户级插件目录存在另一份安装且属于只读保护路径，无法构造干净环境 |
| 双向编辑测试 | PASS（源码级）：`10-cross-editor-roundtrip.md`；真实第三方编辑器未启动 |
| 导出测试 | NOT_VERIFIED：宿主导出 API 不可用，见 38.4 |
| 源码保护测试 | PASS：修复与同步均只替换编号前缀，标题正文、级别、代码块、行内公式保持不变 |

### 构建与部署 SHA256

| 项目 | 路径 | SHA256 |
|---|---|---|
| Project Build | `dist/main.js` | `A1E23F8EEF90FFF29E391018AD9B0CEDF0219B4B396F4BA48282118031485F41` |
| Test Deployment | `test/vault/.typora/plugins/dist/main.js` | `A1E23F8EEF90FFF29E391018AD9B0CEDF0219B4B396F4BA48282118031485F41` |
| Actual Loaded（运行时回执） | `test/vault/.typora/inkchapter-runtime-load.json` | `A1E23F8EEF90FFF29E391018AD9B0CEDF0219B4B396F4BA48282118031485F41` |
| Actual Installed（用户级，未修改） | `C:\Users\MSIPC\.typora\community-plugins\plugins\ranzhi.inkchapter\main.js` | `2B4BA3018AEFE64A20F2E5998CE7CC8466F99BB094AAACC2331F9F34F40B7943` |

> 用户级安装目录属于规则中的只读保护路径，本次未写入；因此“实际加载”的 SHA 指向测试 Vault 的部署产物，且与构建产物完全一致。

---

## R33 最终验收门禁（逐项）

| 指标 | 实际执行场景 | 覆盖次数 | 失败次数 | 检测依据 | 结果 |
|---|---|---|---|---|---|
| VISIBLE_DUPLICATE_NUMBER_COUNT | 错误编号遮罩、修复后、收敛、模式切换、重开、去重单测 | 验收 10 条断言 + 单测 ≥6 | 0 | `invalid.visible-single`、`repair.single-visible-number`、`dedupe.no-double-prefix-in-dom` | PASS |
| VALID_SOURCE_NUMBER_REDUNDANT_PROJECTION_COUNT | 正确源码编号接管、大纲一致性 | 验收 6 条断言 | 0 | `dedupe.numbered-from-source`、`adaptive.no-projected-duplicate` | PASS |
| INVALID_SOURCE_NUMBER_SILENT_ADOPTION_COUNT | `6. 表格 C` 校验与诊断 | 验收 2 条 + 校验矩阵 11 例 | 0 | `invalid.diagnostic`、`MISMATCH/NUMBER_DEPTH_INSUFFICIENT` | PASS |
| SOURCE_MASK_PROJECTION_ILLEGAL_COMBINATION_COUNT | 遮罩与投影互斥 | 验收 3 条 + 遮罩矩阵 6 例 | 0 | `invalid.masked`、`invalid.projection`、`invalid.visible-single` | PASS |
| UNAUTHORIZED_SOURCE_MUTATION_COUNT | 仅渲染模式、错误编号保留 | 单测 2 例 + 验收 2 条 | 0 | `render mode never edits the source`、`invalid.source-preserved` | PASS |
| HEADING_BODY_MUTATION_COUNT | 同步 / 删除 / 修复 / 可移植性 | 验收 3 条 + 可移植性 8 例 | 0 | `write.titles-preserved`、`repair.body-preserved`、portability 08/09/16 | PASS |
| MARKDOWN_SYNTAX_MUTATION_COUNT | 全文档 fixture | 1 例（多断言） | 0 | 代码围栏计数、表格单元、`\tag` | PASS |
| SEMANTIC_NUMBER_PREFIX_MUTATION_COUNT | 18 个语义前缀 | 1 例（18 断言）+ 扫描器 16 例 | 0 | portability 08、scanner 测试 | PASS |
| CODE_FENCE_MUTATION_COUNT | 代码围栏 | 1 例 | 0 | 围栏数量 `=== 2`、内容逐字断言 | PASS |
| INLINE_MATH_REGRESSION_COUNT | 行内公式与公式标签 | 2 例 | 0 | `$x+y$`、`\tag{1-1}` | PASS |
| EDITOR_CURSOR_CORRUPTION_COUNT | 未采集光标偏移断言 | 0 | — | 无 | NOT_VERIFIED |
| EDITOR_SELECTION_CORRUPTION_COUNT | 未采集选区断言 | 0 | — | 无 | NOT_VERIFIED |
| STALE_PROJECTION_COMMIT_COUNT | 源码写入后缓存失效 | 单测 2 断言 + 验收 3 步 | 0 | 失效计数、`settled.projection-empty`、`reopen.projection-empty` | PASS |
| SOURCE_MODE_SWITCH_REGRESSION_COUNT | 渲染/源码模式切换 | 单测 1 例 + 验收 6 条 | 0 | `switch.*`、`mode switches never delete persisted source numbers` | PASS |
| DOCUMENT_REOPEN_REGRESSION_COUNT | 重新载入修复后源码 | 验收 4 条 | 0 | `reopen.*` | PASS |
| OUTLINE_NUMBER_MISMATCH_COUNT | 侧边栏大纲 | 验收 4 条 | 0 | `outline.sampled`、`outline.body-parity` | PASS |
| PERSISTED_NUMBER_LOSS_COUNT | 删除托管编号、模式切换、重开 | 验收 7 条 + 单测 | 0 | `remove.*`、`switch.*`、`reopen.source` | PASS |
| SIDECAR_DEPENDENT_VISIBLE_NUMBER_COUNT | 无插件标记检查与重开 | 5 个 fixture + 验收 1 条 | 0 | 无 `data-inkchapter` / `inkchapter-`，`reopen.source` | PASS |
| CROSS_EDITOR_NUMBER_LOSS_COUNT | 普通编辑器往返（源码级） | 1 例 | 0 | portability 10 | PASS（未启动真实 VS Code / Obsidian） |
| CAPTION_NUMBER_DUPLICATE_COUNT | 对象题注单测 + 对象验收 | 13 例 + 验收 PASS | 0 | `object-number-persistence-service.test.ts`、`object-numbering-acceptance-last-run.json` | PASS |
| PDF_NUMBER_LOSS_COUNT / PDF_DUPLICATE_NUMBER_COUNT | 未生成 PDF | 0 | — | 宿主无导出 API | NOT_VERIFIED |
| DOCX_HEADING_STRUCTURE_LOSS_COUNT / DOCX_DUPLICATE_NUMBER_COUNT | 未生成 DOCX | 0 | — | 宿主无导出 API | NOT_VERIFIED |
| PNG_NUMBER_LOSS_COUNT | 未生成 PNG | 0 | — | 宿主无导出 API | NOT_VERIFIED |
| HTML_PERSISTED_NUMBER_LOSS_COUNT | `exportToHTML` 探针 | 1 次（两处 API） | — | `exportFacts.html === null` | NOT_VERIFIED |
| EXPORT_PLUGIN_UI_LEAK_COUNT | 无导出产物可检 | 0 | — | 无 | NOT_VERIFIED |
| EXPORT_CODE_CONTENT_LOSS_COUNT | 无导出产物可检 | 0 | — | 无 | NOT_VERIFIED |
| DIAGNOSTIC_FALSE_POSITIVE_COUNT | 错误编号诊断与清理 | 验收 2 条 + 单测 | 0 | `invalid.no-false-positive`、`diagnostics.no-numbering-issues` | PASS |
| UNRESOLVED_DIAGNOSTIC_FALSE_NEGATIVE_COUNT | 错误编号必须报告 | 验收 1 条 + 校验矩阵 | 0 | `invalid.diagnostic` | PASS |
| ORIGINAL_FIXTURE_MUTATION_COUNT | 原始 fixture 保护 | `git status` 复核 | 0 | 已恢复被误改的受保护 fixture；仅新增 fixture 目录 | PASS |

> `NOT_VERIFIED` 与 `NOT_SUPPORTED` 项目不计入完整兼容性通过。

---

## 38.6 未完成事项（真实存在）

1. **PDF / DOCX / PNG / HTML 真实导出未验证**：Typora 1.6.7 运行时未向插件暴露可调用的导出 API（`editor.export.exportToHTML` 与 `File.export.exportToHTML` 均返回空），本环境也无法自动驱动原生导出对话框。因此没有实际导出文件、截图或文件结构检查结果。
2. **无插件 Typora 环境未建立**：用户级 `C:\Users\MSIPC\.typora\community-plugins` 存在另一份墨章安装，该路径为只读保护目录，不能卸载或修改，无法构造“完全未安装墨章”的干净 Typora。相关双环境验收标记 `NOT_VERIFIED`。
3. **光标 / 选区破坏门禁未采集**：验收覆盖撤销/重做与编辑状态切换，但没有逐条断言光标偏移与选区范围，两项为 `NOT_VERIFIED`。
4. **真实第三方编辑器未启动**：VS Code / Obsidian / GitHub / Pandoc 的往返只做了源码级模拟，未做真实应用内打开验证。
5. **外部编号引擎未验证**：Typora 主题自动编号、Pandoc `--number-sections`、Word 模板多级编号（R21）未执行；与墨章源码编号同时启用时的叠加风险尚未实测。
6. **Word 公式编号（R15.5）未验证**。
7. **导出折叠代码块、导出前统一检查清单（R17.4 / R16.2）未在真实导出流程中验证**。
8. **性能门禁未做毫秒级基准**：221 标题大文档功能正确（不重复、不丢标题），但未记录耗时阈值。
9. **`2026年研究报告` 等年份/日期前缀现在按弱候选保留且不再自动编号**：这是有意的保守策略，避免破坏语义正文；若用户确实需要给这类标题编号，需要显式同步或手动添加。

---

## 附：本次关键验证命令与结果

```text
pnpm run typecheck        → PASS
pnpm test                 → 384 files / 6495 tests PASS
pnpm build:dev            → PASS（构建并部署到测试 Vault）
pnpm accept:numbering     → PASS（真实 Typora 1.6.7，21 步全部通过）
pnpm accept:object-numbering → PASS（含带编号副本导出；HTML 宿主 API NOT_VERIFIED）
```

构建 / 部署 / 实际加载 SHA256 一致：`A1E23F8EEF90FFF29E391018AD9B0CEDF0219B4B396F4BA48282118031485F41`。
