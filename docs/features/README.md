# 按任务找功能

[安装与升级](../INKCHAPTER-FEATURE-GUIDE.md)后，先在命令面板搜索下表中的功能，或在设置中打开墨章。完整包包含综合工作台；组合包只装所选功能和必需依赖，服务模块不一定增加菜单。要用外部客户端，从 [Agent 联通](agent-bridge.md)开始。日常独立写作无需安装连接器。

管理公开仓库中的 Markdown 文档，见[文档库、工作副本与同步](document-library.md)。

单击右上角方块打开工作台。**检测**列出需要核对的记录，**图片**管理文件及引用，**对象**查看标题、题注和引用关系。需要保护原稿时使用顶部的锁；旁边是墨章设置和关闭按钮。双击方块也能切换编辑锁。颜色表示检测状态，外框表示锁定，两者互不代替。

完整包的“文档属性”支持六种静态[排版预设](document-formatting.md)。想把编号、检测和排版设置随稿携带，或在保存重开后清理已迁移的旧值，见[文档属性与 Markdown 兼容性](document-config-schema.md)。

需要按章节查找图表、修改固定编号或从正文插入引用，见[文档对象和交叉引用](document-objects.md)。

![从手头的任务找到功能](../illustrations/tasks.svg)

下表按[模块目录](../../src/modules/catalog.json)列出 19 项。依赖栏括号内是可选模块；配置栏“—”表示没有独占的模块配置键，共享排版、文档范围或本机授权可能仍会影响结果。选装模块后先检查依赖和启用状态；停用前查看受影响的使用方。点击左侧名称看操作与排障，源码链接供开发者追踪。

|任务与说明|入口|模块源码|依赖|配置键|提供的服务|
|---|---|---|---|---|---|
|[文档保护与安全写入](save-protection.md)|文档版本与恢复、锁定或解锁当前文档|[source-safety](../../src/modules/source-safety-entry.ts)|—|—|document.source|
|[目录与导航](navigation.md)|大纲、正文目录、在文档标题后插入正文目录|[navigation](../../src/modules/navigation-entry.ts)|source-safety|ui.bodyTocVisible、ui.bodyTocOverrides|navigation.files|
|[公式编号](formula-numbering.md)|公式自动编号|[formula](../../src/modules/formula-entry.ts)|—|captionFormula|formula.facts、formula.rules|
|[代码块折叠](content-folding.md)|代码块工具栏、折叠或展开全部代码块|[code-fold](../../src/modules/code-fold-entry.ts)|—|ui.codeBlockPreviewLines、ui.codeBlockAutoExpandOnEdit|—|
|[本地图库](image-library.md)|本地图库、选择已有图库|[library](../../src/modules/library-entry.ts)|—|image.globalLibrary|library.folder、library.list、library.overview、library.policy、library.migration|
|[GitHub 资源库](remote-storage.md)|图片与资源 → GitHub；组合包提供仓库服务|[github](../../src/modules/github-entry.ts)|library|image.remoteProfiles|github.repositories、github.profiles|
|[段落缩进](paragraph.md)|命令面板 → 强制首行缩进当前段落|[paragraph](../../src/modules/paragraph-entry.ts)|source-safety|—|paragraph.indent|
|[标题编号](heading-numbering.md)|编号与排版、标题编号写入命令|[headings](../../src/modules/headings-entry.ts)|source-safety|headingNumberingScopes、numberingPersistence、levelRange、specialNumbering、formatLibrary|heading.facts、heading.rules、heading.typography|
|[图片编辑](image-management.md)|图片工具栏、图片与资源|[image-edit](../../src/modules/image-edit-entry.ts)|source-safety（library、figure-caption）|—|image.convert、image.placement、image.uploader|
|[文档检查](document-inspection.md)|检测、检查当前文档|[check](../../src/modules/check-entry.ts)|—（headings、figure-caption、table-caption、code-caption）|ui.diagnosticsEnabled、ui.requireTitle、ui.elevateHeadingIssues、ui.headingCheckOverrides、ui.diagnosticProfile|document.check|
|[文档纠错](document-correction.md)|检测结果 → 修复|[repair](../../src/modules/repair-entry.ts)|source-safety、check|—|—|
|[Word 导出](word-export.md)|文件 → 导出 → Word|[word](../../src/modules/word-entry.ts)|—（headings、formula、figure-caption、table-caption、code-caption）|—|export.docx|
|[HTML 导出与网页渲染](html-export.md)|文件 → 导出 → HTML|[web-render](../../src/modules/web-render-entry.ts)|—（headings、formula、figure-caption、table-caption、code-caption）|—|export.web|
|[PDF 导出](pdf-export.md)|文件 → 导出 → PDF|[pdf](../../src/modules/pdf-entry.ts)|web-render|—|export.pdf|
|[PNG 长图导出](png-export.md)|文件 → 导出 → 图像|[png](../../src/modules/png-entry.ts)|web-render|—|export.png|
|[图片题注](object-captions.md)|图片工具栏 → 图名|[figure-caption](../../src/modules/figure-caption-entry.ts)|source-safety|caption.types.figure|figure.captions、figure.rules|
|[表格题注](object-captions.md)|表格工具栏 → 表名|[table-caption](../../src/modules/table-caption-entry.ts)|source-safety|caption.types.table|table.captions、table.rules|
|[代码编号](object-captions.md)|代码块工具栏 → 名称|[code-caption](../../src/modules/code-caption-entry.ts)|source-safety|caption.types.code、objectNumberingPersistence|code.captions、code.rules、object.rules|
|[Agent 联通](agent-bridge.md)|外部客户端直连；设置 → Agent 联通|[agent-bridge](../../src/modules/agent-bridge-entry.ts)|source-safety（headings、paragraph、check、repair、navigation、library、github、image-edit、web-render、word、pdf、png、formula、figure-caption、table-caption、code-caption）|—|—|

![Word 适合修订，PDF 固定分页，PNG 适合长图，HTML 随窗口重排](../illustrations/export-choice.svg)

完整包另有下列跨模块入口：

- [统一排版与阅读宽度](document-formatting.md)：区别编辑视图与正式导出样式。[表格样式](document-formatting.md#表格样式)可选 Typora 原生、全线网格或学术三线。只改单段时用[段落缩进](paragraph.md)。
- [剪贴板、文件与工作区](clipboard.md)：复制 Markdown、图片和文件路径，使用文件树与空工作区。
- [单文件和资源包](resource-sharing.md)：制作本地副本、接收与迁移。
- [排障](../TROUBLESHOOTING.md) · [模块生命周期](../architecture/module-map.md) · [本机开发与恢复](../architecture/local-development.md) · [扩展 SDK](../architecture/rule-sdk.md)
