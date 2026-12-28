# 统一资源管理与文档库

## S3 复用审计

以下路径以 src 为起点。复核生产调用方、被调服务与同名测试。图床以公开仓库为限。库内 Markdown、图片实体、正文中的单次引用分别管理。

|现有能力|实现位置与调用|可直接复用|需要提取|需要扩展|不适用|
|---|---|---|---|---|---|
|项目图片、集中图库|main → image-management/image-path-policy、local-library → image-asset-service|目录策略、受控原图|位置记录|统一索引视图|全盘扫描|
|上传、下载、迁移|gallery-transfer → github-image-session、image-inline、image-project-scan|公开副本回读、字节验证|条件写入|文档级部分完成记录|把文档当图片校验|
|解析、内嵌、转换|image-asset-model.parseMarkdownImageReferences → image-inline、image-reference-rewrite|源码范围、字面量排除、HTML、Data URI|引用与实体关系|独立交付副本|Base64 存储后端|
|哈希及去重|image-asset-service → image-asset-index|SHA-256、locations、版本冲突检测|逻辑实体与副本|文档独立 ID|按内容合并文档|
|仓库和 GitHub|modules/github-entry → repository-access → github-resources → github-connection-test 或 github-cli-request|固定树、分支、权限复核、GET 重试、条件 PUT|共享存储接口|删除、历史、空文档|自行拼接下载 URL|
|缓存、索引|image-cache-service、image-transfer-task-store、image-asset-index|现有图库配额与索引|受控 JSON 发布|目录、工作副本基准与事务|用图片 URL 识别文档|
|配置、密钥|image-settings、image-credential-store → infrastructure/windows-user-protection|凭据引用、DPAPI、显式 CLI|无|独立文档库绑定|令牌随配置或项目流转|
|管理中心、多选|settings/gallery-browser → gallery-transfer、document-image-list → document-image-batch-service|视觉规则、逐项报告|业务与窗口生命周期分开|跨目录选择|直接复用图片缩略图列表|
|打开、保存、撤销重做|main → modules/source-session → infrastructure/document-source-transaction、document-version-io|原生历史、租约、磁盘版本核对|无|工作副本同步基准|撤销网络操作|
|导出|modules/export-plan → infrastructure/export-local-image、word-equation-fields|本地资源、编号、原生公式|无|工作副本相对资源|导出前改写原稿|
|能力与权限|main → core/capability-registry、modules/package-host；agent-bridge/protocol|代次、撤销、拒绝越权|无|本机资源查询|自动授予远程写权限|

图库的地址缓存与内容索引解决的问题不同。URL 缓存可过期，实体和版本归属不能依赖缓存。旧图床连接检测、内容查重与仓库浏览均会请求 GitHub，文档库只扩展 GitHubResources 的传输链。S3 的列表有 32 目录、512 文件保护，内容读取拒绝零字节。不能通过取消限制给旧授权扩权。文档库按目录读取并明确限制，历史按固定提交分页。分支上的同名文件会变化，上传必须复核身份、原 blob 和回执。

Git Data API 可用 blobs、tree、commit 和非强制更新引用将同仓变更一次发布。现有两种传输只允许受限的 Contents 请求，跨仓也没有同一引用。这里选择顺序提交、校验、记录已完成步骤，断线后先核对目标。多次请求可能部分成功。参考 [GitHub Contents](https://docs.github.com/en/rest/repos/contents)、[Trees](https://docs.github.com/en/rest/git/trees) 和 [Refs](https://docs.github.com/en/rest/git/refs)。

## 存储、身份与版本

[领域模型](../../src/resources/model.ts)分开记录逻辑 ID、类型、引用、存储副本及状态。仓库数字 ID、分支和完整路径定位远端副本，同内容的独立稿件保持独立身份。复制和移动显式传递原 ID。图库位置沿用既有资产 ID，按需投影到内存。图片关联按内容建立，不能据此推断两个不同来源的逻辑记录可以自动合并。Base64 是正文表示，交付策略只影响当次副本。

[本地适配](../../src/resources/local-store.ts)逐层拒绝链接和非法路径，写入检查原物理身份与哈希，排他锁下暂存、刷盘、发布、读回。外部不遵守锁的程序仍可能在最后检查后写入。[远端适配](../../src/resources/github-store.ts)在一次操作中固定提交和目录，区分 Git blob、分支提交和本地 SHA-256。新建要求不存在，更新和删除传递已核实的目标版本。Contents API 的文件级条件不能保证整个分支串行化。每次远端副作用均可独立成功。

[受控索引](../../src/resources/index.ts)对目录页和正文使用版本及内容校验，缓存按插入顺序和容量淘汰。默认上限 64 MiB、2048 项。工作副本、共同基准和恢复材料不参与淘汰。目录快照可能滞后，必须复核写入目标。索引为本机 JSON，受单文件 8 MiB 限制，不用于无限量全文索引。运行中操作按目标互斥，进程仍在时禁止核销其操作。失败、取消和不明结果均需重新对照磁盘及远端后恢复。

## 服务与能力范围

|入口|输入和结果|权限、并发和副作用|
|---|---|---|
|[Libraries](../../src/resources/libraries.ts) 的 list、configure、browse、detach|库配置、目录、快照和当前行|按库修订及远端身份核验，解除仅写本机。目录读取可取消|
|[Documents](../../src/resources/documents.ts) 的 current、content、download、open|精确文档行、可选下载目录，返回元数据、正文或文件位置|读范围限库根，落盘时新建，打开由宿主复核。已有工作副本优先|
|Documents 的 upload、publish、move、remove|已确认源码、资源方案、目标与预期版本|需公开写入权限。创建与更新区分，移动先复制和核对，删除只针对选定 Markdown|
|[Sync](../../src/resources/sync.ts) 的 inspect、sync、versions、historical、restore、conflict、resolve|版本行、冲突快照和用户选择|读历史限定提交，恢复产生新提交。改变磁盘需核对内容和编辑状态，重试先刷新|
|[图片关联](../../src/resources/assets.ts)与[批量执行](../../src/resources/batch.ts)|解析范围、资源副本、逐项结果|不跟随任意远端 URL。取消停止后续项，按已核实步骤恢复|
|[resource.summary](../../src/resources/actions.ts)|空对象输入，输出当前已加载文档、图片、副本和冲突计数|只读、无磁盘副作用，需 resource.index-inspect，未加载或撤销后不可用|

写操作通过 AbortSignal、版本守卫和检查点控制。取消不能撤回已提交的数据。错误由 errorCode 归为固定标识，不传出凭据、文稿或原始异常。完整包命令 inkchapter.library.documents 仅打开本地窗口。业务方法、公共注册和命令分别统计，新增入口均没有外部远程映射。

## 后续适配边界

格式适配可复用逻辑文档身份、受控文件、关联清单、引用精确补丁和导出服务。后续需独立核实 MarkdownZip 规范、路径和媒体约束、宿主加载及回写能力。当前未定义归档结构，不读取或生成 MDZ。
