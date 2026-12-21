# 基础标题编号

## 用户可见功能

标题编号是 Markdown 标题文字的一部分。启用自动编号且允许自动写入时，纯无编号稿和新标题在编辑器中获得真实前缀。正常保存后，不装墨章也能看到这些编号。正文改字不触发重新排号。

![默认设置下，打开时只预览标题编号，保存后编号才成为源码前缀](../illustrations/heading-source.svg)

- **标题自动编号**：维护结构顺序并保护可靠的有效前缀。关闭后保留全部已有编号，允许自由编辑。
- **显示标题编号**：只改变正文、大纲和正文目录中可可靠定位的编号是否可见。隐藏不会删除文字，源码模式依然可读。宿主不支持范围高亮时保留原文。
- **显示正文目录**：只影响已有目录，不插入或删除 Markdown。折展和链接仍由 Typora 管理。
- **检查并修复编号**：先检查历史错号、重复或缺号，再按预览勾选单项、多项或全选，确认后一次写入。取消全选也会取消尚未展开的项目。独立标题包不需要安装文档检测模块。文档、磁盘或配置已变化时重新预览。

文档明确设置优先。历史手动、仅渲染和仅检测配置保留写入限制；开关关闭不会因格式适配被重开。遇到可识别的主题自动编号，仅对已有可靠前缀的标题及其原生引用抑制重复计数，不移除列表、图标或自定义文字。普通导出使用源码标题；只有显式编号副本允许在副本补号。已验证范围及宿主限制以[支持范围与已知限制](../roadmap/known-gaps-and-deferred-work.md)为准。

## 相关代码

- `src/main.ts` — 完整包服务初始化及命令
- `src/heading-numbering/numbering-engine.ts` — 唯一编号计算权威
- `src/heading-numbering/heading-number-persistence.ts` — 持久化规划器（模式 / 策略 / 归属 / 幂等）
- `src/heading-numbering/heading-number-source-scanner.ts` — 已有编号识别
- `src/heading-numbering/numbering-persistence-service.ts` — 运行时同步、导出、移除
- `src/heading-numbering/source-heading-view.ts` — 三处原生文本范围及事务后的光标复位
- `src/document-utilities/document-diagnostics-heading-number-v1.ts` — 中央诊断事实
- `src/document-utilities/document-diagnostic-heading-number-fix-v2.ts` — 编号专项修复
- `src/settings/numbering-management-card.ts` — 编号管理卡片

## 历史修复记录

- R08 编号持久化（`5dea357`）
- R09 中央诊断接入、专项修复与大纲验收
