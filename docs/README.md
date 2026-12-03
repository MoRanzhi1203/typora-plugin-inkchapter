# 墨章 InkChapter 文档索引

正式文档入口。新读者只需阅读 [../README.md](../README.md)、本索引与
[../CHANGELOG.md](../CHANGELOG.md)，即可了解当前真实功能、架构、验证方法与已知限制。

## 用户文档

- [INKCHAPTER-FEATURE-GUIDE.md](INKCHAPTER-FEATURE-GUIDE.md) — 功能全览与逐步操作指南。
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
- [modules/strict-loose-heading-structure.md](modules/strict-loose-heading-structure.md) — Strict/Loose 与共享样式槽。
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

## Changelog

- [../CHANGELOG.md](../CHANGELOG.md)

## 校验

- 文档一致性校验：`pnpm run docs:verify`（断链、缺失源码/脚本/fixture 路径、陈旧提示词引用、重复 canonical 文档）。
