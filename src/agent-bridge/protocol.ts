/** Shared, closed schemas. No host, SDK or platform imports. */
export const protocol = '1.4'
export const connectorVersion = '1.85.0'
export function connectorLine(version: unknown) {
  return typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) ? version.slice(0,version.lastIndexOf('.')) : undefined
}
export const frameLimit = 65536
export const leaseRetryMs = 1200
export const idPattern = /^[a-f0-9]{32}$/
export type Patch = { start: number; end: number; before: string; after: string }
export const permissions = {
  dispatch: '接收墨章任务',
  sendPeer: '允许将本稿范围和补充要求交给本窗口另行获准接收的客户端（可能发送全文，名称为自报）',
  receivePeer: '允许接受本窗口其他获准客户端派发的本稿任务（另勾接收墨章任务；对方可查进度、取消，不可读取答复）',
  recoveryExport: '预先允许将本稿所选恢复内容导出到文稿同目录（须选连续修改，含历史读取，可能扩大可见范围，不覆盖）',
  recoveryDelete: '预先允许永久删除本稿指定的已解决恢复记录（须选连续修改，含历史读取，不可撤销）',
  recoveryResolve: '预先允许恢复、保留或合并本稿版本（含历史读取，需连续修改和交接，可能替换正文，不含保存）',
  recoveryRead: '查看当前稿件此路径下的历史恢复版本、同步基线和磁盘内容（含已删除的旧正文）',
  indentRead: '查看本稿可调整的正文段落及其缩进状态',
  indentWrite: '更改本稿指定段落的缩进记录（含查看，须选连续修改并交接）',
  closeTabs: '关闭本窗口全部已保存的 Markdown 标签（先预览数量；执行后断开，须选连续修改）',
  fileReveal: '定位当前稿件（文件树或 Windows 资源管理器，可能切换焦点，须选连续修改）',
  documentOpen: '打开同目录 Markdown（须原稿已保存，或另选另存权限后仅切到刚验证的同文副本；切换后断开）',
  documentCreate: '在本稿目录新建空白 Markdown（连续修改，禁止覆盖，不切稿）',
  documentSaveAs: '同目录另存当前正文（禁止覆盖；另选打开权限时可切换至已核验副本）',
  lockRead: '查看本稿编辑锁（不影响磁盘权限）',
  lockControl: '允许锁定或解锁本稿（含查看，需选择连续修改；已锁稿只能单独交接解锁权，变更后收回）',
  printRead: '查看下一次、本稿及全局 PDF 和 PNG 导出版式',
  printWrite: '允许设置本稿或下一次 PDF / PNG 导出版式（含查看，须连续修改并交接）',
  printManage: '允许设置全部稿件的默认 PDF / PNG 版式以及本稿和下一次版式（含查看，须连续修改并交接）',
  typographyRead: '查看当前稿件、所在文件夹、全局排版和排版模板',
  typographyWrite: '修改当前稿件排版和导出样式（含查看排版和模板，须选连续修改并交接）',
  typographyManage: '管理本稿、所在文件夹、全局排版，创建或删除共享排版模板（含查看，须选连续修改并交接）',
  filePath: '读取当前稿件的完整路径和文件树相对路径（可能含账户名和目录名）',
  fileTransferStatus: '查看本窗口文件拖放通道、适配器状态和累计计数（所有稿件合计，不含路径）',
  hostRead: '查看当前 Typora 配置的更新偏好和墨章恢复记录（所有文档库共用）',
  hostWrite: '允许屏蔽或恢复全部库的 Typora 启动提醒和后台自动检查（含查看，须选连续修改并交接）',
  hostCheck: '允许手动联网检查 Typora 更新（含查看，可能弹窗，须选连续修改并交接）',
  runtimeRead: '查看当前稿件的插件状态和脱敏运行时诊断（不含正文和路径）',
  runtimeClear: '允许清空当前稿件的内存运行时诊断（含查看，不可撤销）',
  recordsRead: '读取本连接的联通记录和已结束任务结果（任务结果另需接收任务）',
  recordsClear: '允许清空本连接的联通记录和已结束任务结果（含读取，不可撤销）',
  workflowExport: '工作流连续导出到本稿目录（编号副本同目录，排版文件另建子目录，排版可能加载图片，不覆盖）',
  repositoryCheck: '检查选定 GitHub 仓库的连接、凭据状态、分支、目录和可见性（发送网络请求）',
  repositoryList: '列出选定 GitHub 仓库下的图片和 Markdown 路径及大小（含连接检查）',
  webDownload: '下载本稿中来自指定网站的图片到已选目录并登记图库（预案即联网，需交接后写入）',
  webLocalize: '把选中的网站图片引用替换为相对路径（需网站下载与交接）',
  imageLocalize: '下载已授权的稿件 GitHub 图片并用相对路径替换选中的引用（需图片下载与交接）',
  imageDownload: '在另选的本机目录保存已授权读取的 GitHub 图片并登记图库（需交接）',
  imageUpload: '将授权来源目录的图片上传到另选仓库并登记图库（含目录查询与同名内容比对，需交接）',
  repositoryCreate: '向另选的 GitHub 目录新建文件（当前完整 Markdown 或稿件图片，含资源与目录查询，需交接）',
  repositoryUpdate: '覆盖另选的 GitHub 非根目录直属文档或图片（当前完整 Markdown 或稿件图片，含资源与目录查询，需交接）',
  repositoryShare: '在另选的 GitHub 目标目录连续新建分享清单（含目录查询、跨仓链接，需交接）',
  repositoryRead: '读取选定目录的图片和 Markdown 文件内容（含私有文件和目录查询）',
  imageDocument: '查看当前图片策略并修改本文档的图片配置覆盖（需连续修改）',
  imageFolder: '查看当前图片策略并修改所在文件夹的图片配置覆盖（影响其他文档，需连续修改）',
  imageGlobal: '查看并修改本库的全局图片策略、缓存及任务限额（影响其他稿件，需连续修改）',
  imageInitialize: '在授权图库目录创建墨章标记或新建一级子目录，并启用全局图片管理',
  imageAdopt: '允许在已有其他文件且未标记的授权目录初始化图库（保留原文件）',
  imageLocations: '允许全局图片策略切换本机授权目录、图库模式或恢复默认目录（不搬移文件）',
  imageAutomation: '允许上述配置更改自动传输、存储、引用和远端选择（可能影响后续上传或下载）',
  libraryStats: '读取图库四视图统计、路径状态、缓存限额和图片策略来源（含相对资源目录，不含绝对路径及凭据）',
  sourceImages: '读取来源目录直属图片的文件名与原始内容（不含子目录）',
  copyImages: '复制稿件中图片信息、内嵌 Markdown、已渲染像素或本地与内嵌原图（本地限稿件目录内）',
  libraryRead: '查看已配置本地图库的文件名、大小、收录状态并校验内容摘要',
  libraryIndex: '将已校验的本地图片收录到索引（含查看文件名，需连续修改，保留原文件）',
  imageCancel: '取消本窗口独立模式的待上传图片、下载或转换（包括用户启动的任务；需交接，已发送的请求无法撤回）',
  markdownCopy: '在单独授权的两个目录间复制 Markdown 文件（保留来源，拒绝覆盖，需交接）',
  profileManage: '列出、创建、修改及选择指定仓库的本机配置，修改时关闭上传服务和自动上传（需交接）',
  profileClear: '清除指定仓库的本机配置（须另选仓库配置管理；保留安全存储的凭据）',
  uploaderSwitch: '切换所有库共用的 Typora 原生上传器至当前墨章，或恢复本连接备份（以后使用上传按钮可能联网，需交接）',
  projectMigrate: '复制工程图片并改写已关闭的 Markdown（保留原图和备份，需交接）',
  projectRollback: '恢复本次连接迁移前的正文和原图，删除本次创建的副本（需交接）',
  projectCleanup: '永久删除本次迁移后不再引用的旧图（需交接）',
  packageExport: '扫描授权项目并新建本稿图片分享包（保留远程链接，需交接）',
  packageReceive: '读取授权的分享包并接收到新建子目录（不联网，需交接）',
  offlinePin: '固定已保存稿件的离线图片并新建清单（仅配置的离线目录；需交接）',
  offlineRefresh: '允许更新当前稿件已有的离线清单（需固定权限）',
  offlineCopy: '在授权目录内新建离线工作副本（可读取当前稿件已固定的图片；需交接）',
  imageShare: '在稿件目录新建含全部编号和内嵌图片的 Markdown 分享副本（仅读取稿件目录内或内嵌图片，需交接）',
  imagePlace: '从已授权图片来源目录插入或替换本稿图片（含引用查询，需交接；绝对路径另需文件路径授权）',
  imageConvert: '连续转换选中的本稿图片（含读取引用、内嵌、相对路径、同目录提取和迁移；绝对路径另需文件路径授权）',
  workflowImages: '工作流连续转换本稿目录内图片（内嵌、相对路径、提取至本稿目录，不覆盖）',
  workflowRun: '查看和运行本库工作流（各步骤仍需对应授权）',
  workflowManage: '管理并运行本库工作流（须选连续修改）',
  formatDelete: '允许删除未引用的自定义编号格式或重置格式库（须同时允许修改设置并交接）',
  configRead: '查看本库界面、目录、检测、标题格式库、标题、题注和公式编号设置及配置模板',
  configWrite: '查看并修改本库模板、标题格式库、题注和公式编号及本库和本文标题编号、界面、目录和检测设置（须选连续修改）',
  documentHistory: '撤销或重做本次交接内此连接的正文修改（须选连续修改，不回退磁盘和资源）',
  replaceDocument: '允许显式替换整篇正文（需允许提案或连续修改；不含保存）',
  documentProperties: '修改当前文稿的标题、检查、题注和公式属性（仅编辑缓冲区，须选连续修改）',
  headingOwnership: '核对并修复本稿全部标题编号归属记录（不修改正文，需允许提案或连续修改）',
  captionNames: '查看并更改本稿表名与代码名（写入题注文件，需允许提案或连续修改）',
  viewControl: '控制当前文档视图（章节和图片定位、代码折展、诊断面板和定位、大纲编号同步与整树或单节折展，须选连续修改）',
  moduleInspect: '查看模块、依赖及启停影响（只读）',
  moduleDisconnect: '允许关闭本库联通模块（另需勾选管理已装模块，将中断连接，须在本机恢复）',
  moduleManage: '管理本库已装业务模块（含连带启停、重载、保存开关；须选连续修改）',
  export: '导出文件', resources: '当前稿件图片', gallery: '图库与远端目录', transfer: '传输图片',
  migrate: '转换和迁移引用', remoteWrite: 'GitHub 新建文件', share: '发布分享清单',
}
export type Permission = keyof typeof permissions
export const nativeFormats = ['docx', 'pdf', 'png', 'html'] as const
export type NativeFormat = typeof nativeFormats[number]
export const numberedFormats = ['heading-md', 'object-md'] as const
export type NumberedFormat = typeof numberedFormats[number]
export const formats = [...nativeFormats, ...numberedFormats] as const
export function numberedFormat(id: string): NumberedFormat | undefined {
  return id === 'heading.export' ? 'heading-md' : id === 'object.export' ? 'object-md' : undefined
}
export function isNumbered(format: unknown): format is NumberedFormat {
  return numberedFormats.some(f => f === format)
}
export type Format = typeof formats[number]
export const transfers = ['embed', 'extract', 'relative', 'absolute', 'migrate', 'upload', 'download'] as const
// Saving a copy is limited to the handed-off document conversion tool.
export type Transfer = typeof transfers[number] | 'save'
export type Args = { docId?: string; version?: string; offset?: number; sectionId?: string; severity?: string
  capabilityId?: string; schemaVersion?: number; generation?: number; input?: Record<string, unknown>
  index?: number; targetId?: string; dispatchId?: string; purpose?: typeof dispatchPurposes[number]; note?: string
  workerId?: string; assignmentId?: string; outcome?: 'completed' | 'failed' | 'blocked' | 'cancelled'; result?: string
  resourceId?:string; role?: string; target?: string; conflict?: 'reject'; unsaved?: 'reject'|'verified-copy'; copyPlanId?:string
  recoveryId?: string; recoveryVersion?: string; left?: string; right?: string; pageId?: string
  requested?: { permission: Permission }[]
  receiptId?: string; recordsVersion?: string
  commandId?: string; ownerEpoch?: string; candidateHash?: string
  method?: string; name?: string; definition?: Record<string,unknown>
  branch?:string; directory?:string
  formatId?: string; slot?: number; formatOffset?: number; configVersion?: string; settings?: Record<string,unknown>; operation?: 'batch' | 'undo' | 'numbering' | 'format'
  moduleId?: string; intent?: 'enable' | 'disable' | 'reload'; planId?: string
  chunk?: string; totalLength?: number; overwrite?: 'current-buffer'
  proposalId?: string; changes?: Patch[]; summary?: string; code?: string; mode?: 'allSafe' | 'safeBatch'
  diagnostics?: { diagnosticId: string; intent?: 'explicit'; name?: string; language?: string }[]
  format?: Format; taskId?: string; clientId?: string; action?: Transfer; scope?: 'library' | 'github'; targets?: { resourceId: string }[] }
interface Field { type: string; pattern?: string; minimum?: number; maximum?: number; enum?: string[]; maxLength?: number
  additionalProperties?: boolean; minItems?: number; maxItems?: number; items?: Shape }
interface Shape { type: 'object'; properties: Record<string, Field>; required: string[]; additionalProperties: false }
function schema(properties: Record<string, Field>, required = Object.keys(properties)): Shape {
  return { type: 'object', properties, required, additionalProperties: false }
}
const id = { type: 'string', pattern: idPattern.source }
const offset = { type: 'integer', minimum: 0, maximum: 0x7fffffff }
const ref = { docId: id, version: id }
const cursor = { ...ref, offset }
const required = ['docId', 'version']
const recipeName = { type: 'string', pattern: '^[a-z][a-z0-9-]{0,39}$' }
const operation = schema({ proposalId: id })
// Intent creation can be bound to a claimed assignment without changing ordinary calls.
const assigned = { assignmentId: id, workerId: id }
const text = { type: 'string', maxLength: 2400 }
export const edits = {
  inkchapter_propose_edits: schema({ ...ref, ...assigned, summary: { type: 'string', maxLength: 160 }, changes: {
    type: 'array', minItems: 1, maxItems: 24, items: schema({ start: offset, end: offset, before: text, after: text }),
  } }, [...required, 'changes']),
  inkchapter_propose_replacement: schema({ ...cursor, proposalId:id, chunk:{ type:'string',maxLength:2800 },
    totalLength:{ type:'integer',minimum:1,maximum:524288 },overwrite:{ type:'string',enum:['current-buffer'] } },
    [...required,'offset','chunk','totalLength','overwrite']),
  inkchapter_preview_edits: schema({ proposalId: id, offset }, ['proposalId']),
  inkchapter_propose_diagnostic_fixes: schema({ ...ref, ...assigned, code: { type: 'string', pattern: '^[A-Z0-9_]{1,100}$' },
    mode: { type: 'string', enum: ['allSafe','safeBatch'] },
    diagnostics: { type: 'array', minItems: 1, maxItems: 24, items: schema({ diagnosticId: id,
      intent: { type: 'string', enum: ['explicit'] }, name: { type: 'string', maxLength: 200 },
      language: { type:'string', pattern:'^[A-Za-z0-9_+#.-]{1,32}$' } }, ['diagnosticId']) } }, required),
  inkchapter_request_apply: operation,
  inkchapter_get_operation_status: operation,
  inkchapter_cancel_operation: operation,
}
const job = schema({ taskId: id })
const action = { ...ref, clientId: id }
const placement = { ...action,resourceId:id,target:{ type:'string',enum:['relative','absolute','inline'] } }
const uploadSource = { ...action,target:{ type:'string',enum:['markdown','image'] },
  targets:{ type:'array',minItems:1,maxItems:1,items:schema({ resourceId:id }) } }
const downloadSelection = { type:'array',minItems:1,maxItems:24,items:schema({ resourceId:id }) }
const downloadRequest = schema({ ...action,target:{ type:'string',enum:['authorized','document'] },targets:downloadSelection })
const verifiedExecution = schema({ ...action,ownerEpoch:id,planId:id,candidateHash:{ type:'string',pattern:'^[a-f0-9]{64}$' } })
export const tasks = {
  inkchapter_export_document: schema({ ...action, ...assigned, ownerEpoch:id,conflict:{type:'string',enum:['reject']},format: { type: 'string', enum: [...formats] } }, [...required, 'clientId', 'format']),
  inkchapter_inspect_resources: schema(cursor, required),
  inkchapter_list_image_sources: schema(action),
  inkchapter_read_image_source: schema({ ...action,resourceId:id }),
  inkchapter_copy_image: schema({ ...action,resourceId:id,method:{ type:'string',enum:['original','info','rendered','inline-markdown'] } }),
  inkchapter_query_gallery: schema({ ...action, scope: { type: 'string', enum: ['library','github'] } }),
  inkchapter_propose_resource_transfer: schema({ ...action, ...assigned, action: { type: 'string', enum: [...transfers] },
    targets: { type: 'array', minItems: 1, maxItems: 24, items: schema({ resourceId: id }) } }, [...required, 'clientId', 'action', 'targets']),
  inkchapter_apply_resource_transfer: job,
  inkchapter_plan_inline_share: schema({ ...action,name:{ type:'string',maxLength:160 } }),
  inkchapter_create_inline_share: verifiedExecution,
  inkchapter_plan_image_insert: schema({ ...placement,index:offset,name:{ type:'string',maxLength:120 } }),
  inkchapter_plan_image_replace: schema({ ...placement,targets:{ type:'array',minItems:1,maxItems:1,items:schema({ resourceId:id }) } }),
  inkchapter_execute_image_placement: verifiedExecution,
  inkchapter_plan_image_conversion: schema({ ...action,action:{ type:'string',enum:['embed','extract','relative','absolute','migrate','save'] },
    target:{ type:'string',enum:['document-directory'] },conflict:{ type:'string',enum:['reject'] },
    targets:{ type:'array',minItems:1,maxItems:24,items:schema({ resourceId:id }) } }),
  inkchapter_execute_image_conversion: schema({ taskId:id,ownerEpoch:id }),
  inkchapter_plan_image_download: downloadRequest,
  inkchapter_execute_image_download: verifiedExecution,
  inkchapter_plan_document_image_download: downloadRequest,
  inkchapter_execute_document_image_download: verifiedExecution,
  inkchapter_plan_image_localization: schema({ ...action,targets:downloadSelection }),
  inkchapter_execute_image_localization: verifiedExecution,
  inkchapter_plan_web_image_download: downloadRequest,
  inkchapter_execute_web_image_download: verifiedExecution,
  inkchapter_plan_web_image_localization: schema({ ...action,targets:downloadSelection }),
  inkchapter_execute_web_image_localization: verifiedExecution,
  inkchapter_plan_batch_image_download: schema({ ...action,offset,target:{ type:'string',enum:['authorized','document'] } }),
  inkchapter_execute_batch_image_download: verifiedExecution,
  inkchapter_plan_image_upload: schema({ ...action,resourceId:id,slot:{ type:'integer',minimum:0,maximum:11 },method:{ type:'string',enum:['new','reuse-identical'] } }),
  inkchapter_execute_image_upload: verifiedExecution,
  inkchapter_plan_batch_image_upload: schema({ ...action,offset,slot:{ type:'integer',minimum:0,maximum:11 },method:{ type:'string',enum:['new','reuse-identical'] } }),
  inkchapter_execute_batch_image_upload: verifiedExecution,
  inkchapter_plan_dual_links: schema({ ...action,offset,slot:{ type:'integer',minimum:0,maximum:11 } }),
  inkchapter_execute_dual_links: verifiedExecution,
  inkchapter_plan_offline_pin: schema(action),
  inkchapter_execute_offline_pin: verifiedExecution,
  inkchapter_plan_offline_copy: schema({ ...action,name:{ type:'string',maxLength:96 } }),
  inkchapter_execute_offline_copy: verifiedExecution,
  inkchapter_plan_markdown_copy: schema({ ...action,name:{type:'string',maxLength:160},conflict:{type:'string',enum:['reject']} }),
  inkchapter_execute_markdown_copy: verifiedExecution,
  inkchapter_inspect_remote_profile: schema(action),
  inkchapter_plan_remote_profile: schema({ ...action,slot:{type:'integer',minimum:0,maximum:11},method:{type:'string',enum:['create','save','select','clear']},
    branch:{type:'string',maxLength:255},directory:{type:'string',maxLength:512} },[...required,'clientId','slot','method']),
  inkchapter_execute_remote_profile: verifiedExecution,
  inkchapter_plan_uploader: schema({ ...action,method:{ type:'string',enum:['select','restore'] } }),
  inkchapter_execute_uploader: verifiedExecution,
  inkchapter_plan_project_migrate: schema({ ...action,method:{ type:'string',enum:['referenced','all'] } }),
  inkchapter_execute_project_migrate: verifiedExecution,
  inkchapter_plan_project_rollback: schema({ ...action,resourceId:id }),
  inkchapter_execute_project_rollback: verifiedExecution,
  inkchapter_plan_project_cleanup: schema({ ...action,resourceId:id }),
  inkchapter_execute_project_cleanup: verifiedExecution,
  inkchapter_plan_image_package: schema({ ...action,name:{ type:'string',maxLength:96 },method:{ type:'string',enum:['folder','zip'] } }),
  inkchapter_export_image_package: verifiedExecution,
  inkchapter_plan_image_receive: schema({ ...action,name:{ type:'string',maxLength:96 } }),
  inkchapter_receive_image_package: verifiedExecution,
  inkchapter_plan_repository_create: schema({ ...uploadSource,slot:{ type:'integer',minimum:0,maximum:11 },name:{ type:'string',maxLength:120 } },
    [...required,'clientId','target','slot','name']),
  inkchapter_create_repository_file: verifiedExecution,
  inkchapter_plan_repository_update: schema({ ...uploadSource,resourceId:id },[...required,'clientId','target','resourceId']),
  inkchapter_update_repository_file: verifiedExecution,
  inkchapter_plan_repository_share: schema({ ...action,slot:{ type:'integer',minimum:0,maximum:11 },
    targets:{ type:'array',minItems:1,maxItems:64,items:schema({ resourceId:id }) } }),
  inkchapter_publish_repository_share: schema({ ...action,ownerEpoch:id,planId:id,candidateHash:{ type:'string',pattern:'^[a-f0-9]{64}$' } }),
  inkchapter_list_repositories: schema(action),
  inkchapter_check_repository: schema({ ...action,slot:{ type:'integer',minimum:0,maximum:11 } }),
  inkchapter_list_repository: schema({ ...action,slot:{ type:'integer',minimum:0,maximum:11 } }),
  inkchapter_read_repository_file: schema({ ...action,resourceId:id }),
  inkchapter_plan_image_scope: schema({ ...action,target:{ type:'string',enum:['document','folder','global'] },
    method:{ type:'string',enum:['patch','clear','switch','initialize'] },settings:{ type:'object',additionalProperties:true } }),
  inkchapter_apply_image_scope: schema({ ...action,target:{ type:'string',enum:['document','folder','global'] },ownerEpoch:id,planId:id }),
  inkchapter_inspect_image_storage: schema({ ...action,method:{ type:'string',enum:['summary','usage','effective'] } }),
  inkchapter_list_library: schema(action),
  inkchapter_verify_library: schema({ ...action,resourceId:id }),
  inkchapter_index_library: schema({ ...action,resourceId:id,planId:id,ownerEpoch:id }),
  inkchapter_create_share_manifest: schema(action),
  inkchapter_inspect_window_images: schema(action),
  inkchapter_cancel_window_images: schema({ ...action,method:{ type:'string',enum:['upload','download','conversion'] },resourceId:id,ownerEpoch:id }),
  inkchapter_get_task_status: schema({ taskId: id, offset }, ['taskId']),
  inkchapter_cancel_task: job,
}
export type TaskTool = keyof typeof tasks
/** New task contracts with an edit epoch must check native IME state before even accepting the request. */
export function taskNeedsInputCheck(tool:unknown) {
  return typeof tool === 'string' && Object.prototype.hasOwnProperty.call(tasks,tool) &&
    Object.prototype.hasOwnProperty.call(tasks[tool as TaskTool].properties,'ownerEpoch')
}
export function permitted(permissions: readonly Permission[], service: { formats(): Format[]; actions(): Transfer[]; gallery(): string[]; share(): boolean;windowImages?:unknown;inlineShare?():unknown;placement?():unknown;storage?():unknown;policy?():unknown;repositories?():unknown;navigationFiles?():unknown;profiles?():unknown;uploader?():unknown;project?():unknown;protectedDocument?(file:string):boolean }, dynamic = false) {
  const has = (p: Permission) => permissions.includes(p)
  const formats = has('export') ? service.formats().filter(f => !dynamic || !isNumbered(f)) : []
  const actions = !has('resources') ? [] : service.actions().filter(a => a === 'upload' ? has('transfer') && has('remoteWrite') :
    a === 'download' ? has('transfer') : a !== 'save' && has('migrate'))
  const gallery = has('gallery') ? service.gallery() : []
  const place = has('imagePlace') && has('sourceImages') && !!service.placement?.()
  const conversions = has('imageConvert') ? service.actions().filter(a => a !== 'download' && a !== 'upload' &&
    (a !== 'absolute' || has('filePath'))) : undefined
  const local = has('libraryRead') && service.gallery().includes('library')
  const imageScopes = (has('imageDocument') || has('imageFolder') || has('imageGlobal')) && service.policy?.()
    ? { document:has('imageDocument'),folder:has('imageFolder'),global:has('imageGlobal'),locations:has('imageLocations'),initialize:has('imageInitialize'),adopt:has('imageAdopt'),automation:has('imageAutomation') } : undefined
  const projects = (has('projectMigrate') || has('projectRollback') || has('projectCleanup')) && !!service.project?.() && !!service.protectedDocument
  const packages = (has('packageExport') || has('packageReceive')) && !!service.repositories?.() && !!service.policy?.()
  const offline = (has('offlinePin') || has('offlineCopy')) && !!service.repositories?.() && !!service.policy?.()
  const webDownload = has('webDownload') && !!service.repositories?.() && !!service.policy?.()
  const download = has('imageDownload') && has('repositoryRead') && !!service.policy?.()
  const repositories = has('repositoryCheck') && service.repositories?.()
    ? { list:has('repositoryList'),read:has('repositoryRead'),share:has('repositoryShare'),download,localize:download && has('imageLocalize') && !!service.placement?.(),upload:has('imageUpload') && has('sourceImages') && !!service.policy?.(),create:has('repositoryCreate'),update:has('repositoryUpdate') } : undefined
  return { formats, actions, gallery, ...(has('markdownCopy') && !!service.navigationFiles?.() && !!service.protectedDocument && { markdownCopy:true }), ...(has('profileManage') && !!service.profiles?.() && { profiles:{ clear:has('profileClear') } }), ...(has('uploaderSwitch') && !!service.uploader?.() && { uploader:true }), ...(projects && { projects:{ migrate:has('projectMigrate'),rollback:has('projectRollback'),cleanup:has('projectCleanup') } }), ...(packages && { packages:{ export:has('packageExport'),receive:has('packageReceive') } }), ...(offline && { offline:{ pin:has('offlinePin'),copy:has('offlineCopy'),refresh:has('offlineRefresh') } }), ...(webDownload && { webDownload:true,webLocalize:has('webLocalize') && !!service.placement?.() }), ...(has('imageCancel') && !!service.windowImages && { windowImages:true }), ...(has('imageShare') && !!service.inlineShare?.() && { inlineShare:true }), ...(place && { placement:{ absolute:has('filePath') } }), ...(has('sourceImages') && { sourceImages:true }), ...(has('copyImages') && { copyImages:true }), ...(repositories && { repositories }), ...(imageScopes && { imageScopes }), ...(has('libraryStats') && service.storage?.() ? { libraryStats:true } : {}), ...(local && { libraryRead:true,libraryIndex:has('libraryIndex') }), ...(conversions && { conversions }), inspect: webDownload || !!repositories?.download || place || has('resources') || has('copyImages') || has('imageConvert') || !!repositories?.create || !!repositories?.update, share: has('share') && has('gallery') && has('remoteWrite') && service.share() }
}
export function supports(tool: TaskTool, access: ReturnType<typeof permitted>) {
  switch (tool) {
    case 'inkchapter_plan_batch_image_download': case 'inkchapter_execute_batch_image_download': return !!access.webDownload || !!access.repositories?.download
    case 'inkchapter_plan_web_image_download': case 'inkchapter_execute_web_image_download': return !!access.webDownload
    case 'inkchapter_plan_web_image_localization': case 'inkchapter_execute_web_image_localization': return !!access.webLocalize
    case 'inkchapter_plan_image_localization': case 'inkchapter_execute_image_localization': return !!access.repositories?.localize
    case 'inkchapter_plan_document_image_download': case 'inkchapter_execute_document_image_download':
    case 'inkchapter_plan_image_download': case 'inkchapter_execute_image_download': return !!access.repositories?.download
    case 'inkchapter_plan_markdown_copy': case 'inkchapter_execute_markdown_copy': return !!access.markdownCopy
    case 'inkchapter_inspect_remote_profile': case 'inkchapter_plan_remote_profile': case 'inkchapter_execute_remote_profile': return !!access.profiles
    case 'inkchapter_plan_uploader': case 'inkchapter_execute_uploader': return !!access.uploader
    case 'inkchapter_plan_project_migrate': case 'inkchapter_execute_project_migrate': return !!access.projects?.migrate
    case 'inkchapter_plan_project_rollback': case 'inkchapter_execute_project_rollback': return !!access.projects?.rollback
    case 'inkchapter_plan_project_cleanup': case 'inkchapter_execute_project_cleanup': return !!access.projects?.cleanup
    case 'inkchapter_plan_image_package': case 'inkchapter_export_image_package': return !!access.packages?.export
    case 'inkchapter_plan_image_receive': case 'inkchapter_receive_image_package': return !!access.packages?.receive
    case 'inkchapter_plan_offline_pin': case 'inkchapter_execute_offline_pin': return !!access.offline?.pin
    case 'inkchapter_plan_offline_copy': case 'inkchapter_execute_offline_copy': return !!access.offline?.copy
    case 'inkchapter_plan_dual_links': case 'inkchapter_execute_dual_links': return !!access.repositories?.upload && !!access.repositories.download
    case 'inkchapter_plan_batch_image_upload': case 'inkchapter_execute_batch_image_upload':
    case 'inkchapter_plan_image_upload': case 'inkchapter_execute_image_upload': return !!access.repositories?.upload
    case 'inkchapter_plan_repository_create': case 'inkchapter_create_repository_file': return !!access.repositories?.create
    case 'inkchapter_plan_repository_update': case 'inkchapter_update_repository_file': return !!access.repositories?.update
    case 'inkchapter_plan_repository_share': case 'inkchapter_publish_repository_share': return !!access.repositories?.share
    case 'inkchapter_list_repositories': case 'inkchapter_check_repository': return !!access.repositories
    case 'inkchapter_list_repository': return !!access.repositories?.list
    case 'inkchapter_read_repository_file': return !!access.repositories?.read
    case 'inkchapter_plan_image_scope': case 'inkchapter_apply_image_scope': return !!access.imageScopes
    case 'inkchapter_inspect_image_storage': return !!access.libraryStats
    case 'inkchapter_list_library': case 'inkchapter_verify_library': return !!access.libraryRead
    case 'inkchapter_index_library': return !!access.libraryIndex
    case 'inkchapter_plan_inline_share': case 'inkchapter_create_inline_share': return !!access.inlineShare
    case 'inkchapter_plan_image_insert': case 'inkchapter_plan_image_replace': case 'inkchapter_execute_image_placement': return !!access.placement
    case 'inkchapter_plan_image_conversion': case 'inkchapter_execute_image_conversion': return !!access.conversions?.length
    case 'inkchapter_list_image_sources': case 'inkchapter_read_image_source': return !!access.sourceImages
    case 'inkchapter_copy_image': return !!access.copyImages
    case 'inkchapter_inspect_resources': return access.inspect
    case 'inkchapter_export_document': return !!access.formats.length
    case 'inkchapter_query_gallery': return !!access.gallery.length
    case 'inkchapter_propose_resource_transfer': case 'inkchapter_apply_resource_transfer': return !!access.actions.length
    case 'inkchapter_inspect_window_images': case 'inkchapter_cancel_window_images': return !!access.windowImages
    case 'inkchapter_create_share_manifest': return access.share
    default: return true
  }
}

const worker = { workerId: id }
const assignment = { ...worker, assignmentId: id }
export const collaboration = {
  inkchapter_wait_for_assignment: schema(worker),
  inkchapter_get_assignment: schema({ ...assignment, offset }, ['workerId', 'assignmentId']),
  inkchapter_report_assignment: schema({ ...assignment, outcome: { type: 'string', enum: ['completed','failed','blocked','cancelled'] },
    result: { type: 'string', maxLength: 2400 } }),
}
export type CollaborationTool = keyof typeof collaboration
const recoverySource = { type:'string', enum:['local','base','disk','before','result'] }
// Connector-owned tools never enter a renderer, even on an authorized pipe.
export const connectorTools = {
  inkchapter_list_windows:{ id:'window.list',inputSchema:schema({}) },
  inkchapter_select_window:{ id:'window.select',inputSchema:schema({ windowId:id }) },
} as const
export function validConnector(name:string,args:unknown) {
  return Object.hasOwn(connectorTools,name) && matches(connectorTools[name as keyof typeof connectorTools].inputSchema,args)
}
export const dispatchPurposes = ['document','selection','section','structure','diagnostics','polish','resources','delivery'] as const
export const definitions = {
  inkchapter_get_capabilities: schema({ requested: { type:'array',minItems:1,maxItems:Object.keys(permissions).length,
    items:schema({ permission:{ type:'string',enum:Object.keys(permissions) } }) } },[]),
  inkchapter_get_active_document: schema({}),
  inkchapter_read_document: schema(cursor, required),
  inkchapter_get_outline: schema(cursor, required),
  inkchapter_read_section: schema({ ...cursor, sectionId: id }, [...required, 'sectionId']),
  inkchapter_get_diagnostics: schema({ ...cursor, severity: { type: 'string', enum: ['error','warning','info'] } }, required),
  ...edits, ...tasks, ...collaboration,
  inkchapter_list_actions: schema({ ...cursor, generation: offset }, required),
  inkchapter_invoke_action: schema({ ...ref, generation: offset, schemaVersion: offset,
    capabilityId: { type: 'string', maxLength: 96, pattern: '^[a-z][a-z0-9-]*([.][a-z][a-z0-9-]*)+$' },
    input: { type: 'object', additionalProperties: true }, ownerEpoch: id },[...required,'generation','schemaVersion','capabilityId','input']),
  inkchapter_get_settings: schema({ ...ref, formatOffset: offset, formatId: id, slot: { type: 'integer', minimum: 1, maximum: 6 }, configVersion: id },required),
  inkchapter_change_settings: schema({ ...ref, ownerEpoch: id, configVersion: id,
    operation: { type: 'string', enum: ['batch','undo','numbering','format'] }, settings: { type: 'object', additionalProperties: true } },
    [...required,'ownerEpoch','configVersion','operation']),
  inkchapter_plan_modules: schema({ ...ref, generation: offset, moduleId: { type: 'string', maxLength: 96, pattern: '^[a-z][a-z0-9-]*$' },
    intent: { type: 'string', enum: ['enable','disable','reload'] } }),
  inkchapter_apply_modules: schema({ ...ref, planId: id, ownerEpoch: id, receiptId:id },[...required,'planId','ownerEpoch']),
  inkchapter_get_edit_state: schema({ ...ref,method:{type:'string',enum:['acquire','release']},ownerEpoch:id },[]),
  inkchapter_undo_document: schema({ ...ref, ownerEpoch: id, commandId: id }),
  inkchapter_redo_document: schema({ ...ref, ownerEpoch: id, commandId: id }),
  inkchapter_save_document: schema({ ...ref, clientId: id, ownerEpoch: id }),
  inkchapter_get_save_status: schema({ clientId: id }),
  inkchapter_plan_close_tabs: schema({ ...ref,generation:offset,target:{type:'string',enum:['window','isolated-exit']},unsaved:{type:'string',enum:['reject']} }),
  inkchapter_close_tabs: schema({ ...ref,generation:offset,ownerEpoch:id,planId:id }),
  inkchapter_reveal_file: schema({ ...ref,generation:offset,ownerEpoch:id,target:{ type:'string',enum:['tree','explorer'] } }),
  inkchapter_plan_open_document: schema({ ...ref,name:{ type:'string',maxLength:160 },target:{ type:'string',enum:['document-directory'] },
    unsaved:{ type:'string',enum:['reject','verified-copy'] },copyPlanId:id },[...required,'name','target','unsaved']),
  inkchapter_open_document: schema({ ...ref,planId:id,ownerEpoch:id }),
  inkchapter_plan_document_file: schema({ ...ref,name:{ type:'string',maxLength:160 },method:{ type:'string',enum:['create','save-as'] },
    target:{ type:'string',enum:['document-directory'] },conflict:{ type:'string',enum:['reject'] } }),
  inkchapter_create_document: schema({ ...ref,planId:id,ownerEpoch:id }),
  inkchapter_save_document_as: schema({ ...ref,planId:id,ownerEpoch:id }),
  inkchapter_get_document_file_status: schema({ planId:id }),
  inkchapter_execute_operation: schema({ ...ref, proposalId: id, ownerEpoch: id, candidateHash: { type: 'string', pattern: '^[a-f0-9]{64}$' } }),
  inkchapter_get_template: schema({ ...ref, method: { type: 'string', enum: ['list','inspect','preview','export'] }, name: recipeName },[...required,'method']),
  inkchapter_change_template: schema({ ...ref, ownerEpoch: id, configVersion: id, name: recipeName,
    method: { type: 'string', enum: ['create','update','apply','delete'] }, definition: { type: 'object', additionalProperties: true } },
    [...required,'ownerEpoch','configVersion','method','name']),
  inkchapter_get_workflow: schema({ ...ref, method: { type: 'string', enum: ['list','inspect','validate','plan','export','bind'] },
    name: recipeName, definition: { type: 'object', additionalProperties: true } },[...required,'method']),
  inkchapter_change_workflow: schema({ ...ref, ownerEpoch: id, configVersion: id, name: recipeName,
    method: { type: 'string', enum: ['create','update','delete'] }, definition: { type: 'object', additionalProperties: true } },
    [...required,'ownerEpoch','configVersion','method','name']),
  inkchapter_run_workflow: schema({ ...ref, clientId: id, planId: id, ownerEpoch: id },[...required,'clientId','planId']),
  inkchapter_get_workflow_status: schema({ clientId: id, offset },['clientId']),
  inkchapter_cancel_workflow: schema({ clientId: id }),
  inkchapter_get_document_lock: schema(ref),
  inkchapter_set_document_lock: schema({ ...ref,ownerEpoch:id,configVersion:id,method:{ type:'string',enum:['lock','unlock'] } }),
  inkchapter_get_export_layout: schema(ref),
  inkchapter_change_export_layout: schema({ ...ref,ownerEpoch:id,configVersion:id,method:{ type:'string',enum:['patch','reset'] },
    target:{ type:'string',enum:['once','document','global'] },settings:{ type:'object',additionalProperties:true } },
    [...required,'ownerEpoch','configVersion','method','target']),
  inkchapter_get_typography: schema({ ...cursor,configVersion:id,name:{ type:'string',maxLength:48 } },required),
  inkchapter_change_typography: schema({ ...ref,ownerEpoch:id,configVersion:id,method:{ type:'string',enum:['patch','reset','academic','apply','undo'] },
    target:{ type:'string',enum:['doc','folder','global'] },name:{ type:'string',maxLength:48 },settings:{ type:'object',additionalProperties:true } },
    [...required,'ownerEpoch','configVersion','method']),
  inkchapter_change_typography_template: schema({ ...ref,ownerEpoch:id,configVersion:id,method:{ type:'string',enum:['create','delete'] },
    name:{ type:'string',maxLength:48 },settings:{ type:'object',additionalProperties:true } },[...required,'ownerEpoch','configVersion','method','name']),
  inkchapter_get_host_settings: schema(ref),
  inkchapter_plan_host_settings: schema({ ...ref, method:{ type:'string',enum:['suppress','restore','check'] } }),
  inkchapter_apply_host_settings: schema({ ...ref,planId:id,ownerEpoch:id }),
  inkchapter_runtime_status: schema(ref),
  inkchapter_runtime_snapshot: schema({ ...cursor,recordsVersion:id },required),
  inkchapter_runtime_copy: schema({ ...cursor,recordsVersion:id },required),
  inkchapter_runtime_clear: schema({ ...ref,recordsVersion:id }),
  inkchapter_check_connection: schema({}),
  inkchapter_get_bridge_audit: schema({}),
  inkchapter_clear_bridge_audit: schema({ recordsVersion:id }),
  inkchapter_get_assignment_results: schema({ receiptId:id },[]),
  inkchapter_clear_assignment_results: schema({ recordsVersion:id }),
  inkchapter_restore_recovery: schema({ ...ref,recoveryVersion:id,recoveryId:id,role:recoverySource },[...required,'recoveryVersion','role']),
  inkchapter_keep_recovery: schema({ ...ref,recoveryVersion:id,recoveryId:id },[...required,'recoveryVersion']),
  inkchapter_merge_recovery: schema({ ...cursor,recoveryVersion:id,recoveryId:id,proposalId:id,chunk:{ type:'string',maxLength:2800 },
    totalLength:{ type:'integer',minimum:1,maximum:524288 } },[...required,'recoveryVersion','offset','chunk','totalLength']),
  inkchapter_apply_recovery: schema({ ...ref,recoveryVersion:id,planId:id,ownerEpoch:id,candidateHash:{ type:'string',pattern:'^[a-f0-9]{64}$' } }),
  inkchapter_export_recovery: schema({ ...ref,recoveryVersion:id,recoveryId:id,role:{ type:'string',enum:[...recoverySource.enum,'both'] },
    target:{ type:'string',enum:['document-directory'] },planId:id },[...required,'recoveryVersion','role','target']),
  inkchapter_delete_recovery: schema({ ...ref,recoveryVersion:id,recoveryId:id,planId:id },[...required,'recoveryVersion','recoveryId']),
  inkchapter_list_recovery: schema({ ...cursor,recoveryVersion:id },required),
  inkchapter_compare_recovery: schema({ ...ref,recoveryVersion:id,recoveryId:id,left:recoverySource,right:recoverySource,pageId:id },
    [...required,'recoveryVersion','left','right']),
  inkchapter_list_dispatch_targets: schema(ref),
  inkchapter_plan_dispatch: schema({ ...ref,targetId:id,purpose:{ type:'string',enum:[...dispatchPurposes] },
    note:{ type:'string',maxLength:600 },sectionId:id },[...required,'targetId','purpose']),
  inkchapter_read_dispatch: schema({ ...ref,planId:id,offset }),
  inkchapter_dispatch_assignment: schema({ ...ref,planId:id }),
  inkchapter_get_dispatch_status: schema({ dispatchId:id }),
  inkchapter_cancel_dispatch: schema({ dispatchId:id }),
  inkchapter_get_paragraph_indent:schema({ ...cursor,configVersion:id },required),
  inkchapter_change_paragraph_indent:schema({ ...ref,configVersion:id,ownerEpoch:id,index:offset,
    method:{ type:'string',enum:['force-indent','force-flush','auto'] } }),
}
// Only these built-in planners may propose structural changes. No client-provided source or patches.
export const isObjectProposal = (id: unknown) => ['object.edit-caption','object.insert-reference','object.repair','object.edit-body','object.edit-cell','object.reuse-image'].some(key => key === id)
export const isObjectWrite = (id: unknown) => isObjectProposal(id) || ['object.write','object.sync','object.adopt','object.remove'].some(key => key === id)
export const nameOwner = (id: unknown) => id === 'table.caption' ? 'table-caption' : id === 'code.caption' ? 'code-caption' : undefined
export const imageOwner = (id: unknown) => id === 'image.style' ? 'image-edit' : id === 'figure.caption' ? 'figure-caption' : undefined
export const headingWrites = ['heading.write','heading.fill','heading.sync','heading.renumber','heading.remove','heading.clear-manual'] as const
export const isHeadingWrite = (id: unknown) => headingWrites.some(key => id === key)
export const structureIds = ['section.move','section.split','section.merge','toc.insert'] as const
export function extensionFix(id: unknown): id is string {
  return typeof id === 'string' && /^ext-[a-z][a-z0-9-]{0,39}\.fix$/.test(id)
}
export function structural(tool: unknown, args: unknown) {
  return tool === 'inkchapter_invoke_action' && isObject(args) &&
    (args.capabilityId === 'document.properties' || args.capabilityId === 'heading.reconcile' || structureIds.some(id => id === args.capabilityId) || isHeadingWrite(args.capabilityId) || isObjectWrite(args.capabilityId) || !!imageOwner(args.capabilityId) || !!nameOwner(args.capabilityId) || extensionFix(args.capabilityId))
}
export const viewIds = ['code.fold.set','code.fold.block','image.locate','diagnostic.locate','diagnostic.panel','section.locate','section.fold','outline.sync','outline.fold'] as const
export const viewOwner = (id: unknown) => id === 'outline.sync' ? 'headings' : id === 'outline.fold' || id === 'section.locate' || id === 'section.fold' ? 'navigation' : id === 'diagnostic.locate' || id === 'diagnostic.panel' ? 'check' : id === 'image.locate' ? 'image-edit' : viewIds.some(key => key === id) ? 'code-fold' : undefined
export function controlsView(tool: unknown, args: unknown) {
  return tool === 'inkchapter_invoke_action' && isObject(args) && viewIds.some(id => id === args.capabilityId)
}
export function usesResources(permission: Permission) {
  return permission !== 'closeTabs' && permission !== 'fileReveal' && permission !== 'documentOpen' && permission !== 'documentCreate' && permission !== 'documentSaveAs' && permission !== 'indentRead' && permission !== 'indentWrite' && permission !== 'sendPeer' && permission !== 'receivePeer' && permission !== 'lockRead' && permission !== 'lockControl' && !permission.startsWith('print') && !permission.startsWith('typography') && permission !== 'filePath' && permission !== 'fileTransferStatus' && permission !== 'hostRead' && permission !== 'hostWrite' && permission !== 'hostCheck' && permission !== 'runtimeRead' && permission !== 'runtimeClear' && permission !== 'recoveryResolve' && permission !== 'recoveryExport' && permission !== 'recoveryDelete' && permission !== 'recoveryRead' && permission !== 'recordsRead' && permission !== 'recordsClear' && permission !== 'documentHistory' && permission !== 'replaceDocument' && permission !== 'headingOwnership' && permission !== 'captionNames' && permission !== 'workflowExport' && permission !== 'workflowImages' && permission !== 'dispatch' && permission !== 'moduleInspect' && permission !== 'moduleManage' && permission !== 'moduleDisconnect' && permission !== 'viewControl' &&
    permission !== 'documentProperties' && permission !== 'formatDelete' && permission !== 'configRead' && permission !== 'configWrite' && permission !== 'workflowRun' && permission !== 'workflowManage'
}
export type Tool = keyof typeof definitions
export const tools = Object.keys(definitions) as Tool[]
// Direct clients cannot drive the legacy review UI. Report only replacements that
// the same session can actually use; aliases and execution share this policy.
const transferPlans:Tool[]=['inkchapter_plan_image_conversion','inkchapter_plan_image_upload','inkchapter_plan_image_download']
const transferExecutors:Tool[]=['inkchapter_execute_image_conversion','inkchapter_execute_image_upload','inkchapter_execute_image_download']
export const interactiveOnly:Partial<Record<Tool,readonly Tool[]>>={
  inkchapter_request_apply:['inkchapter_execute_operation'],
  inkchapter_query_gallery:['inkchapter_list_library','inkchapter_list_repositories','inkchapter_list_repository'],
  inkchapter_propose_resource_transfer:transferPlans,
  inkchapter_apply_resource_transfer:transferExecutors,
  inkchapter_create_share_manifest:['inkchapter_plan_repository_share','inkchapter_publish_repository_share'],
}


/** Static MCP aliases keep the existing pairing, assignment and receipt protocols.
 * They are never accepted as a second entry point through invoke_action. */
export const routes = {
  inkchapter_get_capabilities: 'bridge.capabilities',
  inkchapter_get_active_document: 'document.active',
  inkchapter_read_document: 'document.read',
  inkchapter_get_outline: 'heading.outline',
  inkchapter_read_section: 'section.read',
  inkchapter_get_diagnostics: 'diagnostic.list',
  inkchapter_propose_edits: 'edit.propose',
  inkchapter_propose_replacement: 'document.replace',
  inkchapter_preview_edits: 'edit.preview',
  inkchapter_propose_diagnostic_fixes: 'diagnostic.propose',
  inkchapter_request_apply: 'edit.apply',
  inkchapter_get_operation_status: 'edit.status',
  inkchapter_cancel_operation: 'edit.cancel',
  inkchapter_export_document: 'export.document',
  inkchapter_inspect_resources: 'image.references',
  inkchapter_list_image_sources:'image.sources',
  inkchapter_read_image_source:'image.source-read',
  inkchapter_copy_image:'image.copy',
  inkchapter_query_gallery: 'gallery.list',
  inkchapter_propose_resource_transfer: 'resource.propose',
  inkchapter_apply_resource_transfer: 'resource.apply',
  inkchapter_plan_inline_share:'image.share-plan',
  inkchapter_create_inline_share:'image.share',
  inkchapter_plan_image_insert:'image.insert-plan',
  inkchapter_plan_image_replace:'image.replace-plan',
  inkchapter_execute_image_placement:'image.place',
  inkchapter_plan_image_conversion:'image.convert',
  inkchapter_execute_image_conversion:'image.execute',
  inkchapter_plan_image_download:'image.download-plan',
  inkchapter_execute_image_download:'image.download-selected',
  inkchapter_plan_document_image_download:'image.download-document-plan',
  inkchapter_execute_document_image_download:'image.download-document',
  inkchapter_plan_image_localization:'image.localize-plan',
  inkchapter_execute_image_localization:'image.localize',
  inkchapter_plan_web_image_download:'image.web-download-plan',
  inkchapter_execute_web_image_download:'image.web-download',
  inkchapter_plan_web_image_localization:'image.web-localize-plan',
  inkchapter_execute_web_image_localization:'image.web-localize',
  inkchapter_plan_batch_image_download:'image.batch-download-plan',
  inkchapter_execute_batch_image_download:'image.batch-download',
  inkchapter_plan_image_upload:'image.upload-plan',
  inkchapter_execute_image_upload:'image.upload',
  inkchapter_plan_batch_image_upload:'image.batch-upload-plan',
  inkchapter_execute_batch_image_upload:'image.batch-upload',
  inkchapter_plan_dual_links:'image.dual-link-plan',
  inkchapter_execute_dual_links:'image.dual-link',
  inkchapter_plan_offline_pin:'image.pin-plan',
  inkchapter_execute_offline_pin:'image.pin',
  inkchapter_plan_offline_copy:'image.offline-copy-plan',
  inkchapter_execute_offline_copy:'image.offline-copy',
  inkchapter_plan_markdown_copy:'file.drag-plan',
  inkchapter_execute_markdown_copy:'file.drag',
  inkchapter_inspect_remote_profile:'remote.profile-inspect',
  inkchapter_plan_remote_profile:'remote.profile-plan',
  inkchapter_execute_remote_profile:'remote.profile',
  inkchapter_plan_uploader:'uploader.plan',
  inkchapter_execute_uploader:'uploader.switch',
  inkchapter_plan_project_migrate:'project.migrate-plan',
  inkchapter_execute_project_migrate:'project.migrate',
  inkchapter_plan_project_rollback:'project.rollback-plan',
  inkchapter_execute_project_rollback:'project.rollback',
  inkchapter_plan_project_cleanup:'project.cleanup-plan',
  inkchapter_execute_project_cleanup:'project.cleanup',
  inkchapter_plan_image_package:'image.package-plan',
  inkchapter_export_image_package:'image.package',
  inkchapter_plan_image_receive:'image.receive-plan',
  inkchapter_receive_image_package:'image.receive',
  inkchapter_plan_repository_create:'remote.create-plan',
  inkchapter_create_repository_file:'remote.create',
  inkchapter_plan_repository_update:'remote.update-plan',
  inkchapter_update_repository_file:'remote.update',
  inkchapter_plan_repository_share:'share.plan',
  inkchapter_publish_repository_share:'share.publish',
  inkchapter_list_repositories:'remote.scopes',
  inkchapter_check_repository:'remote.connection',
  inkchapter_list_repository:'remote.list',
  inkchapter_read_repository_file:'remote.read',
  inkchapter_plan_image_scope:'image.scope-plan',
  inkchapter_apply_image_scope:'image.scope',
  inkchapter_inspect_image_storage:'gallery.summary',
  inkchapter_list_library:'gallery.local',
  inkchapter_verify_library:'gallery.verify',
  inkchapter_index_library:'gallery.index',
  inkchapter_create_share_manifest: 'share.create',
  inkchapter_inspect_window_images:'image.window-work',
  inkchapter_cancel_window_images:'image.cancel',
  inkchapter_get_task_status: 'task.status',
  inkchapter_cancel_task: 'task.cancel',
  inkchapter_wait_for_assignment: 'assignment.wait',
  inkchapter_get_assignment: 'assignment.read',
  inkchapter_report_assignment: 'assignment.report',
  inkchapter_list_actions: 'action.list',
  inkchapter_invoke_action: 'action.invoke',
  inkchapter_get_settings: 'config.inspect',
  inkchapter_change_settings: 'config.change',
  inkchapter_plan_modules: 'module.plan-switch',
  inkchapter_apply_modules: 'module.apply-switch',
  inkchapter_get_edit_state: 'edit.ownership',
  inkchapter_undo_document: 'document.undo',
  inkchapter_redo_document: 'document.redo',
  inkchapter_save_document: 'document.save',
  inkchapter_get_save_status: 'document.save-status',
  inkchapter_plan_close_tabs:'tabs.close-plan',
  inkchapter_close_tabs:'tabs.close',
  inkchapter_reveal_file:'file.reveal',
  inkchapter_plan_open_document:'document.open-plan',
  inkchapter_open_document:'document.open',
  inkchapter_plan_document_file:'document.file-plan',
  inkchapter_create_document:'document.create',
  inkchapter_save_document_as:'document.save-as',
  inkchapter_get_document_file_status:'document.file-status',
  inkchapter_execute_operation: 'edit.execute',
  inkchapter_get_template: 'template.read',
  inkchapter_change_template: 'template.change',
  inkchapter_get_workflow: 'workflow.read',
  inkchapter_change_workflow: 'workflow.change',
  inkchapter_run_workflow: 'workflow.run',
  inkchapter_get_workflow_status: 'workflow.status',
  inkchapter_cancel_workflow: 'workflow.cancel',
  inkchapter_get_document_lock: 'document.lock-state',
  inkchapter_set_document_lock: 'document.lock',
  inkchapter_get_export_layout: 'export.layout-inspect',
  inkchapter_change_export_layout: 'export.settings',
  inkchapter_get_typography: 'typography.inspect',
  inkchapter_change_typography: 'typography.settings',
  inkchapter_change_typography_template: 'typography.template',
  inkchapter_get_host_settings: 'host.inspect',
  inkchapter_plan_host_settings: 'host.plan',
  inkchapter_apply_host_settings: 'host.settings',
  inkchapter_runtime_status: 'runtime.status',
  inkchapter_runtime_snapshot: 'runtime.snapshot',
  inkchapter_runtime_copy: 'runtime.copy',
  inkchapter_runtime_clear: 'runtime.clear',
  inkchapter_check_connection: 'bridge.check',
  inkchapter_get_bridge_audit: 'bridge.audit',
  inkchapter_clear_bridge_audit: 'bridge.clear',
  inkchapter_get_assignment_results: 'assignment.result',
  inkchapter_clear_assignment_results: 'assignment.clear',
  inkchapter_restore_recovery: 'recovery.restore',
  inkchapter_keep_recovery: 'recovery.keep',
  inkchapter_merge_recovery: 'recovery.merge',
  inkchapter_apply_recovery: 'recovery.apply',
  inkchapter_export_recovery: 'recovery.export',
  inkchapter_delete_recovery: 'recovery.delete',
  inkchapter_list_recovery: 'recovery.list',
  inkchapter_compare_recovery: 'recovery.diff',
  inkchapter_list_dispatch_targets:'assignment.targets',
  inkchapter_plan_dispatch:'assignment.plan',
  inkchapter_read_dispatch:'assignment.preview',
  inkchapter_dispatch_assignment:'assignment.dispatch',
  inkchapter_get_dispatch_status:'assignment.status',
  inkchapter_cancel_dispatch:'assignment.cancel',
  inkchapter_get_paragraph_indent:'paragraph.inspect',
  inkchapter_change_paragraph_indent:'paragraph.indent',
} as const satisfies Record<Tool,string>
export function route(tool: Tool) {
  const service = tool in collaboration ? 'inbox' : tool in tasks ? 'tasks' : tool in edits ? 'operations' : 'document'
  return { service, id: routes[tool], inputSchema: definitions[tool] } as const
}
export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
export const exact = (v: Record<string, unknown>, keys: string[]) =>
  Object.keys(v).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(v, k))
function matches(spec: Shape, args: unknown): boolean {
  return isObject(args) && spec.required.every(k => Object.prototype.hasOwnProperty.call(args, k)) && Object.entries(args).every(([k, v]) => {
    if (!Object.prototype.hasOwnProperty.call(spec.properties, k)) return false
    const field = spec.properties[k]
    // This envelope contains data only. The live owner enforces its closed schema before execution.
    if (field.type === 'object') return isObject(v) && Object.keys(v).length <= 64
    if (field.type === 'array') return Array.isArray(v) && v.length >= field.minItems! && v.length <= field.maxItems! && v.every(p => matches(field.items!, p))
    if (field.type === 'integer') return typeof v === 'number' && Number.isInteger(v) && v >= (field.minimum ?? 0) && v <= field.maximum!
    return typeof v === 'string' && (!field.pattern || new RegExp(field.pattern).test(v)) && (!field.enum || field.enum.includes(v)) &&
      (!field.maxLength || v.length <= field.maxLength) && !/[\uD800-\uDFFF]/u.test(v)
  })
}
export function valid(name: unknown, args: unknown): args is Args {
  if (name==='inkchapter_export_document' && isObject(args) && (('ownerEpoch' in args)!==('conflict' in args) ||
      'ownerEpoch' in args && ('assignmentId' in args || 'workerId' in args))) return false
  if (name==='inkchapter_get_edit_state' && isObject(args) && Object.keys(args).length &&
      !(args.method==='acquire' && exact(args,['method','docId','version']) || args.method==='release' && exact(args,['method','ownerEpoch']))) return false
  if (name==='inkchapter_plan_open_document' && isObject(args) && (args.unsaved==='verified-copy')!==('copyPlanId' in args)) return false
  return typeof name === 'string' && tools.includes(name as Tool) && matches(definitions[name as Tool], args)
}
export const messages = {
  EDIT_BUSY:'编辑器正在交互或无法确认安全输入状态', EDIT_OWNERSHIP_REQUIRED: '缺少有效编辑租约', HANDOFF_PENDING: '正在验证编辑权交接', RECOVERY_REQUIRED: '需要先恢复编辑器状态',
  INTERACTION_REQUIRED:'需要在客户端选择参数化操作或补充授权', OVERWRITE_POLICY_REQUIRED:'请指定冲突时拒绝覆盖',
  NEEDS_PARAMETER: '请补充必要参数', STALE_PLAN: '能力目录已变化，请重新获取', VERSION_INCOMPATIBLE: '能力接口版本不匹配',
  TARGET_UNSAFE: '目标不在允许范围或已存在', RESOURCE_CHANGED: '资源或目标已变化，请重新核对',
  TASK_FAILED: '任务未完成，请在墨章核对结果', OUTCOME_UNKNOWN: '操作已发出，结果未核实，请勿重试',
  ACCESS_UNVERIFIED: '无法确认访问范围或可见性', TASK_BUSY: '请先结束当前任务',
  SOURCE_DISK_CONFLICT: '磁盘基线已变或无法核实', DOCUMENT_LOCKED: '当前文档不可编辑', IME_ACTIVE: '请先完成输入法组合',
  WINDOW_SELECTION_REQUIRED: '请先列出并选择联通窗口',
  HOST_AMBIGUOUS: '文档在另一连接中已被占用', PROTECTED_SOURCE: '修改涉及受保护的源码或结构',
  APPROVAL_REQUIRED: '需要本地预览和确认', APPROVAL_DENIED: '已拒绝本次修改', APPROVAL_EXPIRED: '提案或批准已失效',
  READBACK_FAILED: '可能已写入，回读未通过，请核对编辑器，勿重试', DISK_UNCONFIRMED: '没有确认磁盘保存',
  SERVICE_DISABLED:'本机联通已主动关闭', HOST_OFFLINE: '目标窗口未联通', PROTOCOL_UNSUPPORTED: '协议不兼容', AUTH_REQUIRED: '需要有效的本机信任与授权',
  PERMISSION_DENIED: '未获本次授权', DOCUMENT_UNBOUND: '当前文档身份无法确认', DOC_NOT_AUTHORIZED: '文档授权失效',
  STALE_SOURCE: '请重新获取文档版本', STALE_DIAGNOSTICS: '请等待同版本检测结果', CAPABILITY_UNAVAILABLE: '服务不可用',
  INVALID_REQUEST: '请求无效', LIMIT_EXCEEDED: '超出限制', TIMEOUT: '请求超时', CANCELLED: '已取消', INTERNAL_ERROR: '服务异常',
}
export type Code = keyof typeof messages
/** A decision describes admission, never the outcome of an asynchronous effect. */
export function decision(code?: string, missing: readonly Permission[] = []) {
  if (code === undefined) return 'ALLOW'
  if (['IME_ACTIVE','EDIT_BUSY','TASK_BUSY','HANDOFF_PENDING','HOST_AMBIGUOUS','STALE_DIAGNOSTICS','RESOURCE_BUSY','HOST_RUNNING'].includes(code)) return 'WAIT'
  if (['NEEDS_PARAMETER','WINDOW_SELECTION_REQUIRED','OVERWRITE_POLICY_REQUIRED','INTERACTION_REQUIRED','APPROVAL_REQUIRED'].includes(code) ||
      code === 'PERMISSION_DENIED' && missing.length) return 'NEEDS_DECISION'
  if (['PLATFORM_UNSUPPORTED','DEVELOPMENT_WORKSPACE_UNAVAILABLE','PROFILE_REGISTRY_UNREADABLE','HOST_OFFLINE','SANDBOX_UNAVAILABLE'].includes(code)) return 'EXTERNAL_BLOCKED'
  return 'DENY'
}
export function failure(requestId: string, code: Code, missing?: readonly Permission[]) {
  return { ok: false as const, requestId, error: { code, message: messages[code], ...(missing?.length && { missing }),
    retryable: ['HOST_OFFLINE','STALE_PLAN','STALE_SOURCE','STALE_DIAGNOSTICS','DOCUMENT_UNBOUND'].includes(code) } }
}
