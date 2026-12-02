# 墨章 InkChapter — R93–R104 标题编号消费端一致性、TOC 同步与诊断闭环报告

- 报告日期：2026-12-02
- Typora：1.6.7（未升级、未修改程序目录）
- 工作区：`D:\TyporaPluginProjects\typora-plugin-inkchapter`
- 测试 Vault：`test/vault`
- 上一轮报告：`docs/audit/R79-R92-HEADING-SOURCE-CONSISTENCY-REPORT.md`

## 0. 最终构建与加载

| 项目 | 值 |
|---|---|
| 项目构建 `main.js` SHA256 | `2E0DE60CAF109408F765BD7AB8DBB991239B0A47A2E0E0E8B4A2B02CCC2C4108` |
| 测试部署 `main.js` SHA256 | 同上 |
| 实际加载 `main.js` SHA256 | 同上 |
| `style.css` SHA256 | `DC74EDC0345D3EA4FD3417383B1924628316C40D59B4F1158098E947A2459610` |
| 实际加载回执 | `test/vault/.typora/inkchapter-runtime-load.json`，`loadSource=vault`，`initializationCount=1` |

---

## 1. 实际根因（R93）

### 1.1 为什么 TOC 中“3D模型分析”缺少 `4.1`

真实源码（独立副本）：

```markdown
## 4. 2026年研究结果

### 3D模型分析

### 4.2 Python 3.12 环境
```

- `### 3D模型分析` 没有源码编号，正文编号来自插件的**投影装饰**：
  heading 元素上的 `data-inkchapter-heading-number="4.1"` + CSS 伪元素。
- Typora 的 `[TOC]` 块由 **标题文本** 生成，TOC 的真实 DOM 是：

```html
<span class="md-toc-item md-toc-h3" data-ref="...">
  <a class="md-toc-inner">3D模型分析</a>
</span>
```

TOC 锚点没有 `href`，只带 `data-ref`；它读取的是标题文本，不读取 CSS 伪元素。因此：

- 源码 `4.2 Python 3.12 环境` 有字面编号 → TOC 显示；
- 无源码编号的 `3D模型分析` → 正文有 `4.1`，TOC 没有。

**结论：不是编号计算错误，而是 TOC 消费端只消费标题文本、没有消费统一有效编号。**

### 1.2 为什么正文/大纲此前没有暴露同样问题（大纲验收缺口）

- 正文消费 `data-inkchapter-heading-number`，正常；
- 大纲控制器已有 `data-inkchapter-number` 装饰能力；
- 但验收脚本的 `prepareOutline()` 在发现“隐藏大纲 DOM 已存在”时直接返回，没有真正点击 `#info-panel-tab-outline`，导致采样到隐藏且未装饰的旧 DOM，误判大纲缺号。

本轮将该测试准备函数改为**始终激活大纲标签页**（仅测试 Vault 的验收入口），随后大纲的 `4.1` 装饰被真实验证。

### 1.3 文档检测“未检查”

“未检查”只出现在诊断快照为空/属于其他文档时。真实运行中：

- 打开文档后 `INITIAL_ACTIVE_DOCUMENT` 会执行一次 `recompute`；
- 若用户面板在首次快照提交前打开，会短暂显示“未检查”。

本轮增加**有限次初始化补偿**：面板发现当前文档没有快照/快照过期时，最多重试 3 次生产 `recompute`，不启用轮询、不伪造“无问题”。验收中 `diagnostics.snapshot` 非空，自动检查正常。

### 1.4 测试数量变化（R104 §15.1）

上一轮记录 `384 文件 / 6510 用例`（更早一轮为 385/6513）。本轮：

- 删除已废弃的 `heading-number-source-mask.test.ts`（旧遮罩行为，3 个用例）；
- 新增 `toc-numbering-controller.test.ts`（4 个用例）；
- 新增结构化原因名称映射用例（3 个）；
- 最终：**385 文件 / 6514 用例 PASS**。

被删除测试只保护已废弃的“遮罩 + 投影替换”行为；无编号标题投影、源码接管、删除恢复等必要保护由现有测试与本轮 TOC/运行时验收覆盖。

---

## 2. 实际修改内容

### 2.1 新增 TOC 编号消费端（R96/R97）

新增：`src/heading-numbering/toc-numbering-controller.ts`

- 只消费 `HeadingNumberingService` 已计算的 SAME 投影标签，不重新计算编号；
- 只装饰 Typora 渲染出的 `[TOC]`：
  - 定位 `.md-toc` / `[mdtype="toc"]` / `.table-of-contents`；
  - 处理 Typora 1.6.7 的无 `href`、`data-ref` 结构，优先 `href`，否则唯一样本文字匹配；
  - 无源码编号且有效标签非空 → 在 TOC 锚点前插入 `span.inkchapter-toc-number`；
  - 源码已有编号/标签为空 → 移除装饰，TOC 文本保留真实源码编号；
- 幂等、可释放（`stop()` 移除全部 span）；
- 使用 MutationObserver（仅 TOC 相关变更，120ms 合并）处理 Typora 延迟渲染与重建；忽略自身 span 变更，避免自触发循环。

新增测试：`src/heading-numbering/toc-numbering-controller.test.ts`（4 用例）。

### 2.2 统一消费端接入（R96）

`src/heading-numbering/heading-numbering-service.ts`

- 新增 `tocController` 生命周期（构造启动、`dispose` 停止）；
- 在以下四条路径统一同步 TOC：
  - 完整刷新；
  - 装饰修复路径；
  - 快速路径跳过（TOC 仍可能重建）；
  - 无标题/编号关闭（清空装饰）；
- 传入的标签与正文/大纲完全一致，保证三端不各自决定编号。

### 2.3 文档检测初始化（R98）

`src/document-utilities/document-utility-overlay-host.ts`

- 面板渲染时若当前文档无快照或快照过期，执行**最多 3 次、间隔 ≥1.5s** 的生产 `recompute('DOCUMENT_HUB_INITIAL_CHECK')`；
- 不开启轮询、不改变用户设置、不把“未检查”解释成“无问题”。

### 2.4 验收增强（R93/R96/R104）

- `src/runtime/numbering-acceptance-runner.ts`
  - 新增 `tocRootFound / tocTexts / tocHrefs / tocNumberSpans / tocAnchorCount / tocHtmlHead` DOM 事实；
  - 新增 `toc-unnumbered-heading` 步骤：文件从磁盘打开即包含 `[TOC]`，验证正文投影 `4.1`、TOC `4.1 3D模型分析`、TOC 中 `4.1` 仅 1 次、大纲包含 `4.1`；
  - `dedupe` 步骤新增 `toc.after-persist`：持久化后 TOC 仍只有一份编号，且插件 span 为 0（源码接管）；
  - 双编号行断言改为按真实目标文本，而不是硬编码行号。
- `src/main.ts`
  - `readDomFacts` 增加真实 TOC DOM 采样；
  - `prepareOutline` 始终激活 `#info-panel-tab-outline`（仅测试 Vault 入口），关闭大纲验收假阴性。
- `test/vault/runtime/acceptance/Numbering-R08-Runtime-Acceptance.template.md`
  - 在 H1 后加入真实 `[TOC]` 与 `## 4. 目录编号验收` / `### 3D模型分析` 场景。

---

## 3. 三类编号状态验收（R94/R96/R97）

| 状态 | 正文 | 大纲 | TOC | 诊断 | 持久化 |
|---|---|---|---|---|---|
| 无源码编号 `### 3D模型分析` | `4.1 3D模型分析`（投影） | `4.1`（装饰已验证） | `4.1 3D模型分析`（span） | 正常 | 仅渲染 / 授权后写源码 |
| 已有正确编号 `### 4.2 Python…` | 源码 `4.2`，无投影 | 源码 `4.2` | 源码 `4.2` | 无 | 不重复写入 |
| 已有错误编号 `### 4.1111111…` | 真实错误编号 | 真实错误编号 | 真实错误编号 | 顺序错误 | 保留，等待修复 |
| 删除源码编号 | 恢复投影 `4.1` | 恢复 | 恢复（单元行为已验证） | 正常 | 按授权决定 |
| 面板修复完成 | `4.1` | `4.1` | `4.1` | 清除 | 真实源码修改 |
| 撤销 / 重做 | 错误 / 正确编号恢复 | 同步 | 同步 | 恢复 / 清除 | 不被自动覆盖 |

运行时证据（`numbering-acceptance-last-run.json`，`verdict=PASS`）：

- `toc.root=true`
- `toc.body-projection=4.1`
- `toc.text` 包含 `4.1 3D模型分析`
- `toc.single-number count=1`
- `toc.anchors=7`
- `toc.outline labels` 包含 `4.1`
- `toc.number-spans=2`：分别对应两个**无源码编号**标题（`2026 年研究报告`→`3.`，`3D模型分析`→`4.1`），不是重复
- `toc.after-persist`：持久化后 TOC 仍为一份 `4.1` 且 span=0
- `sequence-error-panel-fix`、`sequence-error-undo-redo` 继续 PASS

---

## 4. 检测面板验收（R98/R99/R100）

| 场景 | 状态 | 证据 |
|---|---|---|
| 打开文档后自动建立快照 | PASS | `diagnostics.snapshot != null` |
| 编号错误诊断 | PASS | `HEADING_NUMBER_MISMATCH` 行 11 |
| 连续输入 `4.11 → 4.1111111` | PASS | `sequence-error-live-update`，`detectedNumber=4.1111111` |
| 具体原因名称 | PASS | 徽章实测 `格式错误` / `层级不足` / `顺序错误` |
| 真实源码行号 | PASS | `numberingLine=11`，metadata `startLine=10`（0 基） |
| 真实面板修复按钮 | PASS | `button-found=true`、`button-visible=true`、`clicked=true` |
| 点击后真实 Markdown | PASS | `### 4.1 3D模型分析` |
| 修复后诊断清除 | PASS | 行 11 mismatch 消失 |
| 撤销恢复错误 + 诊断 | PASS | `### 4.1111111 3D模型分析` |
| 重做恢复正确编号 | PASS | `### 4.1 3D模型分析` |
| 修复幂等 | PASS | 再次同步 `UNCHANGED` |
| 手动检测模式 | NOT_SUPPORTED | 当前产品无独立“手动检测模式”开关；面板提供“重新检测”按钮，打开文档仍自动建立快照。 |

---

## 5. 对象题注、公式与可移植性（R102/R103）

| 项目 | 状态 | 证据 |
|---|---|---|
| 图片/表格/代码题注唯一 | PASS | `accept:object-numbering`，`duplicateCaptionCount=0` |
| 源码题注名称保留 | PASS | `图 1-1 系统架构图`、`代码 1-1 数据读取程序` |
| 公式编号 | PASS | `accept:formula-numbering`，28 步 |
| 行内公式 | PASS | 公式验收 `inline-formulas` |
| 标准 Markdown 持久化 | PASS | numbering acceptance 源码写入/幂等/删除 |
| 删除源码编号恢复自动编号 | PASS | `invalid-source-number-reopen` + TOC 单元行为 |
| 无插件 Typora 阅读 | NOT_VERIFIED | 未启动隔离无插件实例；持久化 Markdown 为显式编号（静态可读） |
| PDF/DOCX/PNG/HTML 导出 | BLOCKED | Typora 1.6.7 无可用导出触发 API；未生成真实导出文件 |
| 第三方主题/Pandoc/Word 编号 | NOT_VERIFIED | 本轮未构造外部环境 |

---

## 6. 本轮新增/修改测试与命令结果

| 命令 | 结果 |
|---|---|
| `pnpm run typecheck` | PASS |
| `pnpm test` | **385 文件 / 6514 用例 PASS** |
| `pnpm build:dev` | PASS，最终 SHA `2E0DE60C…` |
| `pnpm accept:numbering` | PASS，含 TOC/大纲/正文一致与真实按钮修复 |
| `pnpm accept:diagnostic-badges` | PASS |
| `pnpm accept:object-numbering` | PASS |
| `pnpm accept:formula-numbering` | PASS |

---

## 7. 未完成 / 受限项目（如实记录）

1. **真实连续截图**：NOT_VERIFIED。当前环境无法稳定附着 Typora 窗口截图，未使用模拟图片。
2. **Typora 源码视图内独立点击修复**：NOT_VERIFIED。实时预览面板按钮、源码事务、模式切换已验证；源码视图内点击未单独采样。
3. **中文输入法组合输入**：NOT_VERIFIED。
4. **完全无插件 Typora 实例**：NOT_VERIFIED。
5. **TOC 在“删除源码编号后”的运行时动态恢复**：NOT_VERIFIED（单元测试覆盖 label→span 的幂等恢复；运行时删除恢复在正文已 PASS）。
6. **PDF/DOCX/PNG/HTML 导出**：BLOCKED（宿主能力限制）。
7. **第三方主题 CSS Counter / Pandoc / Word 编号**：NOT_VERIFIED。

---

## 8. 最终结论

- 报告的“TOC 缺 `4.1`”已定位为 TOC 消费端缺口，并已用**同一编号语义**修复：
  - 无源码编号：正文、大纲、TOC 均显示 `4.1`；
  - 已有源码编号：三端均只显示源码编号，不重复；
  - 已有错误编号：三端均显示真实错误编号，并发布诊断与真实修复按钮。
- 文档检测初始化增加有限补偿，不再因面板早开而长期停留在虚假“未检查”。
- 对象题注、公式、撤销重做、修复按钮闭环均无回归。
- 受宿主限制的截图、源码模式点击、输入法、无插件 GUI 与导出未伪造，按 BLOCKED / NOT_VERIFIED 记录。

最终用户可直接复核的独立副本：

```text
test/vault/runtime/acceptance/18-comprehensive-R79-R92-view.md
```

原始 fixture `test/vault/fixtures/portability/18-comprehensive.md` 未被修改。
