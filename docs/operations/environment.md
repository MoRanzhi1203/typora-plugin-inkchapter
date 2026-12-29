# 开发环境

插件运行目标为 Windows、Typora ≥ 1.6.0 和社区框架 core ≥ 2.9.0。已验证版本与限制见[兼容性说明](../COMPATIBILITY.md)。

使用 Node.js 24、Git 和 `package.json` 指定的 pnpm 11.15.0。执行 `pnpm install --frozen-lockfile`。隐私检查使用 Python 3.10+ 标准库，完整扫描另需 Gitleaks 8.30.1。桌面验证可另装 pywin32、psutil 和 Pillow。

![按任务准备开发工具](../illustrations/environment.svg)

在 `<PROJECT_ROOT>` 运行命令。用 `TYPORA_EXE` 指定 `<TYPORA_HOME>/Typora.exe`，用 `PANDOC_PATH` 指定转换器。`INKCHAPTER_EVIDENCE_ROOT` 应指向仓库外的私有目录。请为宿主试验使用独立 `<TEST_VAULT>`，避免写入日常文档库。

## Windows 命令行恢复

在 Windows 10（10.0.19042.1706）上遇到默认终端报错 `Your Windows doesn't fully support CET`，退出码 `-2146233082`。本机 `where pwsh` 命中随开发环境提供的 `%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\powershell\pwsh.exe`，文件版本 7.6.9.500。此处记录路径解析结果，未重新启动故障进程。

显式指定 `C:\Windows\System32\cmd.exe`，需 PowerShell 时从中调用 `C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile`。先核对工作树和版本，再运行上面的构建与测试命令。无需修改系统安全设置。

2026-12-29 已验证 Windows PowerShell 5.1.19041.1682、Git 2.43.0、Node.js 24.19.0、npm 11.17.0、pnpm 11.15.0 和隔离 Typora 1.6.7.0。实机测试使用独立配置、合成文档和实际加载回执。若 PNG 排版进程在首次请求时超时，可对照保留宿主原有主目录和临时目录环境的运行结果，继续隔离应用数据与插件设置。不要据此改动系统环境变量。
