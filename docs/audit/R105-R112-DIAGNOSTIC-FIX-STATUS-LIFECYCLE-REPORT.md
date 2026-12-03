# 墨章 InkChapter — R105–R112 修复后检测状态生命周期专项报告

- 报告日期：2026-12-02
- Typora：1.6.7（未升级、未修改程序目录）
- 工作区：`D:\TyporaPluginProjects\typora-plugin-inkchapter`

## 0. 最终构建

| 项目 | 值 |
|---|---|
| `main.js` SHA256 | `C449FAB439A4743C369CF85CA4EEB6520518CDEC0ABA8C2DC1A4F3943070AAE0` |
| `style.css` SHA256 | `DC74EDC0345D3EA4FD3417383B1924628316C40D59B4F1158098E947A2459610` |
| 加载方式 | `test/vault`，`loadSource=vault`，`initializationCount=1` |

---

## 1. 实际根因（R105）

### 1.1 修复过程中的非权威快照被提交

修复流程为：

```text
点击修复
  → applyMarkdown（整文档 reloadContent）
  → Typora 重载源码
  → 编辑事件触发诊断 recompute（非权威）
  → 修复事务自己的 env.recheck()（权威）
```

`applyMarkdown` 重载期间，`structuralVerified` 可能短暂为 `false`，或快照暂时为空。此前的消费端 admission 会接受这类中间快照：

- `structuralVerified=false` + 0 诊断 → 状态判定为 `GRAY`；
- 部分规则先恢复 → 短暂 `YELLOW`。

若修复事务结束时最后一次快照仍是 degraded/null，且没有后续事件，界面就会长期停在灰色“未检查”。这正是 `CHECKED → 修复 → UNCHECKED` 的来源。

### 1.2 修复完成时缺少对 degraded 结果的复检补偿

`confirmAndApply` 只立即调用一次 `recheck()`；`finish()` 只按诊断是否消失判断成功。若该次快照为 `structuralVerified=false`，结果仍被当作已结束，状态保持灰色。

### 1.3 零诊断快照发布

现有 authority 指纹在“1 错误 → 0 诊断”时会变化，零诊断快照可以正常发布；未发现“空诊断被丢弃”的独立缺陷。本轮用真实色块与 trace 验证了：

```text
CHECKED+1 error → 修复 → CHECKED+0 error → GREEN
```

### 1.4 为何此前验收未发现

- 上一轮只验证“诊断清除”和“Markdown 修复”，没有采样状态色块；
- 没有采集中间状态序列，无法发现 `RED→YELLOW/GRAY→GREEN` 闪烁；
- 验收未覆盖“修复后 structuralVerified 暂时为 false”的时间窗口。

---

## 2. 实际修改（R106–R110）

### 2.1 修复事务期间的快照准入（R110）

`src/document-utilities/document-utility-overlay-host.ts`

- 新增 `diagnosticAuthoritativeRecheck` 标记；
- 修复控制器 `recheck` 调用前后设置该标记；
- `admitDiagnosticsSnapshot` 新增决策：

```text
DEFERRED_FIX_TRANSACTION
reason=FIX_TRANSACTION_ACTIVE
```

修复事务 busy 期间，非权威快照一律不提交；只有事务自己的 `DIAGNOSTIC_FIX_APPLIED` 权威快照可以提交。

效果：

```text
修复前：RED → YELLOW → YELLOW → GREEN
修复后：RED → RED → RED → GREEN（graySamples=0）
```

### 2.2 修复完成后的 degraded 复检（R108/R110）

`src/document-utilities/document-diagnostic-fix-controller.ts`

- 源码写入成功后，如果快照为空或 `structuralVerified=false`，等待一帧后再次执行权威 `recheck()`；
- `finish()` 若发现 after 快照为空/degraded，最多重试 2 次权威复检，避免把“未完成检查”当作完成状态；
- 修复失败、锁定、过期目标仍保留原有效诊断，不做颜色补偿。

### 2.3 状态区分与零诊断（R107）

- 未新增平行状态系统；继续使用：
  - `deriveDiagnosticsState`（NO_ACTIVE_DOCUMENT / HAS_ISSUES / HEALTHY）
  - `resolveDocumentStatusCode`（GRAY / RED / YELLOW / HINT / GREEN）
- 新增单测：`CHECKED+空诊断=GREEN` 与 `UNCHECKED(hasProjection=false)=GRAY` 明确区分；
- 面板、色块、正文徽章继续消费同一份 admitted snapshot。

### 2.4 验收能力（R112）

`src/runtime/numbering-acceptance-runner.ts`

- 新增真实状态采样 `readStatusFacts()`：
  - `dataset.status`
  - `aria-label` 文案
  - 实际色块 `getComputedStyle(square).backgroundColor`
  - error / warning / hint 数量
- 新增状态生命周期步骤：
  - `status-before-fix`：真实 RED + 1 error + L21；
  - `status-after-fix`：真实面板按钮点击 → RED→RED→RED→GREEN，`graySamples=0`；
  - `status-undo-redo`：撤销恢复 RED + 诊断，重做恢复 GREEN；
- 采样间隔 100ms，记录真实转换序列，验证不存在灰色未检查闪烁。

---

## 3. 实际状态转换结果

| 场景 | 修复前 | 修复后实际 | 验收状态 |
|---|---|---|---|
| 唯一编号错误修复 | `RED`（error=1） | `GREEN`（error=0/warning=0，文案“未发现问题”） | PASS |
| 中间状态序列 | `RED` | `RED > RED > RED > GREEN`，graySamples=0 | PASS |
| 撤销修复 | `GREEN` | `RED`（error≥1，诊断恢复） | PASS |
| 重做修复 | `RED` | `GREEN` | PASS |
| 部分错误修复 | — | 未构造 | NOT_VERIFIED |
| 错误修复后仅剩警告 | — | 未构造 | NOT_VERIFIED |
| 唯一警告修复 | — | 未构造 | NOT_VERIFIED |
| 批量修复 | — | 未构造 | NOT_VERIFIED |
| 修复失败 | — | 未构造 | NOT_VERIFIED |
| 面板重新打开 | — | 未构造 | NOT_VERIFIED |
| 手动检测模式 | — | 当前产品无独立手动检测开关 | NOT_SUPPORTED |

真实证据（`numbering-acceptance-last-run.json`，`verdict=PASS`）：

```text
status-before-fix:
  code=RED
  text=文档检测：存在错误（错误 1 / 警告 0 / 提示 0）
  backgroundColor=rgb(199, 83, 94)
  line=21

status-after-fix:
  click={found:true, visible:true, clicked:true}
  code=GREEN
  text=文档检测：未发现问题（错误 0 / 警告 0 / 提示 0）
  backgroundColor=rgb(64, 144, 107)
  graySamples=0
  trace=RED>RED>RED>GREEN

status-undo-redo:
  undo: RED + HEADING_NUMBER_MISMATCH 恢复
  redo: GREEN
```

---

## 4. 测试与命令结果

| 命令 | 结果 |
|---|---|
| `pnpm run typecheck` | PASS |
| `pnpm test` | **385 文件 / 6515 用例 PASS** |
| `pnpm build:dev` | PASS |
| `pnpm accept:numbering` | PASS（含真实状态色块、按钮点击、trace） |
| `pnpm accept:diagnostic-badges` | PASS |
| `pnpm accept:object-numbering` | PASS |
| `pnpm accept:formula-numbering` | PASS |
| `pnpm accept:blank` | **FAIL**：3 个 stale 模拟编辑断言（缓冲区写回校验） |

`accept:blank` 失败项：

```text
stale-insert.applied
stale-missing.applied
stale-missing.no-write
```

这三项位于验收工具的“模拟编辑写回”准备段，与本次修复事务准入/颜色状态无直接调用关系；未在本轮修改该工具。按真实结果记录为 FAIL / 未验证，不冒充 PASS。

---

## 5. 修复类型回归（R111）

| 修复类型 | 结果 | 证据 |
|---|---|---|
| 标题编号修复 | PASS | 真实面板按钮 + RED→GREEN |
| 重复编号前缀修复 | PASS | `accept:diagnostic-badges` 单项修复、撤销后恢复 |
| 标题编号撤销/重做 | PASS | 状态与诊断同步恢复 |
| 多余空行修复 | FAIL（验收工具写回段） | `accept:blank` 3 项断言 |
| 文末空行修复 | NOT_VERIFIED | 未单独构造 |
| 图片/表格/代码编号修复 | NOT_VERIFIED | 未单独构造 |
| 批量安全修复 | NOT_VERIFIED | 未单独构造 |

---

## 6. 其他兼容性

| 项目 | 状态 | 证据 |
|---|---|---|
| 无源码编号标题自动编号 | PASS | TOC/正文编号验收 |
| 已正确编号接管 | PASS | numbering acceptance |
| 错误编号真实显示与修复 | PASS | 真实面板按钮 |
| 正文/大纲/TOC 一致 | PASS | R93–R104 + 本轮回归 |
| 图片/表格/代码题注唯一 | PASS | `accept:object-numbering` |
| 公式编号 | PASS | `accept:formula-numbering` |
| 原生撤销重做 | PASS | 状态 RED/GREEN 恢复 |
| 文档锁定 | PASS（既有测试） | 未改锁定逻辑 |
| 源码模式内修复 | NOT_VERIFIED | 宿主限制，未单独采样 |
| 中文输入法 | NOT_VERIFIED | 未执行 |
| 无插件 Typora | NOT_VERIFIED | 未启动隔离实例 |
| PDF/DOCX/PNG/HTML 导出 | BLOCKED | 宿主导出 API 不可用 |
| 真实连续截图 | NOT_VERIFIED | 无法稳定附着 Typora 窗口 |

---

## 7. 结论

修复后检测状态异常的核心来源已修复：

```text
修复事务期间只允许权威复检快照提交
+ 源码写入后 degraded 快照的一帧/有限次权威复检
= 不再出现 RED → GRAY(未检查) → GREEN
```

真实运行中唯一编号错误修复已达到：

```text
RED(错误 1) → 点击真实修复按钮 → 源码 4.1 → RED(保持) → GREEN(错误 0/警告 0)
```

零诊断快照能够发布并显示“未发现问题”，撤销/重做可恢复红色/绿色状态。

空白行验收工具的 3 项模拟编辑写回断言仍 FAIL，其他未构造场景按 NOT_VERIFIED 记录，未夸大验收结果。
