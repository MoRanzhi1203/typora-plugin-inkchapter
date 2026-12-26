# Runtime 验证指南

> 更新记录: 2026-10-24 — 移除一次性 `verify-typora-runtime.ps1`；本指南改为手工采集 + 审计日志证据。

## 一、核心原则

**启动命令成功 ≠ Typora 已成功启动。** 只有完成本指南验证步骤后，才允许表述"Typora 已启动"或"插件已加载"。任一项缺失只能写："启动命令已发出，但尚未确认成功。"

![如何证明运行的是刚构建的版本？](../illustrations/runtime.svg)

隔离测试库的验收请求只由开发构建处理。`pnpm run build:dev` 会安装到测试库；若 Typora 未运行还会尝试打开测试库。已有窗口时请先保存，再手动重启。生产完整包不包含这些测试驱动，验证生产包时直接核对宿主、实际操作结果和导出文件。

### Windows 人工预览：Content-Fold.md

完整预览用 `python -B scripts/open-content-fold.py --full <隔离偏好文件> <其SHA256> <隔离small.png>`。只用项目 artifacts 下专门新建的 profile-inkchapter-preview-* 的 profile.data；在空白隔离账户的 Typora 偏好中启用行内数学、关闭原生自动编号、选择可用的 Pandoc，正常退出后取哈希。禁止从正式账户取种子，勿复制浏览历史、登录信息或手改二进制偏好。示例图必须是 artifacts 直属夹具中的 small.png。发行框架从本机安装只读取 loader、核心及语言文件，隔离全局插件目录。旧开发框架可能自动停靠开发工具，不用于完整演示。

- 预设见 `scripts/host_presets.py`。default 不改新用户默认；full-feature-preview 使用独立综合稿，标题沿用启用默认、最大六级，图表代码和独立公式为章节编号，渲染存储、手动同步，代码预览 10 行。常驻保护、提示、检测、图片编辑及导出按能力检查。连续编号、原生数学关闭、冲突、图床等互斥或危险场景分开验证。regression 和 fault-injection 仅用于独立场景，不进入人工库。
- 运行前记录 preflight；校准库仅临时加载只读 preview-check，核实原生开关、10 处行内数学、两组标签及配套服务，写 effective.json。校准观察器主动展开原生侧栏，原子发布回执。seedSha256 对应输入，startupSha256 对应剔除无关字段后的偏好；人工库对照后者。只关闭身份明确且干净的校准窗口。校准通过才建立独立人工库，核对输入、偏好哈希、资源和运行回执。runtime 里 calibratedChecks 是同条件校准，不是人工 DOM 读数；pending 为待核，不是失败也不是通过。人工窗口不注入，另以实际界面确认。新综合稿首节显示 (1-1)、(1-2)，旧折叠夹具为第三节。原生开关改变后重启宿主，重新校准。
- 普通自动化用独立场景及限域观察器，保留 launch-preflight 与 launch-effective。避免继承 NODE_OPTIONS、ELECTRON_RUN_AS_NODE 等变量；日志开关与调试参数分开。Typora 1.6.7 明确拒绝调试端口，禁止用此方式启动。正式账户不接受测试预设。

对已经准备好的独立示例目录使用 `python scripts/open-content-fold.py artifacts/inkchapter-preview-<编号>`，参数填实际目录。仅接受项目 artifacts 直属预览库、测试框架 env.json、单一启用的墨章及与 PROJECT 一致的五项资源。不要对正式文档或正式插件目录使用。普通自动化验收仍走原流程。

- 综合编号预览只在新建的隔离库设置 `.typora/data/ranzhi.inkchapter.json` 的 `settings.captionFormula`。沿用图片交互夹具时此项可能缺省，默认不编号；`objectNumberingPersistence` 只控制存储和同步。与四格式夹具一致的示例：`{"enabled":true,"formulaMode":"inkchapter","preset":"chapter-dash","scope":{"resetLevel":2,"prefixLevel":2,"style":"dash","missingLevelPolicy":"nearest-ancestor"}}`。不要覆盖已有用户设置。冷启动后核对 13 行公式和单行公式各一个右侧编号，分别为 `(3-1)`、`(3-2)`；Typora 原生自动编号可保持关闭。
- 已有同稿进程时验证并复用，保留未保存状态；同稿并发启动只允许一个启动器。人工窗口不执行自动清理。复用不代表重新冷启动。
- 冷启动只发送一次文档路径，过滤调试环境变量后继承普通系统环境，使用独立的 Electron 数据目录 `artifacts/profile-inkchapter-preview-<编号>`，只从已安装的社区框架读取引导文件和版本。单独指定空数据目录可能打开文档但不加载框架。不要在创建进程前重写 USERPROFILE。独立 Electron 目录不是完整 Windows 账户隔离。
- 以目标 PID 的文档窗口、进程创建时间后的主回执及 window-runtime 当前文档回执交叉校验。核对路径、初始化次数、构建标记和五项哈希。除[启动更新专项](testing.md)确认的测试更新页外，原生对话框、宿主提前退出、超时或回执不符均停止，不再启动第二个实例；保留窗口供人工核查。标准流在独立数据目录的 launch-*.out / launch-*.err。
- 弹框显示数字、进程退出码与 Win32 API 错误码分别记录。若再见 Error，保留现场，记录 HWND、PID/TID、时间、进程树和启动日志；未确定返回该错误的具体调用前，不据数字判断权限原因。渲染期 ResizeObserver 另行记录。

## 二、证据采集方式

旧自动脚本已移除。按下方 15 项逐项采集证据（PowerShell + `runtime-load.json` + 审计 JSONL），全部满足方可继续；禁止只凭启动命令返回码判定成功。

## 三、严格 15 项验证清单

| # | 项目 | 证据来源 |
|---|------|---------|
| 1 | old Typora process fully exited | Get-Process Typora |
| 2 | new PID | Get-Process Typora |
| 3 | new StartTime | Get-Process Typora |
| 4 | MainWindowHandle != 0 | Get-Process Typora |
| 5 | MainWindowTitle nonempty | Get-Process Typora |
| 6 | target vault REALLY open | active document path, runtime-load, MainWindowTitle |
| 7 | project dist/main.js SHA256 | Get-FileHash dist\main.js |
| 8 | actual runtime main.js SHA256 | Get-FileHash test\vault\.typora\...\main.js |
| 9 | main.js hash match | compare #7 vs #8 |
| 10 | project dist/style.css SHA256 | Get-FileHash dist\style.css |
| 11 | actual runtime style.css SHA256 | Get-FileHash test\vault\.typora\...\style.css |
| 12 | style.css hash match | compare #10 vs #11 |
| 13 | expected/current build marker match | INKCHAPTER_BUILD_ID vs runtime-load buildMarker |
| 14 | actual loaded script absolute path | runtime-load mainJsPath |
| 15 | initializationCount = 1 | runtime-load initializationCount |

## 四、第 6 项 Target Vault 禁止硬编码

必须由真实证据证明：
- 当前 active document path 含 `test\vault`
- 或 runtime-load pluginRoot 含 `test\vault\.typora`

禁止输出 `6. vault: test/vault` 这类硬编码结论。

## 五、第 8/11 项必须真实 Get-FileHash

禁止：
- 读取错误目录 hash
- 仅相信 runtime-load.json 自报 hash
- 重复 project hash 当 runtime hash

## 六、Runtime 证据来源

- `test/vault/.typora/inkchapter-runtime-load.json` — 插件 onload 写入（含 buildMarker, mainJsSha256, initializationCount, pluginRoot）
- `test/vault/.typora/core.json` — showRibbon 配置
- `test/vault/.typora/plugins.json` — 插件注册

## 五、R10 图表代码公式编号运行时验收记录

命令：`pnpm run accept:object-numbering`（启动器：`scripts/run-object-numbering-acceptance.mjs`；运行器：`src/runtime/object-number-acceptance-runner.ts`）。

夹具：`test/vault/runtime/acceptance/ObjectNumbering-R10-Runtime-Acceptance.template.md`（2 个章节、3 张图片、2 张表格、2 个代码块、3 个公式块；部分对象已有题注）。

真实 Typora 1.6.7 / Windows 运行结果（运行 `pnpm run accept:object-numbering` 生成的报告）：

| 项目 | 结果 |
|---|---|
| 对象数量 | 图 3 / 表 2 / 代码 2 / 公式 3 |
| 写入补丁 | 8 |
| 题注列表 | `图 1-1 系统架构图`、`图 1-2`、`表 1-1 模块状态`、`代码 1-1 数据读取程序`、`（1-1）`、`图 2-1`、`表 2-1 实验结果`、`代码 2-1`、`（2-2）` |
| 源码哈希 | 写入前 `d4e0692a` → 写入后 `da4cc156` → 第二次同步 `da4cc156` |
| 第二次同步 | `UNCHANGED`，0 补丁，逐字节一致 |
| DOM 题注 | 9 条，重复题注 0 |
| 章节联动 | 插入新章节后 `APPLIED`（6 补丁），再次同步 `UNCHANGED` |
| 撤销 / 重做 | 撤销改变缓冲区；重做恢复编号后缓冲区 |
| 导出副本 | `ObjectNumbering-R10-Runtime-Acceptance.numbered.md`，含标题与图/表编号 |
| HTML | 宿主 `exportToHTML` 在本机不可用，记录为 `HTML_HOST_API_NOT_VERIFIED`，未声称通过 |

说明：本次验收不声称已验证 Word 原生 SEQ 字段或 PDF 排版；编号已写入源码副本，宿主导出时使用真实文本编号。

## 六、R11 公式编号专项运行时验收记录

命令：`pnpm run accept:formula-numbering`（启动器：`scripts/run-formula-numbering-acceptance.mjs`；运行器：`src/runtime/formula-numbering-acceptance-runner.ts`）。

夹具：`test/vault/runtime/acceptance/FormulaNumbering-R11-Runtime-Acceptance.template.md`（2 个 H1、3 个 H2/H3 作用域、7 个公式块，含空公式、多行、`aligned`、`cases`）。

真实 Typora 1.6.7 / Windows 运行结果（运行 `pnpm run accept:formula-numbering` 后生成报告；`verdict=PASS`，27 个步骤、0 失败）：

| 项目 | 结果 |
|---|---|
| 真实 DOM 编号 | 每个 `.md-math-block` 恰有 1 个可见编号节点，右侧对齐，无装饰节点、无重复 |
| 初始编号 | `(1.1-1)`、`(1.2-1)`、`(1.2-2)`、`(2-1)`、`(2-2)`、`(1-1)`、`(1-2)` |
| 章节联动 | H3 节内编号、H2 章节回退、第二个 H1 重新起编 |
| 空公式 | `$$` 空块保留编号且可见 |
| 公式编辑 | 修改公式体后编号与数量稳定 |
| 新增 / 删除 | 同节后续公式依次递增 / 递减 |
| 跨节移动 | 移动后按新作用域重新编号 |
| 整节移动 | 将「研究背景」整节移动到「实验设置」之后：其公式由 `1.1-1` 变为 `2.1-1`，同节公式为 `2.2-1/2.2-2`，DOM 编号同步更新 |
| 直接移动章节 DOM | 不重载文档、只移动编辑区章节节点：标题投影 `1→2`，公式同步变为 `2.1-1`，800ms 内完成，无双编号 |
| 用户模板章节移动 | 将用户模板「数据与方法」移到「实验结果」之后：标题「模型构建」投影 `5.3→6.3`，公式同时变为 `6.3-1` |
| 源码编号结构修正 | 源码持久化 + 接管策略 + 手动同步：插入失效 `（9-9）` 后移动章节，源码自动改写为 `（2-1）`，全部 7 个公式获得唯一源码编号；用户保存配置在验收前后保持不变 |
| 公式 / 标题编号一致性 | 逐公式比对前置标题投影：移动前 `1.1-1 / 1.2-1 / 2-1`，整节移动后 `2.1-1 / 2.2-1`，DOM 直接移动后相同；用户模板移动后标题 `6.3` 与公式 `6.3-1` 一致 |
| 标题改名 / 层级变化 | 改名保持编号；层级变化后重新编号 |
| 设置切换 | 全局 `1,2,3`、节内 `1.1-1`、关闭后无编号、Typora 原生不可用时自动接管 |
| 源码持久化 | 尚无源码编号时仍投影；插入有效 `（1-1）` 后仅该公式去重，其余继续显示 |
| 窄 / 宽窗口 | 520px 与 1100px 正文宽度下编号均可见且位于公式主体右侧 |
| 文档重载 | 从模板重新加载后 7 个编号全部恢复 |
| 用户学术模板 | `test/vault/墨章插件测试/01-中文学术论文模板.md` 的两个公式显示 `(5.3-1)`、`(11.2-1)`，均可见、右侧对齐、无双编号；验收结束后公式配置保持运行前的保存值 |

说明：本次验收验证的是真实 Typora 编辑 DOM 中的可见编号节点与位置，不声称验证 Word/PDF 导出后的原生编号字段。

## 兼容性验证脚本

三个脚本都使用真实 Typora 窗口，不会修改用户文档或真实配置；结果写入
`artifacts/verify-compatibility/*-report.json`。

| 命令 | 作用 | 未完成时的状态 |
|---|---|---|
| `pnpm run verify:export` | 准备含 TOC / 公式 / 表格 / 图片 / 代码的文档，持久化编号后导出版 PDF、DOCX、PNG、HTML，并检查文件头、目录、编号与插件 UI 残留 | 未生成文件 → `BLOCKED` |
| `pnpm run verify:no-plugin` | 用隔离 Electron profile（`--user-data-dir`）在无墨章环境打开已持久化编号的文档，编辑并保存，确认编号保留且不生成第二套 | 宿主忽略隔离参数 → `BLOCKED` |
| `pnpm run verify:ime` | 在真实标题行用拼音 `shurufa` 触发中文输入法组合，确认编号仍唯一且不被破坏 | 未提交中文候选 → `PARTIAL` |

导出脚本会等待文件出现在 `artifacts/verify-compatibility/export/out/`；请在等待窗口内
通过 Typora「文件 → 导出」完成四种格式。中途的 IME 组合帧无法从宿主外部观测，
因此 IME 套件只以最终文本与编号为准，不冒充完整组合过程验证。

`--dry-run` 只生成夹具与报告，不启动 Typora：

```bash
node scripts/verify-compatibility.mjs --suite=all --dry-run
```
