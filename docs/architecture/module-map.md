# 从宿主入口追踪一次操作

完整包在 [main.ts](../../src/main.ts) 建立服务、命令与页面；组合包从 [catalog.json](../../src/modules/catalog.json) 选择能力。各入口、配置键、必需与可选服务见[功能图谱](../features/README.md)。两种安装共享源码，但完整包的工作台、批处理和右键扩展不能从一条注册记录推断为单装已有。

![从用户操作追踪到代码入口](../illustrations/modules.svg)

源码定位、候选构建和专用测试库见[本地开发工具](local-development.md)。按需扩展的生成、测试、构建、升级和回滚见[声明式扩展 SDK](rule-sdk.md)。

离线安装器和开发工具共用 [module-manager.mjs](../../scripts/module-manager.mjs) 的依赖解析、受审构建安装及独立回退。单模块请求进一步限制整个候选与旧包的差异，不能用一个模块的名称隐藏其他增删或版本变化。旧包摘要必须与安装账户保存的记录一致，首次安装没有回退点。整包替换不编辑用户文稿或配置。

## 两种安装形式与授权范围

完整包适合日常写作。组合包也有界面，但只挂载选中并成功启用的入口；例如 check 提供命令与 CheckView，不创建完整包的状态方块、三页工作台或文档属性面板。模块列表与当前可用动作分别核对，停用或缺少依赖时以实际服务为准。下表的独立操作均不需要连接器。Agent 列指已启用 agent-bridge、通过来源审核并获对应授权后的能力，不代替客户端实连验证。

|任务与模块|完整包独立操作|组合包启用后|Agent 与权限|
|---|---|---|---|
|检查 check、纠错 repair|状态方块、定位、预览|检查当前文档；修复另需 repair 和 source-safety|读诊断需正文及检查权限；修复需对应提案、确认和同版本事务|
|标题 headings、目录 navigation|维护、显示、检测分别设置|各自命令和配置，服务可按需提供标题事实|大纲与章节只读；改号、移动须有写入授权|
|图表代码题注、formula|对象页、命令与正文入口|各 caption 模块和独立公式号，无综合对象页|object.list/read/links 随对象动作注册；组合包由 code-caption 接入，写入另行校验|
|图片 image-edit、library、github|图片页、图片与资源设置、批量处理|按模块提供图片编辑、图库和仓库服务，无完整批处理页|引用查询与资源操作分别授权；私有仓库访问不随正文权限开放|
|锁定和恢复 source-safety|顶部锁、恢复入口、保护命令|锁定和恢复命令，编辑守卫|只读状态与切换分别校验；写前重验绑定、版本和锁|
|ICME 文档属性|编辑显式覆盖、主动固化或恢复继承|无完整属性面板，按各模块支持的配置读取|偏好操作不等于 YAML 写入；文档不能授予权限|
|word、web-render、pdf、png|四种宿主导出|Word、网页独立；PDF 和 PNG 依赖 web-render|仅开放已注册的导出动作，需目标与导出授权|
|模块生命周期|按可用配置启停|按依赖顺序开启，逆序回收订阅和动作|查询、开关及安装权限独立；变更后旧代次不可用|

完整包的 [Markdown 文档库](../features/document-library.md) 复用 library 和 github，不新增模块。命令与窗口经 [资源服务](resource-library.md) 访问存储。只读概况单独授权，未向外部客户端开放。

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

以下按用户操作归并，前 19 行对应 catalog 中实际可装配的入口，其余为同一服务中的职责。链接给出源码，完整包从 main.ts 调用。这里的决策不是验收结果。「启用时」指模块存续期间保留编辑所需的订阅；「请求时」只对计算、网络、面板或导出任务而言，命令及宿主钩子仍需注册。除明确列出的解析器、宿主与外部工具，均复用已有依赖；未列存储的投影、导航和反查不另落盘。未列出的 Typora、Pandoc 能力均无等价替代；下表的确定性文档操作和安全检查均不委托 Agent，由 Agent 调用相同入口。

|功能与源码|实现／决策|需求与定位|入口|可复用能力|运行、持久化与依赖|重复、取舍及影响|验证|
|---|---|---|---|---|---|---|---|
|[source-safety](../../src/modules/source-safety-entry.ts)|已实现／KEEP|核心：防覆盖、并发和恢复|SourceSession → DocumentEditGuard|原生保存不足|编辑期；恢复快照|复用绑定和事务，删会失去冲突拦截|换稿/另存时拒绝旧预览；实测撤销、保存、重开|
|[navigation](../../src/modules/navigation-entry.ts)|已实现／KEEP|核心：大纲、TOC、章节收展、文件定位|NativeDragBridge → treeRoot|原生树与 TOC|编辑期；显示偏好|增强原树，独立重建会错位|原生大纲与正文目录；折叠、拖动后核对跳转|
|[formula](../../src/modules/formula-entry.ts)|已实现／KEEP|核心：独立公式号，禁止题注和注入 tag|formulaAction → objectRules|原生数学／Pandoc 数学转换|启用时；源码身份|共享编号规则，删会失去章号和域|独立公式按章重置，行内排除；核对 OMML、SEQ 与源码|
|[code-fold](../../src/modules/code-fold-entry.ts)|已实现／SIMPLIFY|可选：长代码预览与复制|foldActions → CodeFenceToolbar|原生围栏|启用时；只存偏好|同一折叠状态；切稿释放旧视图，失焦须在旧稿完成|收起后复制、展开和四格式导出保留末行|
|[library](../../src/modules/library-entry.ts)|已实现／LAZY|核心可选：图库、引用、分享|ImageDocumentScopeService → ImageScopeStore|无|引用跟踪；图库与授权范围|按需查目录；不扫描全盘或直接清理孤图|同图多稿、改名和未引用报告；单稿缺席不能证明可删|
|[github](../../src/modules/github-entry.ts)|已实现／EXTERNAL|可选：私有图床、仓库分享|repositoryPreferences → repositoryAccess|无|请求时；外部 GitHub、凭据隔离|共享仓库授权，删除将无法读取私图|校验私库权限、撤销与本地组合包离线；凭据不可移植|
|[paragraph](../../src/modules/paragraph-entry.ts)|已实现／KEEP|核心：正文缩进与段落覆盖|ParagraphControl → resolveParagraphLayoutSettings|原生样式部分|编辑期；偏好或文稿|沿用排版，移除影响零缩进|缩进 0 不能回退；检查对象段落、切稿和各层覆盖|
|[headings](../../src/modules/headings-entry.ts)|已实现／KEEP|核心：标题维护、写回、显示、检测、层级|TypographyControl / reconcileNativeHeadings|原生标题；Pandoc 仅输出|编辑期；源码与偏好|同一编号事实，不能合并三个开关|区分维护、显示、检测；改章后检查前缀及保存|
|[image-edit](../../src/modules/image-edit-entry.ts)|已实现／KEEP|核心：远端、项目、图库、内嵌互转，宽度、对齐、边框、替代文字|imageEditAction / convertImageReferences|原生插图部分|编辑手势；源图、属性、授权资源|转换按操作；移除丢失迁移与移动保护|四种存储互转、剪切与拖角，核对路径、属性、身份|
|[check](../../src/modules/check-entry.ts)|已实现／SIMPLIFY|核心：层级、编号、题注、引用、ID、图片、YAML、渲染空行/文末、列表与围栏|DocumentDiagnosticsAuthority → resolveDiagnosticProfile|无|事件合并；结果只在内存|同稿快照供修复定位，不能用源码行数代替渲染统计|无效配置报行，代码与元数据不触发正文规则|
|[repair](../../src/modules/repair-entry.ts)|已实现／KEEP|核心：单项与批量修复、预览和撤销|DiagnosticFixController / planAgentFixes|原生撤销|请求时；仅确认的源码|共用事务和规则，去掉检查会误修旧稿|预览单选/批量差异，冲突拒绝，撤销核对原稿|
|[word](../../src/modules/word-entry.ts)|已实现／MERGE|核心：学术 DOCX、纸张、边距|exportContext → bindFormulaDocxExport / bindWordLayout|Pandoc 转换；原生导出部分|请求时；本机 Pandoc、输出文件|共享题注与引用；保留 OMML、SEQ、REF 和模板分节|两条入口共享语义；核对标题、域更新、媒体与隐私|
|[web-render](../../src/modules/web-render-entry.ts)|已实现／MERGE|核心：HTML 链接、锚点与版式|exportContext → bindNumberedHtml|原生 HTML；Pandoc 可转换|请求时；输出文件|共用编号和链接；格式专属 DOM 仍需保留|两包按各自可用能力准备输入；离线检查共用块、锚点与公式|
|[pdf](../../src/modules/pdf-entry.ts)|已实现／KEEP|核心：PDF 分页|acquirePrint → 宿主打印|原生打印；Pandoc 转换非等价|请求时；输出文件|复用 HTML，保留分页边界适配|分页底边、跨页长表、短代码和题注同页|
|[png](../../src/modules/png-entry.ts)|已实现／KEEP|核心：连续长图|bindPngCapture / bindFormulaImageExport|原生渲染|请求时；输出文件|复用 HTML，移除分片处理会裁切|按宽度逐段检查长图接缝、末行和独立公式号|
|[figure-caption](../../src/modules/figure-caption-entry.ts)|已实现／KEEP|核心：图号和图名|collectFigures / figureBindings → captionFeature|原生插图／Pandoc 题注部分|启用时；正文链接|共享 captionFeature，保留图下布局|单图表达式，剪切和移动前后只有一个图名|
|[table-caption](../../src/modules/table-caption-entry.ts)|已实现／KEEP|核心：表号和表名|collectTables / bindTableCaptionGap → captionFeature|原生表格／Pandoc 题注部分|启用时；正文链接|共享 captionFeature，保留表前间距|上方居中、表格可编辑、移除不误删数据|
|[code-caption](../../src/modules/code-caption-entry.ts)|已实现／KEEP|核心：代码号和代码名|collectCodeFences → captionFeature|原生围栏|启用时；正文链接|共享 captionFeature，保留代码前题注|上方左对齐、围栏伪链接不入索引、折叠后无重影|
|[agent-bridge](../../src/modules/agent-bridge-entry.ts)|已实现／BLOCKED|联通核心：Codex、TRAE、DSH、MCP、自动连接、等待恢复、撤权|addAgentPage → actions / UiConfiguration|Agent 承担推理|信任启用时；本机授权与外部客户端|共用命令、版本及并发事务；来源不匹配禁止连接|当前依赖和分支超出旧部署范围，需来源核验；三客户端并发、撤权、断线再连|
|[文档属性](../../src/modules/document-properties-session.ts)|已实现／SIMPLIFY|核心：稀疏覆盖、继承、逐项/批量恢复、固化、旧项迁移|capture → editProperties → SourceSession.commit|原生展示／Pandoc 元数据部分|文档头变更；正文、yaml 解析器|共用 Schema，写后验证不可省；仅保存重开核验后可退役旧值|稀疏覆盖、完整固化、迁移预览，换目录与新用户设置重开|
|[对象索引](../../src/heading-numbering/document-object-registry.ts)|已实现／LAZY|核心：稳定身份、自动/固定/无号、正反向定位与计数|对象记录 → 引用位置与上下文|原生链接部分|随版本；只存正文链接|同一对象快照；按需取上下文，无反向库|改名、移动、复制、冲突、失效与撤销后从源码重建|
|[导出计划](../../src/modules/export-plan.ts)|已实现／MERGE|核心：四格式共享导出事实|组合包 exportContext 与完整包 exportNumbers|Pandoc DOCX 转换|请求时；无额外存储|去重围栏、图片、表格和引用；保留各包能力差异|用同稿核对缺失前缀、字号和链接|
|[对象面板与删除决策](../../src/heading-numbering/object-manager-dialog.ts)|已实现／KEEP|核心：筛选、属性、失效定位、冲突改绑与显式删除|对象列表 → 目标与影响预览|原生普通删除和撤销|开面板时；仅确认后写源码|同一补丁规划；不拦截普通删除，不猜测正文|测试取消、保留失效、保留文字、改绑及旧版本拒绝|
|[六套预设](../../src/heading-numbering/document-presets.ts)|已实现／KEEP|可选：快速设置中英文、建模、实验及技术文档|文档属性与原排版选择框|原生 YAML 展示|选取时；只写展开的已有字段|静态数据共用解析、事务和导出，无新模板库；精简数量无运行时收益|六组参数化往返、代表稿预览及撤销|
|[配置编辑](../../src/modules/document-properties-dialog.ts)|已实现／SIMPLIFY|核心：局部编辑和安全预览|原设置、文档属性|原生编辑与保存|打开时；不存预览|去除预览重复解析；不删除写前与写后验证|保留未知键、注释、换行及危险输入拒绝|
|[命令和启停](../../src/core/module-runtime.ts)|已实现／KEEP|核心：可装配、授权和可撤销操作|scope.expose、own 和 change|原生快捷键|按启用范围；本库配置|复用动作注册与逆序释放，不再建命令面板或常驻总线|停用、重启、启动失败、能力查询与撤权|
|[装卸及回退](../../scripts/module-manager.mjs)|已实现／KEEP|可选：按需安装、卸载和复原|离线安装器和开发工具|无|调用时；安装记录及可恢复包|同一依赖解析，不能删信任检查或回退点|缺依赖拒绝、旧包摘要、隔离恢复|
|[版式与页面](../../src/heading-numbering/typography-control.ts)|已实现／KEEP|核心：仿宋、西文、黑体、字号、行距、题注、表格与边距|文档排版、导出设置|原生渲染／Pandoc Word|编辑样式；设置和文档字段|完整包和组合包共用 heading.typography；tableStyle 走原有 YAML 属性及导出快照|三种表格与四格式、纸张、四边、分节|
|[解释与索引](../../src/heading-numbering/object-number-persistence.ts)|已实现／MERGE|核心：统一位置、计数、引用更新与诊断|scanMarkdownNumberedObjects、编号计划|宿主 DOM 与 Markdown 解析各有边界|按版本；现有 mdast、micromark，内存|扫描、投影与补丁用途不同，不再建第二套 AST、标题树或 Agent 模型|围栏伪链接、重复 ID、移动、编号同步及旧版本拒绝|

### 不增加的能力

下列按共同处理方式归并。除注明的兼容入口，均未作为独立功能提供，无对应独立源码、入口、常驻任务、持久数据和新增依赖，也不需要延迟初始化。均非核心。REMOVE 指从规划取消；不表示删除了用户数据或原有兼容代码。DEFER 只表示未来可选。验证以模块目录、动作清单、打包依赖、文档差异和下列行为为准。

|范围|决策|保留的等价能力、差异和检查|
|---|---|---|
|全局/局部图谱、Vault、强制 WikiLink、全盘扫描、未链接提及、关系网络、引用热度、知识库和反链数据库|REMOVE|单稿对象面板从正向链接反查；普通相对链接仍交给 Typora，检查移动、重开和无新增索引|
|独立编辑器、文件浏览/管理/同步器、自建编辑、大纲、TOC、普通段落与 YAML 折叠|REMOVE|复用原生树、导航与既有文件操作。仅确认章节和代码有折叠操作；未找到独立图片、表格、公式折叠入口，无此类代码删改。检查原生撤销、导航和代码展开|
|独立模板引擎、数据库、缓存、运行时与中心、完整 Quarto、LaTeX 环境|REMOVE|静态配置与 Pandoc 足够；验证导出无需额外安装，保留用户模板与分节|
|独立执行或科研环境、Jupyter、R Markdown、内置模型与聊天、Agent 框架、记忆、编排与调度平台|REMOVE|只保留已有动作、事务和联通；检查打开、导出不执行代码，原有任务状态不等于调度器|
|分享服务器、网盘、全盘图片索引、图片编辑器、滤镜、附件平台、大型文档与反向引用中心|REMOVE|保留原图库、分享、宽度与样式和既有文档面板；核对无全盘读写，文稿切换不删资源|
|YAML 隐藏、独立编辑器、属性中心、多级项目配置和元数据库|REMOVE|原生显示和原设置；检查打开不建 YAML，局部写回无索引、密钥、权限或本机路径|
|评分、AI 写作检测、语义、逻辑与学术判断、语法和拼写|EXTERNAL|由用户选择的外部 Agent 或专业工具处理，不自动外发；不得自动猜测文字引用，检查结构检测不修改普通文字|
|文献管理与参考文献库、跨文档反向索引、可复现研究|DEFER|不新增研究或实现条件，检查无隐式扫描、执行或专用数据库|

### 参考与取舍

- Q1：[Quarto 项目配置](https://quarto.org/docs/projects/quarto-projects.html)、[文档选项](https://quarto.org/docs/reference/)和[元数据合并实现](https://github.com/quarto-dev/quarto-cli/blob/main/src/config/metadata.ts)。借鉴目录、文档和格式分层；Quarto 部分列表会合并，墨章只覆盖已声明的字段，显式 false、0 不表示继承。专业排版是输出选择，不执行项目脚本或自动读取上级目录配置。
- Q2：[交叉引用](https://quarto.org/docs/authoring/cross-references.html)与[过滤器源码](https://github.com/quarto-dev/quarto-cli/tree/main/src/resources/filters)。借鉴按种类分离标签、计数器、章节重置、题注和引用文字；沿用现有 Markdown 链接与公式身份，不把 Quarto 的专用标签或引用写进普通稿件。
- O1：[Properties](https://help.obsidian.md/properties)、[反向提及](https://help.obsidian.md/plugins/backlinks)、[出链](https://help.obsidian.md/plugins/outgoing-links)与[公开类型](https://github.com/obsidianmd/obsidian-api/blob/master/obsidian.d.ts)。MetadataCache 区分已解析、未解析关系和变更通知；文件改名有独立 API。借鉴源位置、目标及计数分离。普通文字相似只可提示，不能猜测绑定。保留嵌套命名空间，不依赖其他编辑器的属性面板能编辑它。
- O2：[开发文档](https://docs.obsidian.md/)和[示例插件](https://github.com/obsidianmd/obsidian-sample-plugin/blob/master/src/main.ts)演示命令、设置页、事件及定时器的注册。墨章通过已有 scope.own、scope.expose、AbortSignal 和逆序释放实现生命周期；这里只比较公开契约，不推断闭源内部实现。
- P：[Pandoc 手册](https://pandoc.org/MANUAL.html)、[Lua 接口](https://pandoc.org/lua-filters.html)、[3.2 DOCX Writer](https://github.com/jgm/pandoc/blob/3.2/src/Text/Pandoc/Writers/Docx.hs)。以本机 3.2 实测为界，转换和格式选择见 [Word](../features/word-export.md)。
- Q3：[Quarto 扩展](https://quarto.org/docs/extensions/)与[计算缓存](https://quarto.org/docs/projects/code-execution.html)。扩展、过滤器和执行环境都是受信代码；只研究职责，不移植运行时或第三方实现。

### 范围决策

引文管理、跨文档双向索引及可复现研究均为未来可选方向。普通 Markdown 跨稿链接、现有 Word 样式及外部 Agent 联通不依赖这些扩展。
