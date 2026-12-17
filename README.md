# 墨章 InkChapter

面向 Typora 的 Markdown **标题编号、源码持久化、文档检测与修复、对象题注、图片工作流**增强插件。

| 项目 | 值 |
|---|---|
| 版本 | `0.1.0-alpha.1`（尚未发布正式版本号） |
| 平台 | Windows（`win32`），Typora 1.6.7（已验证） |
| 依赖 | 社区框架 `@typora-community-plugin/core` |
| 用户级加载路径 | `%APPDATA%\Typora\plugins\plugins\ranzhi.inkchapter` |
| Vault 级加载路径 | `<vault>/.typora/plugins/dist/` |

开发分支可在 Windows 上用 `pnpm run manage:modules` 打开本地模块安装管理器。选择安装范围及更换版本前请阅读[模块安装、兼容与回退](docs/operations/build-and-deploy.md)。当前可组合模块与完整包的覆盖范围不同。

## 主要功能

### 标题编号

- H1–H6 自动编号，支持十进制层级、中文章节、中文大纲、罗马数字等预设与自定义多级格式。
- 文档级编号设置：单篇文档可覆盖全局方案，未设置时继承全局默认。
- 已有源码编号接管：正确编号直接接管；错误编号保留真实源码并诊断；缺失编号按授权策略补齐。
- 编号格式自适应：文档显式格式 > 可靠识别的文档已有格式 > 全局默认 > 内置默认。
- 正文、Typora 原生大纲与 TOC 使用同一套编号结果，只显示一套编号。
- 语义数字保护：`2026年研究结果`、`3D模型分析`、`Python 3.12` 等不会被误当作编号删除。

### 编号持久化

新配置默认在正常保存时将标题编号写入 Markdown。显式选择的仅渲染、导出或手动同步仍然有效。获准写入的代码题注是围栏外的独立段落，保留原来的语言、围栏和正文。

公式只提供“启用墨章公式自动编号”开关。编号由正文呈现和导出使用，不向原稿添加标签或独立编号段落。无插件阅读可保留源码标题和普通题注；需要公式编号时使用独立编号版 Markdown 或正式导出。

- 三种模式：仅渲染、源码持久化、导出时固化。
- 触发时机：手动、编辑时、保存时；保存时模式在真实 Ctrl+S 后写入。
- 正常待保存状态不会产生「缺少编号」误报；真实写入失败会明确提示。
- 写入后自动重建语义、切换源码所有权、清除投影并复检。

### 文档检测与修复

- 错误 / 警告 / 提示三级；状态色：灰色未检测、蓝色检测中、绿色检测通过、黄色警告、红色错误。
- 覆盖标题结构、编号一致性、空行、图片、表格、代码、公式、链接与脚注。
- 诊断带真实行号与定位；支持单项修复、同类修复、一键修复可处理项。
- 修复基于最新源码，一次写回一条撤销记录，可撤销与重做。

### 对象题注与图片

- 图片、表格、代码、公式统一编号与题注，支持章节联动、重置层级与前缀层级。
- 单击图片后可拖动角点，或用浮动工具栏调宽度、对齐和复制。点题注可改名；更多菜单可设置边框、换图、恢复默认排版及查看资源。Esc 取消预览，双击或 Alt 单击进入原生编辑。
- 图片策略、上传/下载、双链补齐、命名与压缩；凭据仅保存在本地。

### 文档工作区

- 右上角状态方块、文档管理中心、滚动导航、编辑锁定、内容块工具栏、文档标签右键菜单。
- 设置工作台：编号方案、标题格式、文档规则、图表对象、界面与图片。

### 代码块折叠

长代码块的顶部语言栏和底边中央都有箭头。点击任一箭头，可在完整代码与前 10 行之间切换。复制始终取得完整代码。可在「墨章 · 界面 → 内容块工具栏」改为预览 5 行，或关闭编辑时自动展开。行数没有超过预览值时不显示箭头。

命令面板中的「墨章：折叠全部代码块」「墨章：展开全部代码块」只作用于本篇中的代码块。图片、表格和公式完整显示，标题、章节、正文目录及大纲沿用 Typora 原生交互。

## 安装

1. **用户级（推荐）**：将构建产物复制到 `%APPDATA%\Typora\plugins\plugins\ranzhi.inkchapter`，
   彻底退出并重新打开 Typora。
2. **Vault 级**：将构建产物放到 `<vault>/.typora/plugins/dist/`，用 Typora「打开文件夹」打开该 vault。

启动后查看 `inkchapter-runtime-load.json` 的 `loadSource` 与 `mainJsSha256`，
确认实际加载的构建与部署产物一致。

## 开发与构建

[核心升级台账](docs/roadmap/core-upgrade.md) 记录当前构建、测试与真实宿主验收的适用范围。
生产构建后用 `node scripts/deploy-test-vault.mjs` 备份并校验测试库资源。
专用公式副本可用 `node scripts/run-formula-numbering-acceptance.mjs --observe` 只读观察，需要对应窗口处于前台。

```bash
pnpm install
pnpm run typecheck     # TypeScript 严格类型检查
pnpm test              # 全量单元 / 集成测试
pnpm run docs:verify   # 文档链接与路径校验
pnpm run build:dev     # 开发构建并安装到测试 Vault
pnpm run build         # 生产构建
node scripts/deploy-user-plugin.mjs --dry-run   # 校验用户级部署目标
node scripts/deploy-user-plugin.mjs             # 部署到实际加载路径（含备份）
```

真实宿主验收：

```bash
pnpm run accept:numbering
pnpm run accept:format-fold
pnpm run accept:cross-document
pnpm run accept:user-runtime
pnpm run accept:release-regression
```

详见 [开发与部署](docs/operations/build-and-deploy.md) 与 [测试](docs/operations/testing.md)。

## 文档

| 文档 | 内容 |
|---|---|
| [功能全览与使用指南](docs/INKCHAPTER-FEATURE-GUIDE.md) | 按界面入口介绍全部功能与操作步骤 |
| [文档总索引](docs/README.md) | 架构、模块、诊断、运维文档入口 |
| [产品行为规范](docs/specs/PRODUCT-BEHAVIOR-BASELINE.md) | 唯一长期产品行为依据 |
| [架构](docs/architecture/plugin-architecture.md) | 分层、生命周期、关键类型与调用关系 |
| [模块索引](docs/modules/README.md) | 每个模块的实现与行为约定 |
| [诊断规则清单](docs/diagnostics/DOCUMENT_DIAGNOSTICS_FULL_INVENTORY.md) | 规则、触发条件与权威代码 |
| [兼容性](docs/COMPATIBILITY.md) | 已验证范围与未验证项 |
| [常见问题](docs/TROUBLESHOOTING.md) | 重复编号、编号未写入、旧构建未生效等 |
| [已知缺口](docs/roadmap/known-gaps-and-deferred-work.md) | 未闭环项与阻塞原因 |
| [CHANGELOG](CHANGELOG.md) | 面向用户的变更记录 |

## 已知限制

- 真实鼠标点击检测面板未纳入全自动验收（宿主不暴露 UI Automation / CDP 页面目标）。
- PDF / DOCX / PNG / HTML 真实导出、无插件 Typora、IME 与真实选区尚未完成专项真机验证。
- 多标签窗口下编辑器缓冲区与活动文档的绑定仍需加固（验收脚本已强制单窗口隔离）。
- 大文档实时检测与绘制性能仍在优化。

完整列表见 [known-gaps-and-deferred-work.md](docs/roadmap/known-gaps-and-deferred-work.md)。

## License

[MIT](LICENSE.md)
