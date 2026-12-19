# 按任务找功能

以下为 Windows 完整预览包的操作路径。命令名可在社区框架命令面板搜索；独立安装只提供已选模块的界面，不能用完整包菜单推定单装能力。表中含 16 项原有功能及 1 项可选候选功能，验证范围见[支持范围与已知限制](../roadmap/known-gaps-and-deferred-work.md)。依赖栏先列必需项，括号中为可选项；“—”表示没有对应声明。

|任务与说明|入口|模块源码|依赖|配置键|提供的服务|
|---|---|---|---|---|---|
|[Agent 联通（候选）](agent-bridge.md)|设置 → Agent 联通；F1 → 交给 Agent 分析；读取选区和折叠状态|[agent-bridge](../../src/modules/agent-bridge-entry.ts)|source-safety（check、repair、library、image-edit、word、web-render、pdf、png）|仅本次窗口|—|
|[编辑、保存与恢复](save-protection.md)|文档版本与恢复|[source-safety](../../src/modules/source-safety-entry.ts)|—|—|document.source|
|[大纲、目录和定位](navigation.md)|侧栏大纲、正文目录|[navigation](../../src/modules/navigation-entry.ts)|source-safety|ui.bodyTocVisible、ui.bodyTocOverrides|—|
|[独立公式编号](formula-numbering.md)|公式自动编号开关|[formula](../../src/modules/formula-entry.ts)|—|captionFormula|formula.facts|
|[长代码折叠](content-folding.md)|代码块、全部折展命令|[code-fold](../../src/modules/code-fold-entry.ts)|—|ui.codeBlockPreviewLines、ui.codeBlockAutoExpandOnEdit|—|
|[集中图库与迁移](image-library.md)|图片图库中心|[library](../../src/modules/library-entry.ts)|—|image.globalLibrary|library.folder|
|[标题编号与持久化](heading-numbering.md)|大纲菜单、编号与排版|[headings](../../src/modules/headings-entry.ts)|source-safety|headingNumberingScopes、numberingPersistence、levelRange、specialNumbering、formatLibrary|heading.facts|
|[图片编辑与转换](image-management.md)|图片右键、图片与资源|[image-edit](../../src/modules/image-edit-entry.ts)|source-safety（library）|—|—|
|[检查、定位和徽章](document-inspection.md)|状态方块 → 检测|[check](../../src/modules/check-entry.ts)|—（headings）|ui.diagnosticsEnabled、ui.requireTitle、ui.elevateHeadingIssues、ui.headingCheckOverrides、ui.diagnosticProfile|document.check|
|[预览、单项和批量纠错](document-correction.md)|检测列表 → 修复|[repair](../../src/modules/repair-entry.ts)|source-safety、check|—|—|
|[可编辑 Word](word-export.md)|文件 → 导出 → Word|[word](../../src/modules/word-entry.ts)|—（headings、formula、figure-caption、table-caption、code-caption）|—|—|
|[网页输出与共享渲染](html-export.md)|文件 → 导出 → HTML|[web-render](../../src/modules/web-render-entry.ts)|—（headings、formula、figure-caption、table-caption、code-caption）|—|export.web|
|[分页 PDF](pdf-export.md)|文件 → 导出 → PDF|[pdf](../../src/modules/pdf-entry.ts)|web-render|—|—|
|[PNG 长图](png-export.md)|文件 → 导出 → 图像|[png](../../src/modules/png-entry.ts)|web-render|—|—|
|[图名与图号](object-captions.md)|图片工具栏|[figure-caption](../../src/modules/figure-caption-entry.ts)|source-safety|caption.types.figure|figure.captions|
|[表名与表号](object-captions.md)|表格工具栏|[table-caption](../../src/modules/table-caption-entry.ts)|source-safety|caption.types.table|table.captions|
|[代码名与编号](object-captions.md)|代码块工具栏|[code-caption](../../src/modules/code-caption-entry.ts)|source-safety|caption.types.code、objectNumberingPersistence|code.captions|

完整包还通过 [main.ts](../../src/main.ts) 组装以下能力。它们没有一一对应的独立安装项：

- [统一排版与阅读宽度](document-formatting.md)：命令“文档排版”、检测方案及导出版式，区分编辑与交付设置。
- [剪贴板、文件与工作区](clipboard.md)：复制 Markdown、图片、文件路径，文件树和空工作区操作。
- [远程图片与离线副本](remote-storage.md)：图片与资源 → 存储和上传；真实远端回链尚未签收。
- [单文件和资源包](resource-sharing.md)：本地副本、接收与迁移。在线协作平台未交付。
- [安装、升级、卸载与配置](../INKCHAPTER-FEATURE-GUIDE.md) · [排障](../TROUBLESHOOTING.md) · [模块生命周期与技术入口](../architecture/module-map.md)

查实现时从[注册目录](../../src/modules/catalog.json)的 resources 和对应入口往下读。相同服务在不同安装组合中可能缺席；可选的章节、题注和公式事实不能作为打开文稿的前提。
