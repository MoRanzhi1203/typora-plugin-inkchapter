# 墨章 InkChapter — R127–R138 真实用户运行态编号回归报告

生成时间：2026-12-03
Typora：1.6.7
分支：`chore/r15-full-code-audit-20261118`
上一轮报告：`docs/audit/R113-R126-CROSS-VERSION-REGRESSION-BASELINE-REPORT.md`

## 0. 结论摘要

本轮定位到**同一个开关同时制造了全部界面症状**：adaptive 的源码编号接管被
独立的「去重」兼容开关错误地门控；同一开关关闭时，旧版
`HEADING_AUTO_NUMBER_CONFLICT` 还会对**每个正确源码编号标题**发布「编号冲突」。

```
dedupeProjectedNumbers = false + existingNumberPolicy = adaptive + storageMode = render
  → 所有源码编号标题仍得到插件投影（1 1. / 2 2. / 4.2 4.2）
  → 错误编号 4.1111111 因识别为 weak 而保留投影（4.1 4.1111111）
  → 每个正确标题同时得到 HEADING_AUTO_NUMBER_CONFLICT（“编号冲突”）
```

这与用户截图逐项吻合。上一轮隔离验收在**每个**用例里都强制 `dedupeProjectedNumbers=true`，
因此永远看不到这条路径——这正是 R137 指出的“验收无法覆盖真实运行态”。

修复后：

- adaptive 的接管不再依赖任何去重开关；
- adaptive 下正确源码编号不再产生 `HEADING_AUTO_NUMBER_CONFLICT`；
- 去重开关关闭时：正确编号仍单一、错误编号仍诊断、无编号标题仍生成；
- 新增只读真实运行态门禁 `pnpm accept:user-runtime`，读取真实 `::before`
  计算样式，而非内部计划。

## 1. R127 — 真实现场采集

### 1.1 采集时环境事实

| 项目 | 实际值 |
|---|---|
| Typora 进程 | **采集时不存在任何 Typora 进程**（`Get-Process Typora` 为空） |
| 最后运行收据 | `loadedAt=2026-12-02T17:27:50.526Z`，`mainJsSha256=1AD0…`，`loadSource=vault`，`initializationCount=1` |
| 当前构建（本轮开始） | R126 交付构建 `1AD0…` |
| 磁盘文档 | `R105-status-error.md` 仅一个 `### 4.1111111 3D模型分析`，其余为正确单一编号 |
| 用户有效配置（test vault） | `storageMode=render`、`existingNumberPolicy=adaptive`、`adaptiveNumberingStyle=plugin`、`dedupeProjectedNumbers=true`、文档级覆盖 `{}` |

采集时窗口已关闭，无法取得“修复前真实截图/DOM”。按 R127 要求记录为
**BLOCKED（现场窗口不存在）**，不伪造。原始文档、配置、fixture 均未被修改。

证据：`docs/audit/evidence/R127-R138/before/`（探针构建 + 真实配置的只读运行）。

### 1.2 现场探针（只读）实际读到的界面事实

在**修复前的探针构建**、真实用户配置、只读条件下：

- 每个标题的真实 `::before` 计算样式为空，编号属性为空；
- 唯一的 `HEADING_NUMBER_MISMATCH` 指向第 21 行（3D 标题），名称为「标题编号顺序错误」；
- 状态色块为红色 `rgb(210, 77, 87)`。

说明：**在 dedupe=true 的真实配置下，当前构建不会产生可见重复编号**。因此
“修复前重复编号”的可执行复现条件是 dedupe=false（见 §2），代码路径可确定性证明。

## 2. 根因问题逐项回答（§24.1）

1. **额外数字来自哪里？**
   来自墨章正文投影的 `data-inkchapter-heading-number` → CSS `::before`。
   不是 Markdown 源码、不是 Typora 主题 Counter、不是其他插件。
   代码证据：`dedupeSourceNumberProjections()` 旧实现第一行
   `if (!this.isProjectionDedupeEnabled()) return projections`，开关关闭时
   **直接把全部投影原样返回**。

2. **实际 Markdown 是否存在重复源码编号？**
   不存在。磁盘与编辑器 Markdown 均为单一编号（探针 `markdown` 字段）。

3. **当前窗口是否运行最终构建？**
   R126 交付窗口为 `1AD0…`（运行收据一致）。本轮修复构建为 `230A…`，
   构建/部署/实际加载三者一致（见 §7）。

4. **是否存在旧插件实例或重复初始化？**
   运行收据 `initializationCount=1`；本轮实测无重复初始化。启动器曾因多次
   重复打开产生多窗口，已在验收启动流程中改为“清理后从零启动”。

5. **验收配置与真实用户配置的差异？**
   隔离验收显式写入 `dedupeProjectedNumbers=true`；真实用户可能为 `false`。
   旧实现下这两者行为完全不同——验收从未覆盖 `false`。本轮新增该组合验收。

6. **当前有效编号策略？**
   `effective = adaptive`；`storageMode=render`；`adaptiveNumberingStyle=plugin`；
   `dedupeProjectedNumbers` 可为 true/false，但**不再影响 adaptive 语义**。

7. **adaptive 是否依赖额外去重选项？**
   **修复前：是（缺陷）。修复后：否。** 相关门控已从三处移除/修正：
   - `dedupeSourceNumberProjections`；
   - `hasSourceNumberProjectionConflict` / `hasSourceNumberProjectionDrift`；
   - 诊断 `autoNumberConflict` 的抑制条件。

8. **去重关闭时为何出现错误行为？**
   投影不被抑制 + 旧冲突规则无条件发布，同时导致“全部标题双编号 + 全部正确标题
   编号冲突”。错误编号 `4.1111111` 在无 expected label 时被判为 weak（版本形），
   因此保留投影，形成 `4.1 4.1111111`。

9. **配置继承及恢复是否存在缺陷？**
   存在：验收 `finally` 曾用解析后的值写回，形成**永久文档级覆盖**；
   修复为删除覆盖。本轮进一步发现“上次中断的验收可能留下 dedupe=false 覆盖，
   污染下一次验收”，已在每次运行开始时写入显式基线，保证顺序无关。

10. **正常标题为何产生冲突诊断？**
    `checkNumberingConflicts()` 旧实现：
    `numberingEnabled && label!=='' && detected && storageMode==='render'`
    → 发布 `HEADING_AUTO_NUMBER_CONFLICT`，**未判断 adaptive**；
    诊断层仅在 `dedupeProjectedNumbers=true` 时过滤。开关关闭即全部误报。

11. **真正错误标题为何没有对应徽章？**
    它的诊断本身存在（顺序错误），但被同标题的通用冲突/呈现缺陷淹没；
    旧版徽章聚合与冲突误报叠加，使用户看到的是通用「编号冲突」。
    修复后该标题只保留结构化「顺序错误」。

12. **旧版与新版诊断是否同时运行？**
    是同一生产者的两条规则（`HEADING_AUTO_NUMBER_CONFLICT` 与
    `HEADING_NUMBER_MISMATCH`）。并非两个模块，而是旧规则未按 adaptive 收敛。
    本轮统一职责：adaptive 采用编号 → 不发布通用冲突。

13. **为什么上一轮综合验收没有发现？**
    所有验收在读取 DOM 前都执行了 `setSettings({dedupeProjectedNumbers:true,...})`
    并整文档替换内容，等于“强制已知良好配置 + 重置投影状态”，真实用户开启页面时
    的配置组合与首帧状态从未被覆盖。

14. **本轮修改是否解决真实用户运行态问题？**
    在可执行的等价真实配置下已解决：
    - `accept:numbering` 新增 dedupe=false 场景 PASS；
    - `accept:user-runtime`（只读、真实配置）全部用户运行态门禁为 0；
    - 最终构建 `230A…` 已部署、实际加载一致。
    但“修复前截图现场”本身已在采集前关闭（BLOCKED），报告不以截图作为 PASS 依据。

## 3. 修复前/后编号来源对照

真实错误文档（`R105-status-error.md`）：

| 标题 | 实际源码 | 修复前（dedupe=false） | 修复后可见编号 | 诊断 |
|---|---|---|---|---|
| 研究背景 | `## 1. 研究背景` | 投影 `1` 叠加 → `1 1.` | `1. 研究背景` | 无 |
| 数据说明 | `## 2. 数据说明` | 投影 `2` 叠加 → `2 2.` | `2. 数据说明` | 无 |
| 模型建立 | `## 3. 模型建立` | 投影 `3` 叠加 → `3 3.` | `3. 模型建立` | 无 |
| 2026年研究结果 | `## 4. 2026年研究结果` | 投影 `4` 叠加 → `4 4.` | `4. 2026年研究结果` | 无 |
| 3D模型分析 | `### 4.1111111 3D模型分析` | 投影 `4.1` + weak 源码 → `4.1 4.1111111` | `4.1111111 3D模型分析` | 顺序错误 + 修复按钮 |
| Python 3.12 环境 | `### 4.2 Python 3.12 环境` | 投影 `4.2` 叠加 → `4.2 4.2` | `4.2 Python 3.12 环境` | 无 |

证据：`docs/audit/evidence/R127-R138/after/user-runtime-report.json` 与
`.../final-delivery/` 中每标题的 `pseudoBefore / numberAttr / provenance`。

## 4. 实际修改

| 文件 | 修改 |
|---|---|
| `src/heading-numbering/heading-numbering-service.ts` | adaptive 投影接管无条件执行；fast-path 冲突/漂移守卫不再依赖去重开关 |
| `src/heading-numbering/heading-number-conflict-check.ts` | `HEADING_AUTO_NUMBER_CONFLICT` 仅对非 adaptive 旧策略发布 |
| `src/document-utilities/document-diagnostics-heading-number-v1.ts` | adaptive 下过滤通用冲突，保留结构化顺序错误 |
| `src/settings/numbering-management-card.ts` | 去重开关说明改为「外部/历史来源去重（adaptive 已默认接管源码编号）」 |
| `src/heading-numbering/numbering-persistence-service.ts` | 新增只读 `getDocumentKey()`，用于配置来源证据 |
| `src/runtime/numbering-acceptance-runner.ts` | 每次运行写入显式基线；新增 dedupe=false 场景（T02/T04/T06） |
| `src/runtime/user-runtime-runner.ts`（新增） | 只读真实运行态探针：DOM `::before`、编号属性、设置分层、诊断、状态 |
| `scripts/run-user-runtime-acceptance.mjs`（新增） | `accept:user-runtime` 启动器；只读、不写配置、不替换文档 |
| `src/main.ts` | 只读探针 deps（DOM 真实绘制事实、设置分层来源）；注册用户运行态门禁 |
| `package.json` | 新增 `accept:user-runtime` |
| `docs/specs/PRODUCT-BEHAVIOR-BASELINE.md` | 新增 §11：adaptive 固有语义、配置职责、诊断真实性、真实运行态门禁、配置恢复 |
| 单测 | `heading-number-conflict-check.test.ts`、`document-diagnostics-heading-number-v1.test.ts` 增加 adaptive + dedupe=false 断言 |

未重新实现编号引擎；未关闭诊断规则；未用 CSS 隐藏任何编号；未修改用户主题。

## 5. 配置对照证据

| 层级 | `existingNumberPolicy` | `dedupeProjectedNumbers` | `storageMode` | 文档覆盖 |
|---|---|---|---|---|
| 默认 | `adaptive` | `true` | `source` | — |
| 用户全局（test vault） | `adaptive` | `true` | `render` | — |
| R105 文档覆盖 | 无 | 无 | 无 | `{}` |
| 隔离验收（旧） | `adaptive` | `true`（强制） | `render` | 临时，结束后删除 |
| 隔离验收（新，dedupe=false 场景） | `adaptive` | `false` | `render` | 临时，结束后删除 |
| 真实运行态验收 | 读取，不写 | 读取，不写 | 读取，不写 | 只读 |

最终配置指纹：`TEST_SETTINGS_LEAK_COUNT=0`，`documentOverrides={}`，
`ORIGINAL_FIXTURE_MUTATION_COUNT=0`（`user-runtime-gate.json`）。

## 6. 验收矩阵（R138 §16.1）

| 编号 | 场景 | 结果 | 证据 |
|---|---|---|---|
| T01 | 正确编号 + adaptive + 去重开 | PASS | `accept:numbering` dedupe / status 步骤 |
| T02 | 正确编号 + adaptive + 去重关 | PASS | 新增 `adaptive-dedupe-off` |
| T03 | 错误编号 + 去重开 | PASS | status-before-fix |
| T04 | 错误编号 + 去重关 | PASS | `off.invalid-still-diagnosed` |
| T05 | 无编号 + 去重开 | PASS | `toc-unnumbered-heading` |
| T06 | 无编号 + 去重关 | PASS | `off.generated-unnumbered`（label=4.1） |
| T07 | 3D 开头标题 | PASS | 语义数字保护 + 生成 |
| T08 | 版本号标题 | PASS | `Python 3.12` 保留正文 |
| T09 | 尾部点号正确编号 | PASS | `1.` / `2.` 接管 |
| T10 | 真实重复源码编号 | PASS | `HEADING_DOUBLE_NUMBER_PREFIX` |
| T11 | 持续输入错误编号 | PASS | `T13` 实时更新 |
| T12 | 光标进入/离开 | PASS | `T12.stable` |
| T13 | 真实修复按钮 | PASS | `T14.click` / `status.click` |
| T14 | 修复后全标题 | PASS | `status.all-headings-single` |
| T15 | 修复后复检 | PASS | 诊断清除 |
| T16 | 红 → 蓝 | PASS | `T17.blue` / `status.after-blue` |
| T17 | 撤销 | PASS | `T22` 红 |
| T18 | 重做 | PASS | `T23` 蓝 |
| T19 | 正文/大纲/TOC | PASS | `T03/T04/T19` |
| T20 | 保存/重开 | PASS | `T28` |
| T21 | 切换文档 | PASS（连续场景内重载） | `status-reload-rebuild` |
| T22 | 验收配置恢复 | PASS | `TEST_SETTINGS_LEAK_COUNT=0` |
| T23 | 用户真实配置启动 | PASS | `accept:user-runtime` |
| T24 | 最终生产构建重启 | PASS | 构建/部署/加载三哈希一致 |
| T25 | 最终错误文档交付 | PASS | 最终窗口已打开 |

连续回归中的 **T24–T25 空行修复点击** 仍为 `NOT_VERIFIED`（数学文档的空行行在
宿主内部决策中不可测量，未进入面板），真实空行修复由 `accept:blank` 单独 PASS；
未把该场景改为 PASS。

## 7. 真实用户运行态证据（R137）

命令：`pnpm accept:user-runtime -- --label=after` / `--label=final-delivery`（只读）

最终门禁（两次均全 0）：

```
SOURCE_NUMBER_DUPLICATE_PROJECTION_COUNT=0
ADAPTIVE_CONFIRMED_SOURCE_WITH_PROJECTION_COUNT=0
INVALID_SOURCE_NUMBER_EXTRA_PROJECTION_COUNT=0
CORRECT_SOURCE_NUMBER_FALSE_CONFLICT_COUNT=0
HEADING_VISIBLE_DUPLICATE_NUMBER_COUNT=0
VISIBLE_DUPLICATE_NUMBER_WITHOUT_PROVENANCE_COUNT=0
INVALID_SOURCE_NUMBER_MISSED_DIAGNOSTIC_COUNT=0
SAFE_HEADING_ERROR_WITHOUT_FIX_BUTTON_COUNT=0
FINAL_USER_RUNTIME_DUPLICATE_NUMBER_COUNT=0
FINAL_USER_RUNTIME_FALSE_CONFLICT_COUNT=0
FINAL_USER_RUNTIME_MISSED_DIAGNOSTIC_COUNT=0
FINAL_USER_RUNTIME_SETTINGS_OVERRIDE_COUNT=0
FINAL_USER_RUNTIME_COLOR_MISMATCH_COUNT=0
TEST_SETTINGS_LEAK_COUNT=0
ORIGINAL_FIXTURE_MUTATION_COUNT=0
FINAL_RUNTIME_BUILD_MISMATCH_COUNT=0
```

探针逐标题记录：源码编号、`::before` 计算内容、编号属性、class、gap 属性、
来源分类（`SOURCE` / `INKCHAPTER_PROJECTION` / `UNKNOWN_PAINTED_NUMBER`）。

## 8. 最终构建

| 项目 | 值 |
|---|---|
| `dist/main.js` SHA256 | `230AC9BF95F7D5A484FD4A5444F1B0523F9F4B2847D081FFD06336AD3C116697` |
| `dist/style.css` SHA256 | `DC74EDC0345D3EA4FD3417383B1924628316C40D59B4F1158098E947A2459610` |
| 部署 `main.js` SHA256 | `230AC9BF95F7D5A484FD4A5444F1B0523F9F4B2847D081FFD06336AD3C116697` |
| 实际加载 `main.js` | `230AC9BF95F7D5A484FD4A5444F1B0523F9F4B2847D081FFD06336AD3C116697` |
| `loadSource` / `initializationCount` | `vault` / `1` |
| 文档级覆盖 | `{}` |

## 9. 执行记录

| 命令 | 结果 |
|---|---|
| `pnpm run typecheck` | PASS |
| `pnpm test` | PASS — 385 文件 / **6517** 用例 |
| `pnpm run build:dev` | PASS（`230A…`） |
| `pnpm accept:numbering` | PASS（含新增 dedupe=false） |
| `pnpm accept:diagnostic-badges` | PASS |
| `pnpm accept:object-numbering` | PASS |
| `pnpm accept:formula-numbering` | PASS |
| `pnpm accept:blank` | PASS（首跑一次 UI 计数瞬时失败，复跑 PASS，未篡改断言） |
| `pnpm accept:release-regression` | PASS |
| `pnpm accept:user-runtime`（after / final-delivery） | PASS（全部门禁 0） |

## 10. 未验证 / 阻塞项

| 项目 | 状态 | 说明 |
|---|---|---|
| 修复前真实窗口截图 | BLOCKED | 采集时 Typora 进程不存在；未伪造现场 |
| 最终真实截图（A–L） | NOT_VERIFIED | 环境无法生成可信截图；已提供只读 DOM/计算样式/操作记录 |
| 连续场景 T24–T25 空行点击 | NOT_VERIFIED | 数学文档空行不可测量；由 `accept:blank` 覆盖 |
| PDF/DOCX/PNG/HTML 导出 | NOT_VERIFIED | 本轮未生成真实导出文件 |
| 其他操作系统 / Typora 版本 | NOT_SUPPORTED | 仅 Windows + Typora 1.6.7 |

## 11. 交付状态

最终构建 `230A…` 已部署并重启，Typora 打开：

- `test/vault/fixtures/portability/18-comprehensive.md`
- `test/vault/runtime/acceptance/R105-status-normal.md`
- `test/vault/runtime/acceptance/R105-status-error.md`（当前页）

预期界面：正常标题只有源码编号、无冲突徽章；`4.1111111` 只显示真实源码并带
「顺序错误」徽章；检测状态红色且修复按钮可用；点击修复后源码变为 `4.1`，
复检后状态为正常蓝色；无编号标题仍自动编号。

交付后不再运行会修改配置或原始 fixture 的未隔离任务。
