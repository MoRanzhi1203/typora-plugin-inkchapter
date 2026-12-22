# 从宿主入口追踪一次操作

完整包在 [main.ts](../../src/main.ts) 建立服务、命令与页面；组合包从 [catalog.json](../../src/modules/catalog.json) 选择能力。各入口、配置键、必需与可选服务见[功能图谱](../features/README.md)。两种安装共享源码，但完整包的工作台、批处理和右键扩展不能从一条注册记录推断为单装已有。

![从用户操作追踪到代码入口](../illustrations/modules.svg)

源码定位、候选构建和专用测试库见[本地开发工具](local-development.md)。按需扩展的生成、测试、构建、升级和回滚见[声明式扩展 SDK](rule-sdk.md)。

离线安装器和开发工具共用 [module-manager.mjs](../../scripts/module-manager.mjs) 的依赖解析、受审构建安装及独立回退。单模块请求进一步限制整个候选与旧包的差异，不能用一个模块的名称隐藏其他增删或版本变化。旧包摘要必须与安装账户保存的记录一致，首次安装没有回退点。整包替换不编辑用户文稿或配置。

## 装载、启停与退出

[ModuleRuntime](../../src/core/module-runtime.ts) 的 resolveModules 校验核心 ABI、宿主能力和必需依赖，按依赖序启动。当前目录全部是 open 激活。scope.expose 在初始化期间登记[可调用动作](agent-bridge.md)，成功后批量生效；停用、初始化失败和退出时撤销。完整包使用同一依赖解析器和动作注册中心绑定现有服务。scope.provide 发布声明的能力，get 允许可选服务缺席；own 登记清理，run 向异步工作传入 AbortSignal。组合包通过 [ModuleManager](../../src/core/module-manager.ts) 计算变化并调用运行时 change，启动异常撤销已建立资源；退出按逆序释放，组件内也逆序清理监听、菜单、观察器与订阅。不要从可选消费者反向加载实现，或把一次读取到的编辑器 DOM 当作永久身份。

设置页按必需依赖顺序启动，按反向顺序停用，涉及多项时先显示清单。忙碌模块、正在保存的配置、被替换的配置文件和失效代次会阻止切换。开关提交经[设置事务](../../src/infrastructure/settings-transaction.ts)锁定本库固定文件，对照原值，临时写入、同步、原子替换并读回；不把框架异步返回当成已保存。自愿遵守锁的写入方互斥，独立外部程序仍可能在最后一次核对后改写文件。

替换前失败按相反顺序恢复启停状态。出现「恢复未确认」时停止继续操作，保留当前文件，先保存用户文档、退出所有使用该库的窗口，再比对本库 data 下的墨章设置和已知健康备份。仅在确定进程均已结束后处理残留锁；不要把临时文件直接当成设置。重新启动后核验实际装配。

|操作|读什么|何处提交或结束|
|---|---|---|
|标题变动|文稿、文档覆盖、合法前缀及层级；heading.facts 提供可选快照|编号服务规划受管范围，导航按当前标题重绘，不从 DOM 反写编号|
|检测/修复|check 独立产出记录，repair 获取 document.check 与 document.source|仅用户确认或授权策略可提交；过期位置重算，成功刷新计数|
|图片|image-edit 读取当前引用；集中目录可由 library.folder 提供|引用补丁与复制、上传、清理分开。撤销文本不回滚网络|
|导出|Word 与 web-render 按可用服务读标题、公式、题注；PDF/PNG 依赖 export.web|生成目标文件，不以导出回写当前稿件；切稿后校验任务身份|

## 从编辑到保存

[SourceLease](../../src/infrastructure/document-source-transaction.ts) 记录 key、renderer、editor、可选 root、generation、revision 和原始 Markdown。经 [source-session](../../src/modules/source-session.ts) 读取，计划记录精确 before，按 action 校验当前宿主、代码围栏等不可改范围和版本，再一次提交。界面打开期间换稿、撤销、换代或外改，旧租约不能继续写。回调只应处理当前任务，不把丢失焦点当作保存成功。

confirmDiskSave 在有限的 100/300/700/1400 ms 等待后比对落盘值；任务过期返回 SUPERSEDED，未核实返回 DISK_UNCONFIRMED，均不重放旧缓冲区。可否决阶段以外的写盘属于宿主，见[恢复边界](../features/save-protection.md)。

## 设置与回归入口

[默认值](../../src/settings/default-settings.ts) 与[独立控制迁移](../../src/settings/independent-controls.ts) 分开。既有 numberingStart 优先，历史 strict/loose 分别映射 H2/H1；旧布局按起始级别迁移，现有独立布局覆盖历史值。文档标题规则用本稿覆盖解析，与编号启停无关。迁移后不再从旧字段推导运行时开关。

开发验证从 module-runtime、independent-controls、config-migration、main-save 和各功能页指向的测试进入；静态环检查不能替代宿主事件测试。后续独立运行和外部联通工作应以这些已存在的服务、可撤销操作和授权边界作为输入。[Agent 联通候选](agent-bridge.md)仅在本机明确开启后使用独立连接程序。检查和修复规划按可选服务提供；批准后的正文修改只经 document.source 的 agent 动作提交。组合包按已安装的导出模块、image-edit 和 library 注册能力；选装 github 模块会带入 library，并提供按配置授权的 GitHub 目录与文件读取；本地组合不载入联网服务。完整包另接 GitHub 图床与跨仓清单。专用接收会话通过同一连接领取本机确认的范围，回传文字不授予写入权；完整包与组合包共用编辑器命令及取消逻辑。任务审批、传输和远端新建权限见[工具目录](agent-bridge.md)。

## 语义边界与核查矩阵

分类指当前工程判断，不代表实机验收结果。稳＝已实现且无需修改；优＝已实现但需要优化；重＝存在重复实现；缺＝存在架构缺陷；增＝需要新增；缓＝暂不引入；阻＝存在外部阻塞。模块列直达组合包入口；完整包由 main.ts 装配，表中给出关键调用或协作对象。功能页列出每个入口的用法和依赖。

|模块|分类|关键调用或协作对象|理由与验证方法|参考|
|---|---|---|---|---|
|[source-safety](../../src/modules/source-safety-entry.ts)|优|SourceSession → DocumentEditGuard|换稿/另存时拒绝旧预览；实测撤销、保存、重开|O2|
|[navigation](../../src/modules/navigation-entry.ts)|稳|NativeDragBridge → treeRoot|原生大纲与正文目录；折叠、拖动后核对跳转|O2|
|[formula](../../src/modules/formula-entry.ts)|优|formulaAction → objectRules|独立公式按章重置，行内排除；核对 OMML、SEQ 与源码|Q2/P|
|[code-fold](../../src/modules/code-fold-entry.ts)|稳|foldActions → CodeFenceToolbar|收起后复制、展开和四格式导出保留末行|O2|
|[library](../../src/modules/library-entry.ts)|优|ImageDocumentScopeService → ImageScopeStore|同图多稿、改名和未引用报告；单稿缺席不能证明可删|O1|
|[github](../../src/modules/github-entry.ts)|稳|repositoryPreferences → repositoryAccess|校验私库权限、撤销与本地组合包离线；凭据不可移植|O1|
|[paragraph](../../src/modules/paragraph-entry.ts)|优|ParagraphControl → resolveParagraphLayoutSettings|缩进 0 不能回退；检查对象段落、切稿和各层覆盖|Q1|
|[headings](../../src/modules/headings-entry.ts)|优|TypographyControl / reconcileNativeHeadings|区分维护、显示、检测；改章后检查前缀及保存|Q1/Q2|
|[image-edit](../../src/modules/image-edit-entry.ts)|优|imageEditAction / convertImageReferences|四种存储互转、剪切与拖角，核对路径、属性、身份|O1|
|[check](../../src/modules/check-entry.ts)|优|DocumentDiagnosticsAuthority → resolveDiagnosticProfile|无效配置报行，代码与元数据不触发正文规则|O1|
|[repair](../../src/modules/repair-entry.ts)|优|DiagnosticFixController / planAgentFixes|预览单选/批量差异，冲突拒绝，撤销核对原稿|O2|
|[word](../../src/modules/word-entry.ts)|重|exportContext → bindFormulaDocxExport / bindWordLayout|两条入口共享语义；核对标题、域更新、媒体与隐私|P|
|[web-render](../../src/modules/web-render-entry.ts)|重|exportContext → bindNumberedHtml|完整包和组合包各自生成计划；离线检查锚点与公式|Q2/P|
|[pdf](../../src/modules/pdf-entry.ts)|稳|acquirePrint → 宿主打印|分页底边、跨页长表、短代码和题注同页|Q1|
|[png](../../src/modules/png-entry.ts)|优|bindPngCapture / bindFormulaImageExport|按宽度逐段检查长图接缝、末行和独立公式号|Q1|
|[figure-caption](../../src/modules/figure-caption-entry.ts)|优|collectFigures / figureBindings → captionFeature|单图表达式，剪切和移动前后只有一个图名|Q2|
|[table-caption](../../src/modules/table-caption-entry.ts)|优|collectTables / bindTableCaptionGap → captionFeature|上方居中、表格可编辑、移除不误删数据|Q2|
|[code-caption](../../src/modules/code-caption-entry.ts)|优|collectCodeFences → captionFeature|上方左对齐、围栏伪链接不入索引、折叠后无重影|Q2|
|[agent-bridge](../../src/modules/agent-bridge-entry.ts)|阻|addAgentPage → actions / UiConfiguration|当前依赖和分支超出旧部署范围，需来源核验；三客户端并发、撤权、断线再连|O2|
|[文档属性](../../src/modules/document-properties-session.ts)|优|capture → editProperties → SourceSession.commit|稀疏覆盖、完整固化、迁移预览，换目录与新用户设置重开|Q1/O1|
|[对象索引](../../src/heading-numbering/document-object-registry.ts)|优|对象记录 → 引用位置与上下文|改名、移动、复制、冲突、失效与撤销后从源码重建|Q2/O1|
|[导出计划](../../src/modules/export-plan.ts)|缺|组合包 exportContext 与完整包 exportNumbers|当前并行生成部分事实，须用同稿核对缺失前缀、字号和链接|Q1/Q2|
|[标题引用与删除决策](../../src/heading-numbering/object-manager-dialog.ts)|增|对象列表 → 目标与影响预览|测试取消、保留失效、保留文字、改绑及旧版本拒绝|Q2/O1|
|跨稿链接、引文管理、执行引擎|缓|见下方范围决策|仅以显式授权样本和可复现试验评估，不加载文稿指定的程序|O1/P/Q3|

### 参考与取舍

- Q1：[Quarto 项目配置](https://quarto.org/docs/projects/quarto-projects.html)、[文档选项](https://quarto.org/docs/reference/)和[元数据合并实现](https://github.com/quarto-dev/quarto-cli/blob/main/src/config/metadata.ts)。借鉴目录、文档和格式分层；Quarto 部分列表会合并，墨章只覆盖已声明的字段，显式 false、0 不表示继承。专业排版是输出选择，不执行项目脚本或自动读取上级目录配置。
- Q2：[交叉引用](https://quarto.org/docs/authoring/cross-references.html)与[过滤器源码](https://github.com/quarto-dev/quarto-cli/tree/main/src/resources/filters)。借鉴按种类分离标签、计数器、章节重置、题注和引用文字；沿用现有 Markdown 链接与公式身份，不把 Quarto 的专用标签或引用写进普通稿件。
- O1：[Properties](https://help.obsidian.md/properties)、[反向提及](https://help.obsidian.md/plugins/backlinks)、[出链](https://help.obsidian.md/plugins/outgoing-links)与[公开类型](https://github.com/obsidianmd/obsidian-api/blob/master/obsidian.d.ts)。MetadataCache 区分已解析、未解析关系和变更通知；文件改名有独立 API。借鉴源位置、目标及计数分离。普通文字相似只可提示，不能猜测绑定。保留嵌套命名空间，不依赖其他编辑器的属性面板能编辑它。
- O2：[开发文档](https://docs.obsidian.md/)和[示例插件](https://github.com/obsidianmd/obsidian-sample-plugin/blob/master/src/main.ts)演示命令、设置页、事件及定时器的注册。墨章通过已有 scope.own、scope.expose、AbortSignal 和逆序释放实现生命周期；这里只比较公开契约，不推断闭源内部实现。
- P：[Pandoc 手册](https://pandoc.org/MANUAL.html)、[Lua 接口](https://pandoc.org/lua-filters.html)、[3.2 DOCX Writer](https://github.com/jgm/pandoc/blob/3.2/src/Text/Pandoc/Writers/Docx.hs)。以本机 3.2 实测为界，转换和格式选择见 [Word](../features/word-export.md)。
- Q3：[Quarto 扩展](https://quarto.org/docs/extensions/)与[计算缓存](https://quarto.org/docs/projects/code-execution.html)。扩展、过滤器和执行环境都是受信代码；只研究职责，不移植运行时或第三方实现。

### 可选范围决策

1. **引文**：3.2 的 Markdown Reader、内嵌 CSL references、Citeproc、HTML 与 DOCX 可以配合。已有 Bibliography 样式不是文献库。后续从用户选择的 BibTeX 或单文件 references 导入，按唯一键插入标准引文，检查缺失和冲突，派生反向引用，按许可明确的 CSL（含 GB/T 7714）生成文末列表。需先解决当前 GFM 与 Markdown Reader 差异、宿主内预览及样式授权；暂不自动解析外部文献路径。
2. **跨稿**：先用标准相对路径及片段，按来源文件目录解析。指定根内建立可丢弃的来源、目标、片段和版本索引。验证移动前后的确切目标，预览改写，遇到跳出范围、重解析点、重名、未保存稿或外部修改即停止。没有多稿事务时不自动迁移，不默认扫描库或磁盘。
3. **可复现研究**：现有 Agent 事务能更新已授权文稿，不能由此推导代码执行权。未来由独立授权的执行环境记录输入数据摘要、代码与依赖版本、种子、图表和结果摘要；比对变动后预览更新，检查稿件版本再提交。缺少隔离执行、产物验证和撤销契约前，只规划一致性报告，不在打开或导出时运行代码。
