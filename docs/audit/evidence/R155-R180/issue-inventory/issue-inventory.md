# R155 历史缺陷台账（本轮）

| 编号 | 模块 | 最近复现 | 本轮状态 | 证据 |
|---|---|---|---|---|
| D01 | 标题编号重复（R105） | 旧构建/旧窗口截图 | 当前最终构建真实窗口 0 重复投影；根因为旧实例/验收绑定错误窗口 | window-runtime/real-window-*.json |
| D02 | 正常标题误报「编号冲突」 | 旧构建 | 当前真实窗口 0 编号诊断 | diagnostics/diagnostic-status-summary.json |
| D03 | 错误编号漏报 | 旧构建 | 当前真实窗口 1 条「标题编号顺序错误」+ 修复按钮 | real-window-error-bound.json |
| D04 | 跨文档差异 | R139 | 三份原始文档 GREEN/RED 语义一致 | final-delivery/final-summary.json |
| D05 | 验收连错窗口/无报告 | R139–R154 | 已修复：惰性 vaultRoot、内容绑定、真实窗口守卫 | src/runtime/user-runtime-runner.ts |
| D06 | docs:verify 5 处失效历史路径 | R139 | 已修复：historical-path 标记 + evidence 目录排除 | scripts/docs/verify-docs.mjs |
| D07 | 多格式导出/IME/外部编辑器 | 长期 | NOT_VERIFIED（未实测） | exports/status.json |
