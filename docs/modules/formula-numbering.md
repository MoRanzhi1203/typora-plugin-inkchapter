# Formula Numbering（公式编号权威链）

## 当前生产行为

以[产品行为基线](../specs/PRODUCT-BEHAVIOR-BASELINE.md)为准。正文使用独立编号节点，不挂接 MathJax 输入、不注入 `\tag` 或 `\phantom`，关闭后恢复原生呈现。块公式和行内公式使用各自的宿主；不得通过修改行内 TeX 修补显示。

![独立公式在右侧显示编号，源码中保留原始表达式](../illustrations/formula.svg)

Markdown 导出使用公式外编号，DOCX 使用 OMML 和 SEQ 域。检查时分别核对可见编号、原始表达式、实际字形边界和编号位置。真实窗口缺少匹配的渲染器、前台、编辑器、路径或构建证据时不得判为通过。

## 历史设计与旧版本验收记录

下文保留旧版本技术背景。其中瞬态注入、强制重渲染和替换用户标签的做法已停用，旧验收数字不代表当前版本。


## §1 权威链总览

```
CanonicalHeadingFrame（stableIdentity + semanticState.physicalLevel）
→ resolvePrecedingSemanticHeading（最近前置 canonical heading 身份）
→ 有效作用域（GLOBAL / CHAPTER / SECTION，含 strict H1 边界）
→ 公式序号（objectKind 独立计数）
→ canonical preset formatter → rawNumber（如 5.3-1）
→ 投影仲裁（FormulaProjectionController，单权威）
→ transient 渲染计划（MathJax hook 单稳定包装 + live context）
→ 原子发布 → 精确可见验证
```

- **Formula 必须复用 Phase 6 resolver**，不得复制标题收集/compareDocumentPosition/排除规则/语义角色映射，不得 fork resolver。
- 三关注点分离：stableIdentity（元数据/渲染生命周期，不编码序号权威）、semantic scope（只来自 snapshot+resolver）、ordinal（按当前逻辑文档序重算，旧可见数字不是权威）。
- `formula:${ordinal}` ≠ stableIdentity，仅为运行时序诊断键。
- **NO-SNAPSHOT 硬规则**：无快照/上下文不匹配/resolver 未就绪 → DEFER 语义投影、writes=0，不得空号、`()`、旧 DOM fallback、临时 global。

## §2 业务目标发现与基数（Phase 7R / 7R.1）

- **1 个逻辑公式 → 1 个 canonical 业务目标**；渲染产物（MJX-CONTAINER/SVG/mjx-assistive-mml/MathJax 后代）可作投影目标但**绝不进业务目标/序号序列**。
- 业务选择器 `FORMULA_LOGICAL_HOST_SELECTOR='.md-math-block'`（`div.mathjax-block.md-math-block.md-rawblock` 业务宿主）；旧 `MATH_HOST_SELECTOR` 不得作业务权威。
- 目标基数在 MathJax 生命周期全程稳定（渲染前/中/后恒等）；去重禁止用"TeX 文本相同/渲染编号相同/当前序号/数组下标"，必须用 DOM 包含关系与 canonical host ownership。
- renderer-not-ready → **DEFER**（writes=0）而非破坏性 BLOCK；渲染器出现后经既有信号自动 reconcile，禁点击/聚焦修复。
- 基数诊断文档感知化：生产标记只报观察事实（logicalFormulaHostCount/canonicalFormulaTargetCount/...），"expected" 侧需独立权威，否则 `NOT_APPLICABLE`；禁止把 fixture 数字硬编码进生产。

## §3 语义规划（Phase 7 迁移 / 7R.6）

- 公式语义解析显式化：`BOUND / LEGITIMATE_CHAPTER_FALLBACK / LEGITIMATE_GLOBAL_FALLBACK / TRANSIENT_UNRESOLVED`；临时解析器失效**禁止静默降级 GLOBAL**（会闪 `(1)(2)`）。
- 脱机构建候选（带 provenance），发布前复核 live 值。
- 原子发布：仅当候选 COMPLETE（doc 当前、epoch 不变、provenance 一致、每 host 有终解、无 TRANSIENT_UNRESOLVED、host 集匹配）才整体 swap；不完整则保留上一 COMPLETE 集 + writes=0 + 事件驱动至多一次跟进；planSetEpoch 仅在原子发布时递增。
- 公式计数器独立于 figure/table/code；进入新 section/chapter 按 preset 重置；global 连续；startAt 作用于 `{n}`；minDigits 只 pad `{n}`。

## §4 投影仲裁与单投影权威（Phase 7R.2 / 7R.2A1 / 7R.3）

- **一个公式只有一个可见投影权威**；标准模式禁止 `span.inkchapter-formula-number`。
- 策略分离：`FormulaSemanticPlan → FormulaProjectionArbitrator → 单一投影权威`（typora-native / inkchapter-native-transient / defer / explicit-user-tag-preserved）。
- `nativeNumberFound=false` **不代表** Typora 无可见原生号（检测器盲区）；拆 `NATIVE_NODE_DETECTED` 与 `TYPORA_NATIVE_NUMBER_VISIBLY_PRESENT`。
- 通过 transient `\tag{rawNumber}`（或证实的原生等价 seam）注入渲染输入；**不写回 Markdown**（before==after、不建 undo 条目）；用户显式 `\tag{X}` 保留（`EXPLICIT_USER_TAG_PRESERVED`）。
- 禁止全局 `File.option.autoNumberingForMath=false` 作为方案；临时抑制必须限定单次渲染事务、finally 恢复、异常安全、不跨公式/文档泄漏。
- **禁止假修复**：CSS 掩盖/位移/z-index/透明、setInterval 轮询偏好、程序化改全局偏好。
- 诊断代码纪律（7R.2A1）：`safeElementClassName()`（SVG `className` 可为 `SVGAnimatedString`）；forensic 三性 = READ-ONLY / NON-THROWING / NON-BLOCKING（`FORENSIC_FAILURE_BLOCKS_FORMULA_RECONCILE=false`）。

## §5 transient 渲染执行（Phase 7R.3.1 / 7R.3.2）

- 执行阶梯：PROJECTION-POLICY → HOOK-CALL → PLAN-LOOKUP(MATCHED) → INJECT → DELEGATE → OUTPUT(SEMANTIC_TAG_PRESENT) → COMMIT → VERIFY；缺一环即阻塞。
- **hook 单稳定包装 + LIVE CONTEXT PROVIDER**：安装一次（`MATHJAX_HOOK_INSTALLATION_COUNT=1`），安装不拥有文档身份；**每次 tex2svgPromise/tex2svg 调用重新 getLiveContext()**（安装时闭包会冻结 documentKey → 跨 revision/文档切换 DOCUMENT_MISMATCH）。
- 计划创建**不要求**渲染器就绪：PRE-RENDER 就绪（document/snapshot/host/source/desiredNumber/mode）与 POST-RENDER 就绪（渲染器存在/提交/验证）分离；`RENDERER_NOT_READY` 只意味 `PLAN_READY_BUT_OUTPUT_NOT_YET_RENDERED`。
- 语义投影签名：documentKey + host + sourceHash + rawNumber + projectionAuthority（host 是主身份，非字符串序数）；snapshot revision 仅 provenance（`REVISION_DRIFT_SEMANTIC_EQUIVALENT_ACCEPTED`），文档不一致永远拒绝。
- 源匹配归一化仅允许 CRLF→LF、trim 外层空白等有证据的步骤；重复源 → AMBIGUOUS 拒绝，禁止按 ordinal/最近公式猜测。
- 受控重渲染：目标精确逻辑公式、走 Typora 既有 per-block seam（`File.editor.mathBlock.renderUnder(blockElement, true)`）；禁止全局 `MathJax.typesetPromise(document)`、删全部 mjx、setInterval、合成点击。
- 错过首次渲染竞态：一次性受控恢复（`MAX_CONTROLLED_RECOVERY_RENDER=1`），per-host 状态机 idle→plan-ready→render-requested→rendering→committed。
- 静态事实：MathJax 显式 `\tag` 使 `currentTag.tag=X`，autoTag 仅在 tag==null 时生成 → ALL/AMS/OFF 下 transient `\tag` 均产出恰一个语义号。

## §6 动态重投影与精确验证（Phase 7R.3.3）

- 每 host 四状态：currentPlanned / lastInjected / lastCommitted / lastRenderRequested，全部按签名作用域；旧签名证据绝不证明新签名。
- 先全量逻辑重算 → 完整新 plan set → 与旧 diff → **受影响集** → 发布 → 仅对受影响既有 host 定向渲染；禁止逐公式交错"计算+渲染"。
- 一次性渲染预算按 `host + signatureHash` 键控（不是 host-only / planGeneration / revision）。
- **精确可见验证**：`extractVisibleFormulaTagTokens()` 读 MathJax 可见 tag；归一化仅限 trim、去一层外层括号、NBSP；`observedRawTag === expectedRawNumber` 严格相等（expected=1-1 遇 observed=1.1-1 必须 FAIL）；禁止 `text.includes(rawNumber)` 子串验证。
- 语义变化顺序：新完整 set 发布 → live hook 指向新 set → 旧证据失效 → 定向渲染 → hook 消费新计划（先发布后渲染，禁止反序）。

## §7 初始打开性能（Phase 7R.3.4）

- 单一协调器调度权威 `requestNumberingReconcile({reason, invalidation, documentEpoch, documentKey})`；多原因合并为一次执行（微任务/rAF）；`MAX_CONCURRENT_RECONCILE_EXECUTION=1`；执行中事件标 rerunNeeded 至多一次跟进；DOM 写前检查 epoch/key 过期则 `ABORT_STALE_TRANSACTION`。
- 语义指纹（只含影响编号的语义字段，排除 revision/调试串）+ 对象结构指纹 → 早期语义 no-op 门；**revision 变化不算变化证据**。
- 自变更边界：插件自身 DOM 变更（heading 装饰/caption/MathJax tag commit/outline/工具栏）不得回流成语义/结构失效。
- 每 reconcile 一次只读绑定会话：canonical heading 绑定收集一次，多目标文档序单次前向扫描 O(H+O)。
- MathJax hook 生命周期 UNINITIALIZED→WAITING_FOR_MATHJAX→INSTALLED；稳定态不重入安装路径。
- 性能目标：`OPEN_TO_STABLE ≤700ms`（硬 ≤1000ms）、一次稳定打开 reconcile 执行 ≤2；禁"隐藏延迟"式修复（全文档 opacity:0、等 1s、禁用 MathJax、全局关自动编号）。

## §8 激活模型与原子快照（Phase 7R.3.6）

- 语义签名（WHAT 应可见）与执行激活（WHICH 事务是当前的）分离：per-host `FormulaProjectionActivation`（activationId 单调、signatureHash、previousSignatureHash、state、rerenderAttemptCount、planSetEpoch、editorStructureEpoch）。
- 签名变化（即使 A→B→A）必须新 activationId；同签名重复 reconcile 复用激活；预算权威 = host+activationId（`MAX_CONTROLLED_RERENDER_PER_ACTIVATION=1`）；**历史签名非门控**。
- `editorStructureEpoch`：仅在真实源/业务结构变化时递增（heading 增删改级、公式逻辑宿主增删、文档切换）；MathJax 输出/装饰/outline/选择不递增。
- 异步守卫：transient plan 携带 planSetEpoch/activationId/signatureHash，lookup→inject→delegate→output→commit 全程同一身份；过期输出 `STALE_ACTIVATION_COMMIT_IGNORED`。
- 持久提交状态：lastCommittedActivationId/SignatureHash/RawNumber/PlanSetEpoch；可见已精确但元数据丢失时仅全部条件满足 `ADOPTED_EXISTING_SEMANTIC_OUTPUT`。

## §9 严格 H1 边界与共享作用域（Phase 7R.3.7）

- 严格 H1 双属性：`counted=false` + `opensNumberingBoundary=true`；新 H1 重置 H2/H3/更深计数、切断前结构祖先；`STRICT-FIRST-H1` 校验 ≠ 只允许一个 H1。
- `SemanticHeadingNumberState.strictBoundaryIdentity`（= 最近 H1 stableIdentity；strictBoundaryOrdinal 仅诊断不进可见编号）。
- 缺失层不造零：`STRICT_VISIBLE_ZERO_FILL_COUNT=0`，禁 1.0.1/0.1/1.0；缺父时抑制子级数字前缀而非压缩/替换层级。
- 共享 `ObjectSemanticScopeIdentity`；scopeKey：GLOBAL=kind+boundary+GLOBAL、CHAPTER=kind+boundary+chapterIdentity、SECTION=kind+boundary+chapter+sectionIdentity；strict GLOBAL 是 **H1 边界内局部**。
- 投影签名加入边界 provenance：Boundary A 1-1 ≠ Boundary B 1-1；边界变化但 raw 相同 → 新激活/新 provenance。
- Figure/Table/Code 复用公式解析合同：`CANDIDATE_IDENTITY_MISSING → TRANSIENT_UNRESOLVED → DEFER`（禁止→GLOBAL）。

## §10 稳定性 / 诊断纪律（Phase 7R.3.8）

- heading 语义指纹（每 heading 文档序：stableIdentity/physicalLevel/effectiveDepth/semanticRole/各级 ordinal/结构 identity/strictBoundaryIdentity/counted…）确定性；指纹未变 → 不递增 revision、不通知、不调度（`SEMANTIC_NOOP_REVISION_ADVANCE_COUNT=0`）。
- 语义状态与渲染器修复分离：heading DOM 重建允许渲染器修复，不得伪造新语义 revision。
- 边界审计压缩：normal 模式每次语义提交只发一条 `STRICT-NUMBERING-BOUNDARY-SUMMARY`；失败日志按 lastReportedFailureSignature 去重。
- 禁止硬编码 fixture 数字（33/55/4）进生产；禁止删除基数检查迁就错误。

## §11 Caption 热循环关闭与规范 Heading Frame（Phase 7R.3.9）

- 删除基于时间的延迟轮询（`CAPTION_DEFER_TIMER_POLLING_COUNT=0`）；`CaptionReconcileStateToken`（documentKey+editorStructureEpoch+heading 语义指纹+frame 指纹+target 指纹+settings 签名；无时间戳/尝试计数）。
- 瞬态失败状态机：IDLE → 首次瞬态失败 FOLLOW_UP_ALLOWED（至多一次合并跟进）→ 同 token 同失败签名复现 **PARK**；PARK 不自唤醒，仅真实权威变化唤醒；热循环熔断作安全网。
- 失败分类：身份类在单次跟进后仍不变 → `CANONICAL_INVARIANT_FAILURE`（保留上一完整集、PARK、一条定向 forensic）。
- **规范 heading frame 权威**：一次收集 + 一次 stableIdentity 分配 + 语义状态与 DOM 绑定同身份；frame 提交前校验 epoch/计数/身份集一致（semantic==binding==canonicalEntry）；Caption 用 `resolvePrecedingHeading(target, frame)` 返回 entry 本身，不得独立重收集。
- 34-vs-33 取证分类：多收集/漏收集/同 heading 不同身份/DOM 变化/重复身份/隐藏瞬态，先证后断。

## §15 公式编号源码持久化（R10）

- 渲染层投影保持不变；源码持久化模式新增可移植表示：
  - 无 `\tag{}` 的公式：在 `$$…$$` 之后插入独立段落 `（1-1）`；
  - 已有 `\tag{…}`：只替换标签内容，不插入第二套编号；
  - 多行 / `aligned` / `cases` / `matrix` / 空公式块只读取结构，不改写 LaTeX 正文。
- 编号消费 `computeSemanticHeadingNumbers()` 的章节/节序号与对象编号预设（全局 / 章节 / 节内）。
- 已知边界：`（1-1）` 是普通 Markdown 段落，**不是** MathJax 原生 tag；Word/PDF 的最终编号排版由 Typora 宿主导出完成，当前 Runtime 验收只验证源码副本与 DOM 文本，未声称已验证 Word 原生 SEQ 字段或 PDF 排版。
- **结构变化自动修正（R11）**：标题编号语义提交（章节移动、标题层级/文本/顺序变化）后，若对象编号处于源码持久化模式，失效的源码编号会按新章节自动重写，即使 `syncTiming=manual`。自动修正只在 `existingCaptionPolicy` 为 `adopt` / `replace` 时执行；`preserve` / `detect-only` 永不改写源码。写入走 `File.reloadContent` 保留撤销历史，并以 `lastWrittenHash` 阻断自身写入回流。
- 相关：`src/heading-numbering/object-number-persistence.ts`、`src/heading-numbering/object-number-persistence-service.ts`、`src/runtime/object-number-acceptance-runner.ts`。

## §16 编号可见性收口（R11，2026-11）

- **真实根因**：设置中「公式编号」为启用、编号实现为「Typora 原生」，而 Typora 的 `auto_numbering_for_math` 为空（关闭）。`formulaMode='typora-native'` 时插件原样让出投影，普通 `$$…$$` 不会得到任何编号，界面表现为“已启用但无编号”。
- **有效模式解析**（`resolveEffectiveFormulaMode`）：保存的 `formulaMode` 永不改写；启用状态下只有 Typora 策略为 `all`（全文自动编号）才由 Typora 投影，`off` / `ams` / `unknown` 一律由墨章以 `inkchapter-native-transient` 接管。审计：`FORMULA-NATIVE-NUMBERING-FALLBACK`。
- **空公式**：零长度源码不再直接 DEFER，瞬态输入改为 `\phantom{}\tag{rawNumber}`——保留不可见主体，只显示编号，避免裸 `\tag` 导致 MathJax 空容器。
- **源码模式按公式去重**：不再因 `storageMode=source` 整体关闭公式投影。`scanFormulaSourceNumberParagraphs()` 逐公式读取紧邻 `$$…$$` 的源码编号段落；仅当该段落存在且与当前计算 `rawNumber` 严格相等时才跳过该公式的投影（`FORMULA-SOURCE-NUMBER-DEDUPE`）。标题归属逻辑不参与公式判断。
- **文档级覆盖与切换**：`file:open` 时重新应用对象编号渲染策略，文档级 `storageMode` 覆盖即时生效；设置改变经 `applyFormulaSettings()` 立即刷新。
- **章节移动联动**：移动标题/整节会在编辑 DOM 产生 heading 结构 mutation（`mutationIndicatesEditorStructureChange`）→ 递增 `editorStructureEpoch` 并以 `HEADING_SEMANTICS_CHANGED + OBJECT_STRUCTURE_CHANGED` 调度 reconcile → 标题服务提交新的 canonical frame → 公式用 `resolvePrecedingSemanticHeadingBatch()` 重新绑定前置标题并生成新投影签名。编号随新章节/节序号更新，不依赖定时轮询或文档重开；`SEMANTIC_NOOP` 快速路径只在标题语义指纹完全不变时跳过。真实 Typora 已验证三种路径：文档级整节移动、直接移动编辑区章节 DOM（公式宿主不重载，800ms 内完成重投影与重渲染）、用户学术模板章节移动（标题 `5.3→6.3`，公式 `5.3-1→6.3-1`）。
- **公式 / 标题编号一致性**：公式的 `chapterOrdinal` / `sectionOrdinal` 与标题投影来自同一个 committed canonical frame，逐公式校验“公式编号前缀 == 前置标题投影编号”。H2 下无 H3 的公式允许按文档规则回退到章作用域（标题 `5.1` + 公式 `5-1`）；若该级标题没有投影编号（例如标题编号只显示到 H2），公式仍按语义编号，不伪造标题文本。整节移动、DOM 直接移动与用户模板移动后均保持该一致性。
- **真实 Runtime 验收**：`pnpm run accept:formula-numbering`（夹具 `FormulaNumbering-R11-Runtime-Acceptance.template.md`；运行器 `src/runtime/formula-numbering-acceptance-runner.ts`）以 DOM 优先方式验证真实 `.md-math-block` 内的可见编号节点、唯一性、右侧对齐、逐公式计划一致性，以及章节/设置/结构变化后的稳定重投影。结果记录见 [runtime-verification](../operations/runtime-verification.md)。

## §17 统一对象编号作用域（R12，2026-11）

- **物理标题路径**：`SemanticHeadingNumberState` 新增 `physicalPathByLevel`（H1–H6 祖先序号）。它由 `computeSemanticHeadingNumbers()` 在同一语义计数器内产生，从 H2 开始时， H1 文档题目不占路径槽位；对象前缀只从这里读取，永不解析 DOM 文本、`data-inkchapter-heading-number` 或可见编号。
- **显式作用域**：`ObjectNumberingConfig.scope`（可选）定义 `resetLevel`（`document` 或 H1–H6）、`prefixLevel`（`none` 或 H1–H6）、`style`（dot/dash）与 `missingLevelPolicy`（`nearest-ancestor` / `document` / `diagnostic`）。`resolveObjectNumberScope()` 是四类对象共用的唯一解析器。
- **不再隐式降级**：显式作用域下缺少指定层级时不会把 H2 前缀改成章前缀，而是按配置回退：最近上级标题、全文连续编号或报告诊断。公式规划器通过 `FormulaSemanticContext.resolvedScope` 消费预解析结果，`effectiveScope` 仅用于投影布局（section/chapter/global），不改变用户选择。
- **兼容**：标准预设（global / chapter / section）已改为读取标题显示路径（见 §18），默认配置下的编号结果与旧语义一致；`legacy-custom` 仍走原模板路径。显式 `scope` 未保存时迁移不写入，切换「编号类型」预设会清除显式作用域。
- **结构联动**：R11 的结构变化自动修正链路复用同一解析器，章节移动后公式源码编号与投影编号一起更新；`preserve` / `detect-only` 仍不改写源码。
- **诊断**：`OBJECT_NUMBER_SCOPE_MISSING_LEVEL` 只在 `missingLevelPolicy='diagnostic'` 且存在真实题注补丁时产生，带准确行号与「同步对象编号」修复入口。

详见 `src/heading-numbering/object-scope-config.ts` 与 `src/heading-numbering/semantic-heading-numbering.ts`。

## §18 公式与标题的层级关联修复（R12）

- **根因**：公式前缀此前由语义深度（chapter/section ordinal）推导，标题显示却由物理 `computeHeadingNumbering()` 计数器决定。两者在「中间标题不编号、跳过层级、`restartAfterLevel: null`、自定义 `startAt`、关闭某级标题」时会产生不同结果。
- **修复**：新增 `computePhysicalHeadingPaths()`，直接从标题显示的计数器生成 H1–H6 物理路径：
  - 从 H2 开始时， H1 文档题目不占路径；
  - 关闭的级别、超出 `maxDepth` 的级别、未配置的 loose H6 不参与路径；
  - 未编号标题不贡献自身层级，且其后代省略该层级；
  - 从 H2 开始时，在第一个缺失中间层级处截断（对齐“零填充抑制”）。
- **消费方式**：图片 / 表格 / 代码 / 公式的标准预设（chapter/section）改为从该路径取前 1/2 个可见分量，并按“最后一个分量的所属标题身份”分组计数；显式作用域仍按用户选择的重置/前缀层级解析。
- **验证**：`object-scope-hierarchy.test.ts` 覆盖未编号中间标题、连续计数、自定义起始值、关闭层级、严格缺层级五类回归；标题显示与公式前缀逐项一致。

## §19 行内公式渲染安全（R12 / R13）

- **第一层根因（R12）**：`MathJax.tex2svgPromise` / `tex2svg` 是**全局共享**的渲染入口，行内 `$…$` 与块级 `$$…$$` 都会经过它。旧逻辑只按 TeX 源哈希匹配块公式计划：当行内公式与某个块公式内容相同（例如 `$a = 1$` 与 `$$ a = 1 $$`），行内调用被误判为块公式并注入 `\tag{…}`，MathJax 在行内模式拒绝 tag，行内公式空白或返回错误节点。
- **第二层根因（R13，真实 Typora 验收定位）**：修完注入污染后，真实验收仍返回 `HOST_RENDERED_NO_INLINE_HOSTS`（`.md-inline-math` 数量为 0）。解码 `%APPDATA%\Typora\profile.data`（Typora 以十六进制存储 UTF-8 JSON）后确认是 **Typora 原生数学设置**导致，与编号算法无关：
  - `strict_mode: true` → 严格 Markdown 解析，`$...$` 不被识别；
  - 缺少 `enable_inline_math`（偏好设置 → Markdown → 语法支持 → Inline Math）→ 行内公式功能本身关闭。
  - 块级 `$$...$$` 不受这两个开关影响，因此块公式验收一直是 PASS，掩盖了行内宿主根本没有生成。
- **宿主识别（Typora 1.6.7 真实渲染契约）**：从 Typora 渲染器 `appsrc/window/frame.js` 确认：
  - 行内渲染：`MathJax.tex2svgPromise(tex, { display: false })`（同步入口 `tex2svg` 同样带 `display:false`）；
  - 块级渲染：`MathJax.tex2svgPromise(tex, metrics)`，`metrics` 是 `MathJax.getMetricsFor(...)` 度量对象，**不含 `display`**。
  - 因此 `display:false` 是可靠的行内身份，`display` 缺失即块级路径；无需扫描 DOM 猜测宿主。
- **修复**：
  - `prepare()` 对 `display === false` 的明确行内渲染直接跳过注入并记录 `FORMULA-MATHJAX-INLINE-SKIP`（真实验收：15 次行内调用全部跳过，注入 175 次均为块级）；
  - 块级渲染保留 transient tag 注入；
  - **异常兜底**：注入后的 `tex2svgPromise` 同步抛错、Promise 拒绝、或返回 `mjx-merror` 错误节点时，用**原始 TeX** 重试一次（`FORMULA-MATHJAX-TAG-RENDER-FALLBACK`）；`tex2svg` 同步入口同样处理；
  - 实时上下文 provider 抛错时降级为“无上下文”，绝不冒泡到宿主渲染器；调用统计随验收报告输出；
  - 新增只读模块 `src/infrastructure/typora-native-settings.ts`：读取 `profile.data` 的 `strict_mode` / `enable_inline_math` / `auto_numbering_for_math`（**绝不写入**），设置页「公式编号」在原生开关关闭或严格模式开启时给出明确提示与修复路径。
- **验证**：
  - 单元：`mathjax-inline-math-safety.test.ts`（行内 promise/sync 不注入、块级 `display:true` 与 `display` 缺失仍注入、拒绝/错误节点回退、统计计数）；`typora-native-settings.test.ts`（hex/JSON 解码、禁用与严格模式提示、不可读时不猜测）。
  - Runtime：公式验收夹具加入 `$a=1$`、`$E=mc^2$`、`$\frac{a}{b}$`、`$\alpha+\beta$`、与块同源行内、列表、引用、表格单元格。`inline.host-rendered` 现在是**硬门禁**：源码含 `$...$` 但宿主为 0 直接 FAIL，并在 detail 中给出 Typora 原生设置状态；不再把 `HOST_RENDERED_NO_INLINE_HOSTS` 当作 PASS。真实结果：7 个行内宿主、7/7 获得 MathJax、无 tag/编号；块级 7 个公式编号全部正确（`1.1-1`…`1-2`）。

## §12 启动时序与权威门禁（Phase 7R.3.9R）

- 分离 `AUTHORITY_NOT_READY` 与 `POST-READY TRANSIENT_UNRESOLVED`；显式状态机 NO_DOCUMENT / WAITING_FOR_DOCUMENT_CONTEXT / WAITING_FOR_HEADING_AUTHORITY / READY。
- READY 判据：文档上下文业务就绪 + captionDocumentKey==active + 已提交 CanonicalHeadingFrame 且 frame.documentKey==active 且为当前已提交帧；**空帧（entries=[]，合法无标题文档）也 READY**；禁止用 headingCount==0 或 snapshotRevision>=0 当就绪代理。
- 权威就绪前早期门：在 collectTargets/resolver batch/plan 构建/重试机之前；只记录合并 pending intent（latest wins）；`PREAUTH_*` 计数全 0。
- 唤醒事件 = CanonicalHeadingFrame COMMITTED；先订阅再回读当前 frame 防 missed-wakeup 竞态；文档切换立即失效 A 权威状态/pending/重试，A 旧 plan 不得作 B 语义回退。

## §13 贯穿性纪律

- 真实制品激活验证（SHA 闭环）才能验收语义；vault-only 启动（禁直接打开 .md）；禁止全局 Typora 设置变更；禁止源文本改写；禁止时间轮询/防抖修正确性；Git 只在真实 Runtime 证明后提交。

## §14 公式正确性收口（PA-10 / PA-11 / PA-12 / PA-13 / PA-14，2026-10）

- **PA-10 相同 TeX 不能按 `sourceHash` 唯一匹配**：重复公式会命中 `AMBIGUOUS_SOURCE_MATCH`，此时编号已被消耗 → 表单层必须用「host 身份 + 文档次序 + hash 校验」三段匹配（`formula-projection-controller.ts`）；禁止“就近随便选”放宽。
- **PA-11 空公式也必须消耗编号**：`$$$$` 等空公式要显示编号，否则后续公式编号出现空洞；新装默认公式编号作用域为**节内**（`DEFAULT_OBJECT_NUMBERING_CONFIG` 的 section-dash，`object-numbering-engine.ts`），显式 `global` 仍保留（`object-numbering-presets.ts`）。
- **PA-12 / PA-13 渲染失败必须归还预算**：MathJax 渲染失败按签名有界重试（≤3），失败即归还编号预算；禁止无限注入 `\tag`。
- **PA-14 纯 selection / caret 帧不触发全文结构化诊断**：刷新原因经 `refresh-reason-policy.ts`（`decideRefreshBatch` / `FORCE_REFRESH_REASON_IDS`）裁决，只用 `editor-click` / `editor-mutation` 等真实原因。
- **台账口径**：`runtime/evidence/formula-latency-closure-20261027/FINAL-REPORT.md` 的 `FINAL_DECISION=PARTIAL`；公式 GUI 夹具验收（重复 TeX / 空公式 / 默认节内编号）与 P95 预算仍未闭环，见 [known-gaps](../roadmap/known-gaps-and-deferred-work.md) §B。
- **口径更正**：§A 曾把“分段式公式自动编号”标为 `REDEVELOPMENT_REQUIRED`，与现行 `PA-11` 实现（新装默认节内编号）冲突，已更正该行。
