# 标题编号与独立功能控制

2026-12-18 起，旧综合模式只作为导入来源。保留本文原路径，便于历史链接追溯。当前限制见 [支持范围与已知限制](../roadmap/known-gaps-and-deferred-work.md)。

![从 H2 或 H1 开始编号时，首个参与编号的标题都使用 S1](../illustrations/slots.svg)

## 旧调用链审计（退役前基线 18c9ca3 / JS 948b088dcd98）

| 旧路径和实际作用 | 归属与处理 |
|---|---|
| 大纲 OutlineToolbarController → toggleHeadingStructureModeFromOutline → setHeadingStructureMode；另有 toggle-structure-mode、toggle-level-one 两条命令、窗口探针和 SET_STRUCTURE_MODE 测试桥 | 删除入口、模式写入计划、镜像同步、草稿状态机、修订号和重新校验监听。当前菜单按显示、维护、刷新、分隔线与折展排列，折展读取原生分支状态。 |
| 标题设置页及独立 HeadingPage → 作用域存储 → 槽映射、样式、排版分组、语义树、源码计划 | 有效职责迁到 numberingStart（h2 或 h1），按文档覆盖全局。显示开启时，维护由 enabled 与原有写入策略决定。headingNumberingVisible 关闭时隐藏三处编号并暂停维护、刷新和编号检测。预设与自定义格式不能重开维护或显示。 |
| 语义快照 → 章节边界、题注和公式规划、对象持久化 | 保留文档题目边界、相对深度和作用域降级。图、表、公式、代码块各自决定启用、格式与编号策略；起始层级不是对象开关。 |
| 完整包 main → resolveHeadingPolicyActivation、isStrictMode → DocumentDiagnosticsAuthority；标题服务另存首行校验状态、设置页重复显示 | 改由检测服务消费独立规则。首行判断在 document-title-check，唯一 H1 基于权威标题事实，纯正文豁免。删除重复计算、旧快照模式指纹与切换专用审计。保留 STRICT_FIRST_H1、STRICT_SINGLE_H1 诊断码，供定位、提示和修复识别。 |
| 独立 check-entry 曾以 heading.facts.enabled 和起始层级决定规则 | 检测按自身设置运行；heading.facts 只补充源码编号事实。repair 按需附加修复操作，标题服务不要求安装 check 或 repair。 |
| 历史样式镜像、按模式的布局桶、旧测试及界面文案 | 迁移后删除旧键；移除只测切换、镜像、假探针或失效 DOM 校验的测试，保留槽位、计数、文档切换、位置、空文档和首行检测回归。Typora 原生 strict_mode 属于行内数学偏好；名称匹配 loose 与空段分类也不是插件模式。 |

## 配置迁移与独立优先级

- 完整包与独立包共用 [配置加载器](../../src/settings/inkchapter-plugin-settings.ts)，在注入默认配置前由 [迁移函数](../../src/settings/independent-controls.ts) 处理自有字段。优先使用 headingNumberingScopes，其次为 heading_numbering_scopes 和扁平 headingNumbering。现有有效独立字段优先，旧 headingStructureMode 优先于旧镜像 showLevelOneNumber。strict 对应 h2，loose 对应 h1。两份物理排版分别进入 headingLayoutsByStart；格式库的布尔值只用于示例。
- 完整包原来仅在全局维护开启、明确设置过结构（headingStructureConfigured 或显式文档覆盖）、有效层级为 H2 时要求题目。默认种子并非启用意图。旧跳级、空标题、疑似标题的严重度独立按旧层级还原。独立包原先仅在可用的标题服务开启维护且从 H2 开始时提高严重度和要求题目。迁移时折算一次，文档差异存入 ui.headingCheckOverrides。
- ui.diagnosticsEnabled 控制是否运行检测；ui.requireTitle 与 ui.elevateHeadingIssues 分别控制题目规则和严重度。迁移不触发检测、修复或写稿，不改变模块启停与写入策略。完整包「界面与导航」和独立包「文档检测」共用检测设置；当前文档的两项规则可分别恢复「跟随全局设置」。清除历史键后重启不再导入；测试见 [独立配置回归](../../src/settings/independent-controls.test.ts)。

## 起始层级与样式槽

从 H2 开始时，H1 是编号边界，不占槽，H2–H6 使用 S1–S5。从 H1 开始时，H1–H6 对应 S1–S6。两种起点共享 S1–S5。是否需要唯一 H1 独立配置。

## S6 扩展样式槽（仅从 H1 开始）

H6 默认不生成墨章编号，保持 Typora/主题原始 H6 样式。

### S6 三状态

| 状态 | configured | enabled | 行为 |
|------|-----------|---------|------|
| 未配置 | false | — | H6 保持原始样式，不进入墨章体系 |
| 已配置 · 编号开启 | true | true | 使用 S6 编号 |
| 已配置 · 编号关闭 | true | false | 仅排版（对齐/缩进），不编号 |

### S6 UI 控制

- 未配置时：显示「启用 H6 自定义」按钮
- 已配置时：显示「恢复原始 H6」按钮
- 启用自定义后 H6 预览显示 S6 格式；未配置时显示"未自定义"

## P/S/R 三坐标系

命名系统区分三个坐标空间：

- **P (Physical)**: 物理标题层级 H1-H6
- **S (Style Slot)**: 共享样式槽 S1-S6
- **R (Reference)**: 格式引用中的参考层级编号

两个核心映射函数：

- `resolveStyleSlot(start, physicalLevel)` — 正向：物理层级 → 样式槽
- `resolvePhysicalHeadingForStyleSlot(start, slot)` — 反向：样式槽 → 物理层级


## Reference Slot 显示映射

格式编辑器中 reference（上级引用）的内部存储与 UI 显示遵循 P/S/R 模型：
- **存储**：`segment.level` 和 `ReferenceOption.value` 使用 Style Slot 索引
- **显示**：UI 通过 `resolvePhysicalHeadingForStyleSlot(start, slot)` 将 S→P 转换为物理层级标签

### 各起点的 Reference 显示

**从 H2 开始**:
- S1→H2, S2→H3, S3→H4, S4→H5, S5→H6

**从 H1 开始**:
- S1→H1, S2→H2, S3→H3, S4→H4, S5→H5, S6→H6

### 禁止行为
- 不得为 UI 显示而修改存储的 slot 值
- 不得在 reference selector 选项生成时对存储值做 +1/-1 offset

## 历史来源（不再作为运行规则）

## 2026-08-19 Cleanup 吸收


这组 prompt 的结论已收束为 strict H1 题目语义、shared slots、S6 三状态与模式切换约束。

## 2026-09-07 Cleanup 吸收

- 8B.4.2 strict effective heading numbering authority（git `194b3fe`）
- 8B.4.3 / 8B.4.3.1 outline duplicate identity mapping closure（git `194b3fe`，大纲侧收口详见 `outline-numbering.md`）
- 8B.7 heading structure control surface sync（git `1f556f5`）
- 8B.7.1 diagnostic snapshot mode sync closure（git `1f556f5`）
- `ZCODE-DEEPSEEKV4-CONDITIONAL-STRICT-H1-POLICY-CLOSURE.md`（8B.9）、`ZCODE-DEEPSEEKV4-HEADING-POLICY-ACTIVATION-AUTHORITY-CLOSURE.md`（8B.10）、`ZCODE-DEEPSEEKV4-PLAIN-BODY-ONLY-STRICT-HEADING-EXCEPTION-CLOSURE.md`（8B.11；同批 8B.8 = 标准 EOF 新行策略），git `4729e0f` / `212481d`

这组 prompt 的结论已收束为：strict/loose 单一 effective 渲染 authority 与 slot 映射硬契约；控制面多入口同步 + Single Write Authority + 一次用户操作一次业务 transaction；headingDraft CLEAN/DIRTY/CONFLICTED 生命周期与跨文档/跨作用域隔离；Diagnostic Snapshot 纳入 effectiveMode/effectiveModeRevision 模式依赖与 stale 契约；`storedMode≠strictPolicyActive` 的分层激活模型与「纯正文无标题（plainBodyOnly）唯一豁免、出现任何 heading 立即恢复 strict 契约」的内容级判定。真实 Typora Runtime 视觉/手动验收待执行。
