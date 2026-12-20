# 本地开发工具与隔离候选

外部开发者在已获授权的本机 Git 工作区使用自己的终端和编辑器。以下命令需要 Windows、Node.js 24、工程指定的包管理器以及按锁文件准备的受信依赖。它们不提供远程 Shell，也不从正文、扩展说明或普通联通请求取得执行权限。离线开发权限由终端宿主控制；同一系统账户下的程序并未互相隔离。

## 查找实现

在工程根目录运行，参数按顺序传递。脚本的标准输出是带 requestId、capabilityId、version、target、status 的 JSON，正常返回 result，错误返回 code 和非零退出码。直接使用 node scripts/developer.mjs 可避开包管理器额外输出。

~~~sh
pnpm run dev workspace_info
pnpm run dev resolve_capability code.fold.set
pnpm run dev check_compatibility 1.6.7 2.9.0 1.52.0 1.4
pnpm run verify:developer
~~~

workspace_info 返回实际工作区、分支、提交、改动标志、依赖锁摘要、插件及连接程序契约、模块目录和可用命令。resolve_capability 用实时[功能图谱](agent-bridge.md)定位模块、服务、两种装配入口、界面、设置和已登记的测试。没有可用联通路径的操作仍标为 GAP。check_compatibility 依次核对 Typora、社区框架、连接程序和协议的声明版本，不能代替实际宿主运行。找不到工程或客户端无本机权限时，切回授权的本地工作区。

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

## 独立回退

~~~sh
pnpm run dev preview_rollback PROFILE
pnpm run dev rollback_candidate PROFILE REVISION TOKEN
pnpm run dev profile_status PROFILE
pnpm run dev recover PROFILE TOKEN
~~~

回滚使用预览返回的 revision 和 token，只还原前一份已核实的程序，重启后再次核验。若 profile_status 提示中断，先保留现场、确认应用已退出，仅使用 recovery.token 调用 recover。恢复后重新查询状态，不能盲目重放。应用确认失败时保留隔离库和记录，使用[独立安装器](../../scripts/module-manager.mjs)排查。开发工具不回滚文稿，不发布、不推送，不部署到正式用户目录。
