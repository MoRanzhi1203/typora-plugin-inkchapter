# 开发入口

1. 在独立工作分支检查 Git 状态和 [AGENTS.md](../../AGENTS.md)，保留未提交稿件及验收证据。对照[本机环境与依赖](environment.md)。使用 Node 24、项目锁定的 pnpm 11.15.0，在干净工作区执行 pnpm install --frozen-lockfile。不要用另一个包管理器改写锁文件。
2. 先从[功能索引](../features/README.md)定位命令、设置和模块，再读[事务与生命周期](../architecture/module-map.md)。编写针对缺陷的断言，用 pnpm test:t1 跟文件或模块路径；切换主题、宿主事件和原生导出需另取实机证据。
3. 提交前按[测试分级](testing.md)运行类型、全量、架构、模块、文档和隐私检查。以 pnpm run build 生成生产 dist；pnpm run pack 会重新构建再写根 plugin.zip。已经冻结的包按[发布指南](release-guide.md)直接校验和分发。
4. 确需部署才按[构建与部署](build-and-deploy.md)操作。开发构建可能安装到测试库或启动桌面；生产构建用于独立检查。绝不把个人稿件、图床凭据或本地运行记录作为示例提交。

![一次修改从复现到交付](../illustrations/development.svg)

## 目录职责

|位置|实际职责|
|---|---|
|src/main.ts、core、modules、settings|完整包组装、公共运行时、组合入口及用户配置|
|heading-numbering、navigation|识别、计数、题注、排版、原生大纲和正文目录|
|document-utilities|检查、修复、定位、编辑保护、工具栏与版本恢复|
|image-management、file-transfer|图片资产、迁移、远端、文件传递|
|infrastructure、utils、style.scss|宿主适配、事务、剪贴板、导出与样式|
|同目录 *.test.ts、test/fixtures、test/mocks|单元、模块和回归测试的源码与夹具|
|scripts、test/vault、artifacts|工程门禁、宿主样本、隔离配置和本地证据；后两者可能含不可再生内容|
|docs/specs、architecture、modules、features、operations|产品基线、架构、实现细节、使用说明和开发流程|

清理时运行 pnpm run audit:filesystem，另计 .git，不穿越依赖链接。模块目录要同时核对输入、安装收据、资源哈希和证据引用；不能仅按体积、同名或日期删除。

## 品牌资源

[品牌目录](../../assets/branding)只保留两套同形反色的 SVG 和 PNG。圆角底板上，三条递减的横线表示章节，右下的笔代表编辑。名称另排，最小显示尺寸为 16 × 16 px。light 和 dark 表示宿主主题：浅色默认用 #111111 底、#FFFFFF 标；深色反转，仅圆角外透明。

以 logo-light.svg 的 128 × 128 坐标为准，交换两处填色生成 logo-dark.svg。用 Chromium 将两张 SVG 分别绘制到清空的 512 × 512 Canvas，导出 RGBA PNG，供离线安装器使用。完整包和组合包由 esbuild 将两张 SVG 嵌入界面样式，随 Typora 的 prefers-color-scheme 切换。

README 使用纯 Markdown，标志独立成段，下一段用 `ic:figure:none` 将副标题设为无编号图名。更新标志时，同步[文档版 SVG](../illustrations/inkchapter-logo.svg) 的图形和配色。该文件自带 96 × 96 px 尺寸和深色模式样式，正文截图从图 1 开始编号。

更新时对照 16、24、32、48、64、128 px 实图，检查笔尖间隙、白底不透明和圆角。核对 PNG 文件和构建后两条 SVG 数据 URI 的 SHA-256，分别更新 [图片门禁](../../scripts/privacy.py) 和 [组合包门禁](../../scripts/build-modules.mjs)。运行设置页测试、完整包及组合包检查，并在 Typora 中切换浅色、深色和自定义主题。
