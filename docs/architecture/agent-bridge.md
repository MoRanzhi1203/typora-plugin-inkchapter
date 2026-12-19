# Agent 联通：本机只读协议 1.0

[使用说明](../features/agent-bridge.md) · [共享 JSON Schema 和错误码](../../src/agent-bridge/protocol.ts) · [授权状态机](../../src/agent-bridge/session.ts) · [文档投影](../../src/agent-bridge/document.ts)

## 装配与传输

完整包和[组合入口](../../src/modules/agent-bridge-entry.ts)都调用同一个设置页适配器。组合包只依赖 source-safety；每次通过可选 document.check 获取检测。标题沿用墨章源码 ATX 解析器，跳过受保护源码块，不推断 Setext 或渲染后的编号。独立的 [MCP 程序](../../tools/inkchapter-mcp/index.mjs)使用锁定的官方 SDK，经 stdio 协商；客户端发现工具不授予权限。

开启后，一个窗口持有一个 [Broker](../../tools/inkchapter-broker/Program.cs) 子进程，通过父子专用标准流交换消息，退出或 stdin 关闭即结束。每个客户端使用同目录的连接模式子进程。随机管道名仅用于显式路由，绝不按路径、窗口顺序或客户端名称选择。管道限定当前用户 SID、拒绝网络客户端，首实例独占，连接端校验服务程序映像路径。没有 TCP 监听。信任本机 Windows、当前用户安装目录及宿主；不防御已经能在同一账户运行恶意代码的攻击者。

IPC 是逐行 UTF-8 JSON，Broker 在宿主侧添加独立的连接标识。请求至多 4096 字节，回复至多 65536 字节；每窗至多 8 个客户端，每连接每秒至多 16 帧，队列上限 4。MCP 输入上限 64 KiB、嵌套 12 层；同一适配器一次处理一个调用。错误、异常断线、超时均不重放。hello → 一次性 challenge → pair → 本地决定 → 短期 token。每帧带协议和随机 requestId，握手后序号严格递增。会话最多 4096 个请求，挑战自握手起 30 秒，授权后 15 分钟。token 不进入配置、命令行、MCP 返回或审计。

## 工具契约

统一前缀为 `inkchapter_`。调用结果为 JSON 文本，包含 ok、requestId 及 data 或 error（code、message、retryable）。不接收路径。下表的引用为 get_active_document 返回的 id（传作 docId）和 version，均是 32 位十六进制随机值。offset 默认为 0，nextOffset 为空表示结束。

|工具|参数|授权及返回|
|---|---|---|
|get_capabilities|无|配对前仅协议和权限状态；之后列明服务缺席或未授权原因|
|get_active_document|无|触发本地配对；正文授权后返回窗口、文档、版本、显示名、结构状态。dirty 未知时为 null|
|read_document|引用、可选 offset|正文；零基 UTF-16 分片，不切断代理对|
|get_outline|引用、可选 offset|正文及检查；按条分页，parentId 表示层级，line 从 1 起，start 从 0 起|
|read_section|引用、sectionId、可选 offset|正文及检查；先读取大纲，范围到下一同级或上级标题前，offset 相对章节起点|
|get_diagnostics|引用、可选 severity 和 offset|正文及检查、检测模块；error / warning / info，按过滤后条目分页，仅代码、类别和严重程度|

每页最多 100 条；超过 512 Ki UTF-16 单元不在渲染线程建立大纲。编号状态与资源清单标记为不可用。无修改、导出、跨设备或模型调用端点。

## 版本与失败处理

授权绑定 SourceSession 的 renderer、editor、root、key 与 generation。每次读取核验 revision 和完整编辑缓冲区，版本令牌仅引用会话内的精确快照。检测复用权威复检，校验同一事务的编辑器镜像以及复检前后租约；结构可信度独立来自 structuralVerified。检测快照换代不能续读旧页。内容及标题是非可信数据。内存审计仅记录时间、随机会话标识、动作、耗时和结果，关闭即释放。

- HOST_OFFLINE / PROTOCOL_UNSUPPORTED：核实窗口和程序版本。
- AUTH_REQUIRED / PERMISSION_DENIED / DOC_NOT_AUTHORIZED / DOCUMENT_UNBOUND：无授权或绑定证据不足，停止读取。
- CAPABILITY_UNAVAILABLE / STALE_SOURCE / STALE_DIAGNOSTICS：服务缺失或版本不符。刷新引用后从头读。
- INVALID_REQUEST / LIMIT_EXCEEDED / TIMEOUT / CANCELLED / INTERNAL_ERROR：参数、容量、时限、取消或内部故障；不返回堆栈。
