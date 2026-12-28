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
