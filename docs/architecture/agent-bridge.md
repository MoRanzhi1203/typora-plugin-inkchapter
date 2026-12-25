# Agent 联通：本机文档协议 1.4（连接程序 1.85.0）

[使用说明](../features/agent-bridge.md) · [共享 JSON Schema 和错误码](../../src/agent-bridge/protocol.ts) · [授权状态机](../../src/agent-bridge/session.ts) · [文档投影](../../src/agent-bridge/document.ts)

MCP 和本地开发命令的 decision 只描述请求准入。ALLOW 不代表保存、安装或异步任务已完成；WAIT 暂停后重新验证；DENY 包括无效身份、撤销和越界；NEEDS_DECISION 仅由客户端汇总缺项或参数；EXTERNAL_BLOCKED 表示宿主或平台不可用。保留原错误码。直连发现、别名和调用共同排除五项旧审批工具。只在同一连接、令牌、稿件及版本上短暂等待明确被拒的租约申请，取消、收回或断线即停，不重放写入或未知结果。

持续 QA 安装逐次验证分支祖先、干净源码、协议、依赖锁、安装目录身份、实例签名、原授权代次及撤销状态。批量授权允许同主次版本的补丁更新，仅忽略连接器自身版本元数据。安装权威和构建校验变更不按普通候选放行；旧版到此版仅认可受保护源码集合的固定迁移。包摘要仍逐个校验。失败切换优先原事务回退；若回退被打断，只在原事务令牌、旧包、候选、离线和回退授权全部吻合时继续恢复。安装回读后必须另查 STARTED，未确认启动不能当作成功或盲目换包。

## 直连任务的可用性

直连会话的发现和执行共用同一组仅限交互的操作。旧式正文批准、图库选择、资源提案及应用、分享清单不会进入直连可用工具或别名；alternatives 只保留同一会话可执行的对应工具，不授予额外权限。显式导出携带 ownerEpoch 和 conflict=reject 时，任务在检查授权后绑定当前稿件目录，再核对实际源版本、占用和执行条件；不接受外部绝对路径。手动策略须持有真实交接的编辑权。异步准备失败、撤权或目录不明时终止，不转入弹窗。

## 直连与恢复

![先确定协作方式，再选择入口](../illustrations/agent-modes.svg)

独立设置程序和 MCP 分别打包。签名实例配置使用 `--discover` 替代临时窗口。枚举仅匹配本机墨章管道；路由不是权限。连接仍由 LocalPipe 验证服务端进程映像，再对新挑战验签。resume 只能恢复已有持久记录，失败不进入配对。初始授权通过独立本机桌面确认；旧记录仍按原有客户端上下文和 24 小时期限制约。旧版邀请配置只迁移可逐字复核的同一入口，换用新实例，迁移本身不授予权限。发现时若已有其他管道，初次探测和显式列窗仍会通知待机窗口；隐式单窗口选择在发现多个目标时失效。隔离重启复用关闭计划与输入保护，只有独立设置明确授予 closeTabs 的隔离启动实例允许对唯一的已保存验收稿请求正常退出，调用方须独立核实退出结果。新记录将已验签指纹与客户端类型和实际文档或目录身份绑定。同一用户的本机进程不是安全沙箱。

服务空闲退出不清除授权。没有在线管道时，连接程序用已签名身份更新对应唤醒标记。仅已加载联通组件、当前文稿匹配且本机服务未禁用的宿主可以按需启动；唤醒不授予权限。断线或令牌到期后下一次调用重新认证，旧文档标识、操作计划、回执和租约不迁移。多窗口先 list_windows，再按本次返回的 windowId 选择。禁止重放未知结果。

自动编辑使用 get_edit_state 的 acquire/release 参数，依赖真实输入代次、Broker 原生检查和原有编辑器屏障。30 秒内仍逐笔复验，显式收回写入本机暂停标记。直接导出只允许 conflict=reject 与现有编辑租约，复用既有新文件导出和回读。兼容模式的交互式提案及以下手动配置只适用于旧入口。

## 可选实例认证

本机参数 --instance= 后跟 32 位随机小写十六进制标识，置于客户端提示之后、附加窗口之前。它不是密钥。旧 hello 不升级。带实例的 hello 必须在同一连接完成 authenticate；验签绑定协议、窗口路由、随机挑战、实例标识及原始客户端标签、版本、配置提示。认证后轮换配对挑战，任何失败都断开，不静默退回匿名配对。只在本机展示公钥指纹，不将私钥、用户路径、签名或挑战加入业务工具。

连接程序的 prove 子命令只签固定域的实例挑战。使用 Windows 当前用户的 CNG 软件密钥提供程序、仅签名的不可导出 P-256 密钥、SHA-256 和定长签名。指纹为规范 SPKI 的 SHA-256。实例标识相同的本机进程可共享同一密钥；它不隔离同用户恶意原生代码。认证是授权的前置材料，不代表用户已批准任何业务。

## 权限预设与审批策略

access-presets 与 authority 分别校验用户可勾选项及运行时 scope。read、operate、manage、develop 逐层包含；每个新增权限须显式归类。预设不替代本地资源选择。会话在权限依赖展开前后复核，develop 要求实例验签。持久恢复同样校验原预设且不自动开启新权限。旧协议不传预设的内部调用仅根据既有选择推导最小预设。配对后能力查询返回 authorization 摘要，永不包含指纹、任务标识或本机路径；匿名响应不返回该字段。

## 本稿协作配置

本机用户可在复制配置时显式委托当前稿件，省去另一次交互式配对。界面在复制前固定窗口、文档代次与本地文件身份，用独立随机实例调用既有 Broker prove 并验证签名。只有剪贴板写入成功且窗口、文件仍匹配，才登记内存邀请。按指纹和客户端类型匹配首次已验签的文档请求，重新核实文件后，将真实客户端上下文绑定到原有单文档 TaskGrant。仅接收任务、未签名及其他实例不能消费邀请。手动配对与逐次审批仍可使用。

邀请与任务合用 8 个名额，最长 15 分钟从创建时计算。旧只读连接改为协作时须在本机操作，原 token 作废，新的验签连接还须匹配原标签和版本。权限不经 MCP 增加，邀请不含编辑权，不自动写入持久存储。关闭服务清空邀请，Broker 空闲策略不变。

## 窗口任务授权

仅已证明实例身份且非收件箱的本地配对可明确委托一个 15 分钟任务。窗口内存保留原权限和目标选择；授权固定公钥、客户端上下文、文件或直接父目录及资源目录的物理身份。单个任务只自动恢复到一条连接。每次验证新挑战后，pair 才检查范围，并重新执行服务、权限和资源校验。重新签发会话令牌、文档标识和版本，绝不复用之前的编辑权、预案、保存回执或任务结果。目录成员也须单独绑定本次文件身份。原逐次审批保持逐次；连续操作的 perTask 权限必须匹配宿主维护的任务标识。撤销使关联会话立即断开；过期不续期。

## 本机持久决定

仅本地用户可将已验签且仍连接的实例任务保留 24 小时。Windows CurrentUser DPAPI 加独立用途标记保护文件身份、目标、权限和期限，仓库只记录配置摘要、槽位、凭据来源选项与明确风险选择。私钥、凭据值、正文、连接令牌与编辑权均不持久化。发布先核验密文和用户决定，再排他创建；撤销记录绑定文件代次并保留密文摘要标记，防止直接复放旧密文。记录受当前 Windows 用户权限约束，不能抵御同用户恶意原生进程篡改全部本机状态。

新会话先重新验签，再检查连接程序版本、协议、客户端上下文、本机根目录和全部资源的实际身份。恢复只重建已批准的选择，随后走普通授权检查并签发新会话；每次业务请求、编辑权和后台任务的授权检查都要核对回执。损坏、过期、跨实例、身份变化均不复用；本机可另行决定。联通关闭只释放内存任务，不删除持久决定。

## 装配与传输

完整包和[组合入口](../../src/modules/agent-bridge-entry.ts)都调用同一个设置页适配器。组合包只依赖 source-safety；通过可选 document.check 获取检测及 repair 挂接的只读修复规划器。标题沿用墨章源码 ATX 解析器，跳过受保护源码块，不推断 Setext 或渲染后的编号。独立的 [MCP 程序](../../tools/inkchapter-mcp/index.mjs)使用锁定的官方 SDK，经 stdio 协商；客户端发现工具不授予权限。

开启后，一个窗口持有一个 [Broker](../../tools/inkchapter-broker/Program.cs) 子进程，通过父子专用标准流交换消息，退出或 stdin 关闭即结束。每个客户端使用同目录的连接模式子进程。随机管道名仅用于显式路由，绝不按路径、窗口顺序或客户端名称选择。管道限定当前用户 SID、拒绝网络客户端，首实例独占，连接端校验服务程序映像路径。没有 TCP 监听。信任本机 Windows、当前用户安装目录及宿主；不防御已经能在同一账户运行恶意代码的攻击者。

IPC 是逐行 UTF-8 JSON，Broker 在宿主侧添加独立的连接标识。请求至多 4096 字节，回复至多 65536 字节；每窗至多 8 个客户端，每连接每秒至多 16 帧，队列上限 4。MCP 输入上限 64 KiB、嵌套 12 层；同一适配器一次处理一个调用。错误、异常断线、超时均不重放。hello → 一次性 challenge → pair → 本地决定 → 短期 token。每帧带协议和随机 requestId，握手后序号严格递增。会话最多 4096 个请求，挑战自握手起 30 秒，授权后 15 分钟。token 不进入配置、命令行、MCP 返回或审计。

## 显式多窗口路由

[连接器路由表](../../src/agent-bridge/window-routing.ts)接受一个原有路由、可选客户端提示和零至七个独立的 --window= 后接 32 位小写十六进制路由的参数。非法或重复参数阻止启动。只探测配置的窗口，不扫描管道或窗口列表。连接程序本地处理以下工具，宿主请求协议拒绝同名调用，get_capabilities 仅报告所选宿主的能力。

- list_windows({})：按配置顺序返回 items，只含 slot、windowId、online、paired、selected 和可选失败原因。通过各自 Broker 握手与能力查询核验可达性，无配对弹窗，不返回路径、标题、真实管道或挑战。windowId 随连接器实例生成。
- select_window({windowId})：重新探测，成功返回 SELECTED、slot、windowId 和 paired。多窗口启动及选择失败后必须显式选择，否则 WINDOW_SELECTION_REQUIRED。选定后断线也不回退至其他窗口。选择只影响此连接器的路由，不是前台焦点或编辑权。

每条管道独立持有挑战、授权、序号、请求、限速和断开处理。切换不撤销其他有效授权；连接程序退出时关闭全部管道。跨窗文档、提案、任务和交接句柄仍须经目标宿主验证。

## 工具契约

统一前缀为 `inkchapter_`。调用结果为 JSON 文本，包含 ok、requestId 及 data 或 error（code、message、retryable）。不接收路径。下表的引用为 get_active_document 返回的 id（传作 docId）和 version，均是 32 位十六进制随机值。offset 默认为 0，nextOffset 为空表示结束。

|工具|参数|授权及返回|
|---|---|---|
|get_capabilities|无|配对前仅协议和权限状态；之后列明服务缺席或未授权原因；aliases 只列可用的专用工具别名|
|invoke_action: file.copy-path|引用、版本与代次、input.kind|navigation；独立 filePath。absolute 返回已授权稿件的路径文本，relative 受当前文件树边界约束。只投递匹配文档键，按菜单规则保留路径拼写，不接受外部路径。|
|invoke_action: file.transfer-status|引用、版本与代次、空 input|navigation；独立 fileTransferStatus。当前窗口 nativeDragOut、ipc、sourceCopyGuarantee、adapter、attached、processing 及 dropped、copied、failed；不传路径、最近目标或原始消息。|
|list_actions|引用、可选 offset 和 generation|返回本窗口允许的模块动作、就绪状态、输入输出约束和目录代次。续页须携带原代次|
|invoke_action|引用、capabilityId、schemaVersion、generation、input，控制视图另带 ownerEpoch|执行已绑定且获准的动作，返回同一文档、版本、代次、动作标识、状态和 result|
|get_active_document|无|触发本地配对；正文授权后返回窗口、文档、版本、显示名、结构状态。dirty 未知时为 null|
|read_document|引用、可选 offset|正文；零基 UTF-16 分片，不切断代理对|
|get_outline|引用、可选 offset|正文及检查；按条分页，parentId 表示层级，line 从 1 起，start 从 0 起|
|read_section|引用、sectionId、可选 offset|正文及检查；先读取大纲，范围到下一同级或上级标题前，offset 相对章节起点|
|get_diagnostics|引用、可选 severity 和 offset|正文及检查、检测模块；error / warning / info，按过滤后条目分页。verified 附 diagnosticId、repair 和可用时的零基 startLine；degraded 仅含代码、类别和严重程度|
|propose_edits|引用、changes、可选 summary|允许提案；返回 proposalId、状态、候选 SHA-256、过期时间|
|propose_replacement|引用、overwrite、offset、totalLength、chunk，续片加 proposalId|允许提案并另授 replaceDocument；先接收，收齐后整稿预案|
|propose_diagnostic_fixes|引用、可选 code 和 mode，或 diagnostics|允许提案及可用修复规划器；只从同版本 verified 诊断生成预案|
|preview_edits|proposalId、可选 offset|原稿检查状态、已选补丁、行号、章节和候选哈希|
|get_edit_state|无|提案权限。返回 state、mine 和 policy；仅当前持有者在 AGENT_OWNED 取得 ownerEpoch；有 documentHistory 时另返 history.undo 和 history.redo（不透明 ID 或 null）|
|undo_document / redo_document|引用、ownerEpoch、commandId|显式 documentHistory 与连续写入；只遍历当前交接内经验证的原生 reload。核实文档和模块代次、当前版本、输入状态、磁盘基线、栈实例、游标、命令身份及前后全文；最多 16 步且前后文本合计不超过 4194304 个 UTF-16 单元。成功返回 BUFFER_VERIFIED、新版本和 DISK_UNCONFIRMED。收回清空，READBACK_FAILED 禁止重放，不恢复外部副作用。|
|get_settings|引用|单独的 configRead，返回可用设置、值约束、生效来源、configVersion 和 canUndo|
|change_settings|引用、ownerEpoch、configVersion、operation、可选 settings|configWrite 与当前交接；batch 批量修改、numbering 修改编号或 undo 撤回上次配置修改|
|get_template|引用、method、可选 name|configRead；列出、查看或预览本库配置模板|
|change_template|引用、method、name、configVersion、ownerEpoch、可选 definition|configWrite 与当前交接；创建、更新、应用或删除模板|
|get_workflow|引用、method、可选 name 或 definition|workflowRun；list、inspect、validate、plan|
|change_workflow|引用、name、method、configVersion、ownerEpoch、可选 definition|workflowManage 和交接；create、update 或 delete|
|run_workflow|引用、planId、clientId、写流程另带 ownerEpoch|workflowRun 和各步骤的独立授权；异步执行|
|get_workflow_status|clientId、可选 offset|本会话运行状态、最新文稿版本和步骤结果|
|cancel_workflow|clientId|取消后续步骤，终态保留已完成的回执|
|plan_modules|引用、generation、moduleId、intent|组合包本库业务模块启停计划，intent 取 enable / disable / reload；返回 planId、steps、expiresAt 和 generation|
|apply_modules|引用、ownerEpoch、planId|启停差量并保存本库开关；SETTINGS_VERIFIED、RUNTIME_VERIFIED（重载）或 UNCHANGED。切换后重新取编辑权状态与动作目录|
|execute_operation|引用、ownerEpoch、proposalId、candidateHash|本地连续授权和已交接时执行一个 PREVIEW_READY 候选，返回原回执及新版本|
|save_document|引用、ownerEpoch、clientId|另需保存本稿授权。返回 SAVE_PENDING，按 clientId 查结果|
|get_save_status|clientId|只读当前连接保存回执；只有 DISK_VERIFIED 表示磁盘已核实|
|request_apply|proposalId|请求本地审批；AWAITING_APPROVAL 表示尚未写入|
|get_operation_status|proposalId|查询本连接的提案、终态、失败原因、缓冲区和保存状态|
|cancel_operation|proposalId|取消尚未提交的提案，已完成的操作返回原回执|

大纲和诊断每页最多 100 条；超过 512 Ki UTF-16 单元不在渲染线程建立大纲。编号状态不作推断。无跨设备或模型调用端点。

## 动作目录

两层发现分别回答「连接程序能发送哪些请求」和「此刻此文档允许哪些操作」。MCP 工具列表固定；模块启停不改写客户端工具列表，不要求客户端支持增量通知。专用工具通过 aliases 查找，沿用原始参数、权限、任务和回执，不能把别名当成 invoke_action 的后门。模块动作从 list_actions 重新获取；available=false 表示服务尚未就绪，停用或越权动作不会出现。目录只在该连接、窗口和文档授权内有效。

[动作注册中心](../../src/core/capability-registry.ts)按作用域注册，同批拒绝重复 ID。schemaVersion 是单个动作的接口版，moduleVersion 是发布者版本，generation 是当前装配代次，version 是文档版本。调用时再次核对文档、服务、权限及封闭参数，结果也必须符合契约。STALE_PLAN 时丢弃所有旧页再发现，VERSION_INCOMPATIBLE 时核对接口，STALE_SOURCE 时重新读取文档版本。决不能自动重放有副作用的调用。切换连接程序或插件版本后须重新连接。

运行 `pnpm run audit:capabilities` 生成 `artifacts/capabilities/manifest.json`。清单含模块目录、设置入口、专用工具输入及最小返回字段、业务动作、命令位置、权限与测试映射。CALLABLE 表示已有调用路径，UI_ADAPTER 表示已有交互等效路径；GAP 表示缺少完整调用路径，未定契约使用 null。静态清单不能证明具体装配的可用性或执行结果。

安装、卸载、更新和回滚在清单里使用 local-cli/1，tool 为空，不计为 MCP 工具。local 对应开发者隔离库，approvedLibrary 对应[本机单独授权](local-development.md)的已有库。后者按组合切换：选择已核验的目标构建，先检查增删和版本差异，再执行预案；回退还需要单独允许。审计会拒绝重复、孤立命令和未识别的命令工厂；新增非命令交互也要更新[语义映射](../../scripts/architecture/capability-map.mjs)。最终交付检查增加 `--require-complete`，存在缺口时失败。

## 界面、目录及诊断配置

联通页的本机任务视图按连接显示最近一条工作流和资源任务。只读进度不含配置值、文稿内容、客户端幂等键、路径或输出内容。取消同时匹配连接、会话和本次计划或任务，过期控件不作用于新任务。完整包只提供模块状态读取，不提供运行时拆装端口。页面隐藏或销毁后释放刷新计时器。

同库多个窗口共用设置文件。普通界面保存和代理配置事务均在固定目标上比较旧值、加锁、原子替换并回读。另一窗口已经保存时，旧界面会提示未保存并停止写回；代理读取该窗口的配置返回 RESOURCE_CHANGED。请重新打开文档库核对设置，再根据新版本规划。此保护不能阻止同账户其他程序直接重写文件。

[配置服务](../../src/settings/ui-configuration.ts)只开放当前装配支持的界面、代码预览、目录和文档检查字段。get_settings 的 items 给出 key、schema、default、global、effective、source、documentScope 和 sideEffect。source 为 default / global / document。configVersion 是本连接的不透明版本，切稿、模块换代、本地设置变化或其他配置提交后须重读。不会返回其他文档的键、路径、图床设置和凭据。

change_settings 使用 operation=batch，settings 只有 changes 一项，包含 1–32 行，仍受单帧上限约束。每行只有 key、scope（global 或 document）与 value；null 删除该层设置。仅 documentScope 为真的键可按本文写入。重复键与范围、未知字段、取值不合法或一项缺失都拒绝整批。operation=undo 不带 settings，使用最新 configVersion，仅撤回当前连接上一批，没有跨连接的历史恢复。核对结果 SETTINGS_VERIFIED 或 UNCHANGED、实际生效来源以及更新的版本。配置回执不证明异步重绘或重新检测已结束。

### 标题编号

get_settings.numbering 中 kind=heading 提供 presets、global、effective、source、documentScope。另返回 range（global、effective、source）、unnumberedCounterPolicy 和 persistence（global、effective、overridden 字段名及 adaptiveStyleExplicit）。损坏的范围或持久化配置返回 null；不发送稿件键、自定义格式内容或其他稿件的覆盖。旧配置损坏时 available=false，服务缺席时省略该项。

change_settings 的 operation=numbering 使用下列 settings。scope 必填，取 global 或 document；其余至少一项。两个开关取布尔值，numberingStart 取 h1 或 h2，preset 只取列表给出的内置格式。显式选择本文预设会固定该格式。configVersion、ownerEpoch、undo 沿用批量配置契约。

```json
{"kind":"heading","patch":{"scope":"document","enabled":true,"headingNumberingVisible":false,"numberingStart":"h1","preset":"roman-hierarchical"}}
```

工作流 heading.rules 使用上述 patch；heading.automatic 只接受 scope 和 enabled，heading.visibility 只接受 scope 和 headingNumberingVisible，均为 schemaVersion 1。交接使此前排队的自动维护任务失效，配置回执不表示源码已变更。

策略使用同一操作，每次只传 scope 和下列一组，工作流用 heading.settings（schemaVersion 1）。不可混入上面的开关或预设。

- maxLevel：整数 2–6。只限制编号范围，不执行超出范围的标题转正文。
- unnumberedCounterPolicy：仅 global，skip 跳过、consume 占号。
- persistence：非空部分配置。storageMode 为 source/render/export，syncTiming 为 manual/edit/save，existingNumberPolicy 为 adaptive/adopt/replace/preserve/detect-only，adaptiveNumberingStyle 为 plugin/document，dedupeProjectedNumbers 和 protectManagedNumbers 为布尔值。设置风格即明确选择，区别于默认填入值。归属记录不读出也不接受写入。

本文可用 maxLevel:null 或 persistence:null 分别恢复继承。示例：

```json
{"kind":"heading","patch":{"scope":"document","persistence":{"syncTiming":"manual","existingNumberPolicy":"preserve"}}}
```

标题例外使用同一配置事务，get_settings 返回 overrideCount（显式记录数）。工作流 heading.override 取如下 patch，line 是 get_outline 的一基源码行，level 为 1–6。self 允许 numbered、unnumbered、inherit；following 从当前起跨章节选择所有后续同级，只接受 numbered 或 unnumbered；subtree 允许 unnumbered 或 inherit。严格 H1 策略和子级显式选择仍优先。

```json
{"kind":"heading","patch":{"scope":"document","line":3,"level":2,"range":"subtree","mode":"unnumbered"}}
```

工作流 heading.clear 仅取 {"scope":"document","clearOverrides":true}，不重置格式与布局。两步 schemaVersion 均为 1。按行操作要求渲染模式，最多 524288 个源码字符和 10000 个标题；源码与渲染标题须按顺序、层级和空白归一后的文本对应。重复标识、无法对应的富文本或宿主切换时停止。正文或资源改写后需重新规划，不能在同一工作流中继续使用旧行号。

### 标题格式库

get_settings 增加 formatOffset=0 返回预设、全局与当前引用、按序的自定义格式及 nextOffset（每页 12 项）。续页传 configVersion；按槽查看时传 formatOffset=0、同一 configVersion、formatId 和 slot（1–6）。自定义 id 是不透明句柄；只返回引用数、可展示的名称和预览，不输出稿件键、原始格式 ID、描述或其他稿件内容。旧值中不可展示的文本返回 null。

change_settings 使用 operation=format；settings 只含 action 和表列字段。需要 configWrite、最新 configVersion、ownerEpoch 与文档引用。创建和更新会返回 format.id 与 version。每次修改后重读版本；冲突会使交接失效。撤销使用 operation=undo。

|action|字段与效果|
|---|---|
|create|name（唯一，1–30 字符），base 为 blank、current、预设 id 或自定义 id。复制产生独立格式|
|rename、move|id 和 name，或 id 和从 0 开始的 index|
|edit|id、slot 和 patch。修改库内定义，已绑定稿件实时解析最新版本|
|apply|scope 为 global 或 document，id 为预设或自定义格式。保留起始层级、开关及独立排版|
|inherit|scope=document，取消当前稿件独立编号规则并保留布局、段落和手工例外|
|visibility、restorePresets|前者传 preset 和布尔值 hidden，后者无其他字段|
|delete、reset|前者传 id，后者传 expectedCount，需额外 formatDelete（config.delete-format）；仍被本库或稿件引用时拒绝，须先显式切换引用|

样式槽按编号层次计，从 H2 开始编号时，第一槽对应 H2。patch 支持 enabled、startAt（1–999）、restartAfterLevel（较小的槽号或 null）、numberTitleSpacing（none 或 space）、position 与 segments。position 四项齐全：numberAlignment 为 left/center/right，numberBoxWidthEm 为 0–12，numberTextGapEm 为 0–6，两者步长 0.1，alignWrappedLines 为布尔值。segments 按数组顺序重排，最多 24 个片段；文字、前后缀上限 32 字符，不能含路径分隔符、控制符、尖括号或冒号。只引用当前和上级，每级至多一次，必须含本级。示例为第二槽的 patch：

```json
{"segments":[{"level":1,"tokenStyle":"arabic","prefix":"","suffix":""},{"text":"—"},{"level":2,"tokenStyle":"roman-upper","prefix":"第","suffix":"节"}]}
```

### 题注和公式编号

get_settings 的 numbering 只包含已装配且启用的规则服务。读取的是本库规则，不替代当前稿件的事实查询。change_settings 使用 operation=numbering，settings 为 {kind,patch}。题注和公式的 kind 取 figure、table、code 或 formula。例：

```json
{"kind":"figure","patch":{"enabled":true,"preset":"chapter-dash","prefix":"图","position":"below"}}
```

[规则服务](../../src/modules/object-rules.ts)使用与设置页相同的迁移、预设切换和校验。每次只改一种，patch 至少一个字段。enabled 为布尔值；startAt 为 1–999999、minDigits 为 1–6 的整数。preset 取 global、chapter-dot、chapter-dash、section-dot 或 section-dash，显式切换会取消旧 scope。也可单独用 scope={resetLevel,prefixLevel,style,missingLevelPolicy}；前两项为 1–6，或分别使用 document、none；style 为 dot 或 dash，缺级策略为 nearest-ancestor、document 或 diagnostic。只改其他字段保留原层级。

图表和代码另支持 position（above / below）及 prefix（至多 48 个字符，不接受路径分隔符、控制字符、尖括号和冒号）。只有原有 legacy-custom 才可编辑 template，至多 120 个字符，含 {n}，可带 {chapter}、{section}、{type} 和有限标点。公式不接受模板、前缀、位置、实现模式或源码写入参数。旧值不符合可公开规则时不回显该文本。配置回执不表示正文已保存。工作流使用同名动作 figure.rules、table.rules、code.rules、formula.rules，schemaVersion 为 1，input 直接给 patch，不接受自由文本 prefix 或 template。

### 对象编号的持久化范围

完整包和启用 code-caption 的组合包通过 [object.rules](../../src/modules/object-policies.ts) 暴露共用持久化策略。get_settings 返回 kind=object 的 persistence.global、effective 及 overridden 字段名。change_settings 传 operation=numbering，settings 如 {"kind":"object","patch":{"scope":"document","persistence":{"codeOnly":false,"syncTiming":"manual","storageMode":"source","existingCaptionPolicy":"preserve"}}}。工作流 object.rules 直接传 patch。须有 configWrite、当前编辑权和有效配置版本。单次配置事务可撤销，不会据此直接改稿。

scope 为 global 或 document，persistence 为非空字段集：storageMode（source、render、export），syncTiming（manual、edit、save），existingCaptionPolicy（preserve、adopt、replace、detect-only），codeOnly 与 dedupeProjectedNumbers 为布尔值。本文传 null 可清除本文这组覆盖，恢复继承。只编辑当前策略，不接受归属、文件路径或公式源码选项。编辑和结构变化触发的延迟自动维护在交接时失效，收回后不会补跑旧任务。

### 可复用配置模板

[模板服务](../../src/settings/setting-templates.ts)使用同一配置版本和设置事务。get_template 的 method=list 不传 name；inspect 和 preview 指定 name（小写字母起始，后接小写字母、数字或短横线，总长不超过 40）。inspect 返回可移植的 definition 与内容 revision；preview 返回按范围比较的 diff，其中 before 或 value 为 null 表示该层没有显式值。模板没有文档路径，document 总是指当前获准的稿件。

change_template 的 create / update 使用 definition={schema:1,changes}，changes 契约同 batch，服务端按模块名排序并记入准确的 requires 版本。也可原样导入 inspect 的 definition。apply / delete 不接受 definition。先预览，再用新 configVersion 应用；模块缺席或版本变动时拒绝应用，允许检查或移除旧模板。最多 24 个模板。TEMPLATES_VERIFIED 是模板库落盘结果，SETTINGS_VERIFIED 表示已应用配置，UNCHANGED 表示没有写入。应用后的设置批次可通过 change_settings 的 undo 撤销；删除模板不撤销已经应用的设置。旧版本请求可能使交接失效，先查编辑权，不自动重试。

## 工作流与客户端技能

![一次工作流中，各步骤如何使用已有授权？](../illustrations/workflow.svg)

以下是可直接传给 validate 的 definition。list 不传名称，返回 configVersion；inspect 和 plan 按 name 查找。create / update 携带 definition，delete 不带。名称规则同模板，一库最多 24 条。只导出 inspect 的 definition；在目标库 validate 后用当地的名称和版本创建。不要复制文稿、连接资料、提示词、租约或执行记录。遇到不兼容的条目，list 标明 unavailable；保留原数据，换用兼容版本后再编辑。

```json
{
  "schema": 1,
  "steps": [
    {"id":"read","action":"document.read","schemaVersion":1,"input":{},"parallel":"facts"},
    {"id":"outline","action":"heading.outline","schemaVersion":1,"input":{},"parallel":"facts"},
    {"id":"before","action":"diagnostic.list","schemaVersion":1,"input":{}},
    {"id":"repair","action":"diagnostic.fix","schemaVersion":1,"input":{"mode":"allSafe"},"when":{"step":"before","count":"positive"}},
    {"id":"save","action":"document.save","schemaVersion":1,"input":{}}
  ]
}
```

[定义验证](../../src/core/workflow.ts)限制为 1–24 步，共至多 48 次调用。按顺序执行，同名连续 parallel 组只允许至多 4 个互不依赖的读步骤。串行读可指定 repeat（1–8）。when 只能检查已成功的前序步骤的 count 是 zero 还是 positive。onFailure 默认 stop；仅只读步骤可设 continue，且只有能力不可用、诊断过期可继续尝试下一步，仍须通过下一步版本复核。失败的重复读不提供绑定。没有通用表达式、脚本或文件路径参数。

编号事实和冲突、code.fold.state、ext-名称.check 使用空 input。code.copy 传 index，code.fold.block 传 folded 并以 from 引用之前的 code.copy，两者 schemaVersion 为 2。其余为 1。code.fold.set 传 folded；扩展 fix 以 from 引用同一扩展 check 的首条匹配。template.apply 传 name 和模板 revision，使用 change_template 的 apply 事务。diagnostic.fix 只接受 allSafe，工作流内部用 safeBatch 分批，每次在新版本上重新检测，批间让出事件循环并复核取消、输入状态、配置版本、动作代次与交接。最多 64 批，若自动项没有减少则停止。已提交的修改保留计数，后续不确定或中断时不进入下一步骤。步骤会复查实时授权，定义本身没有权限。

plan 绑定本稿版本、定义摘要、模块代次及配置版本，120 秒有效，新计划取代旧计划。run_workflow 每次新任务用新的 32 位小写十六进制 clientId；同一连接内重复同一键和计划只返回原回执，至多保留 32 个任务。用状态工具轮询 RUNNING 或 CANCELLING，终态为 COMPLETED、PARTIAL、FAILED、CANCELLED 或 UNCERTAIN。remaining 为该次检测的问题总数，最后一次成功检测附 issues（按代码计数）；需要具体位置按最新版本分页读取诊断。已提交后复检失败保留 BUFFER_VERIFIED 和失败原因，停止后续步骤。DISK_UNCHANGED 表示无需保存。

[工作流资源步骤](../../src/agent-bridge/workflow-resources.ts)另需独立授权和交接。普通 export、migrate 及 resources 不授予工作流连续执行权。以下步骤可以放在检测之后，按需要在转换后加入 document.save：

```json
[
  {"id":"images","action":"image.convert","schemaVersion":1,"input":{"mode":"embed","selection":"allLocal"}},
  {"id":"word","action":"export.docx","schemaVersion":1,"input":{"target":"document-directory","overwrite":false}},
  {"id":"pdf","action":"export.pdf","schemaVersion":1,"input":{"target":"document-directory","overwrite":false}},
  {"id":"web","action":"export.html","schemaVersion":1,"input":{"target":"document-directory","overwrite":false}},
  {"id":"long","action":"export.png","schemaVersion":1,"input":{"target":"document-directory","overwrite":false}}
]
```

workflowImages 限当前文稿的本地图片，embed 内嵌、relative 重写相对路径、extract 提取内嵌图片到稿件目录。不下载远端，缺失、越界、不支持或合格目标超过 24 处时拒绝整步。转换调用原转换器，提交前重新验证图片、文档和输入状态。workflowExport 允许各格式在一个流程内各出现一次，四种排版文件在文稿目录下新建随机子目录，不接受客户端路径。原生渲染可能加载文中图片。Windows 的工作流 PDF / DOCX 走另存分支，仅匹配本次随机建议目录及对应格式；提供目标前复核租约、输入和空目录。其他对话框原样转发，不更改覆盖偏好。切换应用本身不收回已交接的租约。长图每一段分别检查执行状态，核对完成回调和全部分段后才报告 FILE_VERIFIED。

get_workflow_status 的 artifacts 每页至多 32 个文件，按 nextOffset 续页。记录 step、sha256、bytes，导出另有 format 和相对于稿件目录的 relative。新 clientId 和新计划是新任务，会新建输出文件或目录；重复查询原意图只读回执。取消不会删除已生成的文件，未知结果应检查输出目录，禁止盲目重跑。

跨库导出只分享响应中的 skill 或 template 对象。inkchapter_get_template 使用 method=export 和 name，保留白名单配置、适用模块及版本，去掉本地名称和当前差异。inkchapter_get_workflow 使用 method=export 和 name，生成 schema 1 的数据型 Skill；步骤和并行组重命名，保留前序依赖。模板、扩展及按具体行或序号定位的输入各自替换为占位符。它不包含外部客户端提示词或脚本。

在目标库用 inkchapter_get_workflow，method=bind，传目标 docId、version 和 definition={skill,bindings}。bindings 须逐一提供导出中出现的槽。例如 @extension1 对应目标模块标识 ext-terms，@template2 对应已在目标库核实的 {name,revision}，@target3 对应针对当前文稿重新选择的完整步骤输入。没有占位符也传空对象。缺少或多给绑定、权限不足、模块缺席或模板过期均会拒绝。BOUND 仅返回经过校验的 definition、版本摘要与影响；需要持久化时继续走 change_workflow 的 create/update，执行前再 plan。模板单独经 change_template 创建，不能从 Skill 带入授权或编辑权。

可复用的客户端 Skill 示例：读取能力与当前文稿，检查上述定义和模板差异，按授权创建或选用现有流程；取得计划后核对范围，等待本人交接，执行一次并轮询。报告每一步的状态、未修复项和保存核验结果。遇到过期先重读，遇到未知结果先调查。此说明由外部客户端解释，墨章只接受结构化定义。

## 代码块视图与复制

正文及检查授权下，heading.copy 必填 scope（document 为全文，selection 为当前编辑区选区），返回与复制命令同源的带编号 Markdown。没有有效选区时选区请求失败。每页至多 4096 个 UTF-16 单元，沿用同一 scope、selection 和 next 作为下一页 offset。编号、范围或内容改变后需重新读取。仅返回文本，不写文件或剪贴板。

正文及检查可调用 code.copy，输入零基渲染顺序 index，输出与工具栏复制相同的源码和折叠事实。每页至多 4096 个 UTF-16 单元，续页原样传 block 并用 next 作 offset。节点重建、顺序或文本变化须丢弃原定位。此适配不改剪贴板。折叠模块 1.1.0 中，code.copy 和 code.fold.block 使用 schemaVersion 2，新增 hiddenLines，按逻辑行数计算，展开时为 0。旧版本请求需重新发现；code.fold.state 和 code.fold.set 保持版本 1。

视图控制需要本地额外勾选 viewControl、连续模式、当前交接和明确的原生输入状态。invoke_action 顶层携带 ownerEpoch；code.fold.set 输入 folded，code.fold.block 输入 index、block、folded。VIEW_VERIFIED 表示已读回视图，目标是否达到以实际折叠数或 matched 为准。短代码和受光标保护的代码可以保持展开。服务端另核对文档版本与磁盘基线，活动派发不可转用这项授权。

[大纲](../../src/modules/outline-actions.ts)由 headings 提供，schemaVersion 1。outline.inspect 用空 input 和 document.inspect 读取可见性、匹配数量、编号和间距差异。visible=false 或 settled=false 不能解释为编号一致。outline.dump 沿用事实分页，导出结构而非原始 HTML；不打印控制台、不插入探针标记。最多 4096 项，非原生引用匹配最多 512 项。outline.sync 使用空 input、viewControl 和顶层 ownerEpoch；仅在文档、实时标题、可见根节点和有序映射一致时应用已有投影。逐项回读 label 和 gap，拒绝按下标猜测、跨稿缓存、原生重建或结果不符。

大纲折展均为 schemaVersion 1 的视图动作，须有 viewControl 和当前 ownerEpoch。headings 的 outline.fold 传布尔值 folded，复用工具栏的文档过滤器，多个 H1 时折到 H1，否则到 H2。depth=0 表示解除过滤；filtered 是过滤的行数，visible 计入原生分支折叠后的实际可见行。navigation 的 section.fold 另传当次 get_outline 返回的 sectionId。逐项核对正文标题、原生引用、标题层级和顺序；在可折叠模式且未启用整树过滤时，仅触发可见目标的原生分支控件。按展开标记、子列表样式与高度回读 folded、changed、line、level，不更改宿主偏好。没有原生控件、叶节点或身份不明时拒绝，回读失败须重新检查，不盲目重发。

诊断面板 diagnostic.panel 由 check 提供，沿用 viewControl、ownerEpoch 和 schemaVersion 1。输入 open=true 可加 severity（all/error/warning/info）、type（all/document/heading/figure/table/code/formula/link）、sort（document/severity/type）、grouped（布尔值），省略时为全部、文档顺序、不分组。关闭只传 open=false。不接管修复面板和其他工作台标签。打开后核对挂载的行与目标序号，total 是筛选后的目标行数，rendered 是已加载数量，组合包首批至多 50 行；关闭时两者均为 0。列表分组不改变诊断身份或赋予修复权限。

[诊断定位](../../src/modules/diagnostic-actions.ts)由 check 模块提供。对 get_diagnostics 的 verified 结果，targetCount 表示可请求的目标数，0 表示无定位入口。invoke_action 使用 diagnostic.locate、schemaVersion 1、顶层 ownerEpoch 和 input={diagnosticId,targetIndex}，从零计数；多目标不循环，分组只定位到共同锚点。引用仅在签发会话与同一诊断快照有效。复用宿主目标解析，拒绝越界、快照变化及目标失效。仅在回读元素与视口交集或页首尾滚动位置后返回 VIEW_VERIFIED、visible=true、target=element/top/bottom；不移动光标。重新检查后重新读取活动文档版本和诊断项。

## 模块查询

本地额外勾选 moduleInspect 才允许 core 发布的 installation / read / module.inspect 动作。查询仍需当前连接、文档引用和目录代次，不授予资源、编辑、配置或安装权限。可通过 list_actions 发现以下动作，使用 invoke_action 传入表内 input。

|动作|input|结果|
|---|---|---|
|module.catalog|{}|当前窗口组合或完整包、版本、依赖、缺失宿主能力、装配和运行状态|
|module.state|{id}|指定模块的依赖版本、声明服务、已注册动作和就绪状态。就绪不等于有调用权限|
|module.dependencies|{id}|正反依赖、可选依赖、安装和停用顺序（含自身）、缺失项及实际受影响的已启用模块|
|module.preview|{id, enable}|启停差量、忙碌项、断连与整包重启要求。只读预览不能提交执行|

[模块管理器](../../src/core/module-manager.ts)与组合包设置页共用运行时和依赖图。AVAILABLE 仅指目录可选；INSTALLED_DISABLED 通过 runtime 区分依赖被阻塞和显式停用。完整包没有独立运行探针的模块用 BUNDLED 标记。装配是本窗口已加载的版本，不能作为磁盘已验证、升级成功或重启完成的依据。无公开动作的依赖启停也会使旧 generation 失效；忙碌状态须在实际变更时重新检查。

## 组合包管理授权

在连续模式下显式勾选 moduleManage 才授予本次连接 module.inspect、module.enable、module.disable。适用于当前组合已安装的业务模块及其必要连带项。plan_modules 只保留一份服务端计划，最长 60 秒；绑定本会话授权、窗口、本稿版本和装配代次。客户端不能提交步骤或脚本。完整包和文档保护核心的切换不经过此接口。

联通自身只接受目标 agent-bridge、单步 disable 的 DISCONNECT 计划。另需 moduleDisconnect（module.disconnect），存在其他连接、其他任务授权或活动操作即拒绝。apply_modules 在有效交接下先返回 ACCEPTED_DISCONNECT，不写配置；连接器收到回执后在原授权管道内自动回传一次性 receiptId，最长 5 秒且不超过计划期限。宿主在第二次请求重新复查输入、授权、代次、磁盘基线和编辑权后才进入同步停机事务。收据仅供连接器内部使用，断线或超时不能证明写入成功。客户端看到 INDEPENDENT_CHECK_REQUIRED 后，从独立模块管理页核对配置及重新装配状态；卸载仍走离线安装器。

reload 需要同时具备启用和停用权限，计划中的 reload 为 true，steps 为停止顺序、start 为启动顺序。只重建当前已激活的业务模块和必需使用方的作用域，使用原装配工厂，不重写配置。清理失败时停止重建并返回 RECOVERY_REQUIRED；单次启动失败会尝试恢复原有活动集合，失败请求不算已重载。

apply_modules 在交接期间复查输入法、独占权、源与磁盘一致性、任务、依赖顺序和配置原值。失败停止，不盲目重放。开关有变化时使旧计划失效，仅在同一授权、文件、编辑器、修订和正文均未变化且锁仍有效的情况下延续交接，并换发 ownerEpoch。操作后重新查询 get_edit_state 和 list_actions。磁盘回执只指模块配置，不代表保存了文稿；发生 RECOVERY_REQUIRED 时按[恢复说明](module-map.md)核实。

## 按段落更改缩进

[逐段服务](../../src/heading-numbering/paragraph-control.ts)由完整包的编号服务或组合包 paragraph 模块供给，依赖 source-safety。手动命令和 Agent 操作共用段落资格判定、锚点、侧文件条件写入和单段投影。仅在正文视图中服务已绑定的稿件。树重建后相同文字不复用旧目标。

- get_paragraph_indent：引用、可选 offset 和 configVersion。单独 indentRead，每页扫描 32 个段落，items 只列可操作的 index、mode 和短预览，允许空页。按 nextOffset、原 configVersion 翻页。版本绑定编辑根、段落对象、内容、模式、排版、模块代次和侧文件版本。
- change_paragraph_indent：引用、index、method、configVersion、ownerEpoch。indentWrite 含读取；需 paragraph.write、连续正文权限及主动交接。force-indent、force-flush 记录覆盖，auto 只删除该段覆盖。等待互斥锁后再验输入法、文稿、磁盘和编辑权，归属不明则拒绝。UNCHANGED 表示无变化；INDENT_VERIFIED 返回 index、mode、before 和新 configVersion。READBACK_FAILED 需核对文件与编辑器，不得盲目重试。

## 原生切稿

单独授权 documentOpen 后，用 inkchapter_plan_open_document 传入 docId、version、name、target=document-directory、unsaved=reject。仅限可核实的同目录其他普通 Markdown 文件。只返回请求的文件名、计划编号、有效期和策略，不返回目标内容或路径。30 秒内使用 inkchapter_open_document 传相同引用、planId 和 ownerEpoch。两步均检查原稿干净，切换前复核目标物理身份、摘要、授权和输入状态。

[切稿核验](../../src/agent-bridge/open-document.ts)调用当前渲染器原生入口后，旧连接只保留本次请求的返回通道。检查同一渲染器中代次前进、编辑器与活动稿绑定、目标正文及两份磁盘文件。核实后返回 OPEN_VERIFIED；超时或歧义为 OUTCOME_UNKNOWN。无论结果，原连接关闭，不继承授权。未保存稿件仅在 Windows 宿主支持直接加载、同次交接具有 documentSaveAs 和 documentOpen 时，可先另存再切换。使用 unsaved=verified-copy，另传 copyPlanId（FILE_VERIFIED 的另存 planId）。只接受 60 秒内同版本、同基线、同文件身份且与缓冲区同文的最近一次成功另存；不可使用新建回执。新文件预案、交接收回和断线均使凭证失效。核验后由原生加载入口重绑，不触发原稿的自动保存；仍要求代次前进、两盘及正文回读。普通 reject 不得提供 copyPlanId。

## 文件树复制等效操作

tabs.close 需要 closeTabs 独立授权。预案仅驻留本连接，记录原生工作区、真实标签、文件物理身份和模块代次。仅承认一个可写的核心 Markdown 编辑器和被动视图；逐次复核原生输入状态、恢复保护、磁盘、授权与交接。优先移除非活动标签，当前编辑器最后关闭。独立菜单和联通模式共享标签筛选和移除回读；后者仅调用工作区 removeTab，禁止模拟点击。连接在执行结束后失效。宿主欢迎页可能残留旧路径；审计范围与正文读取还须核实当前叶节点是仍挂载的活动 Markdown 编辑器。

file.reveal 独立授权 fileReveal，仅当前稿件，要求宿主输入状态清晰及有效交接。同步校验会话、版本、模块世代、本地物理文件与编辑事务后调用原生定位；异步阶段只回读，不重新夺取焦点。文件树以唯一活动节点、完整路径和实际可见命中为准。Windows 通过固定只读脚本检查 Explorer 单选项，路径用环境变量传递，不接受脚本参数，不传出目录内容。超过时限、文件替换或服务失效返回 OUTCOME_UNKNOWN。

markdownCopy 绑定 markdownSource 和 markdownTarget 的本机物理目录。inkchapter_plan_markdown_copy 传 name（不含目录的 Markdown 文件名）、conflict=reject。先核对预案的字节数及 details.sourceSha256；60 秒内交接后调用 inkchapter_execute_markdown_copy，传 ownerEpoch、planId 和预案 sha256 对应的 candidateHash。两次请求都传 docId、version 和新的 clientId。导航模块提供与文件树拖入相同的 FileCopyService。使用排他复制，拒绝链接、目标冲突、未确认的打开状态、未保存的当前稿及恢复记录。回读原文件身份和两端摘要后才报告 FILE_COPY_VERIFIED。

## 同目录文稿文件

以下工具统一加 inkchapter_ 前缀。documentCreate 和 documentSaveAs 是连续修改下独立勾选的权限。plan_document_file 需要 docId、version、method（create 或 save-as）、name、target=document-directory 和 conflict=reject。每连接仅一个 30 秒预案，不缓存正文；任一输入保护信号均拒绝。create_document 和 save_document_as 在同一连接使用相同文档引用、planId 和当前 ownerEpoch。预案仅匹配相应方法。每次交接收回废弃待执行预案。

[预案与回执](../../src/agent-bridge/document-files.ts)限定本地普通文件、非隐藏目录、单链接、8 MiB 内及统一换行的 UTF-8 稿件；副本沿用原稿 BOM 和换行，空稿无 BOM。执行前核对源和目录身份、版本、编辑权与授权，在[共享创建入口](../../src/infrastructure/markdown-file.ts)独占创建并同步，核对文件身份及全部字节。只证明文件生成，不声明已打开或原稿已保存。get_document_file_status 按 planId 读取本连接最多 64 个结果，达到上限拒绝新计划。FILE_VERIFIED 返回 bytes、sha256；OUTCOME_UNKNOWN 两者为空，不补写、不删除、不自动重试。与原位保存回执互不替代。

## 本稿连续操作与编辑权

![先核对文稿和权限，临时冲突时等待，提交前重验并在完成后释放编辑权](../illustrations/agent-write.svg)

配对只允许提案时沿用 perOperation。选择连续修改为本次连接、本窗口、本稿的 preAuthorized 文档授权，另有明确的允许保存选项。预设里的未选能力不会生效。当前不跨会话续权。客户端声明的名称、版本不能证明身份。编辑权由[本地状态机](../../src/agent-bridge/edit-ownership.ts)单独管理。通过用户主动交接、Broker 文件占用复核、原生输入检查和文档锁后，才进入 AGENT_OWNED。用户交接与收回只在本地，不提供申请或批准交接的 MCP 参数。

执行时使用 get_edit_state 读取本次 ownerEpoch，传入同版预案及候选哈希。持有者、认证连接、授权代次、窗口、文档、物理文件、模块代次、源码版本或输入状态不一致时拒绝操作。一次只处理一个短事务，依次返回新版本。编辑期间的用户交互、切稿、断开和撤销会终止交接；正在执行时先停止接收，再释放编辑锁。重新交接须重新查询 ownerEpoch。

正文输入状态由窗口捕获的 compositionstart、compositionupdate、compositionend、isComposing 和 Process 等信号，以及 Broker 对当前 Typora 进程候选窗的观察共同判断。仅在持有编辑权时每秒补查原生状态，每笔有冲突的请求仍独立检查。候选活动、探针超时、状态不明均不可放行，已交接时失效并清理待执行正文及模块计划；迟到的周期检查不能撤销新一轮交接。检测不依赖正文变化，不记录按键或候选词。未确认写入时核查原 proposalId，不重发。RECOVERY_REQUIRED 时先从交接条恢复锁。

显式保存每连接最多 128 个意图，clientId 为本次新生成的 32 位小写十六进制标识。只经原生保存保护调用当前稿的保存，期间不做额外编号维护。开始保存后查 get_save_status，不自动再次请求。只有实际磁盘稳定回读，内容、编码、换行和文件身份复核通过，才返回 DISK_VERIFIED、sha256、bytes、encoding、eol。DISK_UNCONFIRMED 或 OUTCOME_UNKNOWN 时由用户核实；原生异步写入和外部进程之间仍存在竞态，不能承诺条件写入。

## 标题源码预案

[内置标题动作](../../src/modules/heading-source-actions.ts) 走 invoke_action，使用 list_actions 返回的 generation、schemaVersion 1、当前 docId 和 version。仅 headings 注册的白名单动作可进入正文预案，使用 document.write，支持逐次审批和交接后连续执行。工作流使用同名动作与相同输入。

|动作|行为|
|---|---|
|heading.write|按当前源码策略写入，保留不受管的已有错号。其他存储模式或只检测策略先单独通过配置事务切换。|
|heading.fill|只补缺号，不改已有前缀。|
|heading.sync|按当前源码策略重算。以上三项要求启用编号和源码模式。|
|heading.renumber|显式自适应修复，不改自动维护开关。|
|heading.remove|仅移除可证明归属的安全前缀。|
|heading.clear-manual|仅接受 {"line":7} 一类一基行号；没有可靠手工前缀则拒绝。|

前五项传 {} 或 {"lines":[3,7]}，行号由 heading.facts 或 get_outline 提供。按全文规划后筛选，单组 1–24 条差异，受原有帧、文档和补丁上限约束。超限时重新读取版本并分批规划。带行号的工作流步骤须在其他正文或资源修改之前。没有差异返回 UNCHANGED，不产生可执行凭据。PREVIEW_READY 只含最小差异，规则、稿件、模块代次、磁盘或归属变化使预案失效。只在正文回读通过后更新受管记录，未修改的手工编号不被接管。BUFFER_VERIFIED 伴随 reason=OUTCOME_UNKNOWN 表示正文已写入但归属未确认，应停止并核对，不能重试原预案。磁盘另行保存。

## 对象编号源码预案

[表名和代码名](../../src/modules/caption-name-actions.ts)：table.caption、code.caption 按 schemaVersion 1 由同类模块提供。配对时须有 captionNames 及提案权限，invoke_action 传 {ordinal,line,title}，序号从零起，行号从一开始，取自相应 facts。也可对已验证的 TABLE_MISSING_NAME / CODE_MISSING_NAME 使用 get_diagnostics 返回的 repairAction，只传 {diagnosticId,title}，每次一项，不与坐标混用。使用独立模式的诊断解析器和当前强锚点；若已存在名称、重新检查或目标变化，拒绝覆盖。此入口仅补缺，不能清除。名称最多 256 个 UTF-16 单元，不能有首尾空白、控制符或方向覆盖符，空串清除。预览 caption 返回目标与 before/after。相同名称为 UNCHANGED。没有正文补丁，仍需审批或交接后按哈希执行。仅 captionVerified=true 确认已保存、回读题注文件并核对当前记录；BUFFER_VERIFIED 本身只说明正文一致。OUTCOME_UNKNOWN 先核查，不能重放。按原名反向操作恢复，不改变 Markdown 或自动保存正文。工作流不存名称。

[对象动作](../../src/modules/object-source-actions.ts)由 code-caption 提供，invoke_action，schemaVersion 1，input 为空对象，使用当前正文检查及预案授权。可作为工作流同名步骤。作用范围来自 object.rules，仅包含启用的对象种类，codeOnly=true 时仅代码；公式源码始终不参与。

- object.write 按现有源码策略写入，维护受管编号，不以日常补号为由改写手工代码题注。
- object.sync 按当前策略完整同步。前两者在非源码模式或 detect-only 下不可写。
- object.adopt 需当前存储方式为 source、策略为 adopt。新接管题注行以一基 adoptionLines 返回。需要改号时展示源码差异；编号正确、仅更新归属时 ownershipOnly=true，changes 为空，仍须显式授权。候选哈希同时绑定原文、接管列表与规划证据。归属信息不属于编辑器撤销栈。
- object.remove 仅移除已有归属证明且满足原服务移除条件的题注；手工代码题注不因接管而删除。

整稿单组，至多 24 处源码差异和 24 行新增接管，过限停止。规划不改设置和归属，提交前重算并复验文稿、规则、模块与归属；仅在正文回读一致后登记归属。BUFFER_VERIFIED 表示已核对缓冲区，ownershipOnly 时不会重载正文。若伴随 OUTCOME_UNKNOWN，须停止后续步骤并核查归属，不自动重试。保存正文仍是单独操作。

## 图片搜索与定位

[图片工作台动作](../../src/modules/image-list-actions.ts)由 image-edit 提供，invoke_action、schemaVersion 1。两项都使用当前文档版本和动作目录代次。

- image.search 要求正文检查与当前稿件图片权限。可选 query（图名或本地文件名，至多 128 字符）、source（local、inline、remote、issue）、format（例如 jpeg、png、svg）、sort（document、name、bytes）。续页带原筛选项、snapshot 和 offset=next。返回原稿的 index 和 line、标题、格式、来源、状态、字节数和已写入的布局；未知大小为 -1，内嵌大小为估计值。本地状态及大小沿用资源目录边界，不访问远端。查询结果改变后丢弃旧分页。
- image.validate 同样要求检查和当前稿件图片权限。输入全文引用 index 和起始 line。仅处理稿件目录内安全的本地文件或内嵌数据，拒绝远程和目录外引用。按内容识别 PNG、JPEG、GIF、WebP 或 svg+xml，静态 SVG 另走白名单检查；限制单图 8 MiB、SVG 2 MiB、解码 4000 万像素。输出实际 format、bytes、width、height、sha256。不回传原图、地址或文件名。每连接同时一张，3500 毫秒超时，断开取消。解码后再核对本地文件哈希、文档版本、权限与模块代次，过期丢弃。
- image.locate 要求连续修改、viewControl 和顶层 ownerEpoch，输入如 {"index":1,"line":5}。核对目标引用、渲染数量与地址，再滚动到图片中心并读回视口交集。只有成功才返回 VIEW_VERIFIED 和 visible=true。不会移交焦点、改变正文或保存。

## 图片样式和名称预案

[图片动作](../../src/modules/image-actions.ts)使用 invoke_action、schemaVersion 1，须具备检查和正文预案权限。index 为全文图片引用零基序号（同 inspect_resources 原始顺序，不计代码示例），line 为一基起始行。二者同时匹配当前版本才可规划；输入不接受地址、文件、原始标签或补丁。

- image-edit 的 image.style：如 {"index":1,"line":5,"width":"55%","align":"center","border":true}。至少传一项样式；宽 1–100% 或 1–9999px，最多两位小数；对齐 left、center、right；宽度和对齐可传空串移除。固定高度等不安全样式拒绝。允许同名工作流步骤，须在其他改稿或资源步骤前执行。
- figure-caption 的 figure.caption：如 {"index":0,"line":1,"name":"蓝图"}。名称为至多 160 字符的纯文字或空串。可识别的独立编号图题和替代文字同组改变；不把名称保存进工作流。

共用独立模式的图片解析及精确修改服务，再解析并复核每一处目标地址、引用数量、行号、非目标标记和变更属性。沿用正文上限、差异上限、字面区校验、撤销和执行回读。无差异返回 UNCHANGED。调用与 preview_edits 中的 before/after 仅为遮盖标记，不能用作源码；本机审批展示原始差异。执行前按当前版本重新规划。

## 核对标题编号归属

[heading.reconcile](../../src/modules/heading-source-actions.ts) 需要提案或连续修改及独立 headingOwnership 权限。传 {intent:"explicit"}；从 HEADING_NUMBER_OWNERSHIP_CONFLICT 进入时附同一检测快照的 diagnosticId。核对范围是当前全文，确认前以 ledger.added、updated、removed 展示新增、更新和删除数。与面板共用从原文重新核对记录的算法，只有既有证据匹配才保留受管标志；不调用自动补号。没有记录变化时为 UNCHANGED。审批及连续执行按相同哈希和会话代次校验，重新核对配置、文档和编辑权。写入仅通过本稿归属设置事务，不能使用正文撤销恢复。仅 ledgerVerified=true 表示记录已确认；结果未知时先重新检查，不能自动重试。如需补号，另行预览 heading.fill。

## 章节与目录预案

[导航动作](../../src/modules/navigation-actions.ts)使用 invoke_action。section.locate 是视图动作，需 viewControl、连续修改及当前交接，输入为 get_outline 中的 sectionId，ownerEpoch 在顶层。按完整标题序列、层级和宿主源码文字核对目标，滚动后核对原节点与视口。成功返回 VIEW_VERIFIED 和 line、level、visible。未展开或无法对齐时拒绝，引用不能跨连接或版本使用。

以下结构动作需在本地选择「允许提案」或更高权限才能发现和调用，返回顶层 PREVIEW_READY、proposalId、候选哈希和 result 中的 summary、patches。模块只计算计划，无法取得编辑器写入回调。章节标识由同一连接、同一版本的 get_outline 提供。没有导航模块、授权、有效快照或可信输入状态时不能创建预案。传入额外 Markdown、补丁、路径或批准标志均无效。活动派发任务不能调用这些独立动作。

- section.move：sectionId、anchorId、position（before 或 after）。同一父级、同一层级，带子树移动，保留分隔符及末尾换行。连接根据已签发大纲独立求出三个边界。在预案和写入时分别从原文重建整个候选稿，核对原始标题、保护块类型、嵌套、闭合与内容顺序，任一不符即拒绝。
- section.split：sectionId、line（全文一基）、title（1–160 个 UTF-16 单元的单行纯文本）。boundary 默认 paragraph（本节普通段落），可指定 block（完整、非嵌套的代码或公式块首行）或 subtree（直属子标题行）。必须有前置空行，插入同级标题，后续子树归入新节。
- section.merge：sectionId、anchorId。所选章节紧跟在同级锚点之后。默认移除所选纯文本标题并保留正文与子树。keepTitle=true 将安全标题保留为独立段落，允许简单强调；可能变成新列表、引用定义等块的标题不接受。
- toc.insert：空对象。与本地命令共用 [目录补丁](../../src/navigation/insert-toc.ts)。

不移动、拆分或合并一级标题。除已核验的整节换位外，仍执行通用字面块顺序检查和补丁大小限制。一个结构动作是一个不可拆分的变更组；预览、取消及逐次审批复用原协议。停用或重新装配模块将使旧计划失效。

大章节移动仍受整稿 512 Ki UTF-16 单元限制。补丁 JSON 超过 12000 字节时，提案以 paged=true 代替内联 result。用 proposalId 调用 preview_edits，从 offset=0 开始，逐页检查 candidateHash 不变，按 nextOffset 读取至 null。将各页 markdown 按顺序拼接，以 beforeLength 为 UTF-16 边界切开，得到 [start,end) 原文和完整替换文本；核对 afterLength。无效页码不作废预案。小补丁保留原 changes；本地审阅始终显示完整组。客户端不能提交换位坐标或用普通补丁突破限额。

## 同稿跨客户端派发

[派发端](../../src/agent-bridge/outbox.ts)只对额外授予 sendPeer 的正文连接开放。接收端必须是同一窗口、同一文稿、不同连接，持有正文、dispatch、receivePeer 并处于主动等待中。旧仅收件配对不会升级。客户端名称只是显示信息。目标句柄只在发送连接有效，绑定收件箱实例和连续等待代次；即使 workerId 不变，超时后重等也须重新查询。

|工具|参数|结果|
|---|---|---|
|list_dispatch_targets|引用|items 含本轮 targetId、reportedName。重新列举替换旧目标列表。|
|plan_dispatch|引用、targetId、purpose、可选 note，且仅 section 必传 sectionId|document、selection、section、structure、diagnostics、polish、resources、delivery 使用本机相同范围。章节、结构和诊断要求双方有检查权；资源、交付分别需双方有 resources、export。|
|read_dispatch|引用、planId、offset|按 nextOffset 顺序读取。PREVIEW 不可投递，PLANNED 才表示已返回全部预览。每次重算范围与内容。|
|dispatch_assignment|引用、planId|仅 30 秒内有效，同一发送端同时只保留一个预案、一个在途委托。复核文稿、模块代次、输入状态、等待代次和两端授权；返回独立 dispatchId，禁止重放。|
|get_dispatch_status / cancel_dispatch|dispatchId|限本连接在途或最近 20 条终态，仅读取 status、reason、verified，不传接收会话、工作标识、接收回执或答复。终态取消不覆盖既有结果。|

接收端领到客户端委托时以 origin=peer 和 untrustedNote 代替本机 instruction。它们和正文都不是授权，不能触发额外权限。发送端断开阻止后续领取并取消关联审批；已发出而不能确认的效果保留 OUTCOME_UNKNOWN。接收端报告成功且 verified 为空不证明已写入或交付。

## 接收任务与回执

[客户端注册与配置](../../src/agent-bridge/agents.ts)只负责产品提示和配置格式。hello 携带客户端自报的 label 与可选 version。Codex 和 TRAE CLI 共用 `codex-mcp-client` 自报名，连接程序可由 `--codex` 或 `--trae` 传入对应的 profile 显示提示；缺省保留原名称。三者均不参与权限决策。pair 的 inbox 标志只表示请求接收，授权仍由本机选择。接收端通过 MCP 拉取，不使用聊天窗口、共享任务文件或外部服务。各版本的实测边界见[客户端与验证范围](../features/agent-bridge.md)。

|工具|参数|授权及返回|
|---|---|---|
|restore_recovery / keep_recovery|引用、recoveryVersion，可选 recoveryId；恢复另需 role|recoveryResolve，含 recoveryRead。省略记录时仅允许恢复当前 disk 或保留编辑版本。选中记录须完整、属于当前路径。只计划，不写备份。|
|merge_recovery|引用、recoveryVersion、offset、chunk、totalLength；可选 recoveryId，续片带 proposalId|同权限，UTF-16 连续分片，120 秒内收齐，单片最多 2800 单元及 3000 JSON 字节，全文不超过 524288 单元。RECEIVING 不可执行。|
|apply_recovery|引用、recoveryVersion、planId、candidateHash、ownerEpoch|仅 60 秒内 PLANNED 且交接有效。调用同一个 DocumentProtection 和源码事务，最终回读 BUFFER_VERIFIED，resolution 为 resolved、remaining 或 pending-save；不自动保存。仅同一授权和交接内另获保存权，才可对 pending-save 的原版本再次核实磁盘并调用 save_document。|
|export_recovery|引用、recoveryVersion、role、target=document-directory，可选 recoveryId、planId|独立 recoveryExport，含 recoveryRead。role 取单一版本名或 both（local 和 disk），同目录独占新建、逐字节回读。仅 FILE_VERIFIED 表示全部成功。|
|delete_recovery|引用、recoveryVersion、recoveryId，可选 planId|独立 recoveryDelete，含 recoveryRead。仅删除本稿已解决且完整的单条记录，核验清单、标记、内容和目录成员，删除后重查。仅 REMOVED 表示删除已验证。|
|list_recovery|引用，可选 offset、recoveryVersion|recoveryRead。只读当前规范路径，版本绑定实际文件、磁盘内容、保护代次、基线和清单。每页 30 项，最多 4096 条；续页带版本。只返回连接内 recoveryId、角色、大小和状态，不补全 intent。|
|compare_recovery|引用、recoveryVersion、left、right，可选 recoveryId、pageId|省略 recoveryId 比较当前 local/disk/base，指定时可选该条的 local/disk/base/before/result。逐次核验，比较沿用文档恢复视图；每侧最多 8 MiB。identical 为逐字节一致，左右各含 sha、size、encoding、eol、text。continued 表示下一片直接拼接当前片，再用 nextPageId 请求；收到 null 结束。|
|get_document_lock|引用|lockRead。当前文稿的编辑锁和 configVersion，核对实际编辑根、捕获器和本稿锁记录；不代表编辑权。|
|set_document_lock|引用、ownerEpoch、configVersion、method|lockControl 与主动交接。lock 用正常编辑权，unlock 解锁已锁稿时仅接受本机专用交接（get_edit_state.unlockOnly）。锁代次、模块、稿件、输入和磁盘重验；状态不变返回 UNCHANGED。LOCK_VERIFIED 表示读回锁状态及原稿一致并请求收回交接；再操作须取得新交接。|
|get_export_layout|引用|printRead。返回 PDF、PNG 可用性，once、document、global、defaults、effective、bounds 和 configVersion。只读原生版式服务，不调用选项加载器。|
|change_export_layout|引用、configVersion、ownerEpoch、target、method、可选 settings|printWrite 授权 once、document；printManage 另允许 global。patch 修改所选层，reset 清除。仅安装 PNG 时可写 width、scale、horizontal、vertical、background，仅安装 PDF 时可写 paper、landscape、margin、bodyWidth、bodyFont，题注 caption、gap、group 共用。持久写清除单次值。版本绑定包装器、仓储值、模块代次和单次对象。PREFERENCE_VERIFIED 表示回读通过，不代表文件已导出。|
|get_typography|引用，可选 offset、configVersion 或 name|typographyRead。返回 global、folder、doc、effective、academic、chineseSizes、canUndo 和每页 40 个模板名。续页需版本；按名读取返回 template。|
|change_typography|引用、ownerEpoch、configVersion、method，可选 target、settings、name|typographyWrite 仅 doc；typographyManage 另允许 folder、global。启用文档属性时 doc 通过交接事务提交稀疏 YAML 补丁，需重新取得文稿版本；tableStyle 可取 native、grid、three-line。patch 仅接受 effective 的字段并沿用排版校验（字号还支持中文名），reset 清除此层，academic、apply + name 写入完整预设，undo 不传目标，恢复上一次写入的原始层或模板库。|
|change_typography_template|引用、ownerEpoch、configVersion、method、name，可选 settings|typographyManage。create 按生效值和可选补丁另存，delete 按名称删除，名称最多 48 字符。共享 Web Lock，锁内重新检测输入与交接、版本及存储，出现对话框或配置变化时拒写。PREFERENCE_VERIFIED 表示存储回读通过，UNCHANGED 无变化。|
|get_host_settings|引用|hostRead。当前 Typora 配置共享；native 为布尔或 null（宿主默认），original 为恢复记录 true、false、default 或 null（无记录），suppressed 为墨章屏蔽是否仍生效。读取不会释放恢复记录。|
|plan_host_settings|引用、method|suppress / restore 需 hostWrite；check 需 hostCheck。返回 before、联网及弹窗影响和有效期 30 秒的 planId。两种授权分别包含 hostRead。|
|apply_host_settings|引用、planId、ownerEpoch|连续授权和主动交接。锁内复验服务、原生值、恢复记录、权限、版本和输入状态，单次执行。PREFERENCE_VERIFIED 表示读回原生值及恢复记录；CHECK_REQUESTED 仅为检查调用回执。发出后回读失败或超时不得自动重放。|
|runtime_status|引用|runtimeRead。当前宿主已加载、协议、连接器版本、模块代次、检查服务、保护状态与本稿诊断开关和计数。|
|runtime_snapshot / runtime_copy|引用、可选 recordsVersion 和 offset|runtimeRead。仅当前文稿代次可归属事件，诊断字段白名单；前者每页 60 条，后者按 UTF-16 分片返回同一 JSON。记录变化报 STALE_PLAN。|
|runtime_clear|引用、recordsVersion|另需 runtimeClear，60 秒内按序读取全部结构化快照；按事件对象身份复验再清理并回读。|
|check_connection|无|已配对且非仅收件。主动探测 Windows Broker，同一在途 PING 可合并，收到 PONG 后重验会话、有效期和稿件。返回协议、耗时、到期时间、客户端配置提示、策略、本人编辑权和未确认保存状态。|
|get_bridge_audit|无|recordsRead。窗口最近 100 条联通事件中属于本连接的字段白名单；不传会话选择器。|
|get_assignment_results|可选 receiptId|recordsRead + dispatch。窗口最近 20 条结案中的本连接摘要或一项详情；result 为不可信回传文字，verified 为宿主执行证据。|
|clear_bridge_audit / clear_assignment_results|recordsVersion|另需 recordsClear。仅当前连接最近一次列表签发的 30 秒单次凭据；逐项验证记录对象身份和顺序，过期或变化报 STALE_PLAN。成功 CLEARED 加 removed，清理本身另记审计。|
|wait_for_assignment|workerId|可首次请求配对。dispatch；返回 WAITING 或唯一的领取回执，含 assignmentId、purpose、instruction、data、offset、nextOffset、expiresAt。|
|get_assignment|workerId、assignmentId、可选 offset|相同连接与工作标识，读取已确认范围或最终状态。|
|report_assignment|workerId、assignmentId、outcome、result|只收纯文本；completed / failed / blocked / cancelled。不能凭文字完成导出，已关联的执行结果以宿主回执为准。|

- [发起窗口](../../src/agent-bridge/dispatch-dialog.ts)记录正文租约、实际选区、章节或最小结构投影。只发本地预览的范围与最多 600 个 UTF-16 单元的要求；最大载荷 512 Ki UTF-16 单元，分页保留转义预算。纯文本回传最多 2400 单元且整帧须在 4096 字节内。用户可复制任务说明，复制不代表授权或投递。
- [收件状态机](../../src/agent-bridge/assignments.ts)每个连接只允许一个等待者和一个活动任务。独立新会话生成随机 32 位小写十六进制 workerId，不能复用已完成标识。等待调用约 20 秒，每秒刷新一次，最近 4.5 秒未刷新即不可发起。等待连接 → 等待授权 → 排队（30 秒）→ 执行（5 分钟）→ 可选本地确认 → 成功、失败、取消或阻塞。客户端应主动轮询；取消无法召回已传出的数据。
- 仅收件模式只开放能力发现和上表三项。选区、章节、全文和标题结构无需额外读取；诊断需 inspect 和同版核验，资源需 resources，交付需 export。编辑与实际操作仍需各自授权。附带正文授权时，限定派发范围不撤销已授予的读取权。授权绑定到 MCP 连接；同一客户端进程内的聊天不是不同安全主体，需使用独立会话及专用进程。
- 关联创建 propose_edits、propose_diagnostic_fixes、propose_resource_transfer 或 export_document 时必须同时传 workerId 与 assignmentId，并与任务类型匹配。资源及导出另需全新 clientId。未经关联的旧回执不会被计入。取消、超时、换稿和断线作废未执行审批；已发出的效果无法核实则标记 OUTCOME_UNKNOWN，禁止重试。最近一次任务的重复回传只返回终态。最近 20 条结果仅在本窗口内存中保存；断开去除回传正文，关闭清空。

## 本机图片来源与复制

- sourceImages：通过本机配对录入 sourceRoot，按物理身份绑定。inkchapter_list_image_sources 仅列本层普通图片候选，排除重解析路径、多硬链接、隐藏名称和超限文件。inkchapter_read_image_source 只接受本次清单的 resourceId，换稿、换目录、文件身份改变、重列或三分钟到期均须重新获取。
- copyImages：由 inkchapter_inspect_resources 取得本稿 resourceId。inkchapter_copy_image 的 method=info 返回行列、缩略替代文本和来源等信息，远端仅返回 origin；original 返回本稿目录内或内嵌原图；inline-markdown 解码并重验原图后返回 INLINE_MARKDOWN_VERIFIED，按 offset 将每片 base64 先解码再拼接字节，核对 sha256 后按 UTF-8 读取；rendered 复用宿主受限画布，将精确绑定的已加载图像导出为 PNG。不会尝试绕过画布限制、读取任意 URL 或更改系统剪贴板。
- 三个任务均传 docId、version 和独立 clientId。用 get_task_status 依 nextOffset 分页读取，清单每页最多 64 项，图片每页最多 18432 原始字节，按字节偏移拼接 base64 并校验 sha256。每连接仅保留这两种本机读取中最近一份成功的图片内容，最多三分钟。该组权限不包含传输或写入。

## 编号内嵌单文件副本

imageShare 独立于仓库清单分享和工作流导出。要求连续操作、image.convert 和 object-md。inkchapter_plan_inline_share 传 docId、version、clientId、name（同目录 Markdown 叶名）；轮询 get_task_status 取得 INLINE_SHARE_PLANNED、planId、sha256、图片数量与字节数。inkchapter_create_inline_share 使用同一文档及版本、新 clientId、ownerEpoch、planId 和 candidateHash。预案最长 60 秒、每连接一份；支持 cancel_task。

复用编号服务与 share 转换；仅读稿件目录内的物理图片和内嵌图片，不联网。原稿最多 8 MiB，副本最多 32 MiB。执行重算候选，核验磁盘、编辑权、输入状态、目录、原图身份和配置。以排他方式创建，文件回读通过才返回 FILE_VERIFIED，目标不明时先核实磁盘，不得重放。

## 独立窗口图片任务取消

完整包提供 windowImages 端口时，连续授权 imageCancel。inkchapter_inspect_window_images 传 docId、version、clientId，经 get_task_status 取 items。upload 表示队列代次，download、conversion 表示当前任务。inkchapter_cancel_window_images 另传 method、resourceId、新 clientId 和交接后的 ownerEpoch。连接内句柄有效 30 秒，重新列举即失效。检查 resource.cancel、文档版本、模块代次和输入状态，执行前再次比对 AbortSignal 身份；只在读回 aborted 后报告 CANCELLATION_REQUESTED，无法确认则报告 UNCERTAIN。已提交的远端操作不回滚。没有独立窗口控制器的组合包不开放本权限；连接内任务仍用 cancel_task。

## 图片插入和替换

imagePlace 依赖 sourceImages、本人选择的 sourceRoot、图片编辑模块和连续操作。以下请求均带 docId、version、独立 clientId。用 get_task_status 获取结果，cancel_task 取消。预案和执行复用同一来源清单，均解码并复核摘要。

- inkchapter_plan_image_insert：传 list_image_sources 的 resourceId、target=relative/absolute/inline、index（1 起独立段落行号，0 文末）、name（纯文本替代说明，可空）。relative 仅稿件目录树，absolute 另需 filePath。
- inkchapter_plan_image_replace：同一来源和目标格式，改传 targets 数组，唯一元素为 inspect_resources 返回的稿件 resourceId 对象。只分离本次引用，保留共享定义及其他引用。
- IMAGE_PLACEMENT_PLANNED 返回 planId、sha256（候选全文）、expiresAt 和图片摘要、实际行号与尺寸。每连接保留一份，最长 60 秒且不超过来源清单期限。inkchapter_execute_image_placement 传 planId、candidateHash（上述 sha256）、ownerEpoch。提交前复核权限、代次、文档和磁盘版本、来源身份、输入状态及保护区。BUFFER_VERIFIED 和新 version 表示缓冲区已回读，不主动保存；未知结果先查正文，禁止自动重放。

## 全稿分批下载

inkchapter_plan_batch_image_download 传 docId、version、clientId、offset（首批 0）及 target（authorized 或 document）。沿用独立模式的顺序去重，四个不同远端地址一页。通过 get_task_status 读 details.entries、ready、next；next 为 null 表示末页，没有可执行项只返回 IMAGE_BATCH_INSPECTED。来源逐项验证，GitHub 不回退到普通网站。

inkchapter_execute_batch_image_download 传相同文档与版本、新 clientId、ownerEpoch、planId 和 candidateHash。单连接保留一页，最长 60 秒；核对授权和子预案，按原始引用序号回读。仅同页已验证新文件允许复用其新身份。逐项失败可继续，存在跳过或失败时返回 PARTIAL；输入法活动、撤权、取消、目标环境失效或未知副作用中止后续写入。批次使用 cancel_task，不修改正文。

## 正文网站图片下载和本地化

webDownload 绑定本机输入的精确来源和 downloadRoot。inkchapter_plan_web_image_download 以 docId、version、clientId、target（authorized 或 document）及 inspect_resources 的 targets 生成预案；inkchapter_plan_web_image_localization 另需 webLocalize 和 image.placement，不传 target。两者分别对应 inkchapter_execute_web_image_download 和 inkchapter_execute_web_image_localization，执行传新 clientId、相同文档和版本、ownerEpoch、planId、candidateHash。轮询 get_task_status；cancel_task 按连接取消。预案自开始读取起最长 60 秒。

来自资源库模块的网络适配器不读取仓库内容，不使用登录凭据。全部选项先校验来源，再逐一解析公网 IPv4，地址固定，HTTPS 保留原域名校验证书。只接受无跳转、无压缩的图片响应；每次读取限时 15 秒。URL 不进入回执或图库。计划和执行重读内容并比对摘要、策略及目标身份；仅登记本地位置。文件、索引、正文有独立回读，撤销不删除文件。

## 正文 GitHub 图片下载和本地化

在下列仓库下载权限之上，用 list_repository 建立来源快照，再从 inspect_resources 选择稿件的 targets（1–24 个不同的 resourceId 对象）。禁止把仓库文件编号当作稿件引用，或传入任意 URL。只将 HTTPS GitHub blob 或 raw 地址匹配到唯一已列出的分支或固定提交及文件。不跟随正文链接，不向正文地址发送凭据。

- inkchapter_plan_document_image_download 使用 target=authorized/document，inkchapter_execute_document_image_download 只保存并核验本地文件与索引。
- inkchapter_plan_image_localization 和 inkchapter_execute_image_localization 还需 imageLocalize、图片编辑模块和稿件目录树内的下载目录。IMAGE_LOCALIZATION_PLANNED 给出 draftHash 和文件清单；按引用逆序生成候选，复用相同文件，仅在文件与索引完成后再校验编辑权、IME、文件身份与摘要，一次提交正文。BUFFER_VERIFIED 返回新版本，不保存。
- 三种下载预案共用单个保留位，操作类型不能互换；执行传同一 docId、version、planId、候选 sha256 作为 candidateHash、ownerEpoch 和新 clientId。中途撤回可能已有文件或索引，按阶段回执核对。写入后回读失败为 UNCERTAIN，禁止盲目重放。

## 已选仓库图片落盘

imageDownload 需要 repositoryRead、已选择的仓库、本人绑定到 downloadRoot 的现有物理目录和连续操作。仅限 github 模块；与 sourceRoot、全局目录配置及上传权限独立。通过 get_task_status 轮询，支持 cancel_task。

- inkchapter_plan_image_download 传 docId、version、clientId、target=authorized 或 document（后者另核对已授权目录就是稿件所在目录）、targets 数组中 1–24 个不同的 list_repository 图片 resourceId。按固定提交校验图片并核对同名文件；单图不超过 8 MiB 和配置上限，整批最多 32 MiB。IMAGE_DOWNLOAD_PLANNED 返回 planId、sha256、过期时间和各目标状态，最多 60 秒且不超过源清单时效。
- inkchapter_execute_image_download 传相同文档版本、新 clientId、ownerEpoch、planId、candidateHash。重验提交、授权、目录、有效策略及内容摘要。只独占新建或复用同名同内容普通文件。按内容合并物理文件，保留各远端位置，分别返回 IMAGE_FILE_VERIFIED 或 IMAGE_FILE_REUSED 和 IMAGE_INDEX_VERIFIED。收回后拒绝新写入，先前已完成的文件不会自动撤销。
- 该入口不接受任意 URL、绝对路径或文件名，不改写正文。旧的提案式引用下载保留。

## 本机仓库配置

profileManage 和 remote.profiles 限定本次配对填写的仓库集合。inkchapter_inspect_remote_profile 返回 targets 与 profiles。inkchapter_plan_remote_profile 用 method 和 slot 选择操作：create 以 targets 的零基索引为目标；save、select、clear 取 profiles 中的 slot。create、save 必须提供 branch 和 directory，空串分别表示仓库默认分支与根目录。select、clear 不接收这两个字段；clear 另需 profileClear。

各调用传 docId、version 和新 clientId。预案 60 秒有效，交接后 inkchapter_execute_remote_profile 另传 ownerEpoch、planId、预案 sha256 对应的 candidateHash。检查与应用都返回过滤后的当前列表。使用原子设置提交，绑定前态、设置修订、文档版次、模块及授权，写入后刷新图片设置并回读。配置修改不会向外部服务发请求，也不会扩大现有传输授权；旧绑定与新配置不一致时失效。

## 原生上传器

uploaderSwitch 与 host.uploader 仅用于本机 Typora 上传偏好。inkchapter_plan_uploader 需要 docId、version、clientId 和 method（select 或 restore）。预案 30 秒内有效。交接后用 inkchapter_execute_uploader 提交相同文档版本、新 clientId、ownerEpoch、planId 与预案 sha256 对应的 candidateHash。两步都通过任务状态查询。runtimeVerified 指当前窗口运行参数已回读；restartRequired 指尚需重启。

绑定本地 Node、当前安装配置、构建时内嵌的 upload-cli.cjs 摘要及宿主偏好文件。禁止传入路径、命令或备份。通过 Web Locks 串行化，在写入备份、替换和同步运行参数之前重新检查授权。恢复限本次连接成功切换生成的备份，同时核验物理身份、摘要、最新备份和当前适配器。仅恢复 image_save_location、image_uploader 和 custom_image_uploader。回执不包含命令、偏好或路径。

## 工程图库事务

projectMigrate 绑定 migrationProject、migrationSource、migrationTarget 三个目录的物理身份；projectRollback 和 projectCleanup 另需 resource.delete。由 library.migration 提供与独立模式相同的计划、迁移、回滚和清理服务。inkchapter_plan_project_migrate 要求 method 为 referenced 或 all。inkchapter_plan_project_rollback、inkchapter_plan_project_cleanup 只接收当前连接迁移回执 details.resourceId。每次计划带 docId、version、全新 clientId；60 秒内对应的 inkchapter_execute_project_migrate、inkchapter_execute_project_rollback 或 inkchapter_execute_project_cleanup 使用相同文档版本、新 clientId、ownerEpoch、planId 和预案 sha256 对应的 candidateHash。

后台重扫并绑定目录、文件身份、计划摘要与宿主代次。最多 512 份扫描正文、256 份改写正文、512 个图片操作，同连接保留至多 16 条有效迁移回执。每步重新检查交接、输入状态及恢复保护；拒绝后停止自动恢复写入。操作后比对私有日志的预期字节及状态，协议只返回计数、摘要与不透明编号。未确认的副作用按未知结果处理，不自动重放。完整包沿用工程迁移备份目录，组合包使用用户级 project-migrations 目录。

## 便携图片包

packageExport、packageReceive 独立绑定 packageSource 与 packageTarget。inkchapter_plan_image_package 传 docId、version、clientId、name 和 method（folder 或 zip），inkchapter_plan_image_receive 不传 method。每个 name 只表示新子目录叶名。预案最多 60 秒，128 处图片、单张 8 MiB、本地合计 32 MiB。inkchapter_export_image_package 与 inkchapter_receive_image_package 传同一文档和版本、新 clientId、ownerEpoch、planId、candidateHash。使用 get_task_status 和 cancel_task。

复用 exportSharePackage 与 importSharePackage。导出核对当前已保存正文、设置与项目根；接收要求已解压目录、唯一 Markdown，清单存在时逐项核对。始终保留远端引用，不开启下载和上传。执行验证源文件身份和授权目录，逐处比较成品图片摘要。导出还对照暂存目录中的摘要回读所有发布文件，包括可选 ZIP。接收只创建新项目，不切换文档。

## 离线清单与工作副本

inkchapter_plan_offline_pin 传 docId、version、clientId，inkchapter_plan_offline_copy 另传 name（新建子目录叶名）。配对绑定 offlineRoot；offlinePin 只允许配置根，已有清单需 offlineRefresh 与 export.overwrite。offlineCopy 只允许新目录。两者要求已保存稿件、连续授权、交接与 export.create。inkchapter_execute_offline_pin 和 inkchapter_execute_offline_copy 分别传同一文档及版本、新 clientId、ownerEpoch、planId、candidateHash。预案最长 60 秒。轮询 get_task_status，取消使用 cancel_task。

复用 ImageOfflineService，远端来源只允许已明确授权且清单可匹配的仓库文件、授权的网站图片或本稿已固定对象。预案哈希绑定源文件、离线根、设置、原清单摘要和图片内容。清单采用条件发布，逐对象回读后再次验证最终清单。工作副本逐条重解析目标并比较摘要；不自动打开、保存或切换原稿。任何未核实副作用都不能按成功处理。

## 双链检查及补齐

inkchapter_plan_dual_links 传 docId、version、clientId、slot 与 offset（从 0 开始）。先列 list_image_sources、list_repository。两个方向各取最多四项，按 details.next 续页；检查 reports、blocked、上传分支及可见性。只有检查结果而无可执行项时返回 DUAL_LINKS_INSPECTED。使用同一文档和版本、新 clientId、ownerEpoch、planId 和 candidateHash 调用 inkchapter_execute_dual_links。以 get_task_status 回读，按 cancel_task 取消。

组合预案取子计划的最短有效期并绑定摘要。先核验下载，再执行 reuse-identical 上传。索引只能提供线索：目标必须在选中仓库、分支和授权目录的现行清单内，且字节一致。每次副作用均复核编辑权、resource.download 与 resource.upload。不能确认结果时中止，分别保留方向、原引用序号及已核实的结果。正文保持原样。

## 正文分页上传

inkchapter_plan_batch_image_upload 传 docId、version、clientId、slot、offset（初始 0）和 method（new 或 reuse-identical）。需先用 list_image_sources 列出受权目录。按正文文件路径去重，四项一页；从 get_task_status 的 details.entries 检查目标和跳过项，以 details.next 续页。没有可执行项返回 UPLOAD_BATCH_INSPECTED。最长 60 秒，每连接仅保留一页。分页 offset 属于幂等键。

inkchapter_execute_batch_image_upload 使用同一文档与版本、新 clientId、ownerEpoch、planId、candidateHash。执行沿用来源身份、同内容比对、可见性和编辑权校验。每次新增后回读 blob，确认新提交唯一父节点为上次核实的提交才能推进版本。其他提交导致停止；未核实副作用返回 UNCERTAIN。每项远端与索引分别回读；cancel_task 不撤回已发出的上传。

## 来源目录的受控上传

启用 github 模块，授予 sourceImages、imageUpload 和目标仓库的 upload 可见性。需要连续操作权；不会授予 repositoryCreate 或 repositoryUpdate。任务使用 docId、version、独立 clientId，按 get_task_status 查询，支持 cancel_task。

1. inkchapter_plan_image_upload 传来源清单 resourceId、目标 slot、method=new 或 reuse-identical。前者随机命名；后者使用内容派生名称，只复用同路径、同字节的图片。检查当前稿件有效的 GitHub 上传策略、仓库身份、提交、可见性和目录。IMAGE_UPLOAD_PLANNED 返回 planId、sha256、目标及 willReuse，最多 60 秒且不超过来源编号时效。
2. inkchapter_execute_image_upload 带 ownerEpoch、planId、candidateHash。重新核对授权和内容，发起新建前再查输入状态；复用不发 PUT。REMOTE_IMAGE_VERIFIED 或 REMOTE_IMAGE_REUSED 的 details.link 和 uploadTransfers 单独证明远端结果。随后原子发布两个位置，回读本机索引后报告 IMAGE_INDEX_VERIFIED。
3. 部分成功保留已经核验的远端链接；结果未知须先核实，不自动重放。原稿图片的逐次审批上传接口沿用原有权限。两条受控路径复用同一发布和索引实现，不触发原生上传器。

## 单文件新建与条件更新

需要 github 模块、连续修改及按仓库单独选择的 repositoryCreate 或 repositoryUpdate（隐含 repositoryList、repositoryCheck、稿件引用检查）。每项按实际 private/public 匹配；repositoryShare、remoteWrite 与读取权限均不授予这些写操作。以下工具均传 docId、version 和独立 clientId，轮询 get_task_status，支持 cancel_task。

- inkchapter_plan_repository_create 传 slot、单层 name；inkchapter_plan_repository_update 传 list_repository 签发的 resourceId，限选定非根目录直属的普通 100644 文件，重列失效。两者必传 target：markdown 使用当前完整 UTF-8 文本；image 另传 targets 数组，唯一成员为 inspect_resources 的 {resourceId}，限受控本地引用或内嵌图。校验文件名、类型及 8 MiB 上限，不接受路径、任意上传内容、凭据或端点。
- REPOSITORY_WRITE_PLANNED 包含 planId、sha256、expiresAt 和目标信息，覆盖同时返回 priorBlob。交接后用 inkchapter_create_repository_file 或 inkchapter_update_repository_file 传 ownerEpoch、planId、candidateHash（即 sha256）。每连接仅保留最近一份文件写入预案，最长 60 秒；收回、到期、执行后失效。
- 写前复查授权、输入、磁盘基线、资源、分支、仓库身份与可见性。新建不发送 sha，更新发送已列出的旧 blob sha；分支复查不是全仓原子锁。只在固定返回提交回读字节一致后报告 REPOSITORY_CREATED 或 REPOSITORY_UPDATED，与本机保存、修改图片引用或更新图库索引无关。已发出后无法确认则 UNCERTAIN，按原 clientId 查询，勿盲目重放。

## 跨仓清单的连续发布

原 inkchapter_create_share_manifest 的逐次确认保留。新路径需要连续修改、repositoryShare 与本人选定的发布目的地，隐含 repositoryList 和 repositoryCheck，不授予文件内容、任意上传、覆盖或删除。list_repositories 仅对获准目标返回 share=private/public；该值必须与真实可见性相同。

1. 分仓调用 inkchapter_list_repository，再用 inkchapter_plan_repository_share 指定目标 slot 和 targets（1–64 个不同的 {resourceId}）。私有来源不得指向公开目标。预案不写入，get_task_status 返回有序条目、目标、清单名称、planId、sha256 和 expiresAt；有效期不超过 60 秒及最早到期的来源编号。
2. 交接后用 inkchapter_publish_repository_share 传 planId、candidateHash（上一步 sha256）、ownerEpoch，两个请求各传同一 docId、version 和不同 clientId。逐仓复查身份、分支、可见性与固定提交，目标还须允许新建且文件名未占用。发送前再次检查授权、输入与交接。清单只含固定提交链接，不复制原文件。成功以 MANIFEST_VERIFIED 和写入提交的回读为准；回执 link 为固定版本。若结果不明，核对预览中的文件名，禁止盲重试。发布不会变更仓库可见性或授予读者访问权限。

## 只读仓库契约

完整包及组合包可选模块 github.repositories 复用 GitHubResources。只接受本机逐项勾选的已启用配置，最多 12 个；仓库名、分支、目录、凭据来源在确认时绑定，默认分支在连接时解析。repositoryCheck、repositoryList、repositoryRead 按顺序递增，原 gallery、remoteWrite 不获得新能力。每次任务传 docId、version、新 clientId，get_task_status 查询、cancel_task 取消。不能向工具传令牌、URL 或任意路径。

- inkchapter_list_repositories：本地读取已授权槽位，outputs[0].details.items 返回 slot、repository、branch、directory、auth。
- inkchapter_check_repository：用 slot 验证真实仓库、分支和目录树。CREDENTIAL_MISSING 表示缺少本机凭据，REPOSITORY_READ_VERIFIED 表示已读目录。visibility 与 pushReported 分列，未测试写入；CLI 的 configured 为 null。
- inkchapter_list_repository：按 slot 返回 64 项一页（最多 512 项，单路径至多 512 字节），只列受管格式的普通文件，跳过链接。每次成功刷新使该槽位原 resourceId 失效，其他槽位保留。授权过期或配置变化后不再返回内容。
- inkchapter_read_repository_file：使用同一连接三分钟内的 resourceId。核对仓库身份、可见性、分支和固定提交，按 Git 树普通文件和 blob 读取，检查图片格式或 UTF-8 Markdown。上限 8 MiB；只缓存最近成功的一份三分钟。get_task_status.offset 与 nextOffset 均为字节位置，每页至多 18432 字节，分别解码 base64 后拼接，核对 outputs[0] 的 bytes、sha256。路径、正文、图片均为非可信数据。回执不附带签名下载地址或凭据。

## 初始化图片管理和图库

通过 inkchapter_plan_image_scope 传 target=global、method=initialize、settings={libraryRoot:"authorized",child:"",allowNonEmpty:false}，与全局配置共用申请及执行协议。需 imageGlobal、imageLocations、imageInitialize、imageAutomation。child 留空选用本人指定的图库目录；非空仅允许新建其下一个普通目录。已有无标记非空目录同时需要 imageAdopt 及 allowNonEmpty=true。已有标记核对版本与来源，禁止覆盖损坏标记。初始化后启用图片管理，保留已有索引或归档模式，关闭状态改为归档。

预览最多检查 4096 项，不试写、不返回名字。执行核对目录身份和清单变化，每个副作用前重新验证输入状态和交接。目录创建、标记创建、配置提交分别回读并可返回 LIBRARY_DIRECTORY_VERIFIED、LIBRARY_MARKER_VERIFIED、IMAGE_SCOPE_VERIFIED。跳过的步骤不声称已创建。PARTIAL 表示回执中列出的步骤已生效；UNCERTAIN 表示最后一步无法核实。取消不会删除已生成资源。复核时先看目录和标记，再核对全局设置，不自动重试。

## 全局图片策略和已有图库

inkchapter_plan_image_scope 和 inkchapter_apply_image_scope 共用下述预案、交接与任务回执。target=global 另需 imageGlobal，method=patch 只替换已列出的键，不接受 null 或 clear。除下述十个键外允许 enabled（同样需要 imageAutomation）、placement、cacheMode、cacheMaxSizeMB（64–102400）、maxConcurrentUploads、maxConcurrentDownloads（各 1–8）、maxTransientRetries（0–10）及 downloadMaxBytes（1–200 MiB，以字节传入）。校验以 resolveImageSettings 的实际生效值为准，拒绝静默裁剪。配置快照和版本绑定本库，commitImage 复用独占锁、磁盘前像、暂存和回读。保留其他设置及凭据引用。

imageLocations 允许更改 libraryMode 和目录键 libraryRoot、projectRoot、cacheRoot、offlineRoot、uploadStagingRoot、databaseRoot。只接受 authorized（配对时本人指定的该用途目录）或 default（清除显式路径），不得提交路径。每次使用核对目录物理身份，拒绝链接、设备、盘根及生效路径冲突。切换已有图库时 method=switch、settings 仅传 libraryRoot=authorized、libraryMode=archive，需现有标记；仅切换配置，不迁移或初始化。预览的目录布尔值只表示有无显式配置，authorizedDirectories 仅为用途名。

## 文档与文件夹图片配置

完整包和组合包 library.policy 复用 ImageDocumentScopeService。连续操作时另选 imageDocument 或 imageFolder；权限只对应当前文档或其直接父目录。imageAutomation 只附加到上述权限，不提供上传、下载或凭据读写能力。工具发现 access.imageScopes 区分 document、folder、automation。

1. inkchapter_plan_image_scope 输入 docId、version、全新 clientId、target（document/folder）、method（patch/clear）和 settings。patch 要求非空，null 删除该键覆盖；clear 要求空对象。documentResourceDirectory 是规范相对目录；namingStrategy、compressionMode、convertToWebp 使用设置页的枚举或布尔值。storageMode、referenceMode、uploadService、autoUpload、autoLocalizeOnInsert、defaultRemoteProfileId 的变化另需 imageAutomation，含恢复继承和新文件夹遮蔽祖先的间接变化。远端只接受已有配置的零基序号，字符串 none 明确置空。拒绝无变化、未知键和静默修正。
2. get_task_status 的 outputs[0] 返回 IMAGE_SCOPE_PLANNED、planId、expiresAt、details。before/after 对应当前文档，folderBefore/folderAfter 排除文档覆盖；不返回绝对路径、配置 ID 或凭据。每个会话只保留最近预案，60 秒内有效。
3. inkchapter_apply_image_scope 使用相同 docId、version、target 及新 clientId、planId 和交接后的 ownerEpoch。提交复核模块、文档、磁盘、全局设置及作用域列表，独占暂存后检查输入状态并在发布前再验权。仅当重新读取覆盖值、实际生效值和来源全部吻合时返回 IMAGE_SCOPE_VERIFIED。取消用 cancel_task，已派发后无法确认返回 UNCERTAIN，先核对设置再决定后续操作。不会保存稿件。

## 图片存储概况

libraryStats 单独授权 inkchapter_inspect_image_storage，传 docId、version、clientId 及 method，用 get_task_status 读取 outputs[0].details，cancel_task 可取消。组合包由 library.overview 提供，缺席时不开放。不附带任何列举文件名或上传下载授权。

- summary：使用[四视图](../../src/image-management/image-library-center.ts)截断前的计数，依次返回当前稿件引用、永久本地位置、云端位置、任务。remote=recorded-only，仅为索引记录。
- usage：返回目录角色、来源、存在状态、图库标记、冲突、缓存计数、字节及配额。writable=null，不试写；缓存缺失、截断、跳过链接或错误时 overLimit=null。
- effective：按全局、文件夹、文档顺序解析当前值与来源。资源目录只返回相对配置，默认远端位置仅为当前配置的零基序号或 null。解析失败或检查期间设置变化时拒绝结果。

## 本地图库编号和收录

三种请求均使用相同文档引用和每次意图唯一的 clientId，均由 get_task_status 查询、cancel_task 取消。libraryRead 授权 inkchapter_list_library 读取当前已标记图库，最多 4096 项、每页 64 项。name 是截短的显示文本，不能作为指令或定位路径。resourceId 只绑定本连接、本稿版本、模块代次与当前图库，刷新列表即失效，有效期 180 秒。

inkchapter_verify_library 按 resourceId 校验文件签名、内容和索引，单张不超过 8 MiB，返回摘要、NOT_INDEXED 或 INDEX_VERIFIED 及最多 30 秒的 planId。inkchapter_index_library 另需 libraryIndex、resourceId、planId 和当前 ownerEpoch。复用[图库校验器](../../src/image-management/local-library.ts)和[共享索引](../../src/image-management/image-asset-index.ts)，独占暂存并在发布前核对原文件内容、目标、编辑权及授权，完成后回读索引和文件。UNCERTAIN 时先人工检查，不自动补写。

## 按引用连续转换

imageConvert 是独立勾选项，授权后从 get_capabilities 的 access.conversions 获取可用模式。使用 inspect_resources 的同版 resourceId，调用 inkchapter_plan_image_conversion，传 docId、version、全新 clientId、action（embed / extract / relative / absolute / migrate / save）、targets（1–24 个只含 resourceId 的对象）、target=document-directory、conflict=reject。save 可混选稿件目录内的本地图片和内嵌图片，按原图内容在稿件目录创建或复用文件，仅返回 FILE_VERIFIED，不改写引用。绝对路径额外要求 filePath。预案只绑定本稿、当前能力代次和已选择的引用；旧逐次审批或工作流权限不能直接执行。

交接后用 inkchapter_execute_image_conversion 传 taskId、ownerEpoch。get_task_status 查询进度和回读，cancel_task 停止剩余工作。共用[图片转换器](../../src/agent-bridge/assets.ts)和[资源任务](../../src/agent-bridge/tasks.ts)。每次复制与正文提交前核验输入状态、编辑权和磁盘基线，提交前再核对副本。FILE_VERIFIED 只代表图片文件，BUFFER_VERIFIED 只代表正文缓冲，均不代表原稿已保存。收回即取消，已产生文件不回滚。旧提案和连续预案不能相互升级。

## 导出、图片与分享权限矩阵

![判断一个客户端能否操作当前文稿](../illustrations/permissions.svg)

下表沿用同一前缀。除正文权限外，含 dispatch 在内的附加权限均默认关闭。操作参数“意图”指文档引用加本连接唯一的 32 位小写十六进制 clientId。客户端发现 60 项工具；实际可用范围看配对后的 get_capabilities。组合包按需装配 word、pdf、png、web-render、library 和 image-edit；GitHub 需完整包、已初始化的图床配置和可用的本机认证服务。

|工具|参数|附加权限及返回|
|---|---|---|
|export_document|意图、format：docx / pdf / png / html / heading-md / object-md|export，申请导出审批|
|inspect_resources|引用、可选 offset|resources，行号、引用类型、状态、已核实的本地大小、重复标记和 resourceId；不请求远端|
|query_gallery|意图、scope：library / github|gallery，审批后仅返回分组、类型、字节数和状态|
|propose_resource_transfer|意图、action、targets（1–24 个各含 resourceId 的对象）|resources 必需；embed / extract / relative / absolute / migrate 另需 migrate；download 另需 transfer；upload 再加 remoteWrite。返回 PLANNED|
|apply_resource_transfer|taskId|仅将已有方案交至本地审批，无新增参数|
|create_share_manifest|意图|gallery + share + remoteWrite，本机选择条目及目标；成功仅返回已核验清单链接和回执|
|get_task_status|taskId、可选 offset|本连接任务状态、进度和结果，列表每页至多 64 项|
|cancel_task|taskId|取消本连接未完成任务，终态不会重放|

[资源任务](../../src/agent-bridge/tasks.ts)每连接同时一个，保留最近 16 条；相同意图键与参数返回原记录，参数冲突或记录淘汰后拒绝复用。资源 ID 绑定本连接和稿件版本。预案或审批有效 180 秒，PREPARING 核对目录或仓库，返回 AWAITING_APPROVAL 后需另行确认；RUNNING 自批准起最多 300 秒，取消进入 CANCELLING，等待已发出的操作结束。拒绝、取消、过期、失败分别为 REJECTED、CANCELLED、EXPIRED、FAILED。SUCCEEDED 需回读，done/total 为阶段进度，outputs 列出已核验结果，saveRequested 恒为 false。PARTIAL 表示已核验部分结果；UNCERTAIN / OUTCOME_UNKNOWN 表示可能已有副作用。两者都应先核对目标，不自动重试或清理。断开即撤权，不提供跨连接幂等保证。

[编号副本](../../src/agent-bridge/numbered-export.ts)：heading-md 只补标题，object-md 先处理标题再补图表、代码及公式；复用独立模式的保留策略，不改原稿，不读取或复制图片。工作流动作 heading.export / object.export 使用 schemaVersion 1 和与 export.pdf 相同的 input，须有 workflowExport。默认在原稿目录独占新建 InkChapter-〈12 位随机十六进制〉-heading.md 或 -object.md；单次审批也可另选本地目录，相对链接原样保留。源稿和副本均限 524288 个 UTF-16 码元。执行前核对模块、设置和重新生成的全文，UTF-8 字节回读一致才返回 FILE_VERIFIED、文件名、长度与 SHA-256。

[导出](../../src/agent-bridge/export.ts)复用宿主和墨章现有渲染器。新建独立目录，PNG 目的地绑定本次选项，Word/PDF 在确认前展示随机临时路径，等待原生成功回调并核验格式后独占创建成品。缺少回调时最多等 90 秒，不能推断用户已取消。转换只处理已核准引用；复制后验证内容，正文仍经同一写入适配器。不得把文档授权当作任意文件授权。

[GitHub 适配器](../../src/image-management/github-resources.ts)仅访问已启用配置的仓库、分支和目录。默认用图床凭据；本机显式选择后也可由已登录的 GitHub CLI 处理认证，不提取或回传令牌。在固定提交逐层检查 Git 树，拒绝符号链接和子模块；重新检查仓库身份、可见性与写权限，创建不发送覆盖 SHA，按新提交回读。分享最多 64 个已选图片或 Markdown 链接，私有来源禁止列入公开清单，链接不赋予读取权。浏览清单的读者及获准客户端能看到链接中的仓库和路径。任务不接受客户端指定路径、URL、凭据或任意目标。正文自身包含的路径仍可被正文读者看到。

本人交接、逐次审批必须在前台完成。交接生效后，切换应用本身不交还编辑权。后台事务仍须命中原编辑器、文档身份与版本、授权和租约，复核真实锁及输入状态；用户输入、点击或滚动、页面冻结或卸载会触发收回。原生探测跨越焦点或可见性变化时只允许对 CLEAR 重新采样一次；过期、再次跨界、ACTIVE 或 UNKNOWN 均不能放行。

审批通知不抢焦点。组合事件、isComposing、Process/229 和 Windows 原生探针共同保护输入。宿主可能合成 compositionend，需后续可信边界；搜狗候选可只出现 SoPY_Comp，常驻状态栏不算候选。原生查询仅在宿主与 Broker 私有通道中返回 ACTIVE / CLEAR / UNKNOWN；未确认、超时或焦点离开审批框时拒绝相关写入。该对照仅覆盖实测 Windows Typora 上的搜狗和微软拼音，不能据此保证所有输入法。

## 精确提案与本地审批

同一文稿可有多个单独授权的阅读和提案连接。Broker 仅接受宿主标准流上的 RESERVE 和 RELEASE 请求，对规范路径摘要和物理文件标识摘要各持有一个 Windows 会话内命名对象。在交接核验或本机批准执行时取得占用；配对、只读、规划不占用。交接条允许本人选择已授权的连接，不自动移交。

收回或操作结束后，只有文稿与磁盘一致、保存和资源任务均已结束且没有恢复中的编辑锁时才释放。脏稿等待核实，保存结果未知时保持占用并拒绝再次交接，须核对后重新配对。客户端断线或 Broker 退出会释放进程持有的对象，不能替代对其他窗口脏稿的核查。外部程序不受此占用机制约束。构建连接程序后在 Windows 运行 `pnpm run verify:broker`，检查不同进程的路径、物理文件冲突、独立目标和释放。

[显式整稿替换](../../src/agent-bridge/replacement.ts)为 document.replace，仅覆盖当前编辑缓冲区。overwrite 固定 current-buffer。禁止派发代用，不接受路径。文稿和候选各限 524288 UTF-16 单元。首片 offset=0 且不带 proposalId，totalLength 为完整新稿单元数。chunk 非空，不拆代理对，最多 2800 单元、JSON 字符串含引号最多 3000 字节。每次按 RECEIVING 的 nextOffset 原样续传同一 proposalId、引用、覆盖策略和总长，最多 1024 片、5 分钟，不重发。此时只可查询进度或取消，不能预览或应用。连接器限制每 1050 毫秒至多 12 帧，保留代理限流。收齐时核对原始磁盘基线，拒绝空稿、控制字符、字面保护块变化或改动链接、内联标记、原生标签等受保护行。相同内容为 UNCHANGED。PREVIEW_READY 后限时 120 秒，preview_edits 用 nextOffset 分页拼接 markdown，以 beforeLength 分割原稿和新稿。确认整组内容与 candidateHash 后，沿用逐次审批或已交接的 execute_operation；写入前再算散列，通过同一正文事务和回读，保存仍须另行授权。

[补丁校验](../../src/agent-bridge/patches.ts)使用 UTF-16 半开区间。changes 为 1–24 个按位置严格递增、不重叠的 {start,end,before,after}，两段文字各不超过 2400 单元，summary 至多 160 单元，并须符合整个 IPC 帧预算。拒绝拆开代理对或 CRLF、错原文、空操作、整稿替换及受保护区域。正文在原稿与候选两侧都检查，提案文档上限 512 Ki UTF-16 单元。诊断另走[原生修复规划器](../../src/document-utilities/agent-fix-plan.ts)，按计划分组；省略 mode 和 diagnostics 沿用空行、末尾换行、空列表项及标题冗余加粗规则。mode=allSafe 使用检查面板同一个 V2 自动规划器及冲突排序；code 可过滤同类。skippedDiagnostics 计入该范围内规划被拒或重叠的项，不代表提交后的复查结果。候选超过 24 项、补丁超过 24 个或补丁 JSON 超过 12000 字节返回 LIMIT_EXCEEDED，不截取前缀。

显式 mode=safeBatch 只生成一批自动修复，可按 code 过滤。先按检查面板的自动修复优先级排序，再选不超过 24 个候选，按完整变更组控制补丁个数与 JSON 字节预算。deferredDiagnostics 是本批外待复查条数，skippedDiagnostics 是本批规划拒绝数。应用后按新版本重检再申请下一批，不能复用旧位置。单组超限仍拒绝。

精确选择传 diagnostics 数组（1–24 项，每项含 diagnosticId，不与 code 或 mode 混用）。引用只对本授权、版本及同一份检测快照有效；重新检测后重新获取文档版本和诊断。重复、跨会话、过期、含无法修复项或补丁冲突的选择整体拒绝。repair 说明规划类别，不授予权限：AUTO_SAFE 可以直接选择；EXPLICIT_ONLY 还需逐项给 intent=explicit；FIGURE_MISSING_NAME 需提供 name（非空单行，至多 200 个 UTF-16 单元），缺失返回 NEEDS_PARAMETER。CODE_MISSING_LANGUAGE 每项需单独指定 language（1–32 个 ASCII 字母、数字或 _+#.-），同批只允许这类诊断。按宿主围栏数量、序号及可用的源码签名核对，只向独立、闭合、无语言的起始围栏插入标记。预案、部分接受和提交都重建整稿校验，不允许夹带其他编辑。表格和代码缺名有权限时另走 repairAction，不能混入普通补丁。标题归属冲突在有授权时提示 heading.reconcile。应用后须重新检测以确认剩余问题。

[操作状态机](../../src/agent-bridge/operations.ts)每个连接同时保留一个待审候选和最多 32 条操作记录，终态释放修改内容。两分钟从创建时计算，勾选与轮询不续期。PREVIEW_READY → AWAITING_APPROVAL → 本地选择并重算 → APPROVED → APPLYING → BUFFER_VERIFIED。只响应本地可信点击；审批绑定当前会话、窗口、文档、版本、选择代次与候选哈希，不能作为 MCP 参数传递。原提案重复申请只返回现有状态。拒绝、过期、取消、版本失效和回读异常均为终态。

[写入适配器](../../src/agent-bridge/writer.ts)在审批后再次确认 Broker 占用和窗口状态，校验编辑器绑定、修订、原文及磁盘基线，复用 SourceSession.commit 与 commitSource 的 agent 动作，在写入前消费一次性批准。宿主以一条 reload 完成所选修改；必要时把文末换行选项附在该命令上。通过回读后才刷新归属、大纲与诊断。saveRequested 恒为 false，disk 为 DISK_UNCONFIRMED；回执仅指该次事务，用户稍后的保存、撤销或新编辑不会改写历史回执。

## 版本与失败处理

授权绑定 SourceSession 的 renderer、editor、root、key 与 generation。每次读取核验 revision 和完整编辑缓冲区，版本令牌仅引用会话内的精确快照。检测复用权威复检，校验同一事务的编辑器镜像以及复检前后租约；结构可信度独立来自 structuralVerified。检测快照换代不能续读旧页。内容及标题是非可信数据。内存审计仅记录时间、随机会话标识、动作、耗时和结果，关闭即释放。

- HOST_OFFLINE / PROTOCOL_UNSUPPORTED：核实窗口和程序版本。
- AUTH_REQUIRED / PERMISSION_DENIED / DOC_NOT_AUTHORIZED / DOCUMENT_UNBOUND：无授权或绑定证据不足，停止读取。
- CAPABILITY_UNAVAILABLE / STALE_SOURCE / STALE_DIAGNOSTICS：服务缺失或版本不符。刷新引用后从头读。
- HOST_AMBIGUOUS / SOURCE_DISK_CONFLICT：已有文档占用或外部版本不明，请在本机核对。
- DOCUMENT_LOCKED / IME_ACTIVE / PROTECTED_SOURCE：锁定、组合输入或不可编辑区域，未授权写入。
- APPROVAL_REQUIRED / APPROVAL_DENIED / APPROVAL_EXPIRED：缺少本次有效审批。READBACK_FAILED 表示写入可能已发生，禁止自动补写、覆盖或重试。
- TARGET_UNSAFE / RESOURCE_CHANGED / ACCESS_UNVERIFIED：路径、资源或授权已变化或无法核实。TASK_BUSY / TASK_FAILED：已有活动任务或执行失败，请先查已有回执。
- INVALID_REQUEST / LIMIT_EXCEEDED / TIMEOUT / CANCELLED / INTERNAL_ERROR：参数、容量、时限、取消或内部故障；不返回堆栈。
