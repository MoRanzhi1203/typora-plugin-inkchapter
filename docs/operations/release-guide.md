# 发布与回退

![发布前后都要核对同一份产物](../illustrations/release.svg)

1. 按[贡献指南](../../CONTRIBUTING.md)完成冻结安装、测试与打包。在独立的测试库核对功能、配置兼容性和恢复流程。记录安装包 SHA-256。
2. 经维护者确认后，为通过检查的源码创建与 `package.json` 版本匹配的 `v` 前缀标签。手动在此标签上运行 Release。工作流拒绝覆盖已有 Release，含预发布标识的版本仅创建预览。下载附件后逐字节核对。
3. [Alpha 预览](https://github.com/MoRanzhi1203/typora-plugin-inkchapter/releases/tag/v0.1.0-alpha.1) 只使用原始 `plugin.zip`，校验值见[安装说明](../INKCHAPTER-FEATURE-GUIDE.md)。源码自动压缩包不能直接安装。
4. 回退前先导出未解决的恢复版本并备份配置，退出宿主后还原插件。程序回退不会撤销写入 Markdown 的变更。
