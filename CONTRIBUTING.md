# 参与墨章开发

在[开发环境](docs/operations/environment.md)中从最新 `main` 创建分支。先用合成文档复现问题，说明预期行为，保留原有断言。涉及宿主特性的变更注明 Windows、Typora 和框架版本，以及实际验证范围。

![一次修改从复现到交付](docs/illustrations/development.svg)

```sh
pnpm install --frozen-lockfile
git config core.hooksPath .githooks
pnpm run build
pnpm run test:t3
pnpm run pack
pnpm run privacy:history
```

测试库与生产包的验收方式不同，运行开发构建前请看[运行时指南](docs/operations/runtime-verification.md)。用 `node scripts/verify-module-guides.mjs` 核对模块目录与功能文档。

提交钩子检查索引，`pnpm run verify:image-privacy --all` 检查跟踪文件的工作副本。完整审计使用非浅克隆，检查本地全部引用、提交与标签，并运行 Gitleaks。先同步所有公开分支和标签；GitHub 的 PR 内部引用需单独核查。打包会校验 ZIP 成员、CRC、文件内容与生产目录的一致性。不要提交构建输出或原始运行资料。

PR 应说明用户可见变化、风险、已运行测试和未覆盖范围。安全问题请按[安全报告](SECURITY.md)私下提交。
