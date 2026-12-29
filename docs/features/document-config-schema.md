# 文档属性与 ICME v1

在完整包的命令面板运行“墨章：文档属性”。先保存新建稿件以建立文档身份。展开分组查看有效值，选择单项继承或修改数值，核对下方 YAML 预览，再点“应用到文档”。操作进入当前编辑器，可用 Ctrl+Z、Ctrl+Y 撤销和重做。按 Ctrl+S 才请求宿主保存。文档在预览后发生变化时，请重新打开面板。

## 在编辑器里显示文档属性

完整包或启用标题排版的组合包打开已保存文稿时，含有效 `inkchapter` 配置的文档头默认折成一行“文档属性”。点这一行展开或折叠，点右侧划线眼睛完全隐藏；在命令面板运行“墨章：显示文档属性”可恢复折叠条。展开后仍在 Typora 原来的 YAML 区域编辑，点正文不会自动收起。若正在选择属性文字或使用输入法，请先完成输入并将光标移到正文。

在“墨章：文档排版”中将“文档属性显示（全局）”设为“默认折叠”“完整显示”或“完全隐藏”，点“应用”。这项偏好不随文稿或模板传递。手动开合只影响当前会话，不修改 Markdown、保存文件或占用撤销记录。切换到源码模式可查看完整分隔符、注释和自定义字段，返回时恢复原显示状态。切换文件后按全局偏好初始化。

普通 YAML、无法安全识别的文档头和没有原生元数据块的环境保留宿主显示。停用插件后仍可用 Typora 阅读和编辑原文。显示状态不改变属性的生效范围；HTML、DOCX、PDF 和 PNG 不输出折叠条或原始配置，标题、作者等元数据沿用各格式的处理方式。

## 可携带的设置

普通文稿不因打开而产生 YAML。墨章仅读取文件开头的文档头。示例中标题编号停止自动维护，仍显示可识别编号，检测保持开启；PNG 布局宽度 1200，输出倍率 2，目标宽度 2400 像素。

~~~yaml
---
title: 实验报告
inkchapter:
  version: 1
  heading:
    enabled: false
    headingNumberingVisible: true
    numberingStart: h2
  checks:
    enabled: true
    requireTitle: false
  typography:
    editorMode: professional
    eastAsia: 仿宋
    latin: Times New Roman
    indent: 0
  export:
    width: 1200
    scale: 2
---
~~~

|组|覆盖项与适用范围|
|---|---|
|heading|enabled 保存维护偏好，headingNumberingVisible 关闭时隐藏编号并暂停维护、刷新和编号检测，numberingStart 取 h1 或 h2。逐标题例外仍走原有规则。|
|checks|enabled 控制检测；requireTitle 检查题目，elevateHeadingIssues 提高标题问题等级。|
|figure、table、code|enabled、maintainNumbering、showNumbering、checkNumbering，以及 prefix、startAt、minDigits、numberStyle、numberingMode、preset 和可选 scope。自动、固定和无编号仍由[对象](document-objects.md)决定。|
|formula|单一开关 enabled，编号格式用 preset 和可选 scope。行内数学不计数。公式不带题注。|
|typography|[文档排版](document-formatting.md)中的编辑和导出样式、字体、字号、行距、缩进、颜色、表格与目录。tableStyle 接受 native、grid、three-line；点该字段的“继承”可单独清除此覆盖。|
|export|[PNG](png-export.md) 的 width、scale、horizontal、vertical、background，[PDF](pdf-export.md) 和[专业 Word 空白单节](word-export.md) 共用的 paper、landscape、margin，PDF 的 bodyWidth、bodyFont，及 caption、gap、group。单次导出选择先于文档默认值。|

图、表、代码和独立公式可选 global、chapter-dot、chapter-dash、section-dot、section-dash 五种编号预设。需要按实际标题层级计数时，显式 scope 优先于预设。例如在 figure 下写入以下字段，按 H2 重新计数，在序号前加 H2 编号，缺层时使用最近祖先：

~~~yaml
scope:
  resetLevel: 2
  prefixLevel: 2
  style: dash
  missingLevelPolicy: nearest-ancestor
~~~

resetLevel 可为 document 或 1–6，prefixLevel 可为 none 或 1–6，style 取 dot 或 dash，missingLevelPolicy 可为 nearest-ancestor、document 或 diagnostic。四项须齐全。属性面板改用标准预设时会移除本稿对应的显式作用域，先检查预览。不能映射为标准预设的历史自定义表达式不自动改写。

只固化上表可表示的有效设置，不复制设备路径、所有权记录、访问授权、命令、过滤器或用户模板库。单项修改只写相应覆盖；“固化当前文档设置”生成批量预览。“恢复全部继承”移除已知字段，保留版本和未知项。正文对象的显式选择不因固化而改变。

## 从旧稿迁移

先在原路径打开旧稿，选择“预览旧设置迁移”。检查标题、检测、排版和版式的差异。已有 YAML 与旧值冲突时保留 YAML，只补全缺项。应用后保存，关闭并重开，再复制到其他目录对照。未清理的旧路径记录在移除 YAML 覆盖后可能再次生效。文件夹排版和全局设置在其后继承。

保存并在原路径重新打开后，如文档已逐项包含原排版值，可在“文档属性”中点“清理已迁移的旧文档排版”。旧导出版式会遮蔽全局默认值，须完整固化且所有原值相同才会提供对应清理按钮。每次只处理一条本机记录，清理不属于正文撤销。旧值变化、含未知项、外部改动、文件存在恢复告警或无法取得设置锁时保留原记录。标题、检查、编号所有权及未迁移的设置不参与这两项清理。文档属性不会读取或转移其他设备的 Agent 信任。

若出现版本未知、重复键、标签、锚点、别名、结构过深、文档头超过 128 KiB 或字段越界，请在源码模式修正文档头。此时不应用该组文档头的设置，也不覆盖原文。YAML 灰色区域沿用 Typora 原生显示。现阶段使用完整包命令；组合安装和旧联通偏好接口不可视作已具备全部 YAML 编辑功能。

## Markdown 兼容性

ICME 按四层解释：L1 为 CommonMark 的段落、标题、链接、图片与围栏，L2 为 GFM 表格等，L3 为宿主支持的 YAML、数学及脚注，L4 才是上述命名空间、[对象标识和引用](document-objects.md)、[题注](object-captions.md)及[编号](heading-numbering.md)。不用墨章时，链接和图名仍可读；普通阅读器不一定折叠元数据、解析数学、更新编号或支持跳转。旧纯文本题名先预览接管；版本变化不得通过打开或保存暗中迁移。
