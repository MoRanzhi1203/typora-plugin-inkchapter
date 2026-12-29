# 测试指南

## 回归分级

- T0：pnpm test:t0 文件路径 -t 用例名，复现单个缺陷，保留失败输入。
- T1：pnpm test:t1 模块路径或文件名片段，覆盖修改模块及共享夹具的全部消费者。T0/T1 必须给筛选条件，缺失时以状态码 2 拒绝启动。
- T2：pnpm test:t2，覆盖编辑、编号、折叠、资源及宿主入口。改事务、解析、资源身份或跨域配置时，另带受影响的适配器路径，按变更复跑对应主包及宿主场景。
- T3：pnpm test:t3 全量自动化与静态门禁；冻结候选再按下文核验生产构建、四端身份、隔离 Typora、Word 及四格式。命令本身不启动宿主，不代表发布通过。

![根据变更范围选择回归层级](../illustrations/testing.svg)

## Windows 宿主启动与退出（HU01—HU18）

- 预览、desktop、测试库及 IME 共用 scripts/isolated_host.py 与 host_presets.py。只在 artifacts 直属专用 profile 下启动，禁止改正式账户。首次启动前为十六进制 UTF-8 JSON 的 profile.data 写入 enableAutoUpdate=false。已为 false 不重写，损坏配置保留并停止。完整预览仅导入验证过的数学、Pandoc 配置，不能靠跳过版本或延后日期通过。
- Windows 依赖 psutil、pywin32；回退需要 comtypes（本轮 1.5.0）。启动参数启用 Chromium 无障碍树。仅在本次新建进程的启动检查中同时核对 PID、创建时间、EXE、命令行、隔离目录、窗口类、原生 URL 及版本、复选框和三按钮；仅取消已勾选项并调用稍后提醒，待窗口消失继续原回执。非本次启动、复用、手动检查、未知控件和重要对话框不代答。
- 退出必须有当前文档归属、缓冲与磁盘一致、干净标题和可用窗口；异常保留现场，不强退、不点放弃。运行 python -B scripts/test_host_presets.py；冷启动对照还须核对真实正文、宿主版本、五项资源、手动检查和重启，不以字段写入代替验收。最终候选按[支持范围与已知限制](../roadmap/known-gaps-and-deferred-work.md)复验 HU 和标题编号。

## 正文图片专项

同一隔离驱动的 image-ui 使用独立进程 100% 倍率和 Night 窄窗，其他图片场次按实际 devicePixelRatio 记证；image-write 检查预设、对齐和撤销，image-custom 检查精确输入和 Esc，image-name / image-ime 分别检查组合事件和真实系统输入法，image-life 核对角点、换稿、卸载。image-source 验证 Ctrl+/ 往返并释放选区；名称、输入法、源码及生命周期样本的第一图使用 310px HTML img。image-guard 在第一图后留空行加「图 1 来源标题」，检查文档锁、名称冲突与内嵌撤销；image-picker 在测试库提供 library/chart.png，核对原生文件框的进程、标题、目标与取消。image-save 改用同一 large.png 的两个独立名称，第二处为「同图第二处」，保存和重开各留一份清理回执。image-assets 只用测试库内文件、library 子目录、回环只读服务及内嵌样本；不向图床写入。image-export 使用 240px 左图、默认小图、120px 右图、内嵌小图和空 out 目录；每种格式前将宽度预览改为 37px，不提交。核对编辑缓冲区与磁盘，另查 Word 行内图、HTML 属性、PDF 页面和 PNG 四图像素边界。脚本只对自建目录运行，检查后关闭测试实例。

## R25 代码块与原生折叠

用独立的 `artifacts/hp-content-fold-<场次>-<随机值>/Content-Fold.md` 和 `scripts/verify-desktop.py content-fold-<场次> <目录>`。复用 36 行 Shell 与两行 Python、两图、两式和 16 行表，nav 场次另带原生 [TOC]。每次只开新建隔离副本，保留步骤、运行回执及退出记录。ui 验证上下箭头、复制和窄窗，edit 验证键入撤销、表格和公式编辑，image 验证图片编辑，nav 检查大纲与目录，lifecycle 检查切换与卸载，export 成对导出四格式。已取消的折叠只检查入口和残留不存在。专项记录与全量放行分开。

## 源码、窗口和任务场次

继续使用上述隔离驱动和独立副本。一次只跑一个场次；只有 window/peer 需要同时存在两个实际窗口。测试过程中仅观察器写入取证文件，涉及 Markdown 的更改由用户输入、生产事务或明确标注的测试文件故障触发。

- owner：保留真实活动路径，短暂模拟未知缓冲身份和根替换，调用生产事务；随后 A→B→A，实按 Ctrl+Z。save：含 END-MIX、列表、引用、硬换行及嵌套围栏，故障时调用 will-save 处理器，恢复后两次 Ctrl+S 和重开。external/native：外改后直接按 Ctrl+S，对照未加载墨章的同字节稿。eol：保留 before.md，按原始字节比较，不能将观察器的规范换行相等作为逐字节通过。
- markers / marker-refusal：一枚旧正文缩进标记、围栏同名示例及原始注释；检查旁存记录、损坏哨兵、外改与卸载。auto：同名 .numbered.md 预放哨兵，只在隔离窗口临时启用自动保存，原生输入后等待写盘，复原开关，核副本与重开归属。autoswitch 仅作切稿对照。
- window / peer：两个独立测试库、同名异文。window 库的 peer-name.txt 只填 peer 测试目录名，先启动 peer，等 windows.json，再启动 window；主窗完成后写 peer 库的 finish.flag。校验共享主进程的两个 HWND 和 renderer，另存只选主窗测试库内 saved 子目录；主窗发起的启动进程退出不等于窗口已退出。
- window + peer：核对常驻对照稿的进程创建时间、路径、窗口和代次；每次只开一个同名临时窗口。副本 interrupt.txt 取 docx 或 png 时在系统保存框填入已校验的独立路径并取消；late 则暂存真实 Word 原生回调，在卸载后释放，核对原始字节、回调次数和接口恢复。三者不得替代真正生成的文件或 Word 二次编辑证据。
- level：H3 上限下实贴 H5，另用 Ctrl+5 触发延迟纠正后放宽级限；核对写入次数与原文。extract：管理页启动内嵌提取，在隔离目录创建和独占写入返回点分别延迟，核对实点取消、换稿、重试、撤销和哨兵字节。
- ime：在环境准备之前增加单独一段 IME-ANCHOR；仅当目标 HWND 线程为 0x804 时输入拼音。核对候选截图、取消、提交、继续输入和撤销。外部结束及替换根是受控事件；不能把候选阶段未派发的事件记为系统组合事件。
- diagnostic / repair：在环境准备前插入 CHECK-ONE、CHECK-TWO、CHECK-THREE，段间各五个空行，接两张无名图 small.png、large.png。diagnostic 另复制 small.png 为 replacement.png；仅延迟生产重检并留存旧取消，观察新面板和同位替换拒写。repair 核实两张图同名时新增的重复诊断；若自带 expected.md 则只回读已保存副本。
- badge：环境准备前放 BADGE-CARET 和三级 Jump；950×760 固定窄窗，浅色与加载 Night 样式，刷新后实点、核光标和抽屉遮挡。resize-control 增加 narrow.txt 时使用同一还原尺寸做无墨章对照。
- image-race：图库 library/chart.png 复制小图，文档旁 chart.png 复制大图。仅挂起实际选择结果和资产列表，换稿后释放；核对代次、两稿与同名哨兵、旧视图废弃及新查询。
- boundary / range：在列表、引用、长代码、独立图片、独立公式和表格前分别放 EDGE-list、EDGE-quote、EDGE-code、EDGE-image、EDGE-math、EDGE-table；另放 RANGE-ABCXYZ。实按 Enter 后用生产命令显式缩进，检查 Delete 归属。range 按实测文字坐标拖选 ABC，核删除及撤销重做全文。
- chapters：同名二级标题与 [TOC]，实按 Tab、Enter 和空格，以当前稿 cid 对照目录、大纲与实际定位；重开不要求沿用旧 cid。
- move / move-control：带甲乙丙三章、乙章两图和公式，分别在加载和不加载墨章时实拖大纲，记录 dragstart/drop、选区和全文，折叠式大纲先展开并复原选项。section 读取源码编辑器 dragDrop 并实拖；选区变化不算章节移动。
- reorder / duplicate：使用上述章节。前者实剪切粘贴和连续撤销、重做；后者在甲章加入三级「2.5 手工编号」，复制乙章到甲章之前，再删旧乙章，插入和删除分别撤销与重做。逐步核源码哈希、返回渲染后的对象序号、保存和重开。只用 CodeMirror 定位选区，不直接赋值。
- interface：首开 125%、重开 100%，在 950×760 窗口实点格式卡与代码设置，逆序选择后核持久化。只需复验专业排版的表名与原生工具栏时，在测试库放 table-only.txt；浅色和 Night 下实点表格，量取间距与命中。样式仅写独立样本路径的空白 localStorage 键，结束时移除。
- insertion：在 handoff 样本末段前另加普通链接，根目录放 9 字节损坏样本 broken.png。默认真实选区、CF_HDROP 粘贴、拒绝与撤销重试；drop.txt 使用同库文件的 OLE COPY；modes.txt 填 remote-url 或 inline,local-relative，逐次撤销（含原生路径解析），联网只读 W3C 图片。
- profiles：两份隔离配置仅共享一个测试引用，不设置真实凭据，上传禁用。Ctrl+. 后进入墨章图片，新增、保存、选择、重启，清除当前项，再核对剩余两份的内容和默认项。
- copy：实按 Ctrl+C，记录纯文本、HTML、带编号 Markdown 与源码四份剪贴板的 SHA。仅当 Word 空闲时执行 python scripts/verify-word-desktop.py paste 隔离库路径，逐份核对哈希再在新实例粘贴并回读编号、表格、公式、正文。
- publication：在上述双图综合稿加 [TOC]、表格 17—136 行和脚注 FOOTNOTE-31，预建空 out。当前文档实切六种编辑/导出组合，检查打印克隆和交错菜单文件。Word 空闲时执行 python scripts/verify-word-desktop.py mixed 隔离库路径，仅打开该库内专业导出，整章移动、合并、更新域、另存重开并核验打印分页。
- png-guard：同 publication；保存框归属必须是测试宿主或其对应的 PNG 选择器子进程。默认检查取消、同名竞争、改稿后撤销、跨稿返回、截断首片、受控短写和成功拼接。cases.json 只可选这些既有场景的子集；仅在 complete 留存各原始截图，按解码像素逐行核验，不能仅凭一个 PNG 文件或快照选项判断已进入墨章分片链。joint.txt 配合 partial、complete 两场做 2× 及折叠态 Word、HTML、PDF；一般场 3×。external.txt 只指向另一卷临时隔离样图，双端禁解析，实点拒绝再允许，核 1× 图与内嵌 SHA。
- publication 的 reference.docx 用带可识别页眉页脚的隔离 Word 副本，系统选择框只传给单次原生导出选项，非持久化偏好。print-only.txt 仅触发宿主打印对话框并取消。insertion-control 以同稿在无墨章实例实贴相对图片引用、撤销并检查选区异常。
- project：沿用 handoff 主稿。saved 下建 new 空目录、old 两图及独立 keep.png，副本改引 old、末段改 END-PROJECT；other.md 引用 old/small.png。带 open-check.txt 仅测试前后台打开稿拒绝；独立关稿场次确认迁移、重启从私有日志回滚、再次迁移，再用 review.markdown 普通链接阻止清理，改指新库后复核仅移除已迁移的无引用原图。
- handoff / offline：将两张 PNG 放入 Content-Fold.assets，源码引用同名相对路径，建空 out。观察器只给本次原生 FolderBrowserDialog 预选独立目录，检查子进程、窗口、描述，实点确定，返回值不等于预置路径则拒绝；接收确认先取消再重试。offline 另加 W3C valid-html401.png，固定目录和缓存限本库，仅在生成阶段对该地址注入断网，恢复实读并比对三处 SHA-256。
- native + portable.json：把实际接收稿或离线副本原字节复制为 Content-Fold.md，连同 assets 放入新隔离库。portable.json 包含 source（源稿 SHA-256）和 assets（文件名到 SHA-256）。仅该进程禁用域名解析，核对没有插件、远程依赖和破图。
- gallery：在第 61 行小图之后另起段放 `![同图乙](small.png)` 和 `[普通链接](small.png)`，将初稿保留为 original.txt，并准备 scopes 同名副本。设置页生产回调切换项目/独立图库；真实面板定位、选中、取消、重试，两稿均保存。B 稿加载前暂移本库 large.png 测异常筛选，finally 恢复；重启核三图、两处已索引引用、一个图库位置、四视图及普通链接。
- scopes：saved 子目录放同名稿（END-CODE→END-ALT）和同名原图。通过 Ctrl+. 进入图片设置，文档资源目录键入 751 并 Tab；同时挂起首次编号预设写入，A 罗马、B 字母。确认同名稿显示覆盖/继承，卸载后释放两笔写入，重开逐项核对。
- window / peer 的设置分支：两库各放 settings-pair.txt，peer 把 END-CODE 改为 END-PEER；window 另备 scopes 的 saved 副本。先等 peer 的 held.flag，再启动 window；真实快速换稿后核首个 HWND 仍在、第二个已关闭，才给 peer 写 finish.flag。两库均在卸载后放行本库实际配置写入。
- presets：在甲章前加二级「摘要」，其后安排 H2→H4→H3。实点摘要，调用当前标题豁免命令；依次套用罗马混排、字母混排、级限 3/6、中文附录和自定义英文附录。H2 起始时，首个章节使用逻辑一级的 withLevelOne 段。逐步对照正文、大纲、目录和文档重开结果。
- formula：乙章首式加 \tag{T-7}，随后另有 13 行 aligned 和单行公式。实切生产编号开关、双击第二式、在首行等号后输入 2，检查全文、重开手写号唯一且自动号不漂移。
- clipboard：两处引用分别从工具栏、管理页复制，空选不改剪贴板；在无其他 Word 实例时用独立临时文档粘贴，回读内置媒体与原图像素，退出时仅关闭本次实例。
- resize / resize-control：前者记录实际观察目标、回调前后及告警时的几何；后者不加载墨章，仅用空回调观察同一容器。stability 只在实际输入时激活窗口，其余取样要求当前副本的实时回执、PID、HWND 与文档匹配；不豁免观察器告警。
- lock：用独立段落 LOCK-TEXT，菜单实锁，复制该段再粘贴，验证输入事件、写回拒绝、跨稿与解锁撤销。clear：用独立标题「## 2.5 手工编号」，正文编号按保存写入，对象编号只渲染；在标题编号设置中清理后逐字核对，撤销并重新打开比对原始归属。
- download：仅两张公开测试图片；握住请求、断网和首轮失败是测试传输层注入，正常重试调用真实 fetch，保留 URL 策略和返回字节核对。不得据此签收私有图床。stability / profile：大稿原生输入、撤销与切稿，输入后第二帧、进程树 RSS、堆及 DOM 取样；热解码、卸载对照和长时趋势分开记录。reload：在新库 backup-name.txt 填测试库备份目录名，只在副本回退及重装，验证清单、CRC、五资源和真实回执。

## 测试环境

测试 vault 位于 `test/vault/`，包含预配置的 Typora 环境和测试文档。

## 启动测试环境

```bash
pnpm build:dev
```

Typora 自动打开 `test/vault/doc.md`。

## 测试文档

在 vault 中的 `墨章插件测试/` 文件夹：

| 文档 | 测试目标 |
|---|---|
| 01-中文学术论文模板.md | 标准章节编号（第一章、第一节） |
| 02-技术博客模板.md | 技术文档编号格式 |
| 03-项目报告模板.md | 报告编号格式 |
| 04-课程讲义模板.md | 讲义编号格式 |
| 05-中英双语论文模板.md | 双语标题混排编号 |
| 06-深层级结构压力测试.md | H1-H6 全级别编号 |
| 07-重复标题与特殊标题测试.md | 同名标题 + 特殊标题排除 |
| 08-标题有效级数限制测试.md | 级数范围控制 |

## 测试检查清单

### 图片与正式导出（R08、R12–20、R24、R30–33）

墨章不提供图片组合布局、组合图管理及子图管理功能。取消项不计分。逐项记录生产入口、自动化、真实 Typora、Word、PDF、PNG、HTML 和无插件结果，证据归入[支持范围与已知限制](../roadmap/known-gaps-and-deferred-work.md)。

|维度|样本与判据|
|---|---|
|引用|连续独立图、重复资产、共享定义与普通链接；单独替换不串改，编号按文档顺序|
|原生结构|行内、多图 HTML、表格、列表、引用、手写标签；不移位、不删说明、不误判空行|
|资源|项目/集中/跨盘、相对/上级/绝对、远程、双链离线、内嵌提取；核对哈希、缺失、损坏、预算及取消|
|格式|PNG、JPEG、WebP、GIF、静态 SVG；核对实际解码、比例、透明度、图片数和题注|
|操作|粘贴、拖入、多选、缩放、批量操作、撤销重做、保存重开及切换文档|
|成品|Word 原生段落与编辑、PDF 页界、PNG 1×/2×/3× 和拼接边界、离线 HTML 实际加载|

### 基础功能
- [ ] 打开文档后只显示已有编号，未编号文档保持未修改
- [ ] 关闭维护时保留原文并允许主动刷新。隐藏时三处前缀不占位，暂停维护、刷新及编号检测，保留结构检测和正文目录开关
- [ ] 开关 H1 可见性后编号正确适配
- [ ] 标题改字不重排；插入、移动、变级及删除后核对真实缓冲和正常保存的磁盘内容

### 预设样式
- [ ] 切换到十进制层级预设：1, 1.1, 1.1.1
- [ ] 切换到中文章节预设：第一章, 第一节, 一、
- [ ] 切换到中文大纲预设：一、, (一), 1.
- [ ] 切换到罗马数字预设：I, II, III

### Custom 编辑器
- [ ] 选择「自定义」展开编辑面板
- [ ] 格式片段可拖拽排序
- [ ] 插入字面文本和上级引用
- [ ] 预览与实际编号一致

### 目录编号
- [ ] 打开侧栏目录面板，标题显示编号
- [ ] 编辑后目录编号实时更新
- [ ] 切换文档后目录编号正确

### 级数范围
- [ ] 设置 maxLevel=3 后 H4-H6 不编号
- [ ] Ctrl+4 创建 H4 被阻止
- [ ] 粘贴超范围 ATX 行被转换

### 特殊标题
- [ ] 「摘要」「Abstract」标记为不编号
- [ ] 不编号标题不影响后续计数器

### 文档级配置
- [ ] 文档 A 自定义配置不影响文档 B
- [ ] 恢复默认清除文档覆盖
- [ ] 切换文档后配置各自保持

## 验证证据

每次测试后检查 `test/vault/.typora/inkchapter-runtime-load.json` 确认：
- `initializationCount` 合理（不重复增加）
- `buildMarker` 匹配当前版本
- `ribbonInjected` 为 false

## Markdown 文档库

从工作树运行 `pnpm exec vitest run src/resources src/settings/document-library.test.ts`，再执行贡献指南的完整回归。使用实际 Typora 安装目录设置 TYPORA_HOME，检查失败与跳过数。保持历史用例和单独的能力映射比较。以同一安装、相同合成稿和独立用户目录测基线与候选。记录启动、就绪、长稿、索引、缓存、批量任务、内存、后台句柄和窗口释放，标明网络条件及样本量。

在获得明确授权的已有公开仓库上使用独立测试分支和空目录。核验所有者、数字 ID、可见性、分支及目录后，只创建本轮合成文件。验证空稿、中文长名、图表、历史、冲突、部分提交取消、重试、跨库复制校验和删除保留共享图。结束前重新核对分支头及差异归属。不要改变默认分支或提升凭据权限。

隔离宿主需在切换工作目录后重新核对插件实际加载位置与摘要。通过管理中心开稿、编辑、原生保存，核对磁盘和远端基准。断网、认证异常、限流和并发占用要分开注记故障注入与真实外部结果。将四份导出文件复制到无源资源的独立目录，核验 HTML 内嵌资源、Word 原生公式和域、PDF 页面和 PNG 像素，并目视检查图表、题注、编号及界面残留。详细操作和恢复见[文档库](../features/document-library.md)。
