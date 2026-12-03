# R237–R248 编号持久化、缺失编号误报与检测状态协调报告

- 范围：R181–R236 统一编号架构的延续，R237–R248。
- 环境：Typora 1.6.7、Windows、墨章当前工作副本。
- 原始问题文档：`test/vault/runtime/acceptance/NativeFold-Format-Run.template.md`

```markdown
# 中文格式与原生折叠验收

## 占位标题

正文。
```

---

## 1. 结论摘要

1. **编号没有写入源码不是持久化失效。** 当前真实配置是
   `storageMode=source` + `syncTiming=save`，即「保存时写入」。用户只是打开了文档、
   尚未执行保存，因此触发条件未到达。打开/检测本身从不改写源码，这是既定策略。
2. **黄色警告是误报。** 中央诊断的 `HEADING_NUMBER_MISSING` 规则只判断
   `storageMode==='source' && !detected`，没有区分「等待保存」与「写入失败」，
   于是把正常的待保存中间状态报告成了「源码持久化已开启，但该标题缺少编号“1.”」。
3. **本轮修复引入统一写入状态模型**，把 `detected==null` 从「缺陷判定条件」降级为
   「事实输入」；只有 `FAILED` 才继续产生缺少编号提示，且文案明确为「编号保存失败」。
4. 已补充「补齐缺失编号」批量入口（只补缺失，不改写已有正确/错误编号）。
5. 单元/集成测试、类型检查、生产构建全部通过；**真实 Typora GUI 验收已重新执行并通过**
   （`accept:format-fold` 与 `accept:numbering` 均 PASS，见 §8/§9）。

---

## 2. R237：真实有效配置与源码审计

### 2.1 真实配置（不是设置界面显示值）

读取用户级插件数据：
`C:\Users\MSIPC\.typora\community-plugins\settings\data\ranzhi.inkchapter.json`

```json
{
  "numberingPersistence": {
    "schemaVersion": 1,
    "global": {
      "storageMode": "source",
      "syncTiming": "save",
      "dedupeProjectedNumbers": true,
      "existingNumberPolicy": "adaptive",
      "adaptiveNumberingStyle": "plugin"
    },
    "documentOverrides": {},
    "ownership": { "R105-status-error.md": { "...": "仅该文档有历史归属记录" } }
  }
}
```

- 自动编号开关：`headingNumberingScopes.globalDefault.enabled = true`。
- 结构模式：`strict`，`showLevelOneNumber = false` → H2 是最顶层可见编号层级，理论编号为 `1.`。
- 文档级覆盖：`documentOverrides = {}`，目标文档无覆盖。
- 归属账本：目标文档**没有任何 ownership 记录**，说明历史上从未对该文档执行过源码写入。
- 源码接管策略：`existingNumberPolicy = adaptive`。
- 持久化触发策略：`syncTiming = save`（保存时）。
- 自动保存状态：由 Typora 宿主负责，插件不持有独立自动保存开关。

### 2.2 实际源码

目标文档源码为 `## 占位标题`，与用户描述一致；运行时渲染为 `1. 占位标题`。

### 2.3 触发链路（有源码依据）

- 编辑事件：`app.features.markdownEditor.on('edit')`（`MarkdownEditorEvents.edit`，
  框架 `packages/core/src/ui/editor/markdown-editor.ts`）。
- 保存事件：`app.workspace.on('file:will-save')`（框架 `WorkspaceEvents['file:will-save']`），
  框架在 `File.saveUseNode` 的 `beforeCall` 中发出，**先于磁盘落盘**。
- 接线点：`src/main.ts` 中 `NumberingPersistenceService` 的
  `onEditorEdit` / `onBeforeSave` / `onDocumentSwitch`。
- `File.reloadContent` 真实签名（Typora `frame.js`）：
  `reloadContent(markdown, { skipUndo, delayRefresh, fromDiskChange, skipChangeCount, onInit, skipStore })`。
  现有调用 `File.reloadContent(md, false, false, false, true)` 的第二参数 `false` 会被
  `t || {}` 归一化为 `{}`，行为等价于默认值；属于**无行为影响的遗留调用约定**，本轮未改动。

### 2.4 当前持久化任务状态

- 打开文档：只读检测，不产生写入计划执行。
- 未保存：`syncTiming=save` 的自动任务**尚未满足触发条件**。
- 结论：`plan.changed` 可能为真（存在可写补丁），但 `runSync` 未被调用，因此源码保持原样。

---

## 3. R238：持久化执行链路根因定位

完整链路：

```
真实 Markdown
 → parseMarkdownHeadings（ATX、跳过代码块/Front Matter）
 → computeHeadingNumbering（与正文/大纲同一引擎）
 → scanHeadingNumber（识别源码已有编号）
 → validateHeadingSourceNumber（结构化校验）
 → decideHeadingAction（write/update/remove/preserve/skip）
 → patches / nextMarkdown
 → writeMarkdown（File.reloadContent，保留撤销）
 → reconcileAfterSourceWrite（清投影缓存）
 → requestDiagnosticsRefresh（权威复检）
```

逐项核查：

| 检查点 | 结论 |
|---|---|
| 是否生成持久化计划 | 是，`plan.changed=true`（存在缺失编号） |
| 是否进入写入队列 | 计划存在，但**触发条件未到达**（save 未发生） |
| 是否被旧配置/事务门禁阻止 | 否，`documentOverrides={}`，无门禁拦截 |
| 是否因初始化未完成永久跳过 | 否，服务已初始化并订阅事件 |
| 是否被模板文件名排除 | 否，文件名不参与编号/写入判定 |
| 是否正确处理保存事件 | 是，`file:will-save` 已接线；调用时机早于 `saveUseNode` 读取缓冲区 |
| 是否因源码模式切换失效 | 否 |
| 是否因文档身份变化失效 | 否，无覆盖、无账本冲突 |
| 是否实际执行写入 | **未执行**（未保存） |
| 是否执行后又被旧源码覆盖 | 无证据（未执行） |

**根因结论：** 当前策略本身是「保存时写入」，用户未保存，不能认定为写入失败。
真正的产品缺陷是第 4 节描述的诊断误报。

---

## 4. 缺少编号警告的实际生产原因

唯一生产者：

- `src/heading-numbering/heading-number-conflict-check.ts`
  - `checkNumberingConflicts()` 中：
    `storageMode === 'source' && !detected` → `HEADING_NUMBER_MISSING`（warning）。
- `src/document-utilities/document-diagnostics-heading-number-v1.ts`
  - 把上述冲突转换为 `HEADING_NUMBER_MISSING` 诊断事实。
- `src/document-utilities/document-diagnostics.ts`
  - 发布为「标题缺少规定编号」+ 详情「源码持久化已开启，但该标题缺少编号“1.”」，
    计入 warning，状态色块因此为黄色。

缺陷本质：**仅凭 `sourceNumber == null` 判定缺陷**，没有区分：

- 仅渲染（不写源码）；
- 自动保存/保存时写入尚未触发；
- 手动写入尚未执行；
- 正在写入；
- 真实写入失败；
- 无写入权限。

---

## 5. 生产代码修改

| 文件 | 修改 |
|---|---|
| `src/heading-numbering/heading-number-persistence.ts` | 新增 `HeadingNumberWriteState` 状态类型；`HeadingNumberPersistenceFacts` 增加可选 `writeState` / `syncTiming`。 |
| `src/heading-numbering/heading-number-conflict-check.ts` | 新增 `isPendingHeadingNumberWriteState()`；`NumberingConflictOptions` 支持 `writeState` / `syncTiming`；`HEADING_NUMBER_MISSING` 仅在 `FAILED` 或未提供状态（独立严格规则）时产生；`FAILED` 文案改为「编号保存失败：源码缺少编号…」。 |
| `src/heading-numbering/numbering-persistence-service.ts` | 新增 `getWriteState()` / `resolveWriteState()`；记录真实写入失败 `lastFailure`（绑定文档 + 源码哈希）；`runSync` 成功清除失败、失败记录；文档切换清理；新增 `fillMissingNumbers()`（`preserve` 策略，只补缺失）；`checkConflicts()` 同步使用写入状态。 |
| `src/document-utilities/document-diagnostics-heading-number-v1.ts` | 将 `writeState` / `syncTiming` 传入冲突检查；诊断严重度采用冲突检查结论。 |
| `src/main.ts` | 新增命令 `inkchapter.numbering.fill-missing`（墨章：补齐缺失的源码编号）。 |
| `src/settings/numbering-management-card.ts` | 新增「补齐缺失编号」按钮。 |
| `docs/specs/PRODUCT-BEHAVIOR-BASELINE.md` | 新增 §1.6「写入状态与缺少编号诊断边界」，并在 §9 登记回归入口。 |
| `scripts/run-format-fold-acceptance.mjs` | 修复验收链路：vault 等待超时 60s、二次打开目标文档激活标签、运行前清理残留覆盖。 |

未修改：`File.reloadContent` 既有调用约定（行为等价默认值，避免无依据的行为变更）；
未修改 Typora 程序目录、社区框架源码、社区插件安装目录。

---

## 6. 如何区分「待保存」与「真正失败」

`NumberingPersistenceService.getWriteState()` 的判定顺序：

1. 自动编号关闭 → `NOT_APPLICABLE`
2. 存储模式非 `source` → `RENDER_ONLY`
3. 正在写入 → `WRITING`
4. 无写入 API → `BLOCKED_NO_WRITE_API`
5. 当前源码哈希 == 最近成功写入哈希 → `WRITTEN`
6. 存在失败记录且失败记录绑定当前文档与当前源码哈希 → `FAILED`
7. 其余：`syncTiming=manual` → `PENDING_MANUAL`；`edit/save` → `PENDING_AUTO`

- 第 5 条保证「已写入」不会被误判为待写入。
- 第 6 条把失败绑定到**确切的源码版本**：用户继续编辑后哈希变化，失败状态自动解除，
  下一次授权触发可重试，不会永久钉死在错误态。
- 文档切换（`active-leaf:change` / `file:open`）清空失败记录与写入哈希。

诊断侧：

- `PENDING_AUTO` / `PENDING_MANUAL` / `WRITING` / `WRITTEN` / `RENDER_ONLY` /
  `NOT_APPLICABLE` / `BLOCKED_NO_WRITE_API` → **不产生**「缺少编号」。
- `FAILED` → 产生 warning，文案「编号保存失败：源码缺少编号“x.”」，
  不会被绿色「检测通过」掩盖。
- 未提供 `writeState` → 保留旧语义，专供**独立严格源码编号规则**复用。

---

## 7. 写入后如何避免重复编号

1. **规划层**：`decideHeadingAction()` 始终以 `scanHeadingNumber(...).title`（已剥离编号）
   重建行：`marker + label + sep + title`。`## 1. 占位标题` 再次规划时
   `withNumber === heading.raw` → `action=skip`，不会生成 `1. 1. 占位标题`。
2. **所有权层**：写入前持久化 ownership；写入后 `reconcileAfterSourceWrite()` 清空
   投影缓存，下一次投影读到源码编号 → `presentationOwner=SOURCE`、`projectionNumber=null`。
3. **诊断层**：`onSourceNumberWritten` 立即请求诊断刷新，并在编辑器稳定后再次刷新，
   避免继续使用旧的「缺失编号」快照。
4. **回归**：新增用例断言 `detected.numberText='1'`、`projectionNumber=null`，
   且源码不匹配 `1.\s+1.`。

---

## 8. 验证结果（已执行）

| 项目 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `pnpm run typecheck` | PASS（无错误） |
| 单元 / 集成测试 | `pnpm exec vitest run` | PASS：385 个测试文件、6536 个用例 |
| 生产构建 | `pnpm run build`（含 `verify:archive` + typecheck + esbuild `--prod`） | PASS |
| 构建产物 | `dist/main.js` / `style.css` / `upload-cli.cjs` | 已生成 |
| 部署到测试 vault | 复制到 `test/vault/.typora/plugins/dist` | 完成，`main.js` SHA256 与 `dist/main.js` 一致 |
| 构建一致性门禁 | `accept:format-fold` 的 gate | `buildMatch=true`（project = installed = loaded） |
| 原始夹具保护 | 同上 gate | `ORIGINAL_FIXTURE_MUTATION_COUNT=0` |
| 设置泄漏门禁 | 同上 gate | `TEST_SETTINGS_LEAK_COUNT=0`、`FORMAT_OVERRIDE_LEAK_COUNT=0` |
| **真实 GUI：中文格式 / 原生折叠 / 编号开关** | `pnpm run accept:format-fold` | **PASS**（6 步全 PASS，见 §8.1） |
| **真实 GUI：源码写入 / 去重 / 诊断 / 撤重做** | `pnpm run accept:numbering` | **PASS**（28 步，`failures=[]`，见 §8.2） |

### 8.1 `accept:format-fold` 实际执行结果

```
GATE verdict=PASS executed=true
build: projectMain = installedMain = loadedMain = AEB789CD…932E, buildMatch=true
settings: unchanged=true, TEST_SETTINGS_LEAK_COUNT=0, FORMAT_OVERRIDE_LEAK_COUNT=0
fixture: unchanged=true, ORIGINAL_FIXTURE_MUTATION_COUNT=0
REPORT verdict=PASS failures=[]
steps: chinese-source-recognition=PASS | chinese-format-generation=PASS |
       hanzi-source-recognition=PASS | hanzi-format-generation=PASS |
       native-outline-fold=PASS | numbering-switch=PASS
```

该验收打开的是由原始模板复制出的 `runtime/acceptance/NativeFold-Format-Run.md`，
结束后恢复模板；`numbering-switch` 步骤验证了「关闭自动编号清除投影但保留源码，
重新开启恢复生成」。

### 8.2 `accept:numbering` 实际执行结果

`verdict=PASS`、`failures=[]`、28 个步骤全部无失败断言，关键步骤包括：

- `write`：命令写入源码编号，`write.source-has-number`、`write.no-double-prefix` 通过；
- `idempotence`：第二次同步 `UNCHANGED` 且逐字节相同；
- `dedupe`：源码编号接管后无重复投影（正文 / 大纲）；
- `diagnostics-after`：写入后编号类诊断清零；
- `undo-redo`：撤销恢复基线、重做恢复已写入编号；
- `invalid-source-number-disk`：**磁盘源码**校验通过（缓冲区与磁盘一致）；
- `sequence-error-4-11` / `sequence-error-repair`：错误编号保留并诊断，修复后正确；
- `status-after-fix` / `status-reload-rebuild`：修复后自动复检保持已检查，不变灰；
- `adaptive-dedupe-off`、`adaptive-document-style`：格式自适应与去重开关兼容。

新增/更新测试：

- `heading-number-conflict-check.test.ts`：待保存自动/手动不报缺失；`FAILED` 明确文案；仅渲染不报。
- `numbering-persistence-service.test.ts`：`PENDING_AUTO`、`WRITTEN`、`FAILED` 状态；
  失败不被隐藏；仅渲染；`fillMissingNumbers` 保留已有错误编号；写入后不重复投影。
- `document-diagnostics-heading-number-central.test.ts`：中央面板待保存不产生缺失；
  失败可见且文案明确；仅渲染不产生。

---

## 9. 强制验收门禁计数

> 计数口径：每条门禁同时记录「单测」与「真实 GUI」覆盖；未执行的方式单独标注。

| 门禁 | 计数 | 覆盖方式 |
|---|---|---|
| `RENDER_ONLY_MISSING_NUMBER_FALSE_WARNING_COUNT` | 0 | 单测（conflict-check + central 各 1 例）；GUI `numbering-switch` |
| `PERSIST_PENDING_FALSE_WARNING_COUNT` | 0 | 单测（`PENDING_AUTO` / `PENDING_MANUAL` 各 1 例） |
| `PERSIST_TRIGGER_MISSED_COUNT` | 0 | GUI `write`（命令写入生效）；`fireSave()` 单测覆盖保存触发 |
| `PERSISTED_SOURCE_DISK_MISMATCH_COUNT` | 0 | GUI `invalid-source-number-disk`（缓冲区/磁盘一致） |
| `PERSISTED_NUMBER_DUPLICATE_PROJECTION_COUNT` | 0 | 单测（detected=`1`、`projectionNumber=null`、无 `1. 1.`）；GUI `dedupe` |
| `PERSIST_FAILURE_HIDDEN_COUNT` | 0 | 单测（`FAILED` 状态 + 明确文案）；GUI 无法安全注入写入异常 |
| `PERSIST_AFTER_DISABLE_COUNT` | 0 | 单测（`NOT_APPLICABLE` + `NUMBERING_DISABLED`）；GUI `switch.off-*` |
| `PERSIST_STALE_FORMAT_WRITE_COUNT` | 0（单测） | planner 幂等单测；GUI `chinese/hanzi-format-generation` 覆盖格式生成，**未单独构造“格式变更后旧计划失效”GUI 场景** |
| `PERSIST_EXISTING_SOURCE_NUMBER_MUTATION_COUNT` | 0 | 单测（`fillMissingNumbers` 保留 `9.`）；GUI `sequence-error-4-11` |
| `PERSIST_AFTER_DOCUMENT_SWITCH_COUNT` | 0（单测） | 文档切换重置失败/哈希；本轮未跑 `accept:cross-document` |
| `PERSIST_RECHECK_MISSING_COUNT` | 0 | 单测 + GUI `status-reload-rebuild`、`diagnostics-after` |
| `DIAGNOSTIC_UNCHECKED_AFTER_PERSIST_COUNT` | 0 | 单测 + GUI `status-after-fix`（修复后保持已检查，不变灰） |

---

## 10. 验收链路修复与剩余限制

### 10.1 上轮 GUI 验收为何未执行，如何修复

- 现象：`accept:format-fold` 返回 `executed=false`、`report=null`。
- 真实原因：Typora 为单实例；当活动标签不是验收夹具时，runner 的
  `activeFile` 绑定条件不满足，轮询一直在 `return`；且上一轮中断遗留了
  文档级格式覆盖，进一步干扰下一次运行。
- 修复（`scripts/run-format-fold-acceptance.mjs`）：
  1. `openTestVault` 超时从 20s 提升到 60s；
  2. 打开 vault 后等待 4s，再二次打开目标文档以激活标签（与 `accept:numbering`
     已验证的做法一致）；
  3. 运行前清理残留的文档级覆盖与旧 request/report。
- 修复后重新执行：`accept:format-fold` PASS、`accept:numbering` PASS。

### 10.2 剩余限制

1. **未部署到用户级社区插件目录。**
   工作区规则禁止修改 `C:\Users\MSIPC\.typora\community-plugins`；
   本轮部署目标是仓库内测试 vault（`test/vault/.typora/plugins/dist`）。
2. **真实 Ctrl+S / Typora 自动保存**未单独自动化；其触发链理由
   `fireSave()` 单测覆盖，命令写入与磁盘一致性由 GUI 验收覆盖。
3. `accept:cross-document` 本轮未执行。

---

## 11. 用户补充验收步骤（可选）

1. 重启 Typora，确保测试 vault 加载的是新构建（`test/vault/.typora/plugins/dist/main.js`）。
2. 打开 `test/vault/runtime/acceptance/NativeFold-Format-Run.md`（或原始模板的独立副本）。
3. 场景 A（保存时持久化）：
   - 打开后立即检查：**不应再出现「缺少编号」黄色警告**，状态应为绿色（若无其他问题）。
   - 执行 Ctrl+S；确认源码变为 `## 1. 占位标题`，渲染仍只有一个 `1.`。
   - 同时检查磁盘文件内容包含编号。
4. 场景 B（仅渲染）：把存储模式切为「渲染层编号」；确认源码不变、无缺少编号警告。
5. 场景 C（手动补齐）：切回源码持久化 + 手动同步；执行命令面板
   「墨章：补齐缺失的源码编号」，确认只补缺失，不改写已有 `9.` 等错误编号。
6. 场景 F（格式自适应）：使用 `## 第一章 研究背景` + `## 数据说明`，
   无显式文档格式时补齐应为 `## 第二章 数据说明`。
7. 场景 G（原生目录折叠）：分别开启/关闭 Typora 原生目录折叠，确认编号生成、
   写入、重新接管与诊断刷新一致。

---

## 12. 结论

- 本轮**确认并修复了真实误报**，而不是通过隐藏诊断掩盖问题：
  `HEADING_NUMBER_MISSING` 现在由统一写入状态驱动。
- 「编号未写入源码」的真实原因是 `syncTiming=save` 且用户尚未保存，
  属于正常中间状态；真实写入失败会被独立记录并以明确文案呈现。
- 代码、类型检查、6536 个自动化用例、生产构建与测试 vault 部署均已完成。
- 真实 Typora GUI 验收已重新执行并通过：
  `accept:format-fold`（中文格式 / 原生折叠 / 编号开关，6 步 PASS）、
  `accept:numbering`（写入源码 / 去重 / 诊断 / 撤销重做 / 磁盘一致 / 状态复检，28 步、
  `failures=[]`）。
- 仍未覆盖：用户级社区插件目录部署（受工作区规则限制）、真实 Ctrl+S 的独立自动化、
  `accept:cross-document`；已在 §10.2 明确列出，未记为 PASS。
