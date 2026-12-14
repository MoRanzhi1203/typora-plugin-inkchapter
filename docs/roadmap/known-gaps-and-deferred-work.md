# Known Gaps & Deferred Work

图片阶段：650 px 正文及公式越界已在浅色和 Night 验证修复。仍缺原生导出宽度预设、横向 PDF、DOCX 独立题注样式、完整图片属性编辑、组合图、图库迁移和真实图床验收。现有直接内嵌能力与限制以[兼容说明](../COMPATIBILITY.md)为准。

2026-12-14：原生目录编号、窄窗遮挡、跨块复制公式编号及过期磁盘事务已定向修复。未闭环项包括已编号章节原生拖动与连续撤销、跨编辑器粘贴、重名锚点及大纲折叠、跨缩放布局和真实图床迁移。宿主复用同路径窗口，独立双窗口并发不能由该入口证明。最新证据见[统一台账](core-upgrade.md)。

2026-12-14：现行公式设置为单开关，旧规则只为兼容读取。下方历史记录中的模式选择及公式源码写入不再是产品要求。最终验收以[统一台账](core-upgrade.md)为准。仍需验证同文件多窗口、复杂选区跨应用粘贴、深色管理中心、图床真实远端和长时运行。

> 本文件收录"**当前代码/测试/Runtime 尚无证据支持**"的能力与残差。
> 规则：未实现的能力**不得**写进模块的"当前实现"说明，也**不得**写进 CHANGELOG 的 `Added`；只能出现在这里。

## A. 设计层面确认延后（DEFERRED_BY_SPEC）

| Feature | Module | Current Status | Why Deferred | Required Authority | Evidence | Original Prompt Provenance | Priority |
|---|---|---|---|---|---|---|---|

## B. 已实现主体、但存在未闭环残差（PARTIAL）

| Feature | Module | Current Status | Why Deferred | Required Authority | Evidence | Original Prompt Provenance | Priority |
|---|---|---|---|---|---|---|---|
| 空行视觉 T8 屏幕 Paint / 大文档矩阵未测 | document-utilities | PARTIAL | 无 CDP、无 UIA、模型不可读图 → 只能证明 DOM 提交，不能证明“屏幕已绘制”；≥2000 行、三层拆合、Undo/Redo 语义、跨文档、审计 ON/OFF A/B 全部未跑 | 可注入的像素/帧观测通道 | 同上 + [modules/document-utilities.md](../modules/document-utilities.md) §3「连续空行实时链路收口」§6 | BLANK-GAP-REALTIME V1–V4、R4/R5 | P2 |
| 空行视觉一致性 GUI 残差（R4 / R5 / V3） | document-utilities | PARTIAL | R4 多数点击/分裂项仅自动化覆盖；R5 的 S00–S10 真实 GUI `BLOCKED`（前台被抢 + 审计缺该 documentKey）；V3 有 8 项 NOT_TESTED；MERGE 瞬间仍有一次 `BOUNDARY_UNBOUND` 回退 | 稳定前台 + 审计 sink 的 GUI 驱动 | `runtime/evidence/blank-gap-r4/`、`blank-gap-r5/`、`blank-gap-realtime-v3/` | BLANK-GAP-VISUAL-CONSISTENCY-R4 / RUNTIME-CLOSURE-R5 | P2 |
| 空行修复真实鼠标点击面板验收 | document-utilities | PARTIAL | Runtime 业务入口验收 PASS（单项/一键修复、诊断刷新、撤销/重做）；真实鼠标点击检测面板仍 `BLOCKED_BY_GUI_TOOLING`（无 UIA 树、CDP 无页面目标、前台焦点被抢） | 可稳定投递点击的 GUI 驱动 | BLANK_LINE_R06_RUNTIME_ACCEPTANCE.md、`scripts/run-blank-line-acceptance.mjs` | InkChapter R06 | P2 |
| 组模式每键测量全部成员成本未评估 | document-utilities | PARTIAL | `GROUP_READY` 下脏区间为空（本构建 `data-line=null`）→ 保守测量全部成员；成员数增长后成本随成员线性增长，无 ≥3 成员实测 | 可映射到源码行的脏区间（`[data-line]`）或结构化行区间 | `runtime/evidence/blank-gap-realtime-v3/`、`blank-gap-realtime-v4/` | BLANK-GAP-REALTIME-V3 / V4 | P3 |

## C. 内容审计发现、未删除的边界文件（OPEN）


## D. 已确认**不存在**的能力（避免误称"当前支持"）

- 插件不存在独立的 caption 实体解析（图名=alt；表/代码名=插件 sidecar）。
- 插件不存在实时持久化的对象编号（编号为渲染时计算）。
- 插件不存在跨文件引用解析与 anchor 目录。



> 这些能力本轮**只登记、不实现**，不进入 `DOCUMENT_DIAGNOSTIC_RULE_REGISTRY`（避免为凑数而注册）。
> 已实现项已移出本表：`DOCUMENT_LEADING_BLANK_LINES_EXCESSIVE`（空行矩阵 V1，含文首自动修复与源级检测）。

| 组 | Runtime Code（候选） | 现状 | 依赖 |
|---|---|---|---|
| List | `LIST_ITEM_EMPTY` / `LIST_NESTING_LEVEL_JUMP` / `TASK_LIST_ITEM_EMPTY` / `ORDERED_LIST_NUMBER_SEQUENCE_INVALID` | P2 / 未实现 | 列表结构 source authority |
| Accessibility | `IMAGE_ALT_TEXT_EMPTY` | P2 / 未实现 | 复用 `DocumentInlineLinkAuthority` 的 image alt |
| Code | `CODE_LANGUAGE_UNKNOWN` | P2 / 未实现 | 代码块 info string authority |
| Source Hygiene | `TRAILING_WHITESPACE` / `MIXED_LINE_ENDINGS` / `TAB_INDENTATION` / `BOM_PRESENT` | P2 / 未实现 | 源码级 hygiene 通道（不走诊断 DOM） |
| Front Matter Later | `FRONTMATTER_DUPLICATE_KEY` / `FRONTMATTER_EMPTY` / `FRONTMATTER_NOT_AT_DOCUMENT_START` | P2 / 未实现 | canonical YAML parser（与 `FRONTMATTER_MALFORMED` 同源阻塞） |
| Link Definition Later | `LINK_REFERENCE_DEFINITION_UNUSED` | P2 / 未实现 | 复用 `DocumentDefinitionReferenceIndex`（索引已具备引用/定义两侧） |
| Table Later | `TABLE_ROW_COLUMN_COUNT_INCONSISTENT` / `TABLE_DATA_ROW_EMPTY` | P2 / 未实现 | 现有 Source Table Structure authority 扩展 |
| Formula Label | `FORMULA_LABEL_DUPLICATE` / `FORMULA_LABEL_EMPTY` / `FORMULA_REFERENCE_LABEL_MISSING` | P2 / 未实现（无 canonical parser 时继续 `DEFERRED_BY_SPEC`） | 公式 label/ref canonical parser |


- `LINK_LOCAL_FILE_ANCHOR_MISSING`、`FIGURE_REFERENCE_TARGET_MISSING`、`TABLE_REFERENCE_TARGET_MISSING`、`FORMULA_REFERENCE_TARGET_MISSING` 继续 `DEFERRED_BY_SPEC`。
- 结构化 Figure/Table/Formula 正文交叉引用仍需 **Canonical Structured Reference Parser**；**禁止**使用宽泛中文 prose regex（图 3-2 / 表 4-1 / 式（5.3））。
- `FRONTMATTER_MALFORMED` 已登记为 `DEFERRED_BY_SPEC`（reason = `CANONICAL_FRONTMATTER_PARSER_REQUIRED`）；项目当前**不含** canonical YAML parser 依赖。

### 2026-12-14 标题与代码持久化专项待验

- 系统剪贴板 HTML 和纯文本已检查；仍需逐目标验证 Word、另一篇 Typora 和其他 Markdown 编辑器的粘贴结果，以及宿主原生“复制为 Markdown”快捷键。源码模式复制不替代快捷键验收。
- 真实窗口中尚缺复杂章节移动、代码名称编辑、撤销重做、TOC 与大纲同步及多文档隔离的完整交互矩阵。自动化覆盖不能替代这些实测。上一轮公式编辑态几何偏移仍未解决。
- 特殊渲染器、嵌套容器或文档结构不匹配时，原生导出保持宿主结果；未对所有组合给出零遗漏保证。用户全局安装和发布仍未放行。
