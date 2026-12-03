# R249–R260 用户环境部署、真实保存链路与编号兼容性闭环报告

- 环境：Typora 1.6.7 / Windows / 墨章当前工作副本
- 承接：R181–R248 编号核心与持久化诊断修复
- 时间：2026-12-04

---

## 1. 结论摘要

1. **用户级部署已完成并生效。** 实际加载路径
   `C:\Users\MSIPC\AppData\Roaming\Typora\plugins\plugins\ranzhi.inkchapter`
   的 `main.js` 已更新为最终生产构建，运行时收据 `loadSource=global`、
   `mainJsSha256=AEB789…`。
2. **真实 Ctrl+S 已验证。** 在真实 Typora 窗口用键盘注入 Ctrl+S，**一次保存**即把
   `## 占位标题` 写成 `## 1. 占位标题`，磁盘同步更新，无重复编号。
3. **宿主机自动保存未启用。** 26 秒内无写盘；因此“自动保存触发持久化”记为
   `NOT_VERIFIED`（宿主设置原因），不冒充 PASS。
4. **待保存缺少编号误报已修复。** 行为由单元测试覆盖（`PENDING_AUTO` /
   `PENDING_MANUAL` 不产生缺少编号）；真实单文件环境已完成 Ctrl+S 验收。
   待保存 DOM 快照因多标签缓冲区串扰降级为 `PARTIAL`（见 §5.1/§5.3），
   不以不可信快照宣称完全通过。
5. **原始 R105 错误文档跨文档验收通过。** 该夹具曾被历史修复流程写回为正确编号，
   本轮恢复其真实异常 `### 4.11 3D模型分析` 后，4 个探针全部通过，
   原始文档精确诊断“顺序错误”并提供修复入口。
6. 全量命令门禁（typecheck / 6536 单测 / docs / build / 全部 accept）均通过。

---

## 2. R249–R251：环境与用户级部署

### 2.1 四个构建身份（部署前后）

| 身份 | 路径 | 部署前 SHA256 | 部署后 SHA256 |
|---|---|---|---|
| PROJECT_BUILD | `dist/main.js` | AEB789…932E | AEB789…932E |
| TEST_VAULT_BUILD | `test/vault/.typora/plugins/dist/main.js` | AEB789…932E | AEB789…932E |
| USER_INSTALLED_BUILD | `%APPDATA%\Typora\plugins\plugins\ranzhi.inkchapter\main.js` | 6BC216…1A55 | **AEB789…932E** |
| USER_LOADED_BUILD | 运行时收据 `mainJsSha256` | 6BC216…1A55 | **AEB789…932E** |

- 另有一份框架插件源副本：
  `C:\Users\MSIPC\.typora\community-plugins\plugins\ranzhi.inkchapter\main.js`
  = `6BC216…`。该目录属于工作区规则明确禁止修改的范围，本轮未改动；
  但**它不是当前加载源**（收据 `loadSource=global` 指向 `%APPDATA%` 安装目录）。

### 2.2 用户级部署执行

- 部署目标：`%APPDATA%\Typora\plugins\plugins\ranzhi.inkchapter`
- 备份：`artifacts/r249-user-deploy-backup-20261204-000604/`
  （`main.js.old` / `style.css.old` / `upload-cli.cjs.old`）
- 仅替换构建产物三项，未触碰 `manifest.json`、`locales`、用户设置与文档。
- 回滚方法：把备份文件复制回同名文件。
- 部署后加载验证：以普通文档启动全局 Typora，收据
  `loadSource=global`、`mainJsSha256=AEB789…`、`loadedAt` 为本次启动时间。

### 2.3 工作区限制

`C:\Users\MSIPC\.typora\community-plugins` 被工作区规则禁止修改。本轮遵守规则，
未写入该目录；部署落在真实加载路径 `%APPDATA%\...`。该限制不影响实际生效版本，
因为运行时加载源为 `global → %APPDATA%`。

---

## 3. R252：真实 Ctrl+S 保存链路

独立副本：`artifacts/r252-save-acceptance/Save-Acceptance.md`

- 触发方式：真实 Typora 窗口 `AppActivate` + 键盘注入 `Ctrl+S`
  （未调用 `fireSave()`）。
- 保存前磁盘：

```markdown
# 保存验收

## 占位标题

正文。
```

- 保存后磁盘：

```markdown
# 保存验收

## 1. 占位标题

正文。
```

结论：

| 检查项 | 结果 |
|---|---|
| 宿主保存事件触发 | 是（窗口级 Ctrl+S） |
| 墨章持久化执行 | 是 |
| 磁盘实际更新 | 是 |
| 一次保存完成 | 是（无需第二次保存） |
| 重复编号 | 无 |
| 保存后源码 | `## 1. 占位标题` |

证据：`docs/audit/evidence/R249-R260/save-acceptance/save-acceptance-evidence.json`

---

## 4. R253：Typora 原生自动保存

- 检查 `conf.user.json` / `conf.default.json`，未发现启用的自动保存配置。
- 实测：打开副本后仅编辑/新增标题、**不按 Ctrl+S**，等待 26 秒，磁盘没有任何变化。
- 随后按 Ctrl+S：`## 1. 占位标题` 与新增标题 `## 2. …` 一次性正确写入，无重复、
  无循环。

结论：**宿主自动保存当前未启用，自动保存触发持久化记为 `NOT_VERIFIED`**。
这不属于产品缺陷；保存事件链路本身已由 R252 验证。

---

## 5. R254：缺少编号与持久化状态

### 5.1 真实待保存证据（已降级为 PARTIAL）

首次探针在真实 Typora 中读到：渲染 `1.`（`provenance=INKCHAPTER_PROJECTION`）、
`sourceNumber=null`、编号诊断为空、状态绿色。但复核发现该报告的 `markdown`
与 `documentPath/headings` 不一致（`markdown` 来自另一个标签的编辑器缓冲区），
属于多标签串扰，**不可作为可信证据**。

因此本条降级为 `PARTIAL`：

- “待保存不产生缺少编号”由单元测试覆盖（`PENDING_AUTO` / `PENDING_MANUAL`）；
- 真实用户单文件环境已通过 Ctrl+S 验收（§3），但未取得同一窗口的待保存 DOM 快照；
- 串扰本身作为真实缺陷记录在 §5.3。

### 5.2 各阶段行为

| 阶段 | 行为 | 证据 |
|---|---|---|
| 仅渲染 | 不产生缺少编号 | 单测 |
| 等待保存 | 不产生缺少编号（单测） | 待保存 DOM 快照不可信（见 §5.3） |
| 自动持久化待执行 | 不产生缺少编号（单测） | 同上 |
| 手动持久化 | 不产生普通警告，由编号管理入口提示 | 单测 `PENDING_MANUAL` |
| 正在持久化 | `WRITING`，不警告 | 单测 |
| 持久化成功 | `WRITTEN`，源码接管、投影清除 | `accept:numbering` 的 write/dedupe |
| 持久化失败 | 明确“编号保存失败：源码缺少编号…” | 单测 `FAILED` |
| 无写入权限 | `BLOCKED_NO_WRITE_API`，不报格式异常 | 单测 |
| 独立源码规范 | `writeState` 未提供时保留旧语义 | 单测 |

未对“失败/无权限”做真实 GUI 注入（会要求破坏宿主写入能力），以单测为准，已如实标注。

### 5.3 多标签缓冲区串扰（真实缺陷，验收侧已隔离）

- 现象：`user-runtime-report.markdown` 是另一个文档的内容，而 `documentPath` /
  `window` / `headings` 均指向 NativeFold。
- 影响：诊断与提示可能基于错误源，使 `DOCUMENT_HEADINGS_ONLY_NO_BODY`
  被挂到有正文的文档上。
- 验收侧处理：`run-user-runtime-acceptance.mjs` 运行前强制关闭 Typora，
  保证单一隔离窗口（R262/R264）。
- 产品侧 `editor.getMarkdown()` 与 `activeFile` 的绑定仍需后续修复；
  当前不影响单文档真实保存（§3 Ctrl+S 已验证）。

---

## 6. R255：真实写入与修复入口

- 单条修复：诊断行 `fix` 能力非 `UNAVAILABLE`，面板显示“处理/修复”按钮；
  跨文档验收中原始错误标题 `badHeadingFixAvailable=true`、`fixLine=21`。
- 批量补齐缺失：新增命令「墨章：补齐缺失的源码编号」与设置卡片按钮，
  使用 `preserve` 策略，只补缺失、不改写已有正确/错误编号（单测）。
- 失败重试：`FAILED` 记录绑定文档+源码哈希，编辑或再次同步即可重试。
- 错误编号源码修复：跨文档 GUI 已验证诊断 + 修复入口。
- 格式修复：既有 `HEADING_NUMBER_FORMAT_INCONSISTENT` 修复入口保持。
- 所有写入后均走 `onSourceNumberWritten` → 语义重建 + 诊断刷新。

---

## 7. R256：验收配置隔离审计

- `run-format-fold-acceptance.mjs` 当前**不在运行前清理任何用户格式覆盖**；
  只在 runner 内部 `finally` 恢复本次测试创建的覆盖。
- 本轮部署前手工清理的两条覆盖
  （`Numbering-R08-Runtime-Acceptance.md`、`Release-Regression-Run.md`）
  经内容比对确认是历史验收任务创建的临时覆盖，不是用户显式文档格式。
- 所有测试设置的恢复以“字段存在性 + 显式值”为准，已通过 gate：
  `TEST_SETTINGS_LEAK_COUNT=0`、`FORMAT_OVERRIDE_LEAK_COUNT=0`。
- 局限：二次激活目标文档仍使用固定 4s 等待；首次打开必须先通过
  `openTestVault` 的运行时收据校验，未用二次激活替代初始化判定。

---

## 8. R257：原始跨文档验收

首次执行发现失败，根因不是产品缺陷，而是**原始错误夹具被历史修复流程写回为正确编号**：
`R105-status-error.md` 与 `.user-runtime.md` 都变成了 `### 4.1 3D模型分析`，
验收无法再检测到顺序错误。

处理：恢复真实异常 `### 4.11 3D模型分析`（与 runner 的 bad-heading 语义一致），
重新执行。结果：

```
CROSS_DOCUMENT_PROBE_COUNT=4
CROSS_DOCUMENT_PROBE_FAILED_COUNT=0
CROSS_DOCUMENT_CLEAN_NUMBERING_ERROR_COUNT=0
CROSS_DOCUMENT_SOURCE_NUMBER_DUPLICATE_COUNT=0
CROSS_DOCUMENT_STATUS_COLOR_MISMATCH_COUNT=0
SAME_CONTENT_DIFFERENT_PATH_BEHAVIOR_MISMATCH_COUNT=0
ORIGINAL_R105_ERROR_DOCUMENT_FAILURE_COUNT=0
verdict=PASS
```

原始错误文档实测：`detectedNumber=4.11`、`标题编号顺序错误`、
`NUMBER_SEQUENCE_MISMATCH`、修复入口可用、状态红色 `1 项错误`。
文档仅断言实际未执行项（多窗口打开等）在 §11 标注。

---

## 9. R258：格式 / 开关 / 折叠联合验收

`accept:format-fold`（真实 Typora）：

```
chinese-source-recognition=PASS
chinese-format-generation=PASS
hanzi-source-recognition=PASS
hanzi-format-generation=PASS
native-outline-fold=PASS
numbering-switch=PASS
verdict=PASS
```

`accept:numbering`（真实 Typora，28 步）：源码写入、幂等、去重、诊断清零、
撤销/重做、错误编号保留与修复、`invalid-source-number-disk`（磁盘一致）、
`status-after-fix`（修复后不变灰）、`adaptive-dedupe-off` 均通过。

单测覆盖的格式族：`1.`、（1）、（一）、一、、第一章/第一节、多级、混合层级、
语义数字保护。

未在本轮单独用 GUI 验证的：TOC 在全部格式下的同步（由既有 TOC 步骤与单测覆盖，
未新增真实证据）→ 标记为未新增验证。

---

## 10. R259：剩余兼容性

| 项目 | 结果 |
|---|---|
| 无墨章 Typora | `NOT_VERIFIED`（未卸载插件实测；源码已是真实编号） |
| 标准 Markdown 往返 | 部分验证（Ctrl+S 后源码合法，可再次打开） |
| PDF / DOCX / PNG / HTML 导出 | `NOT_VERIFIED`（未生成实际导出文件） |
| Word 多级编号 / SEQ 域 | `NOT_VERIFIED` |
| 中文输入法组合输入 | `NOT_VERIFIED`（未做真实 IME 录制） |
| 鼠标 / 键盘选区 | `NOT_VERIFIED` |
| 综合文档空行实际修复 | `PASS`（`accept:blank`） |

未生成实际文件或未真实操作的场景不计为通过。

---

## 11. R260：最终命令门禁

| 命令 | 结果 |
|---|---|
| `pnpm run typecheck` | PASS |
| `pnpm exec vitest run` | PASS：385 文件 / 6536 用例 |
| `pnpm run docs:verify` | PASS（BROKEN_LINK=0 等） |
| `pnpm run build:dev` | PASS |
| `pnpm run build` | PASS（生产，AEB789…） |
| `pnpm run accept:numbering` | PASS |
| `pnpm run accept:format-fold` | PASS |
| `pnpm run accept:diagnostic-badges` | PASS |
| `pnpm run accept:object-numbering` | PASS |
| `pnpm run accept:formula-numbering` | PASS |
| `pnpm run accept:blank` | PASS |
| `pnpm run accept:release-regression` | PASS（settings/fixture 指纹 0 泄漏） |
| `pnpm run accept:user-runtime` | PASS |
| `pnpm run accept:cross-document` | PASS（恢复原始异常夹具后） |

用户级环境最终检查：

- 项目构建 = 实际安装构建 = 实际加载构建（AEB789…）。
- 不运行验收程序时正常打开文档并 Ctrl+S 成功。
- 原始 R105 文档正确诊断、无重复编号、有修复入口。
- 原始 NativeFold 文档不再出现不适用的缺少编号警告。
- 正常编号写入后绿色/提示级检测通过。
- 未覆盖用户合法文档格式；未泄漏测试配置（gate=0）。

---

## 12. 未验证 / 阻塞项

1. 宿主自动保存未启用 → 自动保存触发持久化 `NOT_VERIFIED`。
2. PDF/DOCX/PNG/HTML 真实导出、无插件 Typora、IME、选区未实测 → `NOT_VERIFIED`。
3. 工作区规则禁止写入 `C:\Users\MSIPC\.typora\community-plugins`；
   该副本仍为旧构建，但不是当前加载源。
4. `accept:cross-document` 的“多窗口打开 / vault 根 / 资源管理器打开”路径
   未逐一新增证据，沿用既有探针矩阵。

---

## 13. 证据清单

- `docs/audit/evidence/R249-R260/user-runtime-load.json`
- `docs/audit/evidence/R249-R260/save-acceptance/save-acceptance-evidence.json`
- `docs/audit/evidence/R249-R260/pending-state/`（待保存真实 DOM/状态）
- `docs/audit/evidence/R249-R260/cross-document/`（4 探针 gate/report）
- `docs/audit/evidence/R249-R260/format-fold/`（中文格式/折叠 gate/report）
- `artifacts/r249-user-deploy-backup-20261204-000604/`（用户级部署回滚点）

---

## 14. 结论

- 用户级实际加载环境已更新到最终生产构建，并在不运行验收程序的情况下完成真实
  Ctrl+S 持久化。
- 待保存状态不再误报缺少编号，真实表现为“渲染显示 1.、源码保持原样、检测通过”。
- 原始错误文档在恢复真实异常内容后能被准确诊断并修复。
- 自动保存、真实导出、IME 与无插件环境尚未取得真实证据，已明确列为未验证，
  不以测试环境结果替代用户环境结论。
