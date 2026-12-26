# 声明式扩展 SDK：术语检查和单处修正

这是按需构建的本地组合模块。普通包不载入示例。适用于一组明确的中英文用词替换，不做语义判断。词表会进入安装包和恢复点，请只使用适合交给安装目标的数据。开发和安装使用本机受信源码、锁定依赖和支持直接加载项目 TypeScript 的 Node.js 24 环境。

![从术语词表到单处修正](../illustrations/extension.svg)

## 建立示例

在工程根目录运行：

~~~sh
pnpm run extension new ext-terms
pnpm run extension check ext-terms
pnpm run extension build ext-terms
pnpm run extension build ext-terms --bridge
~~~

[生成器](../../scripts/extension.mjs)只在工程的 artifacts/extensions 下新建同名目录，已有目录时停止。开发者可在自己的编辑器中修改以下文件，再次执行 check 和 build。保留需要长期维护的源文件到自己的受控工作区；构建目录不纳入源码版本控制。

- manifest.json：api 为 1，kind 为 terms，id 为 ext- 后接小写字母和最多 39 个小写字母、数字或短横线；name 是显示名，version 为三段数字，configVersion 为 2。
- src/rules.json：1 至 64 行规则组成的数组。每项有 from、to、boundary。词语限 64 个 UTF-16 单元，可使用字母、数字及词间的空格、点、短横线。literal 匹配原文片段，word 要求两侧没有字母、组合标记、数字或下划线。区分大小写，长词优先，命中不重叠。重复来源、替换结果含有规则来源及额外字段均拒绝。版本 1 只有 from 与 to，加载时在副本中补 literal，原文件不改。
- tests/cases.json：数组，每项包含 markdown 与 after。after 按检查顺序列出分别只修正一处所得的完整文本。必须同时有命中和不命中样本。docs/README.md 写明用途、示例、依赖与读写权限。
- dist：每次生成独立候选目录，包含 capabilities.json 与四文件程序包。能力说明来自实际动作工厂，包括输入输出、权限、模块、界面、服务和测试。默认只选择扩展和必要依赖，--bridge 另选联通模块。

## 安装与恢复

仅在获准使用的离线测试库安装。先检查候选及测试；退出 Typora 后，使用[本地安装器](../../scripts/module-manager.mjs)的标准输入 JSON 接口，每次一个请求。不要直接覆盖插件目录。

1. open 指定 config 为目标库的规范 .typora 目录，得到 revision 与 requested。所有动作都带 action 与 config。返回 recovery 时先核对目标和记录，通过 recover 与其 token 恢复，再重新打开。
2. review 带 revision、selected 和 extension。selected 为保留的 requested 加上扩展 id；需要联通时加入 agent-bridge。extension 是 check 结果的 spec 对象。核对依赖、移除项、目标、版本和 extensionDigest。只提交要加入或更新的一个扩展，其他选中扩展沿用现值，最多同时八个。
3. apply 使用相同输入并附上本次预览 token。安装器用工程内的固定入口重建，再核实依赖、规则、已安装资源和设置。对同一选择与工程，比对返回 digest 和候选摘要。重启检查版本、设置页和动作，再使用合成稿核验。若只需暂时停用，在模块管理中关闭开关；再次打开会产生新的注册代次。
4. 修改规则须提高版本。要移除，在 selected 中排除该 id，不传 extension。回滚用新 open 的 revision 调用 reviewRollback，确认摘要和模块组合，再用相同 revision 及预览 token 调用 rollback。只接受核实过的上一安装点；保留当前文稿与配置。详细恢复边界见[模块管理](module-map.md)。

## 操作与协议

独立模式在「墨章 → 术语一致性」检查普通段落，例如“关于人工智慧。”会给出“人工智能”。核对行列和前后词，点击「修正此处」。用原生撤销恢复；保存单独进行。不会批量改写标题、题注、代码、公式或含链接等标记的行。整篇只有命中词时不允许整稿替换。正文最多 524288 个 UTF-16 单元，命中最多 4096 处，超限时停止。

联通模式先取得当前文档引用，经 inkchapter_list_actions 获取动作及 generation，再用 inkchapter_invoke_action 传入 docId、version、generation、schemaVersion、capabilityId 和 input。

- ext-terms.check 需要文档检查权限。初次 input 为 {}，后续传入 offset（上页 next）与 snapshot。行列从 1 起算，列按 UTF-16 单元计算。
- ext-terms.fix 只接收单个 match，需正文写入授权，返回修改预案。由原有逐次审批或主动交接后的连续执行流程提交；不接受客户端传入补丁。输入状态不明、失去编辑权、停用、换稿、规则或版本变化时停止，重新获取状态。写入回读失败时先核对文稿，避免重复写入。

[声明校验](../../src/core/rule-extension.ts)限定 API、核心 ABI 与正文保护依赖。[模块入口](../../src/modules/rule-extension.ts)用同一 ModuleScope 的 expose 和 own 成对登记和释放动作与界面。[检查及修正规划](../../src/modules/rule-actions.ts)共用正文边界和精确事务，不提供外部脚本、正则、文件路径或安装钩子。需要新代码时在授权源码工作区按正常开发和构建流程评审；类型和清单不能隔离同进程代码。构建前核对依赖来源和安装脚本，不从词表执行任何命令。
