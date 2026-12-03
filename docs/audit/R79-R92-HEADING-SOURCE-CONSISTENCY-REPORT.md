# 墨章 InkChapter — R79–R92 标题编号源码一致性、实时诊断与源码修复专项报告

- 报告日期：2026-12-02
- Typora：1.6.7（未升级、未修改程序目录）
- 工作区：`D:\TyporaPluginProjects\typora-plugin-inkchapter`
- 测试 Vault：`test/vault`
- 本轮最终构建 / 已安装 / 实际加载 `main.js` SHA256：
  `4EEA75509C56EFF1ABD0E23045FB3EC07B77828A24060E2FDD0FEACC010E0C9C`
- 实际加载回执：`test/vault/.typora/inkchapter-runtime-load.json`
  （`loadSource=vault`，`loadedAt=2026-12-01T18:06:48.865Z`）
- `style.css` SHA256：
  `DC74EDC0345D3EA4FD3417383B1924628316C40D59B4F1158098E947A2459610`

状态口径：PASS / FAIL / DEGRADED / BLOCKED / NOT_VERIFIED / NOT_SUPPORTED。  
**单元测试通过不等于真实 GUI 通过；本报告单独列出真实 GUI 已执行与未执行项。**

---

## 1. 实际根因

### 1.1 为什么错误编号随光标位置变化（R80/R81/§3.1）

旧实现为「错误源码编号遮罩 + 理论编号投影」：

- `heading-numbering-service.ts` 的完整刷新路径调用
  `planHeadingSourceMasks()` → `adapter.applySourceNumberMasks()` →
  对已遮罩标题保留理论编号投影；
- `HeadingDomAdapter.applySourceNumberMasks()` 中的
  `isHeadingBeingEdited()` 在标题获得焦点/选区时返回 `true`，并**主动解除遮罩**。

因此：

- 光标在标题内 → 不遮罩 → 显示源码 `4.1111111`；
- 光标离开 → 重新遮罩 → 只显示投影 `4.1`；
- 源码模式 → 永远是真实源码 `4.1111111`。

三者天然不一致，这正是用户截图中「编辑态 4.1111111 / 非编辑态 4.1」的直接原因。

### 1.2 为什么标题内容变化后诊断版本没有及时更新（R82/R83/§3.2）

`document-diagnostics-authority.ts` 的发布去重指纹旧公式为：

```text
documentKey | mode | struct | severity:code:targetIdentity(+空行计数)
```

标题编号诊断的 `targetIdentity` 为
`numbering:HEADING_NUMBER_MISMATCH:<headingIdentity>`，而
`headingIdentity` 会剥离编号前缀。用户把 `4.11` 继续改成 `4.1111111` 时：

- 诊断身份、目标身份都不变；
- `numberingBefore` / `detectedNumber` / `numberingAfter` 已变，但没有进入指纹；
- 指纹相等 → `recompute()` 提前返回 `NOOP`；
- 面板保留旧编号，正文徽章几何虽重算，但诊断内容未更新。

这与规格日志 `contentChanged=true`、`sourceRevisionChanged=false`、
`REFLOW_GEOMETRY_REBUILT_SAME_GENERATION` 的现象一致。

### 1.3 修复按钮（R84/R85/§3.3）

- 修复能力注册本身存在：
  `HEADING_NUMBER_FIX_CAPABILITIES.HEADING_NUMBER_MISMATCH = AUTO_SAFE`；
- `computeHeadingNumberDiagnosticFacts()` 会生成 `numberingLine` /
  `numberingBefore` / `numberingAfter`，`buildHeadingLineFix()` 也会生成单行替换补丁；
- 但旧诊断记录缺少 `mismatchReasons` 与显式 0 基源码行，面板行在
  `canonical-node` 定位且无行映射上下文时无法稳定显示 `Lxx`；
- 上一轮验收只覆盖了其他 `AUTO_SAFE` 诊断的按钮，没有对
  `HEADING_NUMBER_MISMATCH` 做真实按钮点击闭环，因此无法证明该行按钮可用。

本轮没有继续猜测旧构建为何缺失按钮，而是新增**真实面板 DOM 按钮点击**验收：
`clickPanelDiagnosticFixForAcceptance()` 只查找面板里真实渲染的
`.inkchapter-doc-expand__diag[data-diagnostic-id] .inkchapter-doc-expand__diag-fix`
按钮，检查可见性/禁用状态后调用 `button.click()`，不使用内部修复函数替代。

### 1.4 为什么此前验收没有发现

- 旧 `numbering-acceptance` 期望「错误编号被遮罩 + 投影 4.1」，本身把缺陷当作正确行为；
- 旧验收只采样「失焦后的稳定态」，没有对比编辑态；
- 旧验收没有验证诊断内容随连续输入变化；
- 旧验收没有点击标题编号诊断的真实面板按钮。

---

## 2. 修改内容

### 2.1 默认 adaptive 取消错误编号视觉替换（R80/R81）

文件：`src/heading-numbering/heading-numbering-service.ts`

- 完整刷新路径不再调用 `planHeadingSourceMasks()` /
  `applySourceNumberMasks()`；
- 每次完整刷新调用 `adapter.clearSourceNumberMasks()` 清理旧版本残留 span；
- `dedupeSourceNumberProjections()` / `reconcileSourceNumberProjections()`：
  **只要源码存在可靠编号（VALID 或 MISMATCH，`verified`/`structural`）→ 投影置空**；
  歧义编号（weak）保持原状；
- 不读取 activeHeading / focused / selection 决定显示哪套编号；
- 快速路径新增两项判定：
  - `hasSourceNumberProjectionConflict()`：源码新增编号但旧投影仍在 → 修复；
  - `hasSourceNumberProjectionDrift()`：源码编号被删除但缓存投影为空 → 强制完整刷新，恢复理论编号；
- 内部章节/对象编号仍使用 `numberingSnapshot` 的理论编号，图片/表格/公式不会落到错误章节。

删除：

- `src/heading-numbering/heading-number-source-mask.ts` <!-- historical-path -->
- `src/heading-numbering/heading-number-source-mask.test.ts` <!-- historical-path -->

`src/infrastructure/heading-dom-adapter.ts`：

- 删除 `applySourceNumberMasks()`、`wrapSourcePrefix()`、`isHeadingBeingEdited()`；
- 仅保留 `clearSourceNumberMasks()`（旧 span → 文本节点，绝不删除真实标题文本）。

### 2.2 诊断实时更新与去重（R82/R83）

文件：`src/document-utilities/document-diagnostics-authority.ts`

- `diagnosticFactSuffix()` 加入标题编号内容：
  `numberingLine / detectedNumber / expectedLabel / numberingBefore / numberingAfter / mismatchReasons`；
- 同时加入 `message` / `detail` 的稳定摘要；
- 诊断 ID 不变但内容变化时，指纹变化 → 真实发布，不再 `NOOP`。

文件：`src/document-utilities/document-diagnostics.ts`

- 标题编号诊断 metadata 新增：
  - `mismatchReasons`（结构化原因）；
  - `startLine` / `headingLine`（0 基真实源码行，供面板 `Lxx` 兜底）；
- 保留 `numberingLine`（1 基，供修复规划）。

### 2.3 修复资格、真实按钮与文案（R84/R85/R88）

文件：`src/heading-numbering/heading-number-validation.ts`

- 新增唯一的「结构化原因 → 用户可见名称」映射：
  - `NUMBER_MISMATCH_SHORT_LABELS`（徽章/内联 chip）
  - `NUMBER_MISMATCH_FULL_TITLES`（面板/悬浮）
  - `resolveMismatchShortLabel()` / `resolveMismatchFullTitle()`

文件：`src/document-utilities/document-diagnostic-badge-v1.ts`  
文件：`src/document-utilities/document-diagnostic-inline-presentation-v514-r5.ts`

- `HEADING_NUMBER_MISMATCH` 不再固定显示「编号不一致」；
  顺序错误显示「顺序错误」，层级不足显示「层级不足」等；
- 面板 Drawer 标题同步使用完整名称（如「标题编号顺序错误」）。

文件：`src/document-utilities/document-utility-overlay-host.ts`  
文件：`src/main.ts`

- 新增仅测试 Vault 使用的 `clickPanelDiagnosticFixForAcceptance(diagnosticId)`：
  打开/刷新文档检测面板，查找真实修复按钮，校验 `getBoundingClientRect` 与
  `display/visibility`，然后真实 `button.click()`；
- 验收诊断快照新增 `idsByCode` / `fixesByCode` / `detectedByLine` /
  `mismatchReasonsByLine`，用于证明按钮能力与实时内容。

### 2.4 运行时验收增强（R92）

文件：`src/runtime/numbering-acceptance-runner.ts`

- 错误源码编号步骤改为 R80 契约：
  - 源码 `6.` 保持可见；
  - `maskCount=0`；
  - 无投影；
  - 正文可见 `6. 表格 C`。
- `4.11` 顺序错误步骤新增：
  - 编辑态与稳定态源码文本一致性；
  - 无遮罩、无投影；
  - `fixesByCode` 中真实 `AUTO_SAFE` 修复能力与 `numberingAfter`；
- 新增 `4.11 → 4.1111111` 连续输入步骤，验证诊断 `detectedNumber` 实时更新；
- 新增真实面板按钮点击步骤：
  - `button-found / button-visible / clicked`；
  - 源码变为 `### 4.1 3D模型分析`；
  - 诊断清除；
  - 撤销恢复 `4.1111111` 与诊断；
  - 重做恢复 `4.1`；
  - 再次同步 `NO_OP`。

---

## 3. 项目测试（最终代码）

| 项目 | 结果 | 证据 |
|---|---|---|
| `pnpm run typecheck` | PASS | `tsc --noEmit -p tsconfig.json` 退出码 0 |
| `pnpm test` | PASS | 384 个测试文件 / 6510 个用例全部通过 |
| `pnpm build:dev` | PASS | 生成并安装到 `test/vault/.typora/plugins/dist` |
| `pnpm accept:numbering` | PASS | 最终构建，真实 Typora，21 个步骤，`failures=[]` |
| `pnpm accept:diagnostic-badges` | PASS | 最终构建，6 个步骤，`failures=[]` |
| `pnpm accept:object-numbering` | PASS | 最终构建，7 个步骤，`failures=[]`；重复题注 0 |
| `pnpm accept:formula-numbering` | PASS | 最终构建，28 个步骤，`failures=[]` |

真实运行时关键证据（`numbering-acceptance-last-run.json`，最终构建重跑 `verdict=PASS`）：

- `invalid-source-number`：`invalid.mask-count=0`、`invalid.projection-empty`、
  `invalid.visible-single="6. 表格 C"`；
- `sequence-error-4-11`：`sequence.focus-consistency` 通过，
  编辑态与稳定态均显示 `4.1111111 3D模型分析`，`mask=0`，无投影；
- `sequence-error-live-update`：`detectedNumber=4.1111111`，
  `NUMBER_SEQUENCE_MISMATCH`，正文同步更新；
- `sequence-error-panel-fix`：`button-found=true`、`button-visible=true`、
  `clicked=true`，源码变为 `### 4.1 3D模型分析`，诊断清除；
- `sequence-error-undo-redo`：撤销恢复 `### 4.1111111 3D模型分析` 与诊断，
  重做恢复 `### 4.1 3D模型分析`；
- `sequence-error-repair`：再次同步 `UNCHANGED`（幂等）。

---

## 4. 专项验收矩阵

| 验收项 | 实际状态 | 证据 |
|---|---|---|
| 光标进入时编号一致 | PASS | `sequence.focus-consistency`：编辑态采样=`4.1111111 3D模型分析` |
| 光标离开时编号一致 | PASS | 稳定态采样同为 `4.1111111 3D模型分析` |
| 错误编号不被遮罩 | PASS | 两套源码/序列步骤 `maskCount=0` |
| 无重复编号 | PASS | `projection-empty`，正文仅源码编号 |
| 连续编辑诊断更新 | PASS | `4.11 → 4.1111111`，`detectedByLine=4.1111111` |
| 最新错误编号准确 | PASS | `detectedNumber=4.1111111` |
| 实际源码行号准确 | PASS | 诊断 `numberingLine=11`；metadata `startLine=10`（0 基）+ 面板 `L` 转换 |
| 诊断名称具体化 | PASS | 徽章实测「格式错误」「层级不足」；4.11 为「标题编号顺序错误」 |
| 修复按钮真实可见 | PASS | `button-found=true` / `button-visible=true` |
| 实际点击修复 | PASS | `clicked=true`（真实 DOM 按钮 `click()`） |
| Markdown 源码修改 | PASS | `### 4.1 3D模型分析`，兄弟标题保留 |
| 修复后诊断清除 | PASS | `HEADING_NUMBER_MISMATCH` 行 11 消失 |
| 撤销/重做 | PASS | 撤销恢复 4.1111111 + 诊断；重做恢复 4.1 |
| 修复幂等 | PASS | 再次同步 `UNCHANGED` |
| 代码题注唯一 | PASS | 对象验收 `duplicateCaptionCount=0` |
| 图片/表格题注唯一 | PASS | 对象验收 3 图 / 2 表 / 2 代码 / 3 公式 |
| 公式编号稳定 | PASS | 公式验收 28 步，`failures=[]` |
| 真实连续截图 A–K | NOT_VERIFIED | 当前环境无法可靠附着 Typora 窗口并截图（Computer Use 不能附着该窗口）。不使用模拟图片冒充。 |
| 源码模式内直接点击修复 | NOT_VERIFIED | 已通过源码事务与模式切换验证，但「Typora Markdown 源码视图内点击面板按钮」未做独立 GUI 点击。 |
| 中文输入法组合输入 | NOT_VERIFIED | 无可靠自动化输入法组合事件；未执行。 |
| 无插件 Typora 打开 | NOT_VERIFIED | 持久化 Markdown 为显式编号（静态 PASS）；未启动隔离无插件实例做 GUI 验收。 |
| PDF/DOCX/PNG/HTML 导出 | BLOCKED | Typora 1.6.7 导出 API 不可用（`app.features.exporter` 仅 HTML 后处理器注册，无导出触发）；未生成真实导出文件，不判定 PASS。 |
| 多格式导出 UI 泄漏检查 | BLOCKED | 同上，依赖真实导出产物。 |
| 主题 CSS Counter / Pandoc / Word 外部编号兼容 | NOT_VERIFIED | 本轮未构造外部环境。 |
| 性能回归（光标移动不全文解析） | PASS（静态+运行观察） | 快速路径保留；连续编辑验收未出现异常刷新；未做大规模文档基准。 |

---

## 5. 未完成 / 受限项目（如实记录）

1. **真实连续截图**：BLOCKED / NOT_VERIFIED。无法可靠附着 Typora 1.6.7 窗口。
2. **Typora 源码视图内的真实按钮点击**：NOT_VERIFIED。已证明源码事务、模式切换与实时预览面板按钮；源码视图内点击未单独采样。
3. **中文输入法**：NOT_VERIFIED。
4. **完全未加载墨章的无插件 Typora**：NOT_VERIFIED（未启动隔离实例）。
5. **PDF/DOCX/PNG/HTML 导出**：BLOCKED（宿主导出 API 限制）。
6. **第三方主题 CSS Counter / Pandoc / Word 编号**：NOT_VERIFIED / NOT_SUPPORTED（按实际边界记录）。

---

## 6. 部署备注

- 部署目录：`test/vault/.typora/plugins/dist`
- `.typora/plugins.json` 必须为无 BOM 的 `{"ranzhi.inkchapter":true}`；
  PowerShell 5 的 `Set-Content -Encoding utf8` 会写 BOM，导致插件不加载。
- 本轮最终加载回执已确认 `mainJsSha256=4EEA...`，与项目构建一致。
- 原始 fixture `test/vault/fixtures/portability/18-comprehensive.md` 未被修改；
  所有动态修复均在 `test/vault/runtime/acceptance/` 运行副本中执行。

---

## 7. 结论

R80–R85 的核心闭环已在真实 Typora 1.6.7 中打通：

```text
真实错误源码编号 4.1111111
  → 无论光标在标题内外都显示 4.1111111
  → 实时诊断更新为 4.1111111 / 预期 4.1 / L11
  → 面板显示真实修复按钮
  → 真实点击按钮
  → Markdown 变为 4.1
  → 诊断清除
  → 撤销恢复 4.1111111 与诊断
  → 重做恢复 4.1
```

R86–R91 的对象题注、公式编号、标准 Markdown 持久化与撤销重做回归通过；
受宿主限制的导出、截图、输入法与无插件 GUI 验收未伪造，按
BLOCKED / NOT_VERIFIED 记录。
