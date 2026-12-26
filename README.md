<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/logo-dark.svg">
    <img src="assets/branding/logo-light.svg" alt="" width="112" height="112">
  </picture>
</p>
<h1 align="center">墨章 InkChapter</h1>
<p align="center">模块化 Markdown 文档增强平台</p>

墨章是 Typora 的轻量 Markdown 编辑增强插件。用原生编辑器、大纲和目录写作，在同一份文稿里维护标题、图表、代码、公式编号和交叉引用。结构检测、图片资源管理和学术排版共用这份文稿，导出支持 Word、PDF、PNG 和 HTML。需要协作时可连接已有的外部 Agent。

当前开发版完整包支持[随稿保存设置](docs/features/document-config-schema.md)和[单稿对象及双向定位](docs/features/document-objects.md)。普通跨稿链接仍使用 Markdown。安装前请区分开发候选与下方已发布预览的功能。

**[0.1.0-alpha.1 阶段性预览](https://github.com/MoRanzhi1203/typora-plugin-inkchapter/releases/tag/v0.1.0-alpha.1)** · Windows · 实测 Typora 1.6.7 · 社区框架 core ≥ 2.9.0 · [MIT](LICENSE.md)。这是预览版，主线构建不替换发布附件。

![同一篇示例中的左侧大纲、正文目录和带编号的标题](docs/illustrations/editor-outline.png)

*对照“采样设备”：大纲、正文目录和正文标题都显示 1.1。*

## 开始使用

1. 安装社区框架，从上方预览页下载 plugin.zip。按[安装与回退说明](docs/INKCHAPTER-FEATURE-GUIDE.md)启用完整包，先打开一份副本。
2. 输入一级标题“实验报告”和两个二级标题“方法”“结果”。默认从 H2 起，保存后切换源码检查，二级标题会带上顺序编号。大纲菜单可分别控制自动维护和显示。
3. 在右上角查看检测结果，点击问题定位。先看修改预览，再修复。通过“文件 → 导出”交付文稿。

## 按工作查找

|我想…|说明|
|---|---|
|从指定级别编号，处理旧稿|[标题](docs/features/heading-numbering.md) · [图表和代码题注](docs/features/object-captions.md) · [公式](docs/features/formula-numbering.md)|
|检查格式，保留富文本|[检测](docs/features/document-inspection.md) · [纠错](docs/features/document-correction.md) · [排版](docs/features/document-formatting.md)|
|浏览长文或整理资源|[导航](docs/features/navigation.md) · [折叠](docs/features/content-folding.md) · [图片](docs/features/image-management.md) · [复制](docs/features/clipboard.md)|
|交付给别人|[Word](docs/features/word-export.md) · [PDF](docs/features/pdf-export.md) · [PNG](docs/features/png-export.md) · [HTML](docs/features/html-export.md) · [图片副本](docs/features/resource-sharing.md)|

[全部功能与模块索引](docs/features/README.md) · [开发指南](docs/operations/development.md) · [文档中心](docs/README.md) · [更新记录](CHANGELOG.md)

## 使用边界

避免多个程序同时写同一文件。宿主进入写盘阶段后仍可能覆盖外部更新，恢复副本只涵盖已捕获版本。遇到冲突先[保留两份内容](docs/features/save-protection.md)。纯 CR 行尾、原生章节拖动、长期资源趋势、复杂语法、更多主题和真实图床仍有边界，见[支持范围与已知限制](docs/roadmap/known-gaps-and-deferred-work.md)。

[贡献指南](CONTRIBUTING.md) · [安全报告](SECURITY.md)
