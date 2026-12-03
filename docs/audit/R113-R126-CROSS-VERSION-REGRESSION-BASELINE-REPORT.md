# 墨章 InkChapter — R113–R126 跨版本回归修复与产品基线报告

生成时间：2026-12-02
Typora：1.6.7（未升级）
分支：`chore/r15-full-code-audit-20261118`

## 0. 最终构建与运行环境

| 项目 | 值 |
|---|---|
| 最终 `dist/main.js` SHA256 | `1AD01DDFF8DE135DA05F1BDA74DBF133A7A269B2A84E4B5D7A75560A6F935587` |
| 最终 `dist/style.css` SHA256 | `DC74EDC0345D3EA4FD3417383B1924628316C40D59B4F1158098E947A2459610` |
| 测试 Vault 部署 SHA256 | `1AD01DDFF8DE135DA05F1BDA74DBF133A7A269B2A84E4B5D7A75560A6F935587` |
| Typora 实际加载 SHA256 | `1AD01DDFF8DE135DA05F1BDA74DBF133A7A269B2A84E4B5D7A75560A6F935587` |
| `loadSource` | `vault` → `test/vault/.typora/plugins/dist` |
| 本轮验收前的已部署构建（R112） | `C449FAB439A4743C369CF85CA4EEB6520518CDEC0ABA8C2DC1A4F3943070AAE0` |
| R104 基线 Git 提交 | `8abeea7`（R51–R104）；R105–R112 在本轮开始时仍未提交 |

构建、部署、实际加载三者哈希一致；`accept:release-regression` 的
`FINAL_RUNTIME_BUILD_MISMATCH_COUNT=0`。

## 1. R113 — 跨版本差异审计

### 1.1 实际 Git 状态（只读审计）

```
git status --short  → 本轮工作区修改 + 新增验收/基线文档
git log --oneline   → 8abeea7 feat(numbering): R51-R104 …（R105–R112 未提交）
```

R105–R112 的源码改动（修复后复检、准入闸门）在工作区中保留，未被回退。

### 1.2 回归差异表

| 功能 | R104 基线 | R112（C449）实际行为 | 本轮结论 | 状态 |
|---|---|---|---|---|
| 正确源码编号接管 | 单一源码编号 | 在**当前源码 + 测试配置**下仍为单一编号（见 §2 证据） | 源码编号路径未回归；可见重复来自运行环境/测试生命周期，不是当前引擎输出 | PASS |
| 错误源码编号识别 | `4.1111111` → MISMATCH | 识别正确 | 结构化 `NUMBER_SEQUENCE_MISMATCH` → 「标题编号顺序错误」 | PASS |
| 无编号生成 | 生成理论编号 | 生成正确 | `T06` 删除 `4.1` 后生成 `4.1` | PASS |
| 结构化诊断徽章 | 具体原因 | 本轮验收中为具体原因 | 面板/正文同一映射；新增门禁 | PASS |
| 修复后复检 | 红→蓝 | 保留 R105–R112 机制 | 未删除闸门，仅增加结构就绪有限重试 | PASS |
| 正常状态颜色 | 产品要求蓝色 | 绿色 `#2f986d`（实测 `rgb(64,144,107)`） | 改为产品蓝 `#4f7cac` | PASS |
| 空行修复 | 正常 | `accept:blank` 3 项失败 | 根因修复，见 §7 | PASS |

### 1.3 真实运行环境

记录于 `test/vault/.typora/inkchapter-runtime-load.json`：`loadSource=vault`、
`initializationCount=1`、`mainJsSha256=1AD0…`。Typora 的构建只在启动时加载，
部署新构建后**必须重启**；本轮所有最终验收均在重启后的同一构建上执行。

## 2. 关于“正确源码编号重复显示”的真实结论

### 2.1 检查过的来源（逐项）

- **磁盘 Markdown**：`R105-status-error.md` / `R105-status-normal.md` 均为单一编号；
- **编辑器 Markdown**：验收运行中读取到的源码与磁盘一致，未写入重复编号；
- **插件投影**：真实 DOM 事实显示，凡是带可识别源码编号的标题，`data-inkchapter-heading-number` 均为空（不叠加投影）；
- **CSS 伪元素**：编号只在属性存在时绘制；清空属性后不残留；
- **主题 / CSS counter**：仓库无第二套编号来源；
- **配置**：全局 `existingNumberPolicy=adaptive`、`dedupeProjectedNumbers=true`、`adaptiveNumberingStyle=plugin`。

### 2.2 实际证据（真实 Typora、最终构建）

`accept:numbering` 新增并运行的断言（同内容、同配置、真实 DOM）：

```
status.dom-no-double-projection  PASS   duplicates=0
status.no-false-conflict         PASS   none
status.diagnostic-structured-title PASS 标题编号顺序错误
status-reload-rebuild            PASS  重载后接管、诊断、修复按钮仍在
status-after-fix                 PASS   全部标题单一、蓝色 rgb(79,124,172)
status-normal-fixture            PASS   正常文档：0 重复、0 编号诊断、蓝色
```

`accept:release-regression`（连续场景）：

```
T01.headings=9 / T02.body-single=PASS / T03.outline=PASS / T04.toc=PASS
T05.blue=PASS / T06~T23 全部 PASS
```

结论：**当前构建不会对 R105 文档内容产生第二套编号**。此前截图中出现的
`1 1. 研究背景` / `4.1 4.1111111` 属于运行态，而非当前引擎输出，可由以下两种
已被本轮修复的机制复现/放大：

1. **未重启的旧渲染进程**：构建产物更新但运行中的 Typora 仍持有旧 bundle/DOM；
2. **验收配置生命周期**：旧恢复逻辑把“解析后的设置值”重新写成**文档级覆盖**，
   使测试文档长期携带与用户默认不同的覆盖项；本轮改为**删除覆盖**，并增加配置指纹门禁。

同时，`heading-numbering-service.ts` 的 adaptive 接管逻辑本轮未改动；修复集中
在“重载后的语义/诊断重建”和“验收隔离”，避免把环境问题误修成引擎特例。

## 3. R114 / R124 — 测试配置污染与隔离

### 3.1 发现的污染机制

- `NumberingPersistenceService.setSettings(patch, scope='document')` 默认写**文档级覆盖**；
- 旧验收 `finally` 用 `setSettings(originalSettings)` 恢复 → 把解析值写回成新的文档级覆盖，**永久遗留**；
- 旧验收只做内存恢复，进程被终止时无磁盘级保护。

### 3.2 修复

- 新增 `withoutNumberingPersistenceDocumentOverride()`（纯函数）与
  `NumberingPersistenceService.clearDocumentOverride()` / `hasDocumentOverride()`；
- 编号验收与连续回归的 `finally` 一律**删除当前测试文档的覆盖**；
- 连续回归启动器在运行前备份 `ranzhi.inkchapter.json`，结束后比较“归一化配置指纹”，
  异常时从备份恢复，并记录 `TEST_SETTINGS_LEAK_COUNT`；
- 原始 fixture（`18-comprehensive.md`）运行前后 SHA256 对比，`ORIGINAL_FIXTURE_MUTATION_COUNT=0`；
- 运行副本 `Release-Regression-Run.md` 为独立文件，结束后恢复种子内容。

最终门禁（`release-regression-gate.json`）：

```
TEST_SETTINGS_LEAK_COUNT=0
ORIGINAL_FIXTURE_MUTATION_COUNT=0
FINAL_RUNTIME_BUILD_MISMATCH_COUNT=0
settingsFingerprintBefore == settingsFingerprintAfterRestore
protectedFixtureUnchanged=true
```

## 4. R115 — 整文档重载后的语义与编号重建

- 验收新增 `status-reload-rebuild`：同一文档 `File.reloadContent` 后，源码编号接管、
  结构化诊断、诊断行号与修复按钮全部保留（PASS）。
- 生产修复：`DocumentDiagnosticsAuthority` 在 `structuralVerified=false` 时按
  `documentKey + sourceRevision` 做**有限次（≤8）结构就绪重试**；真实结构一旦可用，
  下一次重试发布已验证快照（含合法的零诊断快照），失败则保持 DEGRADED，不伪造健康。
- 块公式文档的结构序列化器会被安全阀跳过（防止清空 `.md-math-block`）。本轮新增
  `sourceVerified` + 快照 `statusVerified`：**只影响状态色块**，规则/投影仍使用原来的
  降级路径，不改变任何编号或空行规则行为。

## 5. R116 / R117 — adaptive 接管与重复投影/误报

- adaptive 规则表（无编号生成、正确编号接管、错误编号保留并诊断、歧义保护）未改；
- 去重仍是唯一入口 `dedupeSourceNumberProjections`（正文/大纲/TOC 共用同一列表）；
- `HEADING_AUTO_NUMBER_CONFLICT` 在 `dedupeProjectedNumbers=true` 时不发布；
- 门禁：`status.dom-no-double-projection`、`status.no-false-conflict`、
  `T02.body-single`、`T09.no-false-conflict` 全部 0。

## 6. R118 / R119 — 结构化诊断与准入闸门

- `HEADING_NUMBER_MISMATCH` 的面板/正文名称由结构化原因映射：
  `NUMBER_SEQUENCE_MISMATCH → 标题编号顺序错误`（验收断言通过）；
- `DEFERRED_FIX_TRANSACTION` 仍只位于**诊断消费者准入**（`admitDiagnosticsSnapshot`），
  不参与标题编号服务；本轮 grep 与运行验证均确认编号语义/投影不被冻结；
- 修复后的权威复检与撤销/重做闭环保留。

## 7. R120 / R121 — 正常蓝色与状态闭环

- `DOCUMENT_STATUS_NORMAL_BLUE = '#4f7cac'`（产品既有 UI 强调蓝），
  `GREEN` 与“仅提示”的 `HINT` 均使用该色；
- 实际计算样式验收：`status.after-blue`、`T05.blue`、`T17.blue`、`T23.blue`
  均为 `rgb(79, 124, 172)`，不再是 `rgb(64,144,107)`；
- 锁外框、检测面板、色块消费同一 `buildDocumentStatusView` 映射；
- 修复后：RED → 复检 → 蓝色；撤销 → RED；重做 → 蓝色；`graySamples=0`。

## 8. R122 — `accept:blank` 三项失败根因与修复

失败断言原为：`stale-insert.applied`、`stale-missing.applied`、`stale-missing.no-write`。

真实原因（验收工具，不是产品写回回归）：

1. 模拟编辑的 `\n{4,}` 折叠在 **CRLF** 夹具上不匹配 → “编辑”未发生（`ALREADY_APPLIED`）；
2. `File.reloadContent` 后编辑器镜像可能滞后一帧，同步读回导致
   `STALE_SOURCE`/`READBACK_MISMATCH`，旧逻辑直接判失败。

修复：

- 折叠按 `\r?\n` 并保持夹具自身换行符；
- 验收写入改为异步有界重试（读取当前缓冲区 → 事务 → 若已落地则接受）；
- 失败详情携带真实 reason（`STALE_SOURCE`/`READBACK_MISMATCH`/`EDITOR_NOT_SETTLED`），
  不再笼统写“写回失败”；
- 产品断言（缓冲区必须等于预期）未放宽。

结果：`pnpm accept:blank` **PASS**，`stale-insert.*`、`stale-missing.*` 全绿。

## 9. R123 — 正文、大纲、TOC 与对象/公式回归

| 验收入口 | 结果 |
|---|---|
| `pnpm accept:numbering` | PASS（正文/大纲/TOC、重载、状态、撤销重做） |
| `pnpm accept:diagnostic-badges` | PASS |
| `pnpm accept:object-numbering` | PASS |
| `pnpm accept:formula-numbering` | PASS |
| `pnpm accept:blank` | PASS |
| `pnpm accept:release-regression` | PASS（连续 T01–T28；T24–T25 见 §11） |

连续场景覆盖：单一编号、结构化诊断、真实修复按钮、全文单一、蓝色、撤销/重做、
重载、保存读回、TOC 文本、代码块/公式结构保留。

## 10. R125 / R126 — 产品基线与综合门禁

- 新增 `docs/specs/PRODUCT-BEHAVIOR-BASELINE.md`（编号/诊断/状态/修复/重载/
  对象/公式/兼容性/测试隔离/变更管理）；
- 新增 `pnpm accept:release-regression`：
  - 同一最终构建、同一文档、**连续**执行 T01–T28；
  - 不创建第二套编号/诊断实现，复用编号验收的真实 deps（真实 DOM、真实面板按钮、
    Typora 原生 undo/redo）；
  - 输出 `release-regression-last-run.json` 与 `release-regression-gate.json`；
  - 可选 `--with-dedicated` 再串联五个专项入口。

## 11. 剩余问题与未验证项（如实）

| 项目 | 状态 | 说明 |
|---|---|---|
| T24–T25 连续空行修复点击 | **NOT_VERIFIED**（连续场景） | 块公式文档走精确源码降级路径，内部空行决策只在 DOM 可测量时保留该行；空行行未进入面板列表，无法在本连续文档中点击。真实修复由 `accept:blank` 用专用夹具验证为 **PASS**（同一生产入口）。未删除断言，也未伪造 PASS。 |
| 真实界面截图（A–L） | NOT_VERIFIED | 本环境无法生成可信截图；已改为可复核的运行时 JSON 证据与留在 Typora 中的测试文档，等待人工截图确认。 |
| PDF/DOCX/PNG/HTML 导出 | NOT_VERIFIED | 本轮未生成导出文件，不宣称通过。 |
| 人工视觉复核（蓝色、徽章位置） | 待用户确认 | 最终构建已部署并保持打开状态。 |
| 其他操作系统 | NOT_SUPPORTED | 仅在 Windows + Typora 1.6.7 验证。 |

## 12. 修改文件

**新增**

- `docs/specs/PRODUCT-BEHAVIOR-BASELINE.md`
- `docs/audit/R113-R126-CROSS-VERSION-REGRESSION-BASELINE-REPORT.md`
- `scripts/run-release-regression.mjs`
- `src/runtime/release-regression-runner.ts`

**主要修改**

- `src/document-utilities/document-status-indicator.ts`：正常/提示蓝色 `#4f7cac`
- `src/document-utilities/document-diagnostics-authority.ts`：结构就绪有限重试、
  `statusVerified` 快照字段
- `src/document-utilities/document-utilities-context.ts`：精确源码 status 验证位
- `src/document-utilities/document-utilities.ts`：保留事件驱动重算触发
- `src/document-utilities/document-utility-overlay-host.ts`：状态事实使用
  `statusVerified`、验收面板行/修复面板复位、当前 overlay 根查询
- `src/document-utilities/document-diagnostic-acceptance-harness-v1.ts`：CRLF 折叠、
  异步写回与失败原因
- `src/heading-numbering/numbering-persistence-settings.ts` /
  `numbering-persistence-service.ts`：文档覆盖删除与查询
- `src/runtime/numbering-acceptance-runner.ts`：R113/R115/R118/R120 断言、
  测试覆盖清理
- `src/main.ts`：验收 deps 抽取、`recheck`/`readPresence`、数学安全源码验证
- `src/document-utilities/document-diagnostics.ts` / `diagnostics-types.ts`：
  `statusVerified` 输入/快照字段
- 测试：`document-status-indicator.test.ts`、`document-hub-status-authority-v1.test.ts`
- `package.json`：`accept:release-regression`

## 13. 最终执行记录

| 命令 | 结果 |
|---|---|
| `pnpm run typecheck` | PASS（0 error） |
| `pnpm test` | PASS — 385 文件 / 6515 用例 |
| `pnpm run build:dev` | PASS，部署 SHA `1AD0…` |
| `pnpm accept:numbering` | PASS |
| `pnpm accept:diagnostic-badges` | PASS |
| `pnpm accept:object-numbering` | PASS |
| `pnpm accept:formula-numbering` | PASS |
| `pnpm accept:blank` | PASS |
| `pnpm accept:release-regression` | PASS（T24–T25 NOT_VERIFIED，见 §11） |
