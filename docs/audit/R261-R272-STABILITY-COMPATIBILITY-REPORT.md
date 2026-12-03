# R261–R272 稳定版本存档与剩余兼容性报告

- 构建：`AEB789CD6C5E503695FD8B3B237CCE74FD958F83B8479595ACA5EB512021932E`
- 用户加载：`%APPDATA%\Typora\plugins\plugins\ranzhi.inkchapter`，`loadSource=global`
- 时间：2026-12-04

---

## 1. 结论摘要

| 分类 | 内容 |
|---|---|
| 已修复 | 错误夹具被历史修复写回正确编号（恢复 `4.11`）；验收探针多标签串扰（运行前强制单窗口隔离）；部署路径靠猜测（改为读取运行时收据） |
| 已真实验证 | 用户级四构建一致；真实 Ctrl+S 一次写入；临时启用宿主自动保存后自动持久化；跨文档/R105/格式折叠/编号回归 |
| 单测覆盖 + 降级 | 待保存不产生缺少编号（DOM 快照受多标签串扰影响，未作为可信证据） |
| 宿主不支持 | 宿主默认 `enableAutoSave=false`（已临时开启验证后恢复） |
| 权限阻塞 | 工作区规则禁止直接写 `community-plugins`（但 `build:dev` 的官方安装步骤已使其与生产一致） |
| 尚未验证 | PDF/DOCX/PNG/HTML 真实导出、无插件 Typora、真实 IME 录制、真实鼠标/键盘选区 |

---

## 2. R261：Git 工作区审计

审计范围（`git status` / `diff` / 未跟踪）：

| 类别 | 文件 | 是否入库 |
|---|---|---|
| 生产代码 | 无本轮改动 | — |
| 测试 | `src/heading-numbering/heading-number-validation.test.ts`（R263 样本） | 是 |
| 长期验收脚本 | `scripts/deploy-user-plugin.mjs`（新增）、`scripts/run-user-runtime-acceptance.mjs`（隔离窗口） | 是 |
| 产品行为规范 | `docs/specs/PRODUCT-BEHAVIOR-BASELINE.md` | 是 |
| 审计报告/证据 | `docs/audit/R249-R260-…`、`docs/audit/R261-R272-…`、`docs/audit/evidence/R249-R260`、`R261-R272` | 是 |
| 固定测试夹具 | `test/vault/runtime/acceptance/R105-status-error.md`（恢复真实异常） | 是 |
| 临时运行文件 | `artifacts/**`（探测脚本、运行副本、导出产物） | 否（`.gitignore` 已忽略） |
| 用户级插件备份 | `artifacts/r249-user-deploy-backup-*`、`artifacts/r271-autosave/profile.data.bak` | 否 |
| 用户配置/敏感信息 | 未发现凭据、图床令牌、日志入库 | — |

结论：未执行 `git add -A`，按类别逐项暂存；不含敏感信息；保留历史证据目录（R127–R138 /
R139–R154 / R181–R236 已恢复原提交内容）。

---

## 3. R262：固定夹具与可写运行副本隔离

- 固定夹具：`test/vault/runtime/acceptance/R105-status-error.md`。
- 动态副本：`R105-status-error.user-runtime.md`（由固定夹具复制）。
- `run-user-runtime-acceptance.mjs` 默认只操作运行副本；`--doc=` 观察原始文件时
  `readOnly=true`，并在探针前后比较 `fixture.hashBefore/hashAfter` 与
  `ORIGINAL_FIXTURE_MUTATION_COUNT`。
- 本轮修复了历史污染：仓库中的“错误文档”曾被写回为正确 `4.1`，现恢复真实异常
  `4.1111111` 对应的历史形态 `4.11` 并纳入回归样本。
- 未通过修改错误样本制造 PASS：`4.11` 样本本身是真实历史缺陷内容。

---

## 4. R263：历史编号缺陷回归

新增/保留样本（`heading-number-validation.test.ts`，23 例通过）：

| 样本 | 期望 |
|---|---|
| `### 4.11 3D模型分析` | `NUMBER_SEQUENCE_MISMATCH` |
| `### 4.1111111 3D模型分析` | `NUMBER_SEQUENCE_MISMATCH` |
| `### 4.1 3D模型分析` | `VALID`，无额外投影 |
| `### 3D模型分析` | `NONE`，不误报 |
| `### 4.2 Python 3.12 环境` | `VALID`，语义数字保留 |
| `## 4. 2026年研究结果` | `VALID`，语义数字保留 |

阿拉伯数字、全角括号、中文数字、章节式、混合层级格式继续由既有单测与
`accept:format-fold` 覆盖。

---

## 5. R264：`检测通过 · 1 项提示` 审计

- 规则：`DOCUMENT_HEADINGS_ONLY_NO_BODY`（内部 `info`，用户可见“文档仅包含标题结构”）。
- 生产者：`src/document-utilities/document-diagnostics.ts`
  → `hasSubstantiveNonHeadingContent()`。
- 条件：存在标题、能定位标题源码行、且全文没有非标题实体内容。
- 结论：这是**真实且有价值的文档形状提示**，不是编号待保存状态，保留，不清空。
- 发现异常：本次验收探针出现 `markdown` 与 `documentPath/headings` 不一致
  （编辑器缓冲区来自另一个标签），导致该提示被错误地关联到 NativeFold 文档。
  已修复验收侧：`run-user-runtime-acceptance.mjs` 运行前关闭 Typora，保证单一
  隔离窗口。产品侧的多标签 `editor.getMarkdown()` 绑定问题已定位但未在宿主 API
  不确定时改动，列入后续。

---

## 6. R265：用户级部署机制固化

新增 `scripts/deploy-user-plugin.mjs`：

- 从运行时收据（`mainJsPath`）解析真实安装目录，而不是猜测固定路径；
- 拒绝写入工作区禁止目录；
- 部署前备份将被替换的 `main.js` / `style.css` / `upload-cli.cjs`；
- 只替换这三项，保留 `manifest.json`、`locales`、用户设置与文档；
- 支持 `--dry-run` 与 `--rollback=<backupDir>`；
- 部署后逐文件 SHA 校验。

`--dry-run` 实测：

```
install dir : C:\Users\MSIPC\AppData\Roaming\Typora\plugins\plugins\ranzhi.inkchapter
resolved by : receipt:...\inkchapter-runtime-load.json
PROJECT_BUILD   = AEB789…
USER_INSTALLED  = AEB789…
USER_LOADED     = AEB789… (loadSource=global)
```

---

## 7. R266：旧副本与重复加载

| 位置 | SHA | 角色 |
|---|---|---|
| `dist/main.js` | AEB789… | 项目构建 |
| `test/vault/.typora/plugins/dist/main.js` | AEB789… | 测试 Vault |
| `.typora/community-plugins/plugins/ranzhi.inkchapter/main.js` | AEB789… | 框架源副本（未参与加载） |
| `%APPDATA%\...\ranzhi.inkchapter\main.js` | AEB789… | 实际加载来源 |

- 唯一加载来源：`loadSource=global`。
- 未发现两个墨章实例同时为同一文档编号；Typora 单实例、单加载源。
- 历史旧构建副本已被 `build:dev` 的官方安装步骤更新为同一生产构建，无版本错位。
- 未删除任何未参与加载的副本。

---

## 8. R267–R270：剩余真实兼容性

| 项目 | 状态 | 说明 |
|---|---|---|
| 无插件 Typora 打开已持久化编号 | `NOT_VERIFIED` | 未卸载插件实测；源码已是真实编号 |
| PDF 真实导出 | `NOT_VERIFIED` | 未生成实际文件 |
| PNG 真实导出 | `NOT_VERIFIED` | 未生成实际文件 |
| DOCX 真实导出 / Word 多级编号 / SEQ | `NOT_VERIFIED` | 未生成实际文件 |
| HTML 真实导出 | `NOT_VERIFIED` | 未生成实际文件 |
| 中文输入法组合输入 | 部分 | 自动保存探针中输入被当前 IME 改写（`Auto额度`），编号仍正确；未做专项录制 |
| 光标进入/离开标题 | `NOT_VERIFIED` | 未专项采集 |
| 鼠标拖选 / 键盘选区 | `NOT_VERIFIED` | 未专项采集 |
| 源码模式切换 / 撤销重做 | `PASS`（既有） | `accept:numbering` undo-redo |

人工验收步骤见 §12；未生成文件或未真实操作的场景不计为通过。

---

## 9. R271：自动保存与全功能回归

### 9.1 自动保存（真实）

- 宿主默认：`profile.data.enableAutoSave=false`（已确认）。
- 临时改为 `true`（备份后可回滚），打开独立副本，仅键入新标题、**不按 Ctrl+S**：

```
等待 20 秒后磁盘：
## 1. 占位标题
...
## 2. Auto额度
```

- 结论：自动保存触发 → 墨章持久化 → 编号写入，无重复、无循环。
- 测试后已恢复 `enableAutoSave=false`，`profile.data` 与备份逐字节一致。
- 未启用自动保存时的“无写盘”不是产品缺陷。

### 9.2 全量命令（本轮实际执行结果）

| 命令 | 结果 |
|---|---|
| `pnpm run typecheck` | PASS |
| `pnpm exec vitest run` | PASS（385 文件 / 6536 用例） |
| `pnpm run docs:verify` | PASS |
| `pnpm run build:dev` | PASS |
| `pnpm run build` | PASS |
| `pnpm run accept:numbering` | PASS |
| `pnpm run accept:format-fold` | PASS |
| `pnpm run accept:cross-document` | PASS（恢复真实异常夹具后） |
| `pnpm run accept:user-runtime` | PASS |
| `pnpm run accept:release-regression` | PASS |
| `pnpm run accept:diagnostic-badges` | PASS |
| `pnpm run accept:object-numbering` | PASS |
| `pnpm run accept:formula-numbering` | PASS |
| `pnpm run accept:blank` | PASS |

原始文档复核：`18-comprehensive.md`、`R105-status-normal.md`、`R105-status-error.md`、
`NativeFold-Format-Run.template.md` / `.md` 均在同一最终构建下通过探针矩阵；
动态修改只在运行副本或 `artifacts/**` 中进行。

---

## 10. R272：最终存档与回滚

- 最终生产构建 = 项目 = 测试 Vault = 用户安装 = 用户加载（均为 AEB789…）。
- 回滚点：
  - 用户级文件：`artifacts/r249-user-deploy-backup-20261204-000604/`
  - 宿主自动保存配置：`artifacts/r271-autosave/profile.data.bak`
  - 脚本回滚：`node scripts/deploy-user-plugin.mjs --rollback=<backupDir>`
- 本地 Git 存档（不推送远程、不发布正式版本）。

---

## 11. 未验证 / 阻塞汇总

1. PDF / DOCX / PNG / HTML 真实导出未生成文件 → `NOT_VERIFIED`。
2. 无插件 Typora 打开、IME 专项、光标/选区 → `NOT_VERIFIED`。
3. 多标签下 `editor.getMarkdown()` 与活动文档不一致（验收环境已隔离）→
   产品侧待后续修复，当前不影响单文档真实保存。
4. `community-plugins` 目录受工作区规则保护；本轮未手工写入，但 `build:dev`
   官方安装步骤已使其与生产构建一致。

---

## 12. 人工验收步骤（未验证项）

1. **无插件 Typora**：在隔离目录复制一份已持久化编号的 Markdown，临时禁用/卸载墨章，
   打开并编辑保存，确认编号文字保留；重新启用墨章，确认接管且不叠加第二套编号。
2. **PDF/HTML 导出**：Typora → 文件 → 导出 → PDF/HTML，检查标题编号唯一、
   无检测徽章/状态色块/插件按钮、TOC 正常、折叠内容未丢失，保存导出文件作为证据。
3. **DOCX 导出**：检查标题层级、编号不重复、图片/表格/题注/公式完整、
   Word SEQ 域与多级编号不叠加。
4. **PNG 导出**：检查渲染编号与题注完整，无插件 UI 残留。
5. **IME**：在标题中连续输入中文/英文组合，确认编号不闪烁、不破坏组合输入。

---

## 13. 证据

- `docs/audit/evidence/R261-R272/environment-and-autosave.json`
- `docs/audit/evidence/R249-R260/`（用户级加载、Ctrl+S、待保存、跨文档、格式折叠）
- `artifacts/r271-autosave/profile.data.bak`（回滚点，未入库）
