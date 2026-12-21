# 从宿主入口追踪一次操作

完整包在 [main.ts](../../src/main.ts) 建立服务、命令与页面；组合包从 [catalog.json](../../src/modules/catalog.json) 选择能力。各入口、配置键、必需与可选服务见[功能图谱](../features/README.md)。两种安装共享源码，但完整包的工作台、批处理和右键扩展不能从一条注册记录推断为单装已有。

![从用户操作追踪到代码入口](../illustrations/modules.svg)

源码定位、候选构建和专用测试库见[本地开发工具](local-development.md)。按需扩展的生成、测试、构建、升级和回滚见[声明式扩展 SDK](rule-sdk.md)。

离线安装器和开发工具共用 [module-manager.mjs](../../scripts/module-manager.mjs) 的依赖解析、受审构建安装及独立回退。单模块请求进一步限制整个候选与旧包的差异，不能用一个模块的名称隐藏其他增删或版本变化。旧包摘要必须与安装账户保存的记录一致，首次安装没有回退点。整包替换不编辑用户文稿或配置。

## 装载、启停与退出

[ModuleRuntime](../../src/core/module-runtime.ts) 的 resolveModules 校验核心 ABI、宿主能力和必需依赖，按依赖序启动。当前目录全部是 open 激活。scope.expose 在初始化期间登记[可调用动作](agent-bridge.md)，成功后批量生效；停用、初始化失败和退出时撤销。完整包使用同一依赖解析器和动作注册中心绑定现有服务。scope.provide 发布声明的能力，get 允许可选服务缺席；own 登记清理，run 向异步工作传入 AbortSignal。组合包通过 [ModuleManager](../../src/core/module-manager.ts) 计算变化并调用运行时 change，启动异常撤销已建立资源；退出按逆序释放，组件内也逆序清理监听、菜单、观察器与订阅。不要从可选消费者反向加载实现，或把一次读取到的编辑器 DOM 当作永久身份。

设置页按必需依赖顺序启动，按反向顺序停用，涉及多项时先显示清单。忙碌模块、正在保存的配置、被替换的配置文件和失效代次会阻止切换。开关提交经[设置事务](../../src/infrastructure/settings-transaction.ts)锁定本库固定文件，对照原值，临时写入、同步、原子替换并读回；不把框架异步返回当成已保存。自愿遵守锁的写入方互斥，独立外部程序仍可能在最后一次核对后改写文件。

替换前失败按相反顺序恢复启停状态。出现「恢复未确认」时停止继续操作，保留当前文件，先保存用户文档、退出所有使用该库的窗口，再比对本库 data 下的墨章设置和已知健康备份。仅在确定进程均已结束后处理残留锁；不要把临时文件直接当成设置。重新启动后核验实际装配。

|操作|读什么|何处提交或结束|
|---|---|---|
|标题变动|文稿、文档覆盖、合法前缀及层级；heading.facts 提供可选快照|编号服务规划受管范围，导航按当前标题重绘，不从 DOM 反写编号|
|检测/修复|check 独立产出记录，repair 获取 document.check 与 document.source|仅用户确认或授权策略可提交；过期位置重算，成功刷新计数|
|图片|image-edit 读取当前引用；集中目录可由 library.folder 提供|引用补丁与复制、上传、清理分开。撤销文本不回滚网络|
|导出|Word 与 web-render 按可用服务读标题、公式、题注；PDF/PNG 依赖 export.web|生成目标文件，不以导出回写当前稿件；切稿后校验任务身份|

## 从编辑到保存

[SourceLease](../../src/infrastructure/document-source-transaction.ts) 记录 key、renderer、editor、可选 root、generation、revision 和原始 Markdown。经 [source-session](../../src/modules/source-session.ts) 读取，计划记录精确 before，按 action 校验当前宿主、代码围栏等不可改范围和版本，再一次提交。界面打开期间换稿、撤销、换代或外改，旧租约不能继续写。回调只应处理当前任务，不把丢失焦点当作保存成功。

confirmDiskSave 在有限的 100/300/700/1400 ms 等待后比对落盘值；任务过期返回 SUPERSEDED，未核实返回 DISK_UNCONFIRMED，均不重放旧缓冲区。可否决阶段以外的写盘属于宿主，见[恢复边界](../features/save-protection.md)。

## 设置与回归入口

[默认值](../../src/settings/default-settings.ts) 与[独立控制迁移](../../src/settings/independent-controls.ts) 分开。既有 numberingStart 优先，历史 strict/loose 分别映射 H2/H1；旧布局按起始级别迁移，现有独立布局覆盖历史值。文档标题规则用本稿覆盖解析，与编号启停无关。迁移后不再从旧字段推导运行时开关。

开发验证从 module-runtime、independent-controls、config-migration、main-save 和各功能页指向的测试进入；静态环检查不能替代宿主事件测试。后续独立运行和外部联通工作应以这些已存在的服务、可撤销操作和授权边界作为输入。[Agent 联通候选](agent-bridge.md)仅在本机明确开启后使用独立连接程序。检查和修复规划按可选服务提供；批准后的正文修改只经 document.source 的 agent 动作提交。组合包按已安装的导出模块、image-edit 和 library 注册能力；选装 github 模块会带入 library，并提供按配置授权的 GitHub 目录与文件读取；本地组合不载入联网服务。完整包另接 GitHub 图床与跨仓清单。专用接收会话通过同一连接领取本机确认的范围，回传文字不授予写入权；完整包与组合包共用编辑器命令及取消逻辑。任务审批、传输和远端新建权限见[工具目录](agent-bridge.md)。
