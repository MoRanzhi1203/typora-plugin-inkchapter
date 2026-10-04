# Known Gaps & Deferred Work

> 本文件收录"**当前代码/测试/Runtime 尚无证据支持**"的能力与残差。
> 规则：未实现的能力**不得**写进模块的"当前实现"说明，也**不得**写进 CHANGELOG 的 `Added`；只能出现在这里。

## A. 设计层面确认延后（DEFERRED_BY_SPEC）

| Feature | Module | Current Status | Why Deferred | Required Authority | Evidence | Original Prompt Provenance | Priority |
|---|---|---|---|---|---|---|---|

## B. 已实现主体、但存在未闭环残差（PARTIAL）

| Feature | Module | Current Status | Why Deferred | Required Authority | Evidence | Original Prompt Provenance | Priority |
|---|---|---|---|---|---|---|---|

## C. 内容审计发现、未删除的边界文件（OPEN）


## D. 已确认**不存在**的能力（避免误称"当前支持"）

- 插件不存在独立的 caption 实体解析（图名=alt；表/代码名=插件 sidecar）。
- 插件不存在实时持久化的对象编号（编号为渲染时计算）。
- 插件不存在跨文件引用解析与 anchor 目录。



> 这些能力本轮**只登记、不实现**，不进入 `DOCUMENT_DIAGNOSTIC_RULE_REGISTRY`（避免为凑数而注册）。

| 组 | Runtime Code（候选） | 现状 | 依赖 |
|---|---|---|---|
| List | `LIST_ITEM_EMPTY` / `LIST_NESTING_LEVEL_JUMP` / `TASK_LIST_ITEM_EMPTY` / `ORDERED_LIST_NUMBER_SEQUENCE_INVALID` | P2 / 未实现 | 列表结构 source authority |
| Accessibility | `IMAGE_ALT_TEXT_EMPTY` | P2 / 未实现 | 复用 `DocumentInlineLinkAuthority` 的 image alt |
| Leading Blank | `DOCUMENT_LEADING_BLANK_LINES_EXCESSIVE` | P2 / 未实现 | 现有 EOF / 空白策略扩展 |
| Code | `CODE_LANGUAGE_UNKNOWN` | P2 / 未实现 | 代码块 info string authority |
| Source Hygiene | `TRAILING_WHITESPACE` / `MIXED_LINE_ENDINGS` / `TAB_INDENTATION` / `BOM_PRESENT` | P2 / 未实现 | 源码级 hygiene 通道（不走诊断 DOM） |
| Front Matter Later | `FRONTMATTER_DUPLICATE_KEY` / `FRONTMATTER_EMPTY` / `FRONTMATTER_NOT_AT_DOCUMENT_START` | P2 / 未实现 | canonical YAML parser（与 `FRONTMATTER_MALFORMED` 同源阻塞） |
| Link Definition Later | `LINK_REFERENCE_DEFINITION_UNUSED` | P2 / 未实现 | 复用 `DocumentDefinitionReferenceIndex`（索引已具备引用/定义两侧） |
| Table Later | `TABLE_ROW_COLUMN_COUNT_INCONSISTENT` / `TABLE_DATA_ROW_EMPTY` | P2 / 未实现 | 现有 Source Table Structure authority 扩展 |
| Formula Label | `FORMULA_LABEL_DUPLICATE` / `FORMULA_LABEL_EMPTY` / `FORMULA_REFERENCE_LABEL_MISSING` | P2 / 未实现（无 canonical parser 时继续 `DEFERRED_BY_SPEC`） | 公式 label/ref canonical parser |


- `LINK_LOCAL_FILE_ANCHOR_MISSING`、`FIGURE_REFERENCE_TARGET_MISSING`、`TABLE_REFERENCE_TARGET_MISSING`、`FORMULA_REFERENCE_TARGET_MISSING` 继续 `DEFERRED_BY_SPEC`。
- 结构化 Figure/Table/Formula 正文交叉引用仍需 **Canonical Structured Reference Parser**；**禁止**使用宽泛中文 prose regex（图 3-2 / 表 4-1 / 式（5.3））。
- `FRONTMATTER_MALFORMED` 已登记为 `DEFERRED_BY_SPEC`（reason = `CANONICAL_FRONTMATTER_PARSER_REQUIRED`）；项目当前**不含** canonical YAML parser 依赖。
