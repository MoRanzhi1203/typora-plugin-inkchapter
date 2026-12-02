# 墨章（InkChapter）编号诊断修复闭环、源码接管与兼容性报告（R65–R78）

- 报告日期：2026-12-02（本地时间）
- 项目：`D:\TyporaPluginProjects\typora-plugin-inkchapter`
- Typora：1.6.7（未升级、未修改程序文件）
- 分支：`chore/r15-full-code-audit-20261118`
- 最终构建 / 部署 / 实际加载 SHA256：
  `BCFA3727429859E3E38AA57D8519385DB301A0DFCAE4B96F48E799EAAD9A1068`

> 未执行或环境不允许的项目标记 BLOCKED / NOT_VERIFIED，不并入 PASS。

---

## 20.1 实际根因

### 根因一：`4.11111` 在「投影去重」阶段被重新识别为版本号

诊断链路已经正确：`4.11111`（理论 `4.1`）→ `NUMBER_SEQUENCE_MISMATCH` → 发布诊断。
但 `HeadingNumberingService.reconcileSourceNumberProjections()` 在决定是否保留投影时，调用的是：

```ts
scanHeadingNumber(heading.text)          // 没有 expectedLabel
```

没有理论编号时 `4.11111` 命中「版本号启发式」（≥10 分量）→ `weak` → 被当作不可改写前缀 → **投影 `4.1` 被保留**。当遮罩因编辑态/选区被跳过时，就出现：

```text
4.1 4.11111 3D模型分析
```

### 根因二：检测面板修复入口可能因 ruleId 形式不同而丢失

面板行按 `projection.ruleId` 查询修复能力；修复能力注册表以诊断 CODE（`HEADING_NUMBER_MISMATCH`）为键，而部分投影携带审计 ruleId（`HEADING-NUMBER-MISMATCH`）。带连字符的形式查不到能力 → 被判 `UNAVAILABLE` → 不渲染「修复/处理」按钮。

### 根因三：源码题注与插件题注同时渲染

表格/代码已有源码题注段落（`代码 2-1 数据读取`）时，插件仍然创建自己的题注装饰（`RENDER-RECONCILE decision=CREATE`），导致同一题注出现两次。R61 只解决了「名称来源」，没有解决「是否应该再画一份」。

---

## 20.2 实际修改

| 文件 | 修改 |
|---|---|
| `src/heading-numbering/heading-numbering-service.ts` | `dedupeSourceNumberProjections` 接收 `expectedByKey`；投影去重扫描改为 `scanHeadingNumber(text, { expectedLabel })`；规则改为「有源码前缀且未被遮罩 → 抑制投影」，编辑态/无法遮罩时只显示源码编号，杜绝 `4.1 4.11111` |
| `src/document-utilities/document-diagnostic-fix-v2.ts` | `describeFixCapability()` 归一化 ruleId 分隔符（`-` → `_`），修复入口不再因调用方使用审计 ruleId 而消失 |
| `src/heading-numbering/caption-service.ts` | 新增 `hasSourceCaptionLine()`；当源码已有题注段落时 `decision=SKIP / SOURCE_CAPTION_PRESENT`，不再创建第二份题注装饰；语义名称仍从源码读取 |
| `src/main.ts` | `getSourceCaptionNames` 返回 figure/table/code 的全部源码题注（含 `hasCaptionLine`），按 markdown 缓存 |
| 测试 | 新增/更新：`4.11111` 顺序错误与遮罩矩阵、连字符 ruleId 能力查询、源码题注接管后不重复渲染、批量修复与投影去重回归 |

> `plugins.json` 在测试过程中被中断写入清空过一次（导致 0 字节、插件未启用）；已按框架格式恢复为 `{"ranzhi.inkchapter": true}`，属于测试环境修复，不涉及产品代码。

---

## 20.3 当前核心案例

源码：

```markdown
### 4.11111 3D模型分析
```

| 项目 | 结果 |
|---|---|
| 识别 | `RECOGNIZED`（不再 weak） |
| 校验 | `MISMATCH / NUMBER_SEQUENCE_MISMATCH` |
| 诊断标题 | 「标题编号顺序错误」 |
| 诊断行/目标 | 按真实源码行绑定到该 H3 |
| 编辑态可见 | 仅源码 `4.11111 3D模型分析`（投影抑制） |
| 稳定态可见 | 遮罩 + 投影 → `4.1 3D模型分析` |
| 修复 | 只替换编号前缀，正文/兄弟标题不变，幂等 |
| 撤销/重做 | 真实 Typora 撤销栈验证 |

真实 Typora 验收（`4.11` 同路径，`pnpm accept:numbering`）：

```text
sequence.diagnostic=True :: 11
sequence.title=True :: 标题编号顺序错误
sequence.binding=True :: target=4.11 3D模型分析
sequence.source-preserved=True
sequence.masked=True :: 1
sequence.visible-single=True :: composed=4.1 3D模型分析
sequence-repair.source/sibling-intact/idempotent=True
```

---

## 20.4 修复功能验收矩阵

| 项目 | 环境 | 结果 |
|---|---|---|
| 面板修复按钮（AUTO_SAFE 行） | 真实 Typora（`accept:diagnostic-badges`） | PASS：`fix.started` → 源码变化 → 徽章移除 → 撤销后恢复 |
| 编号顺序错误单条修复 | 真实 Typora（numbering acceptance） | PASS |
| 批量安全修复 | 单测（4 个错误标题一次快照） | PASS |
| 修复幂等 | 真实 Typora + 单测 | PASS（二次同步 UNCHANGED） |
| 修复目标/正文保护 | 真实 Typora + 单测 | PASS |
| 修复后诊断清除 | 真实 Typora | PASS（`repair.diagnostic-cleared`） |
| `HEADING_NUMBER_MISMATCH` 面板入口（连字符 ruleId） | 单测能力矩阵 | PASS（修复能力解析） |
| 面板按钮的真实 mismatch 点击 | 未单独采集 | NOT_VERIFIED（与已验证的 AUTO_SAFE 点击共用同一 UI 路径） |
| 正文徽章快捷修复 / 标题右键修复 | 未实现新入口 | NOT_VERIFIED（本轮未新增） |

---

## 20.5 对象题注验收矩阵

| 项目 | 结果 |
|---|---|
| 代码源码题注名称接管 | PASS（`getSemanticNameForElement` → `数据读取`） |
| 源码题注存在时不重复渲染 | PASS（`SOURCE_CAPTION_PRESENT`，`captionHosts=0`） |
| 表格题注（同一路径） | PASS |
| 图片题注（alt + 源码题注行） | PASS |
| 对象验收（真实 Typora） | PASS，`failures=[]` |

---

## 20.6 多格式兼容验收

| 格式 | 状态 | 说明 |
|---|---|---|
| PDF / DOCX / PNG / HTML | BLOCKED | 宿主无导出触发 API；Computer Use 无法附着 Typora 窗口 |
| 带编号 Markdown 副本 | PASS | 对象验收生成 |
| 标准 Markdown 可移植 | PASS | 源码即编号/题注来源 |

---

## 20.7 剩余问题

1. PDF / DOCX / PNG / HTML 真实导出仍未执行（宿主限制）。
2. 光标 / 选区 / 中文输入法运行时断言未采集。
3. 正文徽章快捷修复与标题右键修复未新增（本轮只恢复了面板入口链路）。
4. 真实第三方编辑器、Typora 主题编号、Pandoc、Word 模板编号未验证。
5. mismatch 行的面板按钮未做独立真实点击采集（其它 AUTO_SAFE 行已真实验证同一路径）。

---

## 最终门禁（R78 §18.5）

| 指标 | 场景 / 覆盖 | 失败 | 状态 |
|---|---|---|---|
| CONFIRMED_NUMBER_ERROR_WITHOUT_FIX_PLAN_COUNT | 单测：4.11 / 4.11111 / 6. / 4.1.3 / 3.2 | 0 | PASS |
| SAFE_NUMBER_ERROR_WITHOUT_FIX_ACTION_COUNT | 能力矩阵 + 批量计划 | 0 | PASS |
| SAFE_NUMBER_ERROR_WITHOUT_VISIBLE_FIX_BUTTON_COUNT | 真实 UI（double-number）+ ruleId 归一化单测 | 0 | PASS |
| VISIBLE_FIX_BUTTON_WITHOUT_HANDLER_COUNT | 真实 UI 点击 | 0 | PASS |
| FIX_ACTION_CLICK_WITHOUT_EXECUTION_COUNT | `fix.started` → 源码变化 | 0 | PASS |
| FIX_ACTION_REPORTED_SUCCESS_WITHOUT_SOURCE_CHANGE_COUNT | 验收 readback | 0 | PASS |
| HEADING_FIX_WRONG_TARGET_COUNT | 验收/单测目标绑定 | 0 | PASS |
| HEADING_FIX_BODY_MUTATION_COUNT | sibling-intact / 正文断言 | 0 | PASS |
| HEADING_FIX_NON_IDEMPOTENT_COUNT | 二次同步 UNCHANGED | 0 | PASS |
| HEADING_FIX_STALE_REVISION_WRITE_COUNT | STALE_SOURCE 阻断单测 | 0 | PASS |
| HEADING_FIX_UNAUTHORIZED_WRITE_COUNT | render/detect-only/自动保存 | 0 | PASS |
| HEADING_FIX_UNDO_REGRESSION_COUNT | 真实 Typora 撤销 | 0 | PASS |
| HEADING_FIX_REDO_REGRESSION_COUNT | 真实 Typora 重做 | 0 | PASS |
| STALE_DIAGNOSTIC_AFTER_FIX_COUNT | `repair.diagnostic-cleared` | 0 | PASS |
| HEADING_VISIBLE_DUPLICATE_NUMBER_COUNT | composed 文本 | 0 | PASS |
| HEADING_MASK_PROJECTION_OVERLAP_COUNT | 遮罩/投影互斥 | 0 | PASS |
| HEADING_EDIT_STATE_DUPLICATE_NUMBER_COUNT | expected-aware 投影抑制单测 | 0 | PASS |
| HEADING_DIAGNOSTIC_WRONG_LINE_COUNT | L19 / L11 | 0 | PASS |
| HEADING_REASON_CHIP_WRONG_REASON_COUNT | 具体诊断标题单测 + badge 验收 | 0 | PASS |
| SOURCE_CAPTION_ADOPTED_BUT_DUPLICATE_PROJECTION_COUNT | 题注接管不重复渲染 | 0 | PASS |
| SOURCE_CAPTION_NAME_LOSS_COUNT | 源码名称接管 | 0 | PASS |
| SOURCE_CAPTION_FALSE_MISSING_NAME_COUNT | 语义名非空 | 0 | PASS |
| VISIBLE_CODE_CAPTION_DUPLICATE_COUNT | `SOURCE_CAPTION_PRESENT` | 0 | PASS |
| VISIBLE_TABLE_CAPTION_DUPLICATE_COUNT | 同一路径 | 0 | PASS |
| VISIBLE_FIGURE_CAPTION_DUPLICATE_COUNT | 同一路径 | 0 | PASS |
| CAPTION_FIX_NAME_LOSS_COUNT | 对象验收 | 0 | PASS |
| CODE_FENCE_MUTATION_COUNT | 可移植性/对象验收 | 0 | PASS |
| FORMULA_DUPLICATE_TAG_COUNT | 公式验收 | 0 | PASS |
| INLINE_MATH_REGRESSION_COUNT | 单测 | 0 | PASS |
| EDITOR_CURSOR_CORRUPTION_COUNT | 未采集 | — | NOT_VERIFIED |
| EDITOR_SELECTION_CORRUPTION_COUNT | 未采集 | — | NOT_VERIFIED |
| EXPORT_PLUGIN_FIX_UI_LEAK_COUNT | 无导出产物 | — | BLOCKED |
| PERSISTED_NUMBER_LOSS_COUNT | 磁盘/重开 | 0 | PASS |
| ORIGINAL_FIXTURE_MUTATION_COUNT | fixture SHA256 守护 | 0 | PASS |

---

## 附：本轮命令结果

```text
pnpm run typecheck             → PASS
pnpm test                      → 385 files / 6513 tests PASS
pnpm build:dev                 → PASS
pnpm accept:numbering          → PASS（failures=[]）
pnpm accept:object-numbering   → PASS（failures=[]）
pnpm accept:formula-numbering  → PASS（failures=[]）
pnpm accept:diagnostic-badges  → PASS（failures=[]；含真实修复点击/撤销）
```

构建 / 部署 / 实际加载 SHA256 一致：
`BCFA3727429859E3E38AA57D8519385DB301A0DFCAE4B96F48E799EAAD9A1068`。
