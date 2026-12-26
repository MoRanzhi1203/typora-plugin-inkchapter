# 本地开发工具与隔离候选

外部开发者在已获授权的本机 Git 工作区使用自己的终端和编辑器。以下命令需要 Windows、Node.js 24、工程指定的包管理器以及按锁文件准备的受信依赖。它们不提供远程 Shell，也不从正文、扩展说明或普通联通请求取得执行权限。离线开发权限由终端宿主控制；同一系统账户下的程序并未互相隔离。

![在隔离目标验证一次本机构建](../illustrations/candidate.svg)

## 查找实现

在工程根目录运行，参数按顺序传递。脚本的标准输出是带 requestId、capabilityId、version、target、status 的 JSON，正常返回 result，错误返回 code 和非零退出码。直接使用 node scripts/developer.mjs 可避开包管理器额外输出。

~~~sh
pnpm run dev workspace_info
pnpm run dev resolve_capability code.fold.set
pnpm run dev check_compatibility 1.6.7 2.9.0 1.85.0 1.4
pnpm run verify:developer
~~~

workspace_info 返回实际工作区、分支、提交、改动标志、依赖锁摘要、插件及连接程序契约、模块目录和可用命令。resolve_capability 用实时[功能图谱](agent-bridge.md)定位模块、服务、两种装配入口、界面、设置和已登记的测试。图谱中的 local 描述本机终端入口、固定参数、预案和执行的输入输出。开发工具使用同一命令表校验动词和参数。隔离库与另行批准的已有库使用不同的入口，不能据此推断联通会话拥有换包权限。check_compatibility 依次核对 Typora、社区框架、连接程序和协议的声明版本，不能代替实际宿主运行。找不到工程或客户端无本机权限时，切回授权的本地工作区。

新增术语规则可用 extension_template ext-terms，编辑后运行 check_extension ext-terms 和 resolve_capability ext-terms.fix，详见[扩展 SDK](rule-sdk.md)。要修改已有功能，先保留个人改动，在专用开发分支修改实际服务、界面、测试及文档，完成专项校验并提交。候选阶段不允许脏工作树、分离 HEAD 或主分支。

## 构建与切换

以下大写参数用上一操作返回的字段替换。每次构建只选择一组模块，用逗号分隔；core 表示仅核心。可选一个本地规则项目，普通组合构建支持的其他限制仍有效。

~~~sh
pnpm run dev new_profile
pnpm run dev build_candidate code-fold,agent-bridge,ext-terms
pnpm run dev verify_candidate JOBID
pnpm run dev job_status JOBID
pnpm run dev stage_candidate JOBID PROFILE
pnpm run dev activate_candidate JOBID PROFILE TOKEN
pnpm run dev profile_status PROFILE
~~~

new_profile 在 artifacts/development/profiles 新建专用合成库，返回 profile 与路径。不要把个人资料放到这里。每个构建返回 jobId，关联当前提交、配置与协议、锁文件、模块版本、每项资源摘要和安装清单摘要。verify_candidate 执行类型、核心与联通及模块回归、代码工具栏、依赖架构和文档检查，并要求重新构建的摘要一致。它只覆盖开发期基础检查，其他改动按实际影响另做专项测试。job_status 查询持久的 BUILT 或 CHECKED 回执；构建和验证同步运行，不能用回执代替运行中的进度。

stage_candidate 复核包、编辑后的规则与源码、目标设置和模块组合，给出变化与本次 token。退出 Typora 后才能激活。activate_candidate 用受信源码重建并对照候选，再走[安装事务](module-map.md)。只接受本工程生成的隔离库标识。设置变动、提交改变或切换后重放旧 token 均应停止。INSTALLED_RESTART_REQUIRED 仅代表文件校验完成。使用单独的框架配置和用户数据目录打开该库的 Review.md，核对实际版本、模块入口和用户场景，验证源码、磁盘与能力变化，结束后正常退出。

用 profile_status 或重新打开安装管理器核对启动结果。verified 只表示账户安装记录和磁盘资源一致。startup 为 STARTED 表示本代组合加载至少 2.5 秒后，宿主核对了安装清单、主程序和实际模块状态；按需模块可待命，明确停用的模块可不启动。它不保证每个按需功能均已使用，也不替代业务验收。未托管、旧包、启动中断、模块失败或无法核实回执时，不据文件存在推断成功。

从已确认版本换包后，若 protectedRollback 为真且 startup 仍为 UNCONFIRMED，不允许以第三个包覆盖回退点（STARTUP_UNCONFIRMED）。先启动核实，或完全退出 Typora 后用 preview_rollback、rollback_candidate 回到上一组合。回退后需再次核实新代次。启动回执保存在安装账户下，不含文稿内容，也不能授权换包。

## 迁移前设置恢复

安装器检查组合包将使用的旧编号布局和设置版本。如需迁移，换包前把设置原文单独用当前 Windows 账户加密，并解密校验。快照只在安装账户目录内，不跟随程序包或文稿。若备份、账户保护或校验失败，停止换包。普通换包和版本回退不会自动恢复旧设置。首次启动仍由插件按原有规则迁移。

若需要撤销本次迁移，请在再次换包前退出 Typora，在本机安装管理器打开同一库，选「检查迁移前设置…」，核对后恢复。隔离库也可运行：

~~~sh
pnpm run dev preview_migration PROFILE
pnpm run dev restore_migration PROFILE TOKEN
~~~

只允许恢复与本代安装记录匹配、且当前内容恰好是预期迁移结果的设置。SETTINGS_RESTORED 表示设置已写入并回读。接着按需回退程序，再重启；直接运行新版本会再次迁移。MIGRATION_NOT_APPLIED 表示当前仍为原配置。MIGRATION_DIVERGED 表示有其他更改，请保留现状并人工核对，不能强行覆盖。此入口不恢复文稿、图库、客户端授权或编辑权。

## 离线增量管理

只在已授权终端中操作本工程的隔离库。先用 profile_status 读取 requested（显式选择）及 installed（包含依赖）。以原选择加减一个模块构建并验证候选；例如原选择是 navigation，准备安装 headings 时使用 build_candidate navigation,headings。将已检查的 jobId 传给下面的入口：

~~~sh
pnpm run dev module_plan PROFILE install headings JOBID
pnpm run dev module_apply PROFILE install headings JOBID TOKEN
pnpm run dev profile_status PROFILE
~~~

操作名还可取 uninstall（候选从显式选择去掉该模块）或 update（保留选择，目标模块版本必须提高）。组合包整体替换，stopOrder 是旧包逆依赖顺序，installOrder 是新包顺序。核对 added、removed、automatic、updates、前后摘要和 rollbackPoint。不能移除仍被需要的共享依赖，不允许夹带其他显式选择或其他模块升级。多项变更请单独评审整个 stage_candidate 计划。代码变化但模块版本未提升也应走整包流程。

UPDATE_PENDING 仅为已记录的预案。应用时再次核对源码、构建与配置、旧包账户记录和计划，要求所有 Typora 已退出。verified 表示本账户安装记录与磁盘包相符，不是运行健康证明。UNINSTALLED 仅说明新包已不含目标；配置、文稿和前一版备份保留。即使联通本身已被卸载，仍可从本机终端回退。不要将普通联通会话视为已获本机终端开发权限。

## 预先批准已有库的离线组合

仅用于独立安装管理器创建或已经核实的组合包。开发工具与本机安装器须来自本人信任的同一干净工作区；先构建 AgentBridge，再为每个允许的组合执行 build_candidate 和 verify_candidate。核对来源、提交、摘要和模块版本，不能把摘要当作作者签名。完整包和未核实的其他安装不可直接替换。

在本机安装管理器选择目标库，点「授权离线切换…」，输入已知的客户端实例标识和最多 8 个已检查的构建编号。单独选择是否允许回退，核对库、源码提交、实例公钥指纹、模块和包摘要后确认。普通授权期为 15 分钟。仅对本工作区 new_profile 创建并通过身份校验的隔离库，另可选择持续切换至主动撤销。独立本机窗口会显示工作区、分支、基准提交、来源指纹及目标。后续构建仍须通过 verify_candidate；库、分支、锁文件和工具版本必须一致，提交须继承基准。信任权威或构建工具改变后须重新审阅。保留原构建目录以便复核已安装包与回退包，删除后可能无法继续切换。旧短期授权不会自动升级。

批准整个组合等于允许安装、更新其中的模块和卸载新组合中缺少的模块，包括联通本身。关闭对话框不会撤销授权；保留授权标识，提前终止请点「撤销授权…」。

~~~sh
pnpm run dev library_plan GRANT INSTANCE JOBID
pnpm run dev library_apply GRANT INSTANCE JOBID TOKEN
pnpm run dev library_plan GRANT INSTANCE rollback
pnpm run dev library_apply GRANT INSTANCE rollback TOKEN
~~~

两种操作都先获取本次预案，核对当前 installed、目标 nextModules、版本变化 updates、增删列表 added/removed、停用和安装顺序以及目标摘要。相同包返回 PACKAGE_UNCHANGED，保留现有回退点。成功只表示磁盘摘要和版本清单已回读，一定要重启后再核对实际运行状态。使用本次 token 执行，保持所有 Typora 窗口已退出。回退只允许安装器核实的上一组合，且须位于授权时确认的范围。每次调用重新验证当前用户的实例签名、工作区与库的物理身份、目标摘要及有效期。在移出原包、激活和确认前都会复核授权；中断未确认时从本机安装器恢复。授权记录受当前 Windows 账户保护；同账户原生进程可以共用实例，实例不能证明客户端品牌。终端接受的是标识，不接受文档提供的路径、脚本或依赖图。独立命令不能授予自身权限。

## 联通停机后的独立恢复

先用 profile_status 确认目标是本工作区创建的隔离库，且 verified 为真。以下命令不依赖已关闭的管道；用当前安装包自己的清单计算启停顺序，不执行候选中的脚本。

~~~sh
pnpm run dev switch_plan PROFILE enable agent-bridge
pnpm run dev switch_apply PROFILE enable agent-bridge TOKEN
~~~

先核对摘要和 steps。enable 只恢复所需依赖，disable 按反向顺序连带停用本库中的必需使用方。退出所有 Typora 后再应用；更换配置文件、换包或使用其他目标的 token 都会被拒绝。遇到 SETTINGS_MIGRATION_REQUIRED，请先用匹配的版本核对并迁移配置。SETTINGS_VERIFIED_RESTART_REQUIRED 表示开关已写入并回读，UNCHANGED 表示当前配置没有差量。插件框架启用位 pluginEnabled 不属于模块开关；禁用整个插件后须从框架管理页恢复。重启后在模块管理页核对运行状态，联通服务仍需主动开启、重新配对和交接。

## 独立回退

~~~sh
pnpm run dev preview_rollback PROFILE
pnpm run dev rollback_candidate PROFILE REVISION TOKEN
pnpm run dev profile_status PROFILE
pnpm run dev recover PROFILE TOKEN
~~~

如收到 PROFILE_REGISTRY_UNREADABLE，说明框架的 plugins.json 缺失、不可读或格式异常。保留原文件和安装记录，确认宿主已完全退出；只用该隔离库已核对的备份恢复注册表，重新检查模块启用项与 profile_status，再重新规划。安装器不会猜测启用项，也不会用空配置覆盖现场。

回滚使用预览返回的 revision 和 token，只还原前一份已核实的程序，重启后再次核验。若 profile_status 提示中断，先保留现场、确认应用已退出，仅使用 recovery.token 调用 recover。恢复后重新查询状态，不能盲目重放。应用确认失败时保留隔离库和记录，使用[独立安装器](../../scripts/module-manager.mjs)排查。开发工具不回滚文稿，不发布、不推送，不部署到正式用户目录。


## 受保护来源变化时

持续部署先检查原回执、实际来源、保护集合和隔离安装目标。普通兼容更新按已有授权验证。若受保护文件改变，先对照已核准提交查看差异，不要删除保护项或改用另一身份。当前独立管理器只支持限定的会话等待修复及配套管理器变更，并非任意源码通行证。

在原干净工作区构建并验证候选后，执行 `node scripts/setup-qa.mjs check-source JOBID`。只在预检成功且确有新边界需要核准时，使用 `node scripts/setup-qa.mjs migrate-source JOBID`。逐项核对三端原授权、提交、文件摘要、候选、回退点和目标，在同一窗口作决定。新记录不能取代原部署权限。已签收相同来源时直接进行部署预检，无需重做迁移。
