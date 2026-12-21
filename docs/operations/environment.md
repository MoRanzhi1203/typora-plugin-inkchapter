# 开发环境

插件运行目标为 Windows、Typora ≥ 1.6.0 和社区框架 core ≥ 2.9.0。已验证版本与限制见[兼容性说明](../COMPATIBILITY.md)。

使用 Node.js 24、Git 和 `package.json` 指定的 pnpm 11.15.0。执行 `pnpm install --frozen-lockfile`。隐私检查使用 Python 3.10+ 标准库，完整扫描另需 Gitleaks 8.30.1。桌面验证可另装 pywin32、psutil 和 Pillow。

![按任务准备开发工具](../illustrations/environment.svg)

在 `<PROJECT_ROOT>` 运行命令。用 `TYPORA_EXE` 指定 `<TYPORA_HOME>/Typora.exe`，用 `PANDOC_PATH` 指定转换器。`INKCHAPTER_EVIDENCE_ROOT` 应指向仓库外的私有目录。请为宿主试验使用独立 `<TEST_VAULT>`，避免写入日常文档库。
