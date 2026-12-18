# 区分冻结、工程备份与发布

1. 先检查分支、远端、工作树和候选标签的目标提交。源码、台账、已发布标签和本机同名版本是不同身份。不要把用户文件、验收截图或图床配置一起加入暂存区。
2. 开发候选需通过[测试](testing.md)、生产构建、模块校验、文档和资源核对。ZIP 应与 dist 的 main.js、style.css、manifest.json、upload-cli.cjs 和 locales/.gitkeep 逐文件一致。记录主脚本和 ZIP 各自 SHA-256，解压检查 CRC；压缩时间戳可能让资源相同的两次打包具有不同 ZIP 哈希。
3. 分发已有候选时直接取原 ZIP，不重建。阶段性预览的 GitHub 标签指向已验证源码，发布类型为 Pre-release，不能设为 Latest。核对下载件字节、版本、草稿状态、附件数量和发行说明，记录到[唯一台账](../roadmap/core-upgrade.md)。没有明确批准不得推送正式发布标签或更换发行附件。
4. 本次 [Alpha 预览](https://github.com/MoRanzhi1203/typora-plugin-inkchapter/releases/tag/v0.1.0-alpha.1) 指向 v0.1.0-alpha.1，冻结标签 candidate/save-path-e48808de8ac8；release/inkchapter-alpha-1-frozen 保存原包、说明和回执 release/inkchapter-alpha-1-frozen。常规 release.yml 由数字开头标签触发，使用另一套 pnpm 版本且会重建，不能用于重发此冻结件。治理分支和 candidate/ 标签只做工程备份。
5. 回退时先导出未解决版本、保存工作副本并退出宿主，再按原安装范围还原同一备份，核对运行时资源。程序回退不撤销已经写到 Markdown 的内容，也不自动回退个人设置。
