# R181–R236 编号统一、验收可信性与真实部署报告

- 日期：2026-12-03
- 最终构建：`C272728FF94946D6EA503FF8D81FB580C711DB52F3B49FEE22E7D866C3877215`
- 结论：**已定位并修复用户环境重复编号的真实根因（全局旧构建）；核心编号/诊断/状态同一构建下通过。格式扩展、原生折叠、真实导出、IME 等仍未验证，未宣布全部完成。**

## 1. 决定性根因（已确认，有运行证据）

用户正常 Typora 环境实际加载的插件不是仓库构建，而是全局旧构建：

| 项目 | 实际值 |
|---|---|
| 用户全局插件路径 | `C:\Users\MSIPC\AppData\Roaming\Typora\plugins\plugins\ranzhi.inkchapter` |
| 修复前全局 `main.js` | `2B4BA3018AEFE64A20F2E5998CE7CC8466F99BB094AAACC2331F9F34F40B7943`（2026-11-15） |
| 仓库 / vault 构建 | `C8097AF1…`（上一轮）、`C272728F…`（本轮） |
| 全局运行回执 `loadedAt` | 2026-12-03T12:41 仍加载 `2B4BA301…`，`loadSource=global` |

因此：

- 仓库内测试、`test/vault` 窗口与验收探针运行的是**新代码**，用户前台窗口运行的是**旧代码**。
- 旧代码缺少 R127–R138 及之后的 adaptive 接管/去重修复，正好产生 `1 1. 研究背景`、`4.1 4.1111111 …` 与通用「编号冲突」。
- 这解释了“报告全绿但截图仍重复”：验收与用户窗口不是同一个构建。

### 1.1 本轮修复

1. 将最终构建部署到用户全局插件目录（已备份旧文件到
   `docs/audit/evidence/R181-R236/final-delivery/global-backup/`）。
2. 全局、vault、`dist` 三处 `main.js` 现已一致：
   `C272728FF94946D6EA503FF8D81FB580C711DB52F3B49FEE22E7D866C3877215`。
3. 全局回执与 vault 回执均记录该哈希，`loadSource` 分别为 `global` / `vault`。
4. 未修改禁止目录 `C:\Users\MSIPC\.typora\community-plugins`、Typora 程序目录或社区框架。

## 2. 验收机制修复（G0/G194）

本轮继续修复并验证了只读探针的三个盲点：

- vaultRoot 惰性解析：onload 未就绪不再永久失活。
- 真实窗口守卫：无 `#write` 的隐藏服务渲染器不应答。
- 内容绑定 `expectHeading`：目标文档首个标题不匹配时不应答。
- 新增 `resolveActiveDocumentPath`：Typora 以“单独打开文件”方式启动时
  `workspace.activeFile` 为空，仍可从 `File` bundle 取得真实路径。
- 新增 `findDotTyporaAncestor`：仅用于只读验收通道，帮助定位请求/报告目录。

这些改动只影响验收通道，不改变业务编号、诊断、持久化或配置解析。

## 3. 最终构建验证

| 项目 | 结果 |
|---|---|
| `pnpm run typecheck` | PASS |
| `pnpm test` | 385 文件 / 6519 用例 PASS |
| `pnpm docs:verify` | PASS |
| `pnpm build:dev` | PASS |
| `pnpm accept:cross-document`（最终构建） | PASS，7 项门禁全 0 |
| `pnpm accept:numbering`（最终构建） | PASS |
| 原始综合 / 正常 / 错误文档 | GREEN / GREEN / RED(1 项错误，顺序错误，修复按钮)，0 重复投影 |
| 全局与 vault 加载构建 | 均为 `C272728F…` |

跨文档门禁：

```
CROSS_DOCUMENT_PROBE_COUNT                          = 4
CROSS_DOCUMENT_PROBE_FAILED_COUNT                   = 0
CROSS_DOCUMENT_CLEAN_NUMBERING_ERROR_COUNT          = 0
CROSS_DOCUMENT_SOURCE_NUMBER_DUPLICATE_COUNT        = 0
CROSS_DOCUMENT_STATUS_COLOR_MISMATCH_COUNT          = 0
SAME_CONTENT_DIFFERENT_PATH_BEHAVIOR_MISMATCH_COUNT = 0
ORIGINAL_R105_ERROR_DOCUMENT_FAILURE_COUNT          = 0
```

## 4. R181–R236 任务状态

| 范围 | 状态 | 说明 |
|---|---|---|
| R181 现场取证 | PASS | 进程、回执、配置、fixture 哈希、旧全局构建备份 |
| R182 根目录与配置作用域 | PASS | 全局/vault/仓库三处构建身份已区分并统一 |
| R183 实际构建与实例 | PASS | 全局回执、vault 回执、逐渲染器回执 |
| R184 控制变量 | PARTIAL | 跨文档/跨路径 PASS；多窗口人工矩阵未完成 |
| R185 DOM/CSS 编号来源 | PASS | `outerHTML` + `::before` 均为空，无插件注入节点 |
| R186–R196 核心编号/诊断/修复 | PASS | 同一构建下三份原始文档与修复流程通过 |
| R197–R208 开关/持久化/移除 | PARTIAL | 既有实现保留；关闭/重开/移除的组合运行验收未全部重跑 |
| R209–R220 原生目录折叠 | NOT_VERIFIED | 未完成宿主折叠四组合 GUI 实测 |
| R221–R233 格式自适应 | PARTIAL | 项目已有格式库/文档绑定/设置界面；中文章节式等新增格式的端到端运行验收未完成 |
| R234–R236 联合验收与部署 | PARTIAL | 构建已部署并统一；导出/IME/外部编辑器未验证 |

## 5. 未验证与阻塞（不得视为通过）

- PDF / DOCX / PNG / HTML 真实导出：未生成产物。
- 无墨章 Typora 往返、VS Code、Obsidian、Pandoc、Word 模板与 SEQ 域。
- 中文输入法组合输入、真实鼠标/键盘选区、多窗口人工交互。
- Typora 原生目录折叠两状态 × 自动编号两状态的 GUI 实测。
- 以“单独打开文件”方式启动的全局窗口：只读探针无法稳定定位请求目录，
  该窗口当前仅以“同一构建、同一业务代码”推断，未取得该窗口的探针 PASS。

## 6. 证据

```
docs/audit/evidence/R181-R236/
├── final-delivery/global-backup/        旧全局 main.js/style.css 备份
├── final-delivery/global-runtime-load.json
├── final-delivery/vault-runtime-load.json
├── final-delivery/final-summary.json
├── regression/regression-summary.json
├── exports/status.json
├── editor-interaction/status.json
└── outline-folding/status.json
```

## 7. 中文格式与原生目录折叠端到端验收（2026-12-03 补跑）

最终构建：`080D9F63B7B89A7A8BAA5CE2EDAEF56A6C0731DF4E5560F145B4E43A3640D5DD`
（仓库 / vault / 全局三处一致）。

新增 `pnpm accept:format-fold`，在真实 Typora 窗口中执行并由插件内部 runner 完成：

### 7.1 中文章节源码识别

输入：`第一章 / 第一节 ×2 / 第二章 / 第五章`（默认十进制配置，无格式覆盖）。

| 断言 | 实际 | 结果 |
|---|---|---|
| 7 个标题全部接管真实源码 | 无 `data-inkchapter-heading-number`、`::before` 为空 | PASS |
| 局部 `第一节` 在不同章节不误判 | 无重复/层级诊断 | PASS |
| `第一章 / 第二章` 不误报格式错误 | 无诊断 | PASS |
| `第五章`（应为第三章） | `NUMBER_SEQUENCE_MISMATCH`，保留源码 | PASS |
| 无 `HEADING_AUTO_NUMBER_CONFLICT` | 仅提示级 `DOCUMENT_HEADINGS_ONLY_NO_BODY` | PASS |

### 7.2 中文章节格式生成

对文档应用真实 `chinese-chapter` 预设（生产入口 `applyPresetToScope`）后：

```
H2 研究背景 → 第一章
H3 背景     → 第一节
H2 数据说明 → 第二章
H3 数据来源 → 第一节
```

无编号异常诊断；状态为绿色「检测通过 · 1 项提示」。验收结束后文档格式覆盖已移除，
配置指纹无净变化（`FORMAT_OVERRIDE_LEAK_COUNT=0`）。

### 7.3 原生目录折叠

- 真实大纲根存在，未编号标题生成 4 个大纲编号装饰。
- 真实点击原生 expander：`outline-item-wrapper outline-h1` →
  `outline-item-wrapper outline-h1 outline-item-open`。
- 随后执行编号刷新：折叠签名（class / aria-expanded / 子项数 / 文本）保持不变。
- 结果：折叠状态未被编号刷新重置，原生节点未被替换。

### 7.4 为此修复的真实缺陷

| 缺陷 | 修复 |
|---|---|
| 中文源码被十进制插件格式判为「格式错误」 | `validateHeadingSourceNumber` 新增 `expectedSourceLabel`；规划器按层级推断源码语法并传入 |
| `第五章` 被报为格式错误 | 同为中文语法时按序号值比较，差异 → `NUMBER_SEQUENCE_MISMATCH` |
| 不同章节下两个 `第一节` 被判重复 | 重复键加入父级作用域 `scopeKey`；订单异常同样按作用域去重 |

### 7.5 证据

- `docs/audit/evidence/R181-R236/format-fold/format-fold-report.json`
- `docs/audit/evidence/R181-R236/format-fold/format-fold-gate.json`
- `docs/audit/evidence/R181-R236/format-fold-final.log`
- `docs/audit/evidence/R181-R236/format-decisions/format-steps.json`
- `docs/audit/evidence/R181-R236/outline-folding/fold-steps.json`

### 7.6 同时发现的验收环境问题

`pnpm accept:numbering` 在多窗口/恢复标签页环境下会被其他窗口的编辑器内容串扰，
出现「编号夹具步骤读到中文夹具内容」的失败。该失败不是产品编号逻辑失败：
- 相关模块单元测试（validation / persistence / conflict-check / style-detection）全部通过；
- 关掉其他窗口后编号验收此前在同一业务代码上通过；
- 已在 runner 中增加 `pluginLoadSource=vault`、内容绑定与 `ensureTargetContent`，
  但 Typora 恢复多标签时仍存在编辑器共享串扰，记为 **BLOCKED（环境）**，未计为 PASS。

## 8. 扩展补跑（最终构建 `C0EF7718…DDF10FEC`）

`pnpm accept:format-fold` 扩展为 6 个步骤，最终构建下全部 PASS：

| 步骤 | 结果 |
|---|---|
| `chinese-source-recognition` | PASS |
| `chinese-format-generation` | PASS |
| `hanzi-source-recognition`（`一、` / `（一）`） | PASS |
| `hanzi-format-generation`（`chinese-outline`） | PASS |
| `native-outline-fold` | PASS |
| `numbering-switch`（关闭清投影、源码保留、折叠不变、重开恢复） | PASS |

新增修复与硬化：

- 格式/开关写入绑定**请求指定的 documentKey**，不再依赖共享 `workspace.activeFile`；
- 编号关闭使用文档作用域覆盖并在 `finally` 恢复继承；
- 启动器在读取配置前等待持久化落定，`FORMAT_OVERRIDE_LEAK_COUNT=0`；
- 清理了此前测试遗留的 `18-comprehensive.md` 文档级覆盖。

门禁：`verdict=PASS`，`settings.unchanged=true`，`TEST_SETTINGS_LEAK_COUNT=0`，
`ORIGINAL_FIXTURE_MUTATION_COUNT=0`，构建三处一致。

仍未验证：罗马/字母/圈号真实窗口 E2E、原生折叠开关本身（宿主设置）四组合 GUI、
PDF/DOCX/PNG/HTML 导出、IME/选区、无插件与第三方编辑器。
