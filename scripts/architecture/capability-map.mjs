// One row per intent; menu aliases and mutually exclusive parameter values share a row.
// A row is an inventory fact, never permission to execute. No implicit success for unmapped UI.
export const inventory = []
function group(moduleId, service, surface, rows) {
  for (const [id, title, effect, commands = ''] of rows) {
    inventory.push({ id, title, moduleId, service: 'src/' + service + '.ts', surface, effect,
      commands: commands ? commands.split(' ') : [] })
  }
}
const read = 'read', view = 'view', edit = 'buffer-write', config = 'config-write', resource = 'resource-write'
const save = 'save', manage = 'module-change', clip = 'clipboard-write'

group('github','settings/document-library','文档库',[['library.documents','Markdown 文档库',view,'library.documents']])
group('github','resources/actions','资源索引',[['resource.summary','资源索引概况',read]])

group('source-safety','modules/source-session','正文与文档保护',[
  ['document.active','当前文档及版本',read],
  ['document.open','选择并打开文档',view], ['document.create','新建文档',resource],
  ['document.read','读取源码',read], ['document.selection','读取正文选区',read],
  ['document.replace','精确修改或整稿替换',edit], ['document.save','保存并核验',save],
  ['document.save-as','另存并核验',save], ['document.lock','锁定或解锁',view,'document.lock'],
  ['document.undo','撤销',edit], ['document.redo','重做',edit],
])
group('source-safety','modules/document-properties-dialog','文档属性与迁移',[
  ['document.properties-read','读取当前文档规则及有效值',read],
  ['document.properties','预览和写入文档属性、固化及恢复继承',edit,'document.properties'],
  ['document.retire-layout','核验并清理已迁移的旧排版或导出版式',config],
])
group('source-safety','document-utilities/document-recovery-view','文档版本与恢复',[
  ['recovery.list','核验恢复记录',read,'document.recovery'], ['recovery.diff','比较编辑、磁盘和基线',read],
  ['recovery.export','导出选定版本或双方副本',resource], ['recovery.restore','载入磁盘或恢复版本',edit],
  ['recovery.keep','保留当前编辑并处理冲突',resource], ['recovery.merge','采用手动合并',edit],
  ['recovery.delete','删除恢复记录',resource],
])
group('navigation','modules/navigation','正文目录、侧栏与章节',[
  ['heading.outline','读取大纲',read], ['section.read','读取章节',read], ['section.locate','定位章节',view],
  ['section.move','移动章节',edit], ['section.split','拆分章节',edit], ['section.merge','合并章节',edit],
  ['section.fold','原生大纲内的章节分支折展',view],
  ['toc.insert','在标题后插入目录',edit,'navigation.insert-toc'], ['toc.settings','目录显示、编号与文档覆盖',config],
])
group('headings','main','大纲菜单、编号设置与命令面板',[
  ['heading.automatic','自动维护编号',config,'heading.toggle'], ['heading.visibility','显示编号',config,'heading.toggle-visibility'],
  ['heading.override','本级、后续或子树编号与继承',config,'heading.unnumber-current heading.number-current heading.inherit-current heading.batch-unnumber-from-here heading.batch-number-from-here heading.unnumber-subtree heading.restore-subtree'],
  ['heading.clear','清除本文编号覆盖',config,'heading.clear-overrides'], ['heading.renumber','重新编号',edit,'heading.renumber'],
  ['heading.write','写入源码编号',edit,'numbering.write-source'], ['heading.fill','补齐缺号',edit,'numbering.fill-missing heading.write'],
  ['heading.sync','重新同步全部编号',edit,'numbering.resync'], ['heading.remove','移除受管编号',edit,'numbering.remove-managed'],
  ['heading.clear-manual','清除手工编号',edit,'numbering.clear-current-manual-number'], ['heading.conflicts','检查编号冲突',read,'numbering.check-conflicts'],
  ['heading.copy','复制带编号的全文或选区',clip,'numbering.copy-numbered-markdown'],
  ['heading.reconcile','核对本稿标题编号归属',resource],
  ['heading.export','导出编号副本',resource,'numbering.export-numbered'],
  ['outline.inspect','诊断大纲编号',read,'outline.probe'], ['outline.dump','导出大纲结构诊断',resource,'outline.dump-dom'],
  ['outline.fold','大纲菜单折展原生分支',view], ['outline.sync','同步大纲编号',view,'outline.sync'], ['heading.facts','标题源码、结构和生效编号',read],
])
group('paragraph','heading-numbering/paragraph-control','段落缩进',[
  ['paragraph.indent','强制缩进、顶格或自动',config,'paragraph.force-indent-current paragraph.force-flush-current paragraph.auto-indent-current'],
])
group('headings','settings/heading-numbering-setting-tab','编号格式库',[
  ['heading.settings','层级、H1 策略、特殊编号与持久化',config], ['format.list','查询预设和自定义格式',read],
  ['format.apply','应用全局或本文格式',config], ['format.create','新建或复制格式',config],
  ['format.edit','修改格式、编号片段顺序与名称',config], ['format.delete','删除自定义格式',config],
  ['format.detach','文档独立格式与恢复继承',config],
  ['format.visibility','隐藏或恢复预设',config], ['format.reset','恢复格式设置',config],
])
group('headings','heading-numbering/typography-control','文档排版',[
  ['document.show-properties','显示已隐藏的文档属性栏',view,'document.show-properties'],
  ['typography.settings','字体字号、段落间距、缩进和版心',config,'document.typography'],
  ['typography.template','创建或应用排版模板',config],
])
for (const [kind,label] of [['figure','图'],['table','表'],['code','代码']]) {
  group(kind + '-caption','modules/caption-runtime',label + '题注与右键菜单',[
    [kind + '.caption', '设置、编辑或清除' + label + '名',kind === 'figure' ? edit : resource], [kind + '.rules',label + '题注编号规则',config],
    [kind + '.facts',label + '结构与编号',read],
  ])
}
group('formula','modules/formula-entry','公式编号',[
  ['formula.rules','自动编号和样式',config], ['formula.facts','独立公式与编号',read],
])
group('code-caption','heading-numbering/object-number-persistence-service','对象编号与导出',[
  ['object.list','按编号、名称和标识查询对象',read,'object.manage'], ['object.read','读取对象正文和表格结构',read],
  ['object.links','反查对象引用和诊断',read],
  ['object.reuse-image','以本稿已有图片替换当前图片',edit],
  ['object.edit-body','修改单个代码块或公式正文',edit], ['object.edit-cell','修改单个表格单元格',edit],
  ['object.edit-caption','修改对象题注与编号',edit], ['object.repair','修复对象编号和已有引用',edit],
  ['object.insert-reference','插入交叉引用',edit,'object.insert-reference'],
  ['object.rules','持久化范围、同步时机和已有题注策略',config],
  ['object.write','写入对象编号',edit,'object-numbering.write-source'], ['object.adopt','接管已有题注',edit,'object-numbering.adopt'],
  ['object.sync','同步对象编号',edit,'object-numbering.resync'], ['object.remove','移除受管题注',edit,'object-numbering.remove-managed'],
  ['object.conflicts','检查编号冲突',read,'object-numbering.check-conflicts'], ['object.export','导出全编号副本',resource,'object-numbering.export-numbered'],
])
group('code-fold','document-utilities/code-fence-toolbar','代码工具栏与命令',[
  ['code.fold.state','读取代码折叠状态',read], ['code.fold.set','折叠或展开全部代码块',view,'code-block.fold-all code-block.unfold-all'],
  ['code.fold.block','单个代码块折展',view], ['code.copy','复制代码',clip], ['code.settings','预览行数和编辑自动展开',config],
])
group('check','modules/check-service','检测列表、徽章与定位',[
  ['diagnostic.list','获取诊断、按严重性筛选',read,'document.check'], ['diagnostic.locate','定位问题',view],
  ['diagnostic.settings','检测开关、标题检查、档案与严重性',config], ['diagnostic.panel','筛选及显示诊断面板',view],
])
group('repair','document-utilities/document-diagnostic-fix-controller','诊断修复',[
  ['diagnostic.propose','生成修复预案',read], ['diagnostic.fix','单项、多选或全部修复',edit],
])

group('image-edit','modules/image-selection','正文图片与右键操作',[
  ['image.references','扫描图片引用和来源',read], ['image.insert','从文件、拖放或粘贴插入',edit],
  ['image.replace','替换选中引用',edit], ['image.style','修改尺寸、边框和位置',edit],
  ['image.validate','检查类型、尺寸和 SVG',read], ['image.copy','复制原图或引用信息',clip],
  ['image.download','下载到指定范围',resource,'image.download-document-remote'], ['image.localize','下载并替换引用',edit],
  ['image.upload','上传本地图片',resource,'image.upload-local'],
  ['image.convert','内嵌、提取、转绝对或相对路径、迁移引用、保存稿件目录副本',edit,'image.embed image.extract'],
  ['image.share','生成单文件分享稿',resource,'image.share'], ['image.copy-inline','复制内嵌 Markdown',clip],
  ['image.cancel','取消上传、下载或转换',view,'image.cancel-upload image.cancel-download image.cancel-conversion'],
])
group('image-edit','image-management/document-image-list','文档工作台 · 图片',[
  ['image.search','按图名、来源和格式筛选排序',read], ['image.locate','定位引用行',view],
])
group('image-edit','image-management/document-image-batch-service','文档工作台 · 传输',[
  ['image.dual-link','检查并补齐双链',resource], ['image.batch-upload','上传全部本地图片',resource],
  ['image.batch-download','批量下载并登记远程图片',resource],
])
group('image-edit','main','项目整理与离线',[
  ['image.pin','固定离线资源',resource,'image.pin-offline'], ['image.offline-copy','保存离线工作副本',resource,'image.export-offline-copy'],
  ['image.package','导出便携包',resource,'image.export-portable-copy'], ['image.receive','接收便携包',resource,'image.receive-portable-copy'],
  ['project.migrate','迁移项目图库',resource,'image.migrate-project-gallery'], ['project.rollback','回滚项目迁移',resource,'image.rollback-project-gallery'],
  ['project.cleanup','清理旧图片',resource,'image.cleanup-project-gallery'],
  ['uploader.switch','切换或恢复原生上传器',config,'image.use-typora-uploader image.restore-typora-uploader'],
])
group('image-edit','settings/image-management-setting-tab','图片与资源设置',[
  ['gallery.initialize','检查和初始化图库路径',resource], ['image.usage','校验存储路径、配额与缓存使用量',read],
  ['image.initialize','初始化图片管理',config], ['image.settings','存储、命名、插入、缓存和传输策略',config],
  ['image.scope','文档及文件夹继承和覆盖',config], ['image.effective','查看生效配置和来源',read],
])
group('github','settings/image-management-setting-tab','远端图床设置',[
  ['remote.profile','选择、保存或清除仓库配置',config], ['remote.connection','测试仓库连接和凭据状态',read],
])
group('library','modules/library-entry','图库中心',[
  ['gallery.list','查询本地或远端目录',read], ['gallery.summary','汇总四个图库视图',read,'image.library-center'],
  ['gallery.verify','校验图库文件',read], ['gallery.index','收录图库文件',resource], ['gallery.switch','选择已有图库',config],
])
group('github','image-management/github-resources','远端图床与文档库',[
  ['remote.read','授权读取仓库文件',read], ['remote.create','上传图片或文档',resource],
  ['remote.update','更新受管文件',resource], ['share.create','生成跨仓分享清单',resource],
])
for (const [moduleId, format] of [['word','docx'],['web-render','html'],['pdf','pdf'],['png','png']]) {
  group(moduleId,'modules/' + moduleId + '-entry','文件导出',[
    ['export.' + format,'导出并核验 ' + format.toUpperCase(),resource,format === 'docx' ? 'object-numbering.export-docx' : ''],
  ])
}
group('web-render','modules/print-layout','导出版式',[
  ['export.settings','题注、纸张、尺寸与输出规则',config,'export.layout'],
])
group('navigation','document-utilities/document-view-context-menu','标签菜单与文件树',[
  ['tabs.close','关闭全部标签',view], ['file.copy-path','复制相对或绝对路径',clip],
  ['file.reveal','在文件树或资源管理器中定位',view], ['file.drag','文件树拖出及复制',resource],
  ['file.transfer-status','检查拖放能力',read,'file-transfer.capability'],
])
group('source-safety','settings/inkchapter-ui-setting-tab','完整包界面与通用设置',[
  ['ui.settings','文件树、菜单、Ribbon、工作区和版心',config], ['host.settings','宿主兼容提醒',config],
])
group('source-safety','main','运行时状态与审计',[
  ['runtime.snapshot','输出运行时审计快照',read,'audit.snapshot'],
  ['runtime.status','检查插件状态',read,'check-status'], ['runtime.copy','复制运行时诊断',clip,'audit.copy'],
  ['runtime.clear','清空运行时日志',config,'audit.clear'],
])
group('agent-bridge','agent-bridge/window-routing','窗口路由',[
  ['window.list','枚举可授权窗口',read],
])
group('agent-bridge','agent-bridge/page','任务与回执',[
  ['assignment.dispatch','选择范围并交给 Agent',view,'agent.dispatch'], ['assignment.result','查看回执',read],
  ['bridge.audit','查看联通记录',read], ['bridge.clear','清空联通记录',config],
  ['assignment.clear','清除任务结果',config], ['bridge.check','检查连接状态',read],
])
group('core','core/module-manager','管理与安装组合',[
  ['module.catalog','列出可选模块及依赖',read], ['module.state','查看当前装配和状态',read],
  ['module.dependencies','查询依赖和影响范围',read], ['module.preview','预览启停顺序及限制',read],
])
group('core','modules/package-host','管理与安装组合',[
  ['module.enable','启用或停用模块',manage], ['module.install','安装或调整组合',manage],
  ['module.remove','卸载',manage], ['module.update','更新',manage], ['module.rollback','回滚',manage],
])
