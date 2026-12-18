# 墨章 InkChapter 文档索引

[安装与快速开始](INKCHAPTER-FEATURE-GUIDE.md) · [全部功能与菜单](features/README.md) · [模块和事务地图](architecture/module-map.md) · [工具环境](operations/environment.md) · [预览发布](operations/release-guide.md) · [历史资料索引](archive/README.md)

正式文档入口。新读者可先阅读 [../README.md](../README.md)、本索引及
[../CHANGELOG.md](../CHANGELOG.md)。产品规则、当前实现、验收状态和历史证据是不同资料：
产品行为只以产品基线为准，实现以源码和模块文档为准，进度以统一台账为准，历史证据不自动代表当前构建。

建议阅读顺序：

1. [产品行为基线](specs/PRODUCT-BEHAVIOR-BASELINE.md) — 唯一长期产品规则来源。
2. [插件架构](architecture/plugin-architecture.md) 与
   [身份和呈现权威](architecture/identity-presentation-authorities.md) — 当前架构及安全边界。
3. [模块索引](modules/README.md) — 生产模块实现说明。
4. [测试指南](operations/testing.md)、[运行时验证](operations/runtime-verification.md)、
   [构建与部署](operations/build-and-deploy.md) — 如何产生可接受的验证证据。
5. [核心升级台账](roadmap/core-upgrade.md) — R01—R40、门禁和当前未完成项。
6. [9H-R 规则审计](audit/9H-R-RULES-AUDIT.md) — 规则来源、实现差异、配置审计及待确认问题。
7. [9H-M 架构与文件基线审计](audit/9H-M-ARCHITECTURE-AND-INVENTORY.md) — 该阶段的依赖图与文件占用，非当前统计。

## 用户文档

- [INKCHAPTER-FEATURE-GUIDE.md](INKCHAPTER-FEATURE-GUIDE.md) — 完整包安装、试写、升级及卸载。
- [COMPATIBILITY.md](COMPATIBILITY.md) — 已验证范围与未验证项。
- [TROUBLESHOOTING.md](TROUBLESHOOTING.md) — 常见问题与解决方法。

## 产品规范

- [specs/PRODUCT-BEHAVIOR-BASELINE.md](specs/PRODUCT-BEHAVIOR-BASELINE.md) — 唯一长期产品行为依据。

## 架构（Architecture）

- [architecture/plugin-architecture.md](architecture/plugin-architecture.md) — 分层、生产入口、依赖方向、生命周期、设置持久化。
- [architecture/identity-presentation-authorities.md](architecture/identity-presentation-authorities.md) — 源身份 / 对象身份 / 定位 / 呈现 / 事务与文档隔离。
- [decisions/](decisions/) — 架构决策记录 ADR-001…ADR-005。

## 模块（Modules）

- [modules/README.md](modules/README.md) — 模块索引。
- [modules/heading-numbering.md](modules/heading-numbering.md) — 标题自动编号。
- [modules/numbering-presets.md](modules/numbering-presets.md) / [modules/custom-multilevel-format.md](modules/custom-multilevel-format.md) — 编号预设与自定义多级格式。
- [标题编号与独立控制](modules/strict-loose-heading-structure.md) — 起始层级、共享样式槽和旧配置迁移。
- [modules/heading-range-control.md](modules/heading-range-control.md) / [modules/special-heading-rules.md](modules/special-heading-rules.md) — 级数范围与特殊标题。
- [modules/heading-layout.md](modules/heading-layout.md) / [modules/outline-numbering.md](modules/outline-numbering.md) — 标题排版与大纲编号。
- [modules/caption-system.md](modules/caption-system.md) / [modules/formula-numbering.md](modules/formula-numbering.md) — 题注与公式编号。
- [modules/document-utilities.md](modules/document-utilities.md) / [modules/document-diagnostics.md](modules/document-diagnostics.md) — 文档工具与文档诊断。
- [modules/settings-ui.md](modules/settings-ui.md) — 设置工作台。
- [modules/ui-visual-system.md](modules/ui-visual-system.md) — UI 视觉体系。
- [modules/document-scoped-settings.md](modules/document-scoped-settings.md) / [modules/format-application-state.md](modules/format-application-state.md) / [modules/sidebar-integration.md](modules/sidebar-integration.md) — 文档级设置、格式应用状态、侧栏兼容。
- [modules/plugin-lifecycle-and-global-loading.md](modules/plugin-lifecycle-and-global-loading.md) — 插件生命周期与全局加载。
- [modules/runtime-audit-and-identity.md](modules/runtime-audit-and-identity.md) — 运行时审计与身份。

## 诊断（Diagnostics）

- [diagnostics/DOCUMENT-DIAGNOSTICS-CAPABILITY-MATRIX.md](diagnostics/DOCUMENT-DIAGNOSTICS-CAPABILITY-MATRIX.md) — 规则矩阵（生成权威）。
- [diagnostics/DOCUMENT_DIAGNOSTICS_FULL_INVENTORY.md](diagnostics/DOCUMENT_DIAGNOSTICS_FULL_INVENTORY.md) — 规则全量清单。
- [diagnostics/DOCUMENT-DIAGNOSTICS-RULE-COPY-MAP.md](diagnostics/DOCUMENT-DIAGNOSTICS-RULE-COPY-MAP.md) — 规则文案映射。
- [diagnostics/DIAGNOSTIC_FIX_CAPABILITY_MATRIX.md](diagnostics/DIAGNOSTIC_FIX_CAPABILITY_MATRIX.md) — 修复能力矩阵。
- [diagnostics/GUI_ACCEPTANCE_PROCEDURE.md](diagnostics/GUI_ACCEPTANCE_PROCEDURE.md) — 真实 GUI 验收步骤。

## 运维（Operations）

- [operations/build-and-deploy.md](operations/build-and-deploy.md) — 构建、部署、用户级安装、SHA 一致性。
- [operations/runtime-verification.md](operations/runtime-verification.md) — 运行时身份验证。
- [operations/testing.md](operations/testing.md) — 测试 Vault 与检查清单。
- [operations/development.md](operations/development.md) — 开发环境与流程。

## Roadmap

- [roadmap/known-gaps-and-deferred-work.md](roadmap/known-gaps-and-deferred-work.md) — 已知缺口与被延后能力。
- [roadmap/core-upgrade.md](roadmap/core-upgrade.md) — 唯一 R01—R40 与发布门禁运行台账；其中历史条目必须按构建身份理解。

## 规则与状态边界

- `PRODUCT-BEHAVIOR-BASELINE.md` 是产品行为唯一权威。
- `architecture/`、`decisions/`、`modules/` 说明架构决策和当前实现，不得覆盖后续明确产品要求。
- `operations/` 规定测试、构建、运行时身份和部署流程；实际验收结果由台账/报告记录。
- `roadmap/` 记录任务状态，不是规范。
- `audit/` 保存阶段审计和历史证据；旧构建的 PASS 不代表当前构建通过。

## Changelog

- [../CHANGELOG.md](../CHANGELOG.md)

## 校验

