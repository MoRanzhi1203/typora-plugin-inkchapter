# 构建与部署指南

## 本地模块安装管理器（开发分支 / Windows）

在可信的源码工作区中准备 Node.js 24、工程依赖及带 Tk 的 Python 3。运行 `pnpm run manage:modules` 打开桌面窗口。选择已由社区框架初始化的本机文档库或其 .typora 文件夹（需有 plugins 目录和 plugins.json）。窗口只处理规范路径下的 ranzhi.inkchapter 模块包；旧式 dist 或其他位置的同名安装不会被覆盖。这里的“全部可选模块”指模块目录中当前可组合的业务，不能代替尚未全部拆出的完整发行版。

1. 选择当前安装、仅核心、写作或论文预设，也可以点击第一列或按空格修改。旧版清单没有显式选择时，沿用全部已装项。
2. 选择“检查安装方案”，核对目标、依赖与卸载项。必要依赖按使用者自动补齐，取消最后一个使用者后，未主动选择的依赖才会移除。只要选择变化就要重新核对。
3. 保存文稿，退出所有 Typora 窗口，再选择“确认并应用”。安装器只从当前工程构建，经临时目录校验后更换程序包；用相同选择重新安装可更新到当前工程版本。首次安装后在社区插件中启用墨章。后续启停已安装模块可在墨章的模块管理页完成。
4. 失败时核对窗口提示。交换后复核失败会还原原程序；成功时旧包保留在安装结果给出的配置目录内、插件扫描范围外。若出现回退失败或未结束的安装锁，先保留备份并核对正在运行的安装器和旧版安装摘要，不要用另一份包直接覆盖。安装器不改动文稿、用户设置、图库和恢复快照。

### 安装版本不匹配时

窄窗口中可选中只读路径核对目标库。管理器发现较新或无法识别的包、模块版本时拒绝覆盖，请保留原安装和配置，改用匹配的管理器重新检查。启动报平台或最低版本不符时，先核对运行中的 Typora 和社区框架版本，不要修改清单跳过检查。开发依赖版本不代表宿主版本。

### 独立标题编号设置

安装并启用标题编号后，在墨章的“标题编号”页选择“当前文档”或“全局默认”。格式示例随草稿变化；本稿统计反映已应用的配置。严格模式从二级标题开始，宽松模式从一级标题开始。默认保存时写入，选择“仅显示”不会补写新编号。已有文档的配置继续生效。

需要调整旧稿时，先应用设置，再在当前文档页选择“接管已有编号…”，逐行核对后确认。它可以补缺和调整格式；只想沿用已有编号时无需接管。“移除托管编号…”保留未接管内容，不关闭编号；若不希望下次保存重新生成，请先关闭自动编号。确认后由原生撤销与重做回放，仍需保存文稿。切稿或外部改动后需重新核对。

## 核心升级的测试库部署

依次执行 `node build.js --prod`、`node pack.js` 和 `node scripts/deploy-test-vault.mjs`。脚本备份目标后同步 `main.js`、`style.css`、`upload-cli.cjs`、`manifest.json` 和 `locales`，逐文件比较 SHA-256。备份目录中的 `deployment.json` 记录 HEAD、工作区状态、旧版与新版本资源。测试库之外的安装须另行授权。

已归档的早期测试库备份若含 `main.js.gz`，先在新建的恢复目录中解压为 `main.js`，再按该备份 `deployment.json` 的 `before` 逐项复核全部五项 SHA-256。没有完整匹配时停止恢复，不把压缩文件直接放入加载目录。

运行验收时同时核对窗口标识、编辑器标识、焦点、完整文档路径及本窗口加载资源。全局启动回执不能单独证明前台文档使用了新版本。只读公式观察入口：`node scripts/run-formula-numbering-acceptance.mjs --observe`。

目标文档已打开时，普通只读验收和公式观察均可加 `--reuse`，只发新请求，不另启窗口。超时不再自动重开副本。用户级真实文档不能代替测试库副本。

> 更新记录: 2026-08-11 — 新增 R59 自动化部署/验证脚本、Gate 流程

## 开发部署

### 一键构建和部署

```bash
pnpm build:dev
```

此命令执行以下步骤：

1. **清理**: 删除 `./dist` 目录
2. **复制 locales**: 如果 `src/locales/` 存在，复制到 `dist/locales/`
3. **esbuild 打包**: `src/main.ts` → `dist/`（ESM、sourcemap、bundle）
4. **安装到 test vault**: 部署到 `test/vault/.typora/plugins/dist/`
5. **重启 Typora（仅当未运行时）**: 若检测到 Typora 正在运行，**不关闭任何窗口**（跳过 `closeTypora()` 与自动重开），只提示手动重启以加载新构建；若未运行，才执行关闭，并**先以 vault 文件夹启动**（`test/vault`）再打开 `test/vault/doc.md` —— 单独打开文件不会触发社区框架的 vault 插件加载，窗口里将没有墨章 UI。可执行文件按 `TYPORA_EXE` 环境变量 → 常见安装路径 → PATH 顺序解析。

### 打开测试 vault（墨章默认加载）

```bash
pnpm run open:vault                # 挂载 test/vault 后打开 test/vault/doc.md
pnpm run open:vault -- <doc.md>    # 打开指定文档
```

该命令**始终先以文件夹方式挂载 `test/vault`**，轮询 `inkchapter-runtime-load.json` 直到出现新的 `loadSource=vault`，然后才打开文档。原因：社区框架只在“打开笔记文件夹”时加载 vault 插件，单独打开 `.md` 文件得到的窗口没有墨章 UI。可执行文件按 `TYPORA_EXE` → 常见安装路径 → PATH 解析。

### 自动化部署脚本（R59）

使用固定脚本部署，禁止手写 `Copy-Item` 路径：

```powershell
# 部署（含硬路径断言、旧错误目录检测、SHA256 校验）
powershell -File scripts\deploy-test-vault.ps1
```

> 旧 `restart-typora-test-vault.ps1` 与 `verify-typora-runtime.ps1` 已移除。重启走正常启动流程；15 项运行时校验按 [runtime-verification.md](runtime-verification.md) 手工采集审计证据。

### Gate 流程

```text
GATE0: tsc --noEmit → pnpm test → pnpm run build:dev
GATE1: scripts\deploy-test-vault.ps1 (硬路径断言, 禁止 test\vault.typora)
GATE2: project dist SHA256 vs runtime dist SHA256
GATE3: expected buildId == runtime-load buildMarker
GATE4: strict 15-item verify（按 runtime-verification.md 手工/审计采集）
GATE5: minimal GUI smoke
任一 Gate FAIL → HARD STOP, 后续 Gate SKIPPED
```

### 唯一正确运行时路径

```
test\vault\.typora\plugins\dist\main.js
test\vault\.typora\plugins\dist\style.css
```

禁止使用 `test\vault.typora`（错误路径）。

### 构建产物

- `dist/main.js` — 插件主文件（bundle）
- `dist/main.js.map` — sourcemap
- `dist/manifest.json` — 插件清单
- `dist/style.css` — 编译后的样式

### 验证部署

打开 `test/vault/.typora/inkchapter-runtime-load.json`：

```json
{
  "pluginId": "ranzhi.inkchapter",
  "buildMarker": "inkchapter-sidebar-restored-v1",
  "loadedAt": "...",
  "pluginRoot": "...\\test\\vault\\.typora\\plugins\\dist",
  "mainJsSha256": "...",
  "initializationCount": 1,
  "ribbonInjected": false
}
```

## 生产构建

```bash
pnpm run build
```

使用 esbuild 打包（`node build.js --prod`），产物在 `dist/` 目录（与开发构建同一目录）。

## 打包

```bash
pnpm run pack
```

先执行生产构建，然后生成 zip 包。

## 部署到生产环境

1. 构建生产版本：`node build.js --prod`
2. 部署到测试 vault：`scripts/deploy-test-vault.ps1`（目标 `test/vault/.typora/plugins/dist/`）
3. 清运行时缓存（`inkchapter-runtime-load.json` + `inkchapter/audit/`）后重启 Typora
4. 验证 SHA parity（project dist main.js SHA == runtime plugin main.js SHA）与 `initializationCount=1`

## 构建系统

| 组件 | 用途 | 文件 |
|---|---|---|
| esbuild | 唯一构建 authority（开发 + 生产） | `build.js`（`node build.js` / `node build.js --prod`） |
| esbuild-sass-plugin | 样式编译 | `build.js` 内 |
| esbuild-plugin-typora | 部署/重启 | `build.js` 内 |
| archiver | 打包 | `pack.js` |
