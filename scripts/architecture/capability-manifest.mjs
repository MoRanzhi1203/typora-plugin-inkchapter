/** Inventory source anchors without loading Typora or a user's profile. Run at repository root. */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { inventory } from './capability-map.mjs'
import { moduleCommands } from '../module-commands.mjs'
import { tools, connectorTools, route, protocol, numberedFormat, structureIds, viewOwner, isHeadingWrite, isObjectWrite, isObjectProposal, nameOwner, imageOwner } from '../../src/agent-bridge/protocol.ts'

const read = file => fs.readFileSync(file,'utf8')
const catalog = JSON.parse(read('src/modules/catalog.json'))
const core = { id: 'core', version: JSON.parse(read('src/manifest.json')).version, required: {}, settings: [] }
const modules = new Map([...catalog,core].map(m => [m.id,m]))
const out = 'artifacts/capabilities'
const ensure = (valid, detail) => { if (!valid) throw Error(detail) }
const commandSites = new Map(), settingsPages = []
function scan(file) {
  const text = read(file), tree = ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true)
  function addCommand(id, anchor) {
    const name = id.replace(/^(ranzhi\.inkchapter:)?inkchapter\./,'')
    if (!commandSites.has(name)) commandSites.set(name,[])
    commandSites.get(name).push(anchor)
  }
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(tree)
      const first = node.arguments[0]
      const anchor = { file, line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1 }
      if (callee.endsWith('.registerCommand') || /(^|\.)commands\.register$/.test(callee) || callee.endsWith('.addPage')) {
        const id = first && ts.isObjectLiteralExpression(first) && first.properties.find(p => p.name?.getText(tree) === 'id')?.initializer
        if (callee.endsWith('.addPage')) {
          ensure(id,'Unresolved settings page: ' + file)
          settingsPages.push({ ...anchor, key: id.getText(tree) })
        } else if (id && ts.isStringLiteralLike(id)) addCommand(id.text,anchor)
        else if (id && ts.isConditionalExpression(id) && ts.isStringLiteral(id.whenTrue) && ts.isStringLiteral(id.whenFalse)) {
          for (const option of [id.whenTrue,id.whenFalse]) addCommand(option.text,anchor)
        } else if (first?.getText(tree).startsWith('insertTocCommand(') || id && id.getText(tree).endsWith('+ insert.id')) {
          addCommand('navigation.insert-toc',anchor)
        } else if (id && ts.isTemplateExpression(id) && id.head.text === 'inkchapter.image.') {
          let loop = node.parent
          while (loop && !ts.isForOfStatement(loop)) loop = loop.parent
          const list = loop?.expression
          const rows = list && ts.isAsExpression(list) ? list.expression : list
          ensure(rows && ts.isArrayLiteralExpression(rows),'Unknown image command generator')
          for (const pair of rows.elements) {
            ensure(ts.isArrayLiteralExpression(pair) && ts.isStringLiteral(pair.elements[0]),'Unknown command variant')
            addCommand('image.' + pair.elements[0].text,anchor)
          }
        } else if (file === 'src/modules/code-fold-entry.ts' && id && id.getText(tree).includes('inkchapter.code-block.')) {
          for (const match of id.getText(tree).matchAll(/'(unfold-all|fold-all)'/g)) addCommand('code-block.' + match[1],anchor)
        } else if (!(file === 'src/modules/source-safety-entry.ts' && id && id.getText(tree).endsWith('+ id'))) {
          throw Error('Unreviewed command factory: ' + file + ':' + anchor.line)
        }
      } else if (file === 'src/modules/source-safety-entry.ts' && callee === 'command') {
        ensure(ts.isStringLiteral(first),'Unresolved document command')
        addCommand('document.' + first.text,anchor)
      }
    }
    ts.forEachChild(node,visit)
  }
  visit(tree)
}
for (const name of fs.readdirSync('src',{ recursive: true }).sort()) {
  if (/\.tsx?$/.test(name) && !/\.(test|d)\.tsx?$/.test(name)) scan('src/' + name.replaceAll('\\','/'))
}
const mapped = new Set()
for (const row of inventory) {
  ensure(modules.has(row.moduleId) && fs.existsSync(row.service),'Invalid owner/service: ' + row.id)
  for (const command of row.commands) {
    ensure(commandSites.has(command) && !mapped.has(command),'Missing or duplicate command: ' + command)
    mapped.add(command)
  }
}
for (const command of commandSites.keys()) ensure(mapped.has(command),'Orphan command: ' + command)
for (const mod of catalog) ensure(inventory.some(row => row.moduleId === mod.id),'Unmapped module: ' + mod.id)
ensure(new Set(inventory.map(row => row.id)).size === inventory.length,'Duplicate business action')

// Bundle only contract factories. Never load the plugin, start services or evaluate client data.
const compiled = await build({ stdin: { contents: [
  "import { moduleContracts } from './src/core/module-actions'",
  "import { foldContracts } from './src/modules/code-fold-actions'",
  "import { numberedCopyAction } from './src/modules/numbered-copy'",
  "import { selectionAction } from './src/modules/document-selection'",
  "import { diagnosticLocate, diagnosticPanel } from './src/modules/diagnostic-actions'",
  "import { resourceSummary } from './src/resources/actions'",
  "import { imageListActions } from './src/modules/image-list-actions'",
  "import { imageEditAction } from './src/modules/image-actions'",
  "import { outlineActions } from './src/modules/outline-actions'",
  "import { documentPropertyActions } from './src/modules/document-property-actions'",
  "import { headingActions } from './src/modules/heading-source-actions'",
  "import { captionActions } from './src/modules/numbering-actions'",
  "import { navigationActions } from './src/modules/navigation-actions'",
  "import { formulaAction } from './src/modules/formula-action'",
  "const absent = () => undefined",
  "const navigation = navigationActions(absent)",
  "export const navigationIds = navigation.map(a => a.contract.id)",
  "const facts = [resourceSummary(absent), ...documentPropertyActions({},absent), ...outlineActions(() => false,absent), diagnosticPanel(() => false,absent), diagnosticLocate(() => false,absent), ...imageListActions(), imageEditAction('image.style'), imageEditAction('figure.caption'), ...navigation, ...headingActions(absent), ...['figure','table','code'].flatMap(kind => captionActions(kind,absent)), formulaAction(absent,absent)]",
  "export const contracts = [...moduleContracts, ...Object.values(foldContracts), selectionAction(absent).contract, numberedCopyAction(absent,absent).contract, ...facts.map(a => a.contract)]",
].join('\n'), resolveDir: process.cwd() }, bundle: true, platform: 'node', format: 'esm', write: false,
  // The navigation contract imports its Typora adapter, but inventory never
  // executes an action. Expose only the unavailable editor in this CLI build.
  plugins: [{ name: 'contract-inventory-host', setup(build) {
    build.onResolve({ filter: /^typora$/ }, () => ({ path: 'editor', namespace: 'contract-inventory-host' }))
    build.onLoad({ filter: /^editor$/, namespace: 'contract-inventory-host' }, () => ({ contents: 'export const editor = undefined' }))
  } }],
  // The data URL has no filesystem base for bundled CommonJS dependencies (yaml).
  banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(import.meta.url)});` },
})
const { contracts, navigationIds } = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].contents).toString('base64'))
const bindings = new Map(contracts.map(contract => [contract.id,contract]))
ensure(bindings.size === contracts.length,'Duplicate binding')
for (const id of bindings.keys()) ensure(inventory.some(row => row.id === id),'Orphan binding: ' + id)
const basic = (fields) => ({ type: 'object', required: Object.keys(fields), properties: Object.fromEntries(
  Object.entries(fields).map(([name,type]) => [name,{ type }])) })
const page = basic({ items: 'array', nextOffset: ['integer','null'] })
const fragment = basic({ version: 'string', markdown: 'string', offset: 'integer', nextOffset: ['integer','null'], truncated: 'boolean' })
const runtimeDiagnostic = id => ['runtime.status','runtime.copy','runtime.snapshot','runtime.clear'].includes(id)
const recoveryResolution = id => ['recovery.keep','recovery.restore','recovery.merge','recovery.apply'].includes(id)
const resolutionPlan = basic({ status:'string',planId:'string',expiresAt:'integer',candidateHash:'string',diskHash:'string',beforeHash:'string',saveRequired:'boolean' })
const recoveryRead = id => id === 'recovery.list' || id === 'recovery.diff'
const recoveryEffect = id => id === 'recovery.export' || id === 'recovery.delete'
const recordsPermissions = {
  'bridge.check':['document.read'], 'bridge.audit':['recordsRead'], 'bridge.clear':['recordsRead','recordsClear'],
  'assignment.result':['dispatch','recordsRead'], 'assignment.clear':['dispatch','recordsRead','recordsClear'],
}
const cleared = basic({ status:'string',kind:'string',removed:'integer' })
const recordList = basic({ status:'string',kind:'string',items:'array' })
const historyResult = basic({ docId:'string', version:'string', status:'string', direction:'string', bufferVerified:'boolean', disk:'string' })
const historyRoute = id => id === 'document.undo' || id === 'document.redo'
const typographyOutput = basic({ status:'string',configVersion:'string',global:'object',folder:'object',doc:'object',effective:'object',
  academic:'object',chineseSizes:'object',templates:'array',nextOffset:['integer','null'],canUndo:'boolean' })
const printOutput = basic({ status:'string',configVersion:'string',pdf:'boolean',png:'boolean',defaults:'object',bounds:'object',
  once:['object','null'],document:['object','null'],global:['object','null'],effective:'object' })
const dispatchPreview = basic({ planId:'string',status:'string',purpose:'string',note:'string',data:'string',expiresAt:'integer',offset:'integer',nextOffset:['integer','null'] })
const dispatchResult = basic({ dispatchId:'string',status:'string',verified:['string','null'],reason:['string','null'] })
const fileReceipt = basic({ status:'string',planId:'string',name:'string',method:'string',sha256:['string','null'],bytes:['integer','null'] })
const documentFile = id => id === 'document.create' || id === 'document.save-as'
const outputs = {
  'tabs.close-plan':basic({status:'string',count:'integer',planId:'string',expiresAt:'integer',reconnect:'boolean'}),
  'tabs.close':basic({status:'string',closed:'integer',reconnect:'boolean'}),
  'file.reveal':basic({status:'string',target:'string'}),
  'document.open-plan':basic({ status:'string',name:'string',planId:'string',target:'string',unsaved:'string',expiresAt:'integer',reconnect:'boolean' }),
  'document.open':basic({ status:'string',name:'string',planId:'string',reconnect:'boolean' }),
  'document.file-plan':basic({ status:'string',planId:'string',expiresAt:'integer',method:'string',name:'string',target:'string',conflict:'string',
    bytes:'integer',sha256:'string',encoding:'string',eol:'string' }),
  'document.file-status':fileReceipt,'document.create':fileReceipt,'document.save-as':fileReceipt,
  'window.list':basic({ items:'array' }), 'window.select':basic({ slot:'integer',windowId:'string',paired:'boolean',status:'string' }),
  'paragraph.inspect':basic({ configVersion:'string',items:'array',nextOffset:['integer','null'] }),
  'paragraph.indent':basic({ status:'string',configVersion:'string',index:'integer',mode:'string',before:'string' }),
  'assignment.targets':basic({ items:'array' }), 'assignment.plan':dispatchPreview, 'assignment.preview':dispatchPreview,
  'assignment.dispatch':dispatchResult, 'assignment.status':dispatchResult, 'assignment.cancel':dispatchResult,
  'document.lock-state':basic({ status:'string',configVersion:'string',locked:'boolean' }),
  'document.lock':basic({ status:'string',configVersion:'string',locked:'boolean' }),
  'export.settings':printOutput,'export.layout-inspect':printOutput,
  'typography.inspect':typographyOutput,'typography.settings':typographyOutput,'typography.template':typographyOutput,
  'host.inspect':basic({ status:'string',scope:'string',native:['boolean','null'],original:['string','null'],suppressed:'boolean' }),
  'host.plan':basic({ status:'string',scope:'string',action:'string',planId:'string',expiresAt:'integer',before:'object',network:'boolean',mayOpenDialog:'boolean' }),
  'host.settings':basic({ status:'string',scope:'string',action:'string',after:'object' }),
  'runtime.status':basic({ status:'string',protocol:'string',connectorVersion:'string',generation:'integer',count:'integer',recording:'boolean',checking:'boolean',protection:'string',watcherFailed:['boolean','null'] }),
  'runtime.snapshot':basic({ status:'string',items:'array',recordsVersion:'string',count:'integer',recording:'boolean',nextOffset:['integer','null'] }),
  'runtime.copy':basic({ status:'string',text:'string',recordsVersion:'string',count:'integer',recording:'boolean',nextOffset:['integer','null'] }),
  'runtime.clear':basic({ status:'string',removed:'integer' }),
  'recovery.restore':resolutionPlan, 'recovery.keep':resolutionPlan,
  'recovery.merge':{ type:'object',oneOf:[resolutionPlan,basic({ status:'string',proposalId:'string',nextOffset:'integer',totalLength:'integer' })] },
  'recovery.apply':basic({ status:'string',resolution:'string',docId:'string',version:'string',bufferVerified:'boolean',disk:'string' }),
  'recovery.export':{ type:'object',oneOf:[basic({ status:'string',planId:'string',expiresAt:'integer',parts:'array' }),basic({ status:'string',outputs:'array' })] },
  'recovery.delete':{ type:'object',anyOf:[basic({ status:'string',planId:'string',permanent:'boolean' }),basic({ status:'string',recoveryId:'string' }),basic({ status:'string',outputs:'array' })] },
  'recovery.list':basic({ status:'string',recoveryVersion:'string',items:'array',current:'object',damaged:'integer',interrupted:'integer',nextOffset:['integer','null'] }),
  'recovery.diff':basic({ status:'string',recoveryVersion:'string',left:'object',right:'object',identical:'boolean',continued:'boolean',nextPageId:['string','null'] }),
  'bridge.check':basic({ status:'string',protocol:'string',expires:'integer',elapsedMs:'integer',client:'string',policy:'string',editing:'boolean',savingUnconfirmed:'boolean' }),
  'bridge.audit':recordList, 'bridge.clear':cleared, 'assignment.clear':cleared,
  'assignment.result':{ type:'object',oneOf:[recordList,basic({ status:'string',receiptId:'string',result:['string','null'],verified:['string','null'] })] },
  'document.undo': historyResult, 'document.redo': historyResult,
  'bridge.capabilities':{ ...basic({protocol:'string',paired:'boolean',available:'array',unavailable:'object',aliases:'object'}),
    allOf:[{if:{properties:{paired:{const:true}}},then:{required:['authorization'],properties:{authorization:basic({preset:'string',policy:'string',
      lifetime:'string',scope:'string',expiresAt:'integer',verifiedInstance:'boolean',canSave:'boolean',continuous:'boolean'})}},else:{not:{required:['authorization']}}}] },
  'document.active': basic({ id: 'string', version: 'string', displayName: 'string', hostInstanceId: 'string' }),
  'document.read': fragment, 'heading.outline': page, 'section.read': fragment, 'diagnostic.list': page, 'image.references': page,
  'document.save': basic({ clientId: 'string', docId: 'string', version: 'string', status: 'string' }),
  'document.save-status': basic({ clientId: 'string', docId: 'string', version: 'string', status: 'string' }),
  'workflow.read': basic({ status: 'string' }), 'workflow.change': basic({ status: 'string', configVersion: 'string' }),
  'workflow.run': basic({ status: 'string', clientId: 'string', steps: 'array' }),
  'workflow.status': basic({ status: 'string', clientId: 'string', steps: 'array' }),
  'workflow.cancel': basic({ status: 'string', clientId: 'string', steps: 'array' }),
  'template.read': basic({ configVersion: 'string', status: 'string' }),
  'template.change': basic({ configVersion: 'string', status: 'string' }),
  'config.inspect': { type: 'object', oneOf: [basic({ configVersion: 'string', items: 'array', numbering: 'array', canUndo: 'boolean' }),
    basic({ configVersion: 'string', items: 'array', presets: 'array', total: 'integer', nextOffset: ['integer','null'] }),
    basic({ configVersion: 'string', id: 'string', slot: 'integer', style: 'object' })] },
  'config.change': basic({ configVersion: 'string', items: 'array', numbering: 'array', canUndo: 'boolean', status: 'string' }),
  'module.plan-switch': basic({ planId: 'string', generation: 'integer', steps: 'array', expiresAt: 'integer' }),
  'module.apply-switch': basic({ planId: 'string', generation: 'integer', changed: 'array', status: 'string' }),
  'edit.ownership': basic({ state: 'string', mine: 'boolean', policy: 'string' }),
  'edit.execute': basic({ proposalId: 'string', status: 'string', bufferVerified: 'boolean', version: 'string', docId: 'string' }),
  'action.list': page, 'action.invoke': { type:'object', oneOf:[basic({ capabilityId:'string',schemaVersion:'integer',generation:'integer',result:'object' }),
    basic({ capabilityId:'string',schemaVersion:'integer',generation:'integer',proposalId:'string',paged:'boolean' })] },
  operations: basic({ proposalId: 'string', sourceVersion: 'string', status: 'string', bufferVerified: 'boolean' }),
  tasks: basic({ taskId: 'string', status: 'string', done: 'integer', total: 'integer', outputs: 'array' }),
  inbox: basic({ status: 'string' }),
}
const aliases = tools.map(tool => {
  const { service, id, inputSchema } = route(tool)
  const outputSchema = outputs[id] ?? outputs[service]
  ensure(outputSchema && !bindings.has(id),'Missing output or duplicate route: ' + tool)
  const base = { document: 'session', inbox: 'assignments', tasks: 'tasks', operations: 'operations' }[service]
  return { id, tool, service, inputSchema, outputSchema, tests: id.startsWith('file.drag') ? ['src/agent-bridge/markdown-transfer.test.ts','src/file-transfer/file-copy-service.test.ts'] : id.startsWith('remote.profile') ? ['src/agent-bridge/repository-profiles.test.ts','src/image-management/repository-preferences.test.ts'] : id.startsWith('uploader.') ? ['src/agent-bridge/uploader.test.ts','src/image-management/typora-uploader-switch.test.ts'] : id.startsWith('project.') ? ['src/agent-bridge/project-images.test.ts','src/image-management/image-project-migration.test.ts'] : ['image.package','image.package-plan','image.receive','image.receive-plan'].includes(id) ? ['src/agent-bridge/repositories.test.ts','src/image-management/image-share-package.test.ts'] : ['image.pin','image.pin-plan','image.offline-copy','image.offline-copy-plan'].includes(id) ? ['src/agent-bridge/repositories.test.ts','src/image-management/image-offline-service.test.ts'] : ['image.dual-link','image.dual-link-plan','image.batch-upload','image.batch-upload-plan'].includes(id) ? ['src/agent-bridge/repositories.test.ts','src/image-management/github-resources.test.ts','src/image-management/document-image-batch-service.test.ts'] : ['image.batch-download','image.batch-download-plan'].includes(id) ? ['src/agent-bridge/repositories.test.ts','src/image-management/document-image-batch-service.test.ts'] : ['image.web-download','image.web-download-plan','image.web-localize','image.web-localize-plan'].includes(id) ? ['src/agent-bridge/repositories.test.ts','src/image-management/authorized-web-image.test.ts'] : ['image.cancel','image.window-work'].includes(id) ? ['src/agent-bridge/window-image-work.test.ts','src/agent-bridge/tasks.test.ts'] : ['image.share','image.share-plan'].includes(id) ? ['src/agent-bridge/inline-share.test.ts','src/image-management/image-inline.test.ts'] : ['image.insert-plan','image.replace-plan','image.place'].includes(id) ? ['src/agent-bridge/image-placement.test.ts','src/image-management/image-inline.test.ts'] : ['image.download-selected','image.download-plan','image.download-document','image.download-document-plan','image.localize-plan','image.localize'].includes(id) ? ['src/agent-bridge/repositories.test.ts','src/image-management/image-download-service.test.ts'] : ['image.upload','image.upload-plan'].includes(id) ? ['src/agent-bridge/repositories.test.ts','src/image-management/image-asset-index.test.ts','src/image-management/image-upload-service.test.ts'] : ['image.sources','image.source-read','image.copy'].includes(id) ? ['src/agent-bridge/image-sources.test.ts'] : ['remote.create-plan','remote.create','remote.update-plan','remote.update','share.plan','share.publish','remote.scopes','remote.connection','remote.list','remote.read'].includes(id) ? ['src/agent-bridge/repositories.test.ts','src/image-management/github-resources.test.ts'] : ['image.scope','image.scope-plan'].includes(id) ? ['src/agent-bridge/image-policy.test.ts','src/image-management/image-document-scope-service.test.ts','src/image-management/image-library-inspection.test.ts'] : id === 'gallery.summary' ? ['src/agent-bridge/operations.test.ts','src/image-management/image-library-center.test.ts'] : ['gallery.local','gallery.verify','gallery.index'].includes(id) ? ['src/agent-bridge/operations.test.ts','src/image-management/local-library.test.ts'] : ['image.convert','image.execute'].includes(id) ? ['src/agent-bridge/operations.test.ts','src/agent-bridge/tasks.test.ts'] : documentFile(id) || id.startsWith('document.open') || id.startsWith('document.file-') ? ['src/agent-bridge/operations.test.ts'] : id.startsWith('paragraph.') ? ['src/agent-bridge/typography.test.ts','src/heading-numbering/paragraph-indent-v2-eligibility.test.ts','src/heading-numbering/paragraph-layout-store.test.ts'] : tool.includes('_dispatch') ? ['src/agent-bridge/assignments.test.ts'] : id.startsWith('document.lock') ? ['src/agent-bridge/document-lock.test.ts','src/document-utilities/document-edit-guard.test.ts'] : ['export.settings','export.layout-inspect'].includes(id) ? ['src/agent-bridge/typography.test.ts','src/heading-numbering/export-layout.test.ts'] : id.startsWith('typography.') ? ['src/agent-bridge/typography.test.ts','src/heading-numbering/typography-control.test.ts'] : id.startsWith('host.') ? ['src/agent-bridge/host-settings.test.ts','src/infrastructure/host-update-reminder.test.ts'] : runtimeDiagnostic(id) ? ['src/agent-bridge/runtime-diagnostics.test.ts'] : recoveryResolution(id) ? ['src/agent-bridge/recovery.test.ts','src/document-utilities/document-protection.test.ts'] : recoveryRead(id) || recoveryEffect(id) ? ['src/agent-bridge/recovery.test.ts','src/infrastructure/document-recovery-store.test.ts'] : recordsPermissions[id] ? ['src/agent-bridge/assignments.test.ts'] : historyRoute(id) ? ['src/agent-bridge/operations.test.ts'] : id.startsWith('workflow.') ? ['src/core/workflow.test.ts','src/agent-bridge/operations.test.ts'] : id.startsWith('template.') ? ['src/settings/setting-templates.test.ts','src/agent-bridge/operations.test.ts'] : ['src/agent-bridge/' + base + '.test.ts'] }
})
for (const [tool,{ id,inputSchema }] of Object.entries(connectorTools)) {
  ensure(outputs[id] && !tools.includes(tool) && !bindings.has(id),'Duplicate or incomplete connector route: ' + tool)
  aliases.push({ id,tool,service:'connector',inputSchema,outputSchema:outputs[id],tests:['src/agent-bridge/window-routing.test.ts'] })
}
const routes = new Map(aliases.map(row => [row.id,row]))
ensure(routes.size === tools.length + Object.keys(connectorTools).length,'Duplicate protocol id')
// Offline recovery remains usable when the module providing IPC is absent. These
// profiles have a separate authority from the fixed, desktop-approved library route.
const localRoute = (preview,apply,operation) => {
  const describe = name => {
    const {run,args,inputSchema,outputSchema} = moduleCommands[name]
    ensure(typeof run === 'function' && args.join() === inputSchema.required.join(),'Invalid local command: ' + name)
    if (operation) ensure(inputSchema.properties.operation.enum.includes(operation),'Invalid operation: ' + operation)
    return { command:name,args,inputSchema,outputSchema }
  }
  return { entry:'scripts/developer.mjs',target:'isolated-profile',authority:'authorized-workspace-terminal',
    service:'scripts/module-manager.mjs',restartRequired:true,preview:describe(preview),apply:describe(apply),
    ...(operation && {fixed:{operation}}) }
}
const localModules = {
  'module.enable': localRoute('switch_plan','switch_apply'),
  'module.install': { ...localRoute('module_plan','module_apply','install'),composition:localRoute('stage_candidate','activate_candidate') },
  'module.remove': localRoute('module_plan','module_apply','uninstall'),
  'module.update': localRoute('module_plan','module_apply','update'),
  'module.rollback': localRoute('preview_rollback','rollback_candidate'),
}
function approvedRoute(rollback) {
  const route = localRoute('library_plan','library_apply')
  ensure(route.preview.args.join() === 'grant,instance,destination' &&
    route.apply.args.join() === 'grant,instance,destination,token' &&
    ['added','removed','updates','nextModules'].every(k => route.preview.outputSchema.required.includes(k)),
    'Incomplete installation contract')
  return { ...route,target:'approved-library',authority:'desktop-installation-grant',
    service:'scripts/library-installation.mjs',policy:'scripts/installation-grant.mjs',
    offline:true,scope:'whole-combination',
    ...(rollback ? { fixed:{destination:'rollback'},requiresRollbackGrant:true } : { destination:'approved-checked-build' }) }
}
const switchPlan = routes.get('module.plan-switch'), switchApply = routes.get('module.apply-switch')
ensure(switchPlan?.inputSchema.properties.intent.enum.join() === 'enable,disable,reload' &&
  switchApply?.inputSchema.required.includes('ownerEpoch') && switchApply.inputSchema.required.includes('planId') &&
  switchApply.inputSchema.properties.receiptId && !switchApply.inputSchema.required.includes('receiptId'),'Incomplete switch/receipt contract')
const formatMethods = new Map([
  ['format.apply',['apply']], ['format.create',['create']], ['format.edit',['edit','rename','move']], ['format.delete',['delete']],
  ['format.detach',['apply','inherit']], ['format.visibility',['visibility','restorePresets']], ['format.reset',['reset']],
])
const actions = inventory.map(row => {
  const { id, effect } = row, mod = modules.get(row.moduleId), binding = bindings.get(id)
  const copy = numberedFormat(id)
  if (copy) ensure(row.moduleId === (copy === 'heading-md' ? 'headings' : 'code-caption') &&
    routes.get('export.document')?.inputSchema.properties.format.enum.includes(copy),'Missing numbered export contract: ' + id)
  const windows = id === 'window.list'
  if (windows) ensure(routes.get('window.select')?.inputSchema.required.join() === 'windowId' && routes.get(id)?.service === 'connector','Missing window selector')
  const dispatch = id === 'assignment.dispatch'
  if (dispatch) ensure(['targets','plan','preview','dispatch','status','cancel'].every(key => routes.has('assignment.' + key)) &&
    routes.get('assignment.plan')?.inputSchema.properties.purpose.enum.join() === 'document,selection,section,structure,diagnostics,polish,resources,delivery' &&
    routes.get(id)?.inputSchema.required.includes('planId'),'Incomplete peer dispatch contract')
  const indent = id === 'paragraph.indent'
  if (indent) ensure(row.moduleId === 'paragraph' && mod.provides.includes(id) && routes.has('paragraph.inspect') &&
    ['ownerEpoch','index','configVersion'].every(key => routes.get(id)?.inputSchema.required.includes(key)) &&
    routes.get(id)?.inputSchema.properties.method.enum.join() === 'force-indent,force-flush,auto','Incomplete paragraph indent contract')
  const localize = id === 'image.localize'
  const download = id === 'image.download'
  if (download || localize) {
    const name = localize ? 'image.localize' : 'image.download-document'
    ensure(['ownerEpoch','candidateHash','planId'].every(k=>routes.get(name)?.inputSchema.required.includes(k)) &&
      routes.get(name+'-plan')?.inputSchema.properties.targets.maxItems === 24 && routes.has('remote.list') && routes.has('image.references'),
      'Incomplete document GitHub download contract')
    const web = localize ? 'image.web-localize' : 'image.web-download'
    ensure(['ownerEpoch','candidateHash','planId'].every(k=>routes.get(web)?.inputSchema.required.includes(k)) &&
      routes.get(web+'-plan')?.inputSchema.properties.targets.maxItems === 24 && routes.has('task.status') && routes.has('task.cancel'),
      'Incomplete document web image contract')
  }
  if (download) ensure(['ownerEpoch','candidateHash','planId'].every(k=>routes.get('image.download-selected')?.inputSchema.required.includes(k)) &&
    routes.get('image.download-plan')?.inputSchema.properties.targets.maxItems === 24 && routes.has('remote.list'),
    'Incomplete selected repository download contract')
  const upload = id === 'image.upload'
  if (upload) ensure(['slot','resourceId','method'].every(k=>routes.get('image.upload-plan')?.inputSchema.required.includes(k)) &&
    ['ownerEpoch','candidateHash','planId'].every(k=>routes.get(id)?.inputSchema.required.includes(k)) && routes.has('image.sources') &&
    routes.get('image.upload-plan').inputSchema.properties.method.enum.join() === 'new,reuse-identical' && routes.has('remote.scopes'),
    'Incomplete local image upload contract')
  const inlineCopy = id === 'image.copy-inline', imageCopy = inlineCopy || id === 'image.copy'
  if (imageCopy) ensure(routes.get('image.copy')?.inputSchema.properties.method.enum.join() === 'original,info,rendered,inline-markdown' &&
    routes.get('image.copy').inputSchema.required.includes('resourceId') && routes.has('image.references') && routes.has('image.sources') &&
    routes.get('image.source-read')?.inputSchema.required.includes('resourceId'),'Incomplete authorized image copy')
  const remoteWrite = id === 'remote.create' || id === 'remote.update'
  if (remoteWrite) {
    const plan = routes.get(id+'-plan')?.inputSchema
    ensure(row.moduleId === 'github' && mod.provides.includes('github.repositories') && routes.has('remote.list') &&
      ['ownerEpoch','planId','candidateHash'].every(k=>routes.get(id)?.inputSchema.required.includes(k)) &&
      (id === 'remote.create' ? ['target','slot','name'] : ['target','resourceId']).every(k=>plan?.required.includes(k)) &&
      plan.properties.targets.maxItems === 1 && plan.properties.target.enum.join() === 'markdown,image','Incomplete scoped repository write')
  }
  const transfer = id==='file.drag'
  const profile = id==='remote.profile'
  const uploader = id==='uploader.switch'
  const project = ['project.migrate','project.rollback','project.cleanup'].includes(id)
  const packages = id === 'image.package' || id === 'image.receive'
  if (transfer) ensure(['ownerEpoch','candidateHash','planId'].every(k=>routes.get(id)?.inputSchema.required.includes(k)) &&
    routes.get('file.drag-plan')?.inputSchema.properties.conflict.enum.join()==='reject' && routes.has('task.status') && routes.has('task.cancel'),
    'Incomplete file copy contract')
  if (profile) ensure(['ownerEpoch','candidateHash','planId'].every(k=>routes.get(id)?.inputSchema.required.includes(k)) &&
    routes.get('remote.profile-plan')?.inputSchema.properties.method.enum.join()==='create,save,select,clear' && routes.has('remote.profile-inspect') &&
    routes.has('task.status') && routes.has('task.cancel'),'Incomplete local repository preferences')
  if (uploader) ensure(['ownerEpoch','candidateHash','planId'].every(k=>routes.get(id)?.inputSchema.required.includes(k)) &&
    routes.get('uploader.plan')?.inputSchema.properties.method.enum.join()==='select,restore' &&
    routes.has('task.status') && routes.has('task.cancel'),'Incomplete native uploader contract')
  if (project) ensure(['ownerEpoch','candidateHash','planId'].every(k=>routes.get(id)?.inputSchema.required.includes(k)) &&
    routes.get(id+'-plan')?.inputSchema.required.includes(id==='project.migrate' ? 'method' : 'resourceId') &&
    routes.has('task.status') && routes.has('task.cancel'),'Incomplete project migration')
  if (packages) ensure(['ownerEpoch','candidateHash','planId'].every(k=>routes.get(id)?.inputSchema.required.includes(k)) &&
    routes.get(id+'-plan')?.inputSchema.required.includes('name') && (id==='image.receive' || routes.get(id+'-plan').inputSchema.properties.method.enum.join()==='folder,zip') &&
    routes.has('task.status') && routes.has('task.cancel'),'Incomplete portable image package')
  const offline = id === 'image.pin' || id === 'image.offline-copy'
  if (offline) ensure(['ownerEpoch','candidateHash','planId'].every(k=>routes.get(id)?.inputSchema.required.includes(k)) &&
    routes.get(id+'-plan')?.inputSchema.required.includes(id === 'image.pin' ? 'version' : 'name') && routes.has('task.status') && routes.has('task.cancel'),
    'Incomplete offline image contract')
  const dualLink = id === 'image.dual-link'
  if (dualLink) ensure(['ownerEpoch','candidateHash','planId'].every(k=>routes.get(id)?.inputSchema.required.includes(k)) &&
    ['offset','slot'].every(k=>routes.get('image.dual-link-plan')?.inputSchema.required.includes(k)) && routes.has('image.batch-upload') &&
    routes.has('image.batch-download') && routes.has('task.cancel') && routes.has('task.status'),'Incomplete dual link contract')
  const batchUpload = id === 'image.batch-upload'
  if (batchUpload) ensure(row.moduleId === 'image-edit' && ['ownerEpoch','candidateHash','planId'].every(k=>routes.get(id)?.inputSchema.required.includes(k)) &&
    ['offset','method','slot'].every(k=>routes.get('image.batch-upload-plan')?.inputSchema.required.includes(k)) && routes.has('image.sources') &&
    routes.has('image.upload') && routes.has('task.cancel') && routes.has('task.status'),'Incomplete paged image uploads')
  const batchDownload = id === 'image.batch-download'
  if (batchDownload) ensure(row.moduleId === 'image-edit' && ['ownerEpoch','candidateHash','planId'].every(k=>routes.get(id)?.inputSchema.required.includes(k)) &&
    ['offset','target'].every(k=>routes.get('image.batch-download-plan')?.inputSchema.required.includes(k)) && routes.has('image.web-download') &&
    routes.has('image.download-document') && routes.has('task.cancel') && routes.has('task.status'),'Incomplete paged image downloads')
  const windowCancel = id === 'image.cancel'
  if (windowCancel) ensure(row.moduleId === 'image-edit' && routes.get(id)?.inputSchema.properties.method.enum.join() === 'upload,download,conversion' &&
    ['ownerEpoch','resourceId','method'].every(k=>routes.get(id)?.inputSchema.required.includes(k)) && routes.has('image.window-work') &&
    routes.has('task.status') && routes.has('task.cancel'),'Incomplete window image cancellation')
  const inlineShare = id === 'image.share'
  if (inlineShare) ensure(row.moduleId === 'image-edit' && mod.provides.includes('image.convert') &&
    routes.get('image.share-plan')?.inputSchema.required.includes('name') && routes.get('export.document')?.inputSchema.properties.format.enum.includes('object-md') &&
    ['ownerEpoch','candidateHash','planId'].every(k=>routes.get(id)?.inputSchema.required.includes(k)) && routes.has('task.status') && routes.has('task.cancel'),
    'Incomplete numbered inline copy')
  const manifestShare = id === 'share.create'
  if (manifestShare) ensure(['planId','ownerEpoch','candidateHash'].every(k => routes.get('share.publish')?.inputSchema.required.includes(k)) &&
    routes.get('share.plan')?.inputSchema.properties.targets.maxItems === 64 && routes.has('remote.list'),'Incomplete cross-repository plan')
  const remoteRead = ['remote.connection','gallery.list','remote.read'].includes(id)
  if (remoteRead) ensure(catalog.find(m=>m.id === 'github')?.provides.includes('github.repositories') && routes.has('remote.scopes') &&
    ['remote.connection','remote.list'].every(k => routes.get(k)?.inputSchema.required.includes('slot')) &&
    routes.get('remote.read')?.inputSchema.required.includes('resourceId') && routes.has('gallery.local'),'Incomplete repository read contract')
  const initialize = id === 'image.initialize' || id === 'gallery.initialize'
  const globalPolicy = initialize || id === 'image.settings' || id === 'gallery.switch'
  const imageScope = id === 'image.scope' || globalPolicy
  if (imageScope) ensure(catalog.find(m => m.id === 'library')?.provides.includes('library.policy') &&
    ['ownerEpoch','target','planId','version'].every(k => routes.get('image.scope')?.inputSchema.required.includes(k)) &&
    ['patch','clear','switch','initialize'].every(k => routes.get('image.scope-plan')?.inputSchema.properties.method.enum.includes(k)) &&
    ['document','folder','global'].every(k => routes.get('image.scope-plan')?.inputSchema.properties.target.enum.includes(k)), 'Missing scoped image contract')
  const overview = ({ 'gallery.summary':'summary','image.usage':'usage','image.effective':'effective' })[id]
  if (overview) ensure(catalog.find(m => m.id === 'library')?.provides.includes('library.overview') &&
    routes.get('gallery.summary')?.inputSchema.properties.method.enum.includes(overview),'Missing storage inspection mode: ' + id)
  const gallery = id === 'gallery.verify' || id === 'gallery.index'
  if (gallery) ensure(mod.provides.includes('library.list') && routes.has('gallery.local') && routes.get('gallery.verify')?.inputSchema.required.includes('resourceId') &&
    ['ownerEpoch','resourceId','planId'].every(k => routes.get('gallery.index')?.inputSchema.required.includes(k)),'Incomplete local library selection')
  const placement = id === 'image.insert' || id === 'image.replace'
  if (placement) ensure(row.moduleId === 'image-edit' && mod.provides.includes('image.placement') && routes.has('image.sources') && routes.has('image.references') &&
    ['planId','ownerEpoch','candidateHash'].every(key=>routes.get('image.place')?.inputSchema.required.includes(key)) &&
    ['resourceId','target',...(id === 'image.insert' ? ['index','name'] : ['targets'])].every(key=>routes.get(id+'-plan')?.inputSchema.required.includes(key)) &&
    routes.get('image.replace-plan')?.inputSchema.properties.targets.maxItems === 1 && routes.has('task.status') && routes.has('task.cancel'),
    'Incomplete image placement contract')
  const conversion = id === 'image.convert'
  if (conversion) ensure(mod.provides.includes(id) && routes.get(id)?.inputSchema.properties.action.enum.join() === 'embed,extract,relative,absolute,migrate,save' &&
    routes.get(id).inputSchema.properties.targets.maxItems === 24 &&
    routes.get(id)?.inputSchema.properties.target.enum.join() === 'document-directory' && routes.get(id)?.inputSchema.properties.conflict.enum.join() === 'reject' &&
    routes.get('image.execute')?.inputSchema.required.join() === 'taskId,ownerEpoch' && routes.has('task.cancel') && routes.has('task.status'),'Incomplete image conversion contract')
  const tabs = id==='tabs.close'
  if (tabs) ensure(row.moduleId==='navigation' && routes.get('tabs.close-plan')?.inputSchema.properties.target.enum.join()==='window,isolated-exit' &&
    ['docId','version','generation','target','unsaved'].every(key=>routes.get('tabs.close-plan')?.inputSchema.required.includes(key)) &&
    routes.get('tabs.close-plan')?.inputSchema.properties.unsaved.enum.join()==='reject' &&
    ['docId','version','generation','planId','ownerEpoch'].every(key=>routes.get(id)?.inputSchema.required.includes(key)),'Incomplete close tabs contract')
  const reveal = id==='file.reveal'
  if (reveal) ensure(row.moduleId==='navigation' && routes.get(id)?.inputSchema.properties.target.enum.join()==='tree,explorer' &&
    ['docId','version','generation','target','ownerEpoch'].every(key=>routes.get(id)?.inputSchema.required.includes(key)),'Incomplete file reveal contract')
  const open = id === 'document.open'
  if (open || documentFile(id)) ensure(['planId','ownerEpoch'].every(k => routes.get('document.open')?.inputSchema.required.includes(k)) &&
    routes.get('document.open-plan')?.inputSchema.properties.unsaved.enum.join() === 'reject,verified-copy' &&
    !!routes.get('document.open-plan')?.inputSchema.properties.copyPlanId,'Incomplete native open contract')
  const file = documentFile(id)
  if (file) ensure(['planId','ownerEpoch'].every(k => routes.get(id)?.inputSchema.required.includes(k)) &&
    routes.get('document.file-plan')?.inputSchema.properties.method.enum.join() === 'create,save-as' &&
    routes.get('document.file-status')?.inputSchema.required.join() === 'planId','Incomplete document file contract')
  const lock = id === 'document.lock'
  if (lock) ensure(routes.has('document.lock-state') && routes.get(id)?.inputSchema.properties.method.enum.join() === 'lock,unlock' &&
    routes.get(id)?.inputSchema.required.includes('ownerEpoch'),'Incomplete document lock contract')
  const print = id === 'export.settings'
  if (print) ensure(routes.has('export.layout-inspect') && routes.get(id)?.inputSchema.properties.target.enum.join() === 'once,document,global' &&
    routes.get(id)?.inputSchema.required.includes('ownerEpoch'),'Incomplete print settings contract')
  const typography = id === 'typography.settings' || id === 'typography.template'
  if (typography) ensure(routes.has('typography.inspect') && routes.get(id)?.inputSchema.required.includes('ownerEpoch') &&
    routes.get(id)?.inputSchema.required.includes('configVersion') && routes.get(id)?.inputSchema.properties.method.enum.join() ===
    (id === 'typography.settings' ? 'patch,reset,academic,apply,undo' : 'create,delete'),'Incomplete typography contract')
  const hostSettings = id === 'host.settings'
  if (hostSettings) ensure(routes.get('host.plan')?.inputSchema.properties.method.enum.join() === 'suppress,restore,check' &&
    routes.has('host.inspect') && routes.get(id)?.inputSchema.required.includes('ownerEpoch'),'Incomplete host settings contract')
  const replacement = id === 'document.replace'
  if (replacement) ensure(routes.get(id)?.inputSchema.properties.overwrite.enum.join() === 'current-buffer' &&
    routes.get(id).inputSchema.required.includes('totalLength'),'Missing whole-document replacement contract')
  const format = copy ?? id.match(/^export\.(docx|html|pdf|png)$/)?.[1]
  const local = localModules[id], switching = id === 'module.enable'
  const library = local && !switching && approvedRoute(id === 'module.rollback')
  const exceptions = id === 'heading.override' || id === 'heading.clear'
  const headingRule = exceptions || ['heading.automatic','heading.visibility','heading.settings'].includes(id)
  const numbering = headingRule || /^(figure|table|code|formula|object)\.rules$/.test(id)
  const methods = formatMethods.get(id), formats = id === 'format.list'
  const settings = !!methods || numbering || ['ui.settings','code.settings','toc.settings','diagnostic.settings'].includes(id)
  const diagnosticFix = id === 'diagnostic.fix' && ['table.caption','code.caption','heading.reconcile'].every(action =>
    bindings.get(action)?.preview && bindings.get(action)?.effect === 'resource-write') &&
    routes.get('diagnostic.propose')?.inputSchema.properties.mode.enum.includes('safeBatch')
  const route = routes.get(download ? 'image.download-selected' : inlineCopy ? 'image.copy' : placement ? id+'-plan' : manifestShare ? 'share.publish' : id === 'gallery.list' ? 'remote.list' : imageScope ? 'image.scope' : overview ? 'gallery.summary' : diagnosticFix ? 'diagnostic.propose' : formats ? 'config.inspect' : settings ? 'config.change' : format ? 'export.document' : switching ? 'module.apply-switch' : id)
  const view = binding?.effect === 'view' && viewOwner(id) === row.moduleId && binding.editOwnership === 'document-exclusive'
  const ledger = id === 'heading.reconcile' && row.moduleId === 'headings' && binding?.effect === 'resource-write' &&
    binding.preview && binding.editOwnership === 'document-exclusive' && binding.permissions.join() === 'document.write,heading.ownership'
  const headingWrite = isHeadingWrite(id) && row.moduleId === 'headings' &&
    binding?.effect === 'buffer-write' && binding.preview && binding.editOwnership === 'document-exclusive' && binding.permissions.join() === 'document.write'
  const objectWrite = isObjectWrite(id) && row.moduleId === 'code-caption' && binding?.effect === 'buffer-write' && binding.preview &&
    binding.editOwnership === 'document-exclusive' && binding.permissions.join() === (id === 'object.reuse-image' ? 'document.write,resource.read' : 'document.write')
  const imageWrite = imageOwner(id) === row.moduleId && binding?.effect === 'buffer-write' && binding.preview &&
    binding.editOwnership === 'document-exclusive' && binding.permissions.join() === 'document.write'
  const captionName = nameOwner(id) === row.moduleId && binding?.effect === 'resource-write' && binding.preview &&
    binding.editOwnership === 'document-exclusive' && binding.permissions.join() === 'document.write,caption.names'
  const navigationWrite = structureIds.includes(id) && row.moduleId === 'navigation' && navigationIds.includes(id) &&
    binding?.effect === 'buffer-write' && binding.preview && binding.editOwnership === 'document-exclusive' && binding.permissions.join() === 'document.write'
  const properties = id === 'document.properties' && row.moduleId === 'source-safety' && binding?.effect === 'buffer-write' &&
    binding.preview && binding.editOwnership === 'document-exclusive' && binding.permissions.join() === 'document.write,document.properties'
  const localResource = binding?.permissions.includes('resource.index-inspect')
  const callable = properties || !!library || (ledger || captionName || objectWrite || imageWrite || !!route || (binding?.effect === 'read' && !localResource) || view || headingWrite || navigationWrite)
  const status = callable ? ['tabs.close','file.reveal','image.copy','image.copy-inline','runtime.snapshot','runtime.copy','file.copy-path','document.selection','code.copy','heading.copy','outline.inspect','outline.dump'].includes(id) ? 'UI_ADAPTER' : 'CALLABLE' : 'GAP'
  const imageList = ['image.search','image.locate','image.validate'].includes(id) && row.moduleId === 'image-edit'
  const outline = id.startsWith('outline.') && row.moduleId === 'headings' && binding
  const fileRead = id === 'file.copy-path' || id === 'file.transfer-status'
  if (fileRead) ensure(row.moduleId === 'navigation' && navigationIds.includes(id) && binding?.effect === 'read' &&
    binding.permissions.join() === (id === 'file.copy-path' ? 'document.read,file.path' : 'file.transfer-status'),'Missing file read contract: ' + id)
  const tests = localResource ? ['src/resources/resources.test.ts'] : id === 'document.show-properties' ? ['src/heading-numbering/typography-control.test.ts']
    : properties || id === 'document.properties-read' ? ['src/agent-bridge/document-properties.test.ts','src/modules/document-properties-session.test.ts']
    : id === 'document.retire-layout'
    ? ['src/heading-numbering/document-properties.test.ts','src/modules/document-properties-session.test.ts','src/main-save.test.ts']
    : local ? ['scripts/verify-module-installation.mjs','scripts/verify-developer.mjs',
    ...(switching ? ['src/agent-bridge/operations.test.ts','src/core/module-manager.test.ts'] : ['scripts/verify-installation-grant.mjs'])] : tabs ? ['src/agent-bridge/document-tabs.test.ts','src/agent-bridge/persistent-grant.test.ts','src/document-utilities/document-view-context-menu.test.ts'] : reveal ? ['src/agent-bridge/current-file-reveal.test.ts'] : fileRead ? ['src/agent-bridge/operations.test.ts','src/document-utilities/document-view-context.test.ts'] : outline ? ['src/modules/outline-actions.test.ts','src/agent-bridge/operations.test.ts'] : copy ? ['src/agent-bridge/operations.test.ts','src/agent-bridge/export.test.ts'] : id === 'section.locate' || id === 'section.fold' ? ['src/agent-bridge/operations.test.ts'] : id === 'diagnostic.panel' ? ['src/modules/diagnostic-actions.test.ts','src/agent-bridge/operations.test.ts'] : id === 'diagnostic.locate' ? ['src/agent-bridge/operations.test.ts'] : captionName ? ['src/heading-numbering/caption-store.test.ts','src/agent-bridge/operations.test.ts'] : objectWrite ? ['src/heading-numbering/object-number-persistence-service.test.ts','src/agent-bridge/operations.test.ts'] : imageList ? ['src/modules/image-list-actions.test.ts','src/agent-bridge/operations.test.ts'] : imageWrite ? ['src/modules/image-actions.test.ts','src/agent-bridge/operations.test.ts'] : ledger || headingWrite ? ['src/heading-numbering/numbering-persistence-service.test.ts','src/agent-bridge/operations.test.ts'] : numbering || methods || formats ? [headingRule || methods || formats ? 'src/modules/heading-rules.test.ts' : 'src/modules/object-rules.test.ts','src/agent-bridge/operations.test.ts'] : settings ? ['src/settings/ui-configuration.test.ts','src/agent-bridge/operations.test.ts'] : binding?.effect === 'buffer-write' ? ['src/agent-bridge/operations.test.ts'] : route?.tests ?? (id === 'document.selection' ? ['src/modules/document-selection.test.ts']
    : view ? ['src/agent-bridge/operations.test.ts','src/document-utilities/content-block-toolbar-controller.test.ts']
    : binding && id.startsWith('module.') ? ['src/core/module-manager.test.ts','src/agent-bridge/session.test.ts']
    : id === 'heading.copy' ? ['src/modules/numbered-copy.test.ts','src/heading-numbering/numbered-selection.test.ts']
    : id === 'formula.facts' ? ['src/modules/formula-action.test.ts']
    : binding && id.startsWith('heading.') ? ['src/heading-numbering/numbering-persistence-service.test.ts']
    : ['object.list','object.read','object.links'].includes(id) ? ['src/agent-bridge/operations.test.ts']
    : binding && (id.endsWith('.facts') || id === 'object.conflicts') ? ['src/heading-numbering/object-number-persistence-service.test.ts']
    : binding ? ['src/agent-bridge/session.test.ts','src/document-utilities/content-block-toolbar-controller.test.ts'] : [])
  for (const test of tests) ensure(fs.existsSync(test),'Missing test: ' + test)
  const doc = effect === 'buffer-write' || effect === 'save'
  const ui = row.commands.flatMap(command => commandSites.get(command).map(site => ({ command, ...site })))
  const permissionKey = formats ? 'config.read' : settings ? 'config.write' : format ? 'export' : ({ 'document.active':'document.read','document.save':'document.save','document.read':'document.read',
    'heading.outline':'document.inspect','section.read':'document.inspect','diagnostic.list':'document.inspect',
    'diagnostic.propose':'propose','image.references':'resources','gallery.list':'gallery','share.create':'share',
    'diagnostic.fix':'propose','image.download':'transfer' })[id]
  const permission = library ? [local.authority,library.authority,...(library.requiresRollbackGrant ? ['allowRollback'] : [])] : switching ? ['document.write','module.inspect','moduleManage'] : tabs ? ['document.write','tabs.close'] : reveal ? ['document.write','file.reveal'] : transfer ? ['document.write','resource.transfer','markdownCopy'] : profile ? ['document.write','remote.profiles','profileManage'] : uploader ? ['document.write','host.uploader','uploaderSwitch'] : project ? ['document.write','resource.transfer','projectMigrate',...(id==='project.migrate' ? [] : ['resource.delete',id==='project.rollback' ? 'projectRollback' : 'projectCleanup'])] : packages ? ['document.write','export.create',id==='image.package' ? 'packageExport' : 'packageReceive'] : offline ? ['document.write','export.create',id==='image.pin' ? 'offlinePin' : 'offlineCopy'] : dualLink ? ['sourceImages','imageUpload','imageDownload','repositoryRead','repositoryList','repositoryCheck','resource.upload','resource.download','document.write'] : batchDownload ? ['resource.download','document.write'] : windowCancel ? ['document.write','imageCancel','resource.cancel'] : inlineShare ? ['document.write','imageShare','export.create'] : placement ? ['imagePlace','sourceImages','resource.transfer','document.write'] : download || localize ? ['imageDownload','repositoryRead','repositoryList','repositoryCheck','resource.download','document.write',...(localize ? ['imageLocalize','resource.transfer'] : [])] : upload || batchUpload ? ['sourceImages','imageUpload','repositoryCheck','repositoryList','resource.upload','document.write'] : imageCopy ? ['copyImages'] : remoteWrite ? ['repositoryCheck','repositoryList','document.write',...(id === 'remote.create' ? ['repositoryCreate','resource.create'] : ['repositoryUpdate','resource.overwrite'])] : manifestShare ? ['repositoryCheck','repositoryList','repositoryShare','resource.share','document.write'] : remoteRead ? ['repositoryCheck',...(id === 'remote.connection' ? [] : ['repositoryList']),...(id === 'remote.read' ? ['repositoryRead'] : [])] : globalPolicy ? ['document.write','imageGlobal',...(initialize ? ['imageLocations','imageInitialize','imageAutomation'] : id === 'gallery.switch' ? ['imageLocations'] : [])] : imageScope ? ['document.write'] : overview ? ['libraryStats'] : gallery ? id === 'gallery.verify' ? ['libraryRead'] : ['libraryRead','libraryIndex','document.write'] : conversion ? ['document.write','imageConvert'] : file || open ? ['document.write',id] : windows ? ['configured-window'] : indent ? ['document.write','paragraph.write'] : dispatch ? ['document.read','sendPeer'] : lock ? ['document.lock','document.write'] : print ? ['document.write','print.write'] : typography ? ['document.write',id === 'typography.settings' ? 'typography.write' : 'typography.manage'] : hostSettings ? ['hostRead','document.write'] : runtimeDiagnostic(id) ? id === 'runtime.clear' ? ['runtimeRead','runtimeClear'] : ['runtimeRead'] : recoveryResolution(id) ? ['document.write','recovery.resolve'] : recoveryEffect(id) ? ['recoveryRead',id] : recoveryRead(id) ? ['document.read','recoveryRead'] : historyRoute(id) ? ['document.write','document.history'] : replacement ? ['propose','replaceDocument'] : permissionKey && [permissionKey]
  if (id === 'format.delete' || id === 'format.reset') permission.push('config.delete-format')
  return { ...row, ui, status, ...(outline && binding.effect === 'read' && { effect:'read',uiEffect:effect,
    adapter:'Compare native outline structure with the live heading frame without probe labels or console output' }), ...(['file.copy-path','code.copy','heading.copy'].includes(id) && { effect: 'read', uiEffect: effect, adapter: 'Return the same source text without changing the system clipboard' }), moduleVersion: mod.version, dependencies: mod.required, lifecycle: mod.activation ?? 'host',
    risk: doc ? 'content' : effect === 'read' || binding?.effect === 'read' ? 'disclosure' : effect === 'view' ? 'focus' : 'external-change',
    tool: library ? null : route?.tool ?? (callable ? 'inkchapter_invoke_action' : null), ...(format && { fixed: { format } }),
    ...((methods || formats) && { service: 'src/modules/heading-formats.ts', fixed: formats ? { formatOffset: 0 } : { operation: 'format' }, methods }),
    ...(diagnosticFix && { service:'src/document-utilities/agent-fix-plan.ts',workflow:id,
      repairActions:['table.caption','code.caption','heading.reconcile'],modes:['selected','allSafe','safeBatch'] }),
    ...(dispatch && { service:'src/agent-bridge/outbox.ts',risk:'disclosure',effect:'external-disclosure',uiEffect:effect,
      receiverPermissions:['document.read','dispatch','receivePeer'],planTool:'assignment.plan',previewTool:'assignment.preview',
      statusTool:'assignment.status',cancelTool:'assignment.cancel' }),
    ...(globalPolicy && { service:'src/image-management/global-image-policy.ts',requiresAny:['library'],planTool:'image.scope-plan',
      fixed:{ target:'global' },planMethod:initialize ? 'initialize' : id === 'gallery.switch' ? 'switch' : 'patch',handoffOnly:true,locationPermission:'imageLocations',
      ...(initialize && { initialization:'src/image-management/library-initialization.ts',nonEmptyPermission:'imageAdopt' }),
      transferPermission:'imageAutomation',statusTool:'task.status',cancelTool:'task.cancel' }),
    ...(imageScope && !globalPolicy && { service:'src/image-management/image-policy-edit.ts',requiresAny:['library'],planTool:'image.scope-plan',
      targetPermissions:{ document:'imageDocument',folder:'imageFolder' },transferPermission:'imageAutomation',handoffOnly:true,
      statusTool:'task.status',cancelTool:'task.cancel' }),
    ...(overview && { service:'src/image-management/library-overview.ts',requiresAny:['library'],fixed:{ method:overview },
      statusTool:'task.status',cancelTool:'task.cancel',scope:'current-storage' }),
    ...((download || localize) && { alternative:{ scope:'approved-web-origins',source:'image.references',
      planTool:localize ? 'image.web-localize-plan' : 'image.web-download-plan',executeTool:localize ? 'image.web-localize' : 'image.web-download',
      permissions:['webDownload','resource.download','document.write',...(localize ? ['webLocalize','resource.transfer'] : [])],
      service:'src/image-management/authorized-web-image.ts',tests:['src/agent-bridge/repositories.test.ts','src/image-management/authorized-web-image.test.ts'] } }),
    ...(localize && { service:'src/agent-bridge/selected-download.ts',scope:'selected-document-references',planTool:'image.localize-plan',
      statusTool:'task.status',cancelTool:'task.cancel',listTool:'remote.list',inspectTool:'image.references',handoffOnly:true }),
    ...(download && { documentPlanTool:'image.download-document-plan',documentExecuteTool:'image.download-document',inspectTool:'image.references',service:'src/agent-bridge/selected-download.ts',requiresAny:['github'],scope:'selected-image-destination',planTool:'image.download-plan',
      statusTool:'task.status',cancelTool:'task.cancel',listTool:'remote.list',handoffOnly:true,
      legacyTool:'resource.propose',legacyPermissions:['transfer','resources'] }),
    ...(upload && { service:'src/agent-bridge/selected-upload.ts',requiresAny:['github'],scope:'selected-image-directory',planTool:'image.upload-plan',
      statusTool:'task.status',cancelTool:'task.cancel',listTool:'image.sources',scopesTool:'remote.scopes',handoffOnly:true,
      legacyTool:'resource.propose',legacyPermissions:['transfer','resources','remoteWrite'] }),
    ...(imageCopy && { ...(inlineCopy && { method:'inline-markdown' }),service:'src/agent-bridge/image-sources.ts',scope:'document-reference',inspectTool:'image.references',
      statusTool:'task.status',cancelTool:'task.cancel',delivery:'paged-content',sourcesTool:'image.sources',sourcePermission:'sourceImages' }),
    ...(remoteWrite && { service:'src/agent-bridge/repository-write.ts',requiresAny:['github'],scope:'selected-destination',planTool:id+'-plan',
      statusTool:'task.status',cancelTool:'task.cancel',listTool:'remote.list',sourceTool:'image.references',handoffOnly:true }),
    ...(transfer && { service:'src/agent-bridge/markdown-transfer.ts',scope:'paired-markdown-directories',requiresAny:['navigation'],planTool:'file.drag-plan',
      handoffOnly:true,statusTool:'task.status',cancelTool:'task.cancel',conflict:'reject',network:false,sourceRetained:true }),
    ...(profile && { service:'src/agent-bridge/repository-profiles.ts',scope:'paired-repository-config',requiresAny:['github'],planTool:'remote.profile-plan',
      handoffOnly:true,statusTool:'task.status',cancelTool:'task.cancel',clearPermissions:['profileClear'],network:false }),
    ...(uploader && { service:'src/agent-bridge/uploader.ts',scope:'typora-profile',requiresAll:['image-edit','github'],planTool:'uploader.plan',
      handoffOnly:true,statusTool:'task.status',cancelTool:'task.cancel',network:false }),
    ...(project && { service:'src/agent-bridge/project-images.ts',scope:'paired-project-directories',requiresAny:['library'],planTool:id+'-plan',
      handoffOnly:true,statusTool:'task.status',cancelTool:'task.cancel',conflict:'reject',network:false }),
    ...(packages && { service:'src/agent-bridge/image-packages.ts',scope:'authorized-package-directories',requiresAny:['github'],planTool:id+'-plan',
      handoffOnly:true,statusTool:'task.status',cancelTool:'task.cancel',conflict:'reject',network:false }),
    ...(offline && { service:'src/agent-bridge/offline-images.ts',scope:'authorized-offline-root',requiresAny:['github'],planTool:id+'-plan',
      sourcePermissions:{ repository:'repositoryRead',web:'webDownload' },...(id==='image.pin' && { replacePermissions:['offlineRefresh','export.overwrite'] }),
      statusTool:'task.status',cancelTool:'task.cancel',handoffOnly:true }),
    ...(dualLink && { service:'src/agent-bridge/dual-links.ts',scope:'document-image-pairs',pageSizePerDirection:4,planTool:'image.dual-link-plan',
      order:['image.batch-download','image.batch-upload'],sourcesTool:'image.sources',listTool:'remote.list',optionalPermissions:['webDownload'],
      statusTool:'task.status',cancelTool:'task.cancel',handoffOnly:true,requiresAny:['github'] }),
    ...(batchUpload && { service:'src/agent-bridge/document-uploads.ts',scope:'listed-document-files',pageSize:4,planTool:'image.batch-upload-plan',
      sourcesTool:'image.sources',statusTool:'task.status',cancelTool:'task.cancel',handoffOnly:true,requiresAny:['github'] }),
    ...(batchDownload && { service:'src/agent-bridge/document-downloads.ts',scope:'distinct-document-urls',pageSize:4,planTool:'image.batch-download-plan',
      sourcePermissions:{ repository:['imageDownload','repositoryRead','repositoryList','repositoryCheck'],web:['webDownload'] },
      statusTool:'task.status',cancelTool:'task.cancel',handoffOnly:true }),
    ...(windowCancel && { service:'src/agent-bridge/window-image-work.ts',scope:'standalone-window',inspectTool:'image.window-work',
      statusTool:'task.status',sessionCancelTool:'task.cancel',handoffOnly:true }),
    ...(inlineShare && { service:'src/agent-bridge/inline-share.ts',scope:'document-directory',planTool:'image.share-plan',
      numbering:'object-md',conflict:'reject',statusTool:'task.status',cancelTool:'task.cancel',handoffOnly:true }),
    ...(manifestShare && { service:'src/agent-bridge/repositories.ts',requiresAny:['github'],scope:'selected-destination',planTool:'share.plan',
      statusTool:'task.status',cancelTool:'task.cancel',listTool:'remote.list',handoffOnly:true,legacyTool:'share.create',
      legacyPermissions:['share','gallery','remoteWrite'] }),
    ...(remoteRead && { service:'src/agent-bridge/repositories.ts',requiresAny:['github'],scope:'selected-profiles',scopesTool:'remote.scopes',
      statusTool:'task.status',cancelTool:'task.cancel',...(id === 'remote.read' && { listTool:'remote.list' }) }),
    ...(id === 'gallery.list' && { localTool:'gallery.local',localPermission:'libraryRead',legacyTool:'gallery.list' }),
    ...(gallery && { service:'src/agent-bridge/gallery.ts',scope:'configured-library',listTool:'gallery.local',statusTool:'task.status',cancelTool:'task.cancel',
      ...(id === 'gallery.index' && { planTool:'gallery.verify',handoffOnly:true }) }),
    ...(placement && { service:'src/agent-bridge/image-placement.ts',executeTool:'image.place',inspectTool:'image.references',scope:'selected-image-source',
      sourcesTool:'image.sources',handoffOnly:true,methodPermissions:{ absolute:'filePath' },statusTool:'task.status',cancelTool:'task.cancel' }),
    ...(conversion && { service:'src/agent-bridge/assets.ts',executeTool:'image.execute',inspectTool:'image.references',scope:'document-directory',
      handoffOnly:true,methodPermissions:{ absolute:'filePath' },statusTool:'task.status',cancelTool:'task.cancel',legacyApproval:'resource.propose' }),
    ...(tabs && {service:'src/agent-bridge/document-tabs.ts',scope:'window-saved-documents',isolatedExit:{automation:'unattended-test',singleSavedEntry:true,verifyExit:true},handoffOnly:true,requiresAny:['navigation'],planTool:'tabs.close-plan',reconnect:true}),
    ...(reveal && {service:'src/infrastructure/current-file-reveal.ts',scope:'current-document',handoffOnly:true,requiresAny:['navigation'],selectionReadback:true}),
    ...(open && { service:'src/agent-bridge/open-document.ts',planTool:'document.open-plan',handoffOnly:true,reconnect:true,
      scope:'document-directory',unsaved:['reject','verified-copy'],copyPermission:'document.save-as' }),
    ...(file && { service:'src/agent-bridge/document-files.ts',openTool:'document.open',openPermission:'document.open',planTool:'document.file-plan',statusTool:'document.file-status',
      handoffOnly:true,scope:'document-directory',conflict:'reject',switchesDocument:false,...(id==='document.save-as' && { verifiedSwitch:'document.open-plan',copyReceipt:'copyPlanId' }) }),
    ...(windows && { selectTool:'window.select',scope:'configured-only' }),
    ...(indent && { inspectTool:'paragraph.inspect',handoffOnly:true }),
    ...(lock && { service:'src/document-utilities/document-edit-guard.ts',inspectTool:'document.lock-state',handoffOnly:true }),
    ...(print && { service:'src/heading-numbering/export-layout.ts',inspectTool:'export.layout-inspect',requiresAny:['pdf','png'],
      scopes:{ once:'print.write',document:'print.write',global:'print.manage' } }),
    ...(typography && { service:'src/heading-numbering/typography-preferences.ts',inspectTool:'typography.inspect',
      scopes:id === 'typography.settings' ? { doc:'typography.write',folder:'typography.manage',global:'typography.manage' } : { templates:'typography.manage' } }),
    ...(fileRead && { service:'src/modules/file-actions.ts' }),
    ...(hostSettings && { service:'src/infrastructure/host-update-reminder.ts',inspectTool:'host.inspect',planTool:'host.plan',
      methodPermissions:{ suppress:'host.write',restore:'host.write',check:'host.check' } }),
    ...(runtimeDiagnostic(id) && { service:'src/agent-bridge/runtime-diagnostics.ts',target:'document' }),
    ...(['runtime.snapshot','runtime.copy'].includes(id) && { effect:'read',uiEffect:effect,risk:'disclosure',
      adapter:'Return sanitized events for the current document generation without console or clipboard mutation' }),
    ...(recoveryResolution(id) && { service:'src/agent-bridge/recovery-resolution.ts',applyTool:'recovery.apply' }),
    ...((recoveryRead(id) || recoveryEffect(id)) && { service:'src/agent-bridge/recovery.ts' }),
    ...(recordsPermissions[id] && { service:id === 'bridge.check' ? 'src/agent-bridge/bridge.ts' : 'src/agent-bridge/session-records.ts' }),
    ...(historyRoute(id) && { service:'src/agent-bridge/history.ts', handoffOnly:true, commandSource:'edit.ownership' }),
    ...(replacement && { service:'src/agent-bridge/replacement.ts',partialEdit:'edit.propose',previewTool:'edit.preview' }),
    ...(outline && { service:'src/modules/outline-actions.ts' }),
    ...(copy && { service: 'src/agent-bridge/numbered-export.ts', workflow: id }),
    ...(imageList && { service: 'src/modules/image-list-actions.ts' }),
    ...(imageWrite && { service: 'src/modules/image-actions.ts', ...(id === 'image.style' && { workflow: id }) }),
    ...((id === 'section.locate' || id === 'section.fold' || navigationWrite) && { service: 'src/modules/navigation-actions.ts' }),
    ...((id === 'diagnostic.locate' || id === 'diagnostic.panel') && { service: 'src/modules/diagnostic-actions.ts' }),
    ...(captionName && { service: 'src/modules/caption-name-actions.ts' }),
    ...(objectWrite && (isObjectProposal(id) ? { service:'src/modules/document-object-actions.ts' } : { service:'src/modules/object-source-actions.ts', workflow:id })),
    ...(ledger && { service:'src/modules/heading-source-actions.ts' }),
    ...(headingWrite && { service: 'src/modules/heading-source-actions.ts', workflow: id }),
    ...(numbering && { fixed: { operation: 'numbering', settings: { kind: id.split('.')[0] } },
      service: id === 'object.rules' ? 'src/modules/object-policies.ts' : exceptions ? 'src/modules/heading-exceptions.ts' : id === 'heading.settings' ? 'src/modules/heading-policies.ts' : headingRule ? 'src/modules/heading-rules.ts' : 'src/modules/object-rules.ts', validator: 'src/core/object-rule-contract.ts', workflow: id }),
    ...(local && { local, service:switching ? 'src/core/module-manager.ts' : library.service }),
    ...(library && { approvedLibrary:library }),
    ...(switching && { planTool:'module.plan-switch',handoffOnly:true,scope:'installed-combination',
      methodPermissions:{enable:['module.enable'],disable:['module.disable'],reload:['module.enable','module.disable']},
      disconnect:{permission:'module.disconnect',status:'ACCEPTED_DISCONNECT',independentVerification:true} }),
    permissions: binding?.permissions ?? recordsPermissions[id] ?? (permission ?? null),
    target: binding?.target ?? (windows ? 'window' : indent || runtimeDiagnostic(id) ? 'document' : recordsPermissions[id] ? 'session' : effect === 'module-change' ? 'installation' : effect === 'config-write' ? 'user' : 'document'),
    editOwnership: binding?.editOwnership ?? (switching || doc || file || open || tabs || reveal || transfer || profile || uploader || project || packages || offline || dualLink || batchUpload || batchDownload || windowCancel || inlineShare || download || localize || upload || remoteWrite || manifestShare || imageScope || id === 'gallery.index' || indent || lock || settings || print || typography || hostSettings || recoveryResolution(id) ? 'document-exclusive' : 'none'),
    schemaVersion: binding?.schemaVersion ?? (route || library ? 1 : null),
    transport: library ? { protocol:'local-cli/1',service:library.entry,command:library.apply.command } : route ? { protocol, service: route.service } : null,
    inputSchema: binding?.inputSchema ?? route?.inputSchema ?? library?.apply.inputSchema ?? null,
    outputSchema: binding?.outputSchema ?? route?.outputSchema ?? library?.apply.outputSchema ?? null,
    preview: binding?.preview ?? (switching || library ? true : overview || imageCopy || remoteRead ? false : gallery ? id === 'gallery.index' : file || open || tabs || dispatch || hostSettings || id === 'runtime.clear' || recoveryEffect(id) || recoveryResolution(id) ? true : recordsPermissions[id] ? id.endsWith('.clear') : route ? route.service === 'tasks' && id !== 'image.references' || route.service === 'operations' : null),
    rollback: binding?.rollback ?? (library ? 'verified-previous-combination' : switching ? 'inverse' : uploader ? 'paired-backup' : project && id!=='project.rollback' ? 'project.rollback' : file ? 'none' : indent || lock ? 'inverse' : doc || settings || typography ? 'undo' : 'none'),
    idempotency: binding?.idempotency ?? (id === 'runtime.copy' ? 'read-only' : route?.inputSchema.properties.clientId ? 'request-key' : effect === 'read' ? 'read-only' : 'none'),
    tests, ...(status === 'GAP' && { reason: binding ? 'No authorized remote path' : 'No complete remote contract' }) }
})
const gaps = actions.filter(row => row.status === 'GAP').length
const stats = { actions: actions.length, gaps, commands: mapped.size, settingsPages: settingsPages.length, modules: catalog.length }
export const manifest = { protocol, stats, settingsPages, modules: catalog.map(({ id,version,settings,required,optional }) =>
  ({ id,version,settings,required,optional })), aliases, actions }
if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  for (const dir of ['artifacts',out]) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir)
    ensure(fs.realpathSync(dir) === path.resolve(dir) && fs.lstatSync(dir).isDirectory(),'Unexpected audit directory')
  }
  const temp = path.join(fs.mkdtempSync(path.join(out,'report-')),'manifest.json')
  fs.writeFileSync(temp, JSON.stringify(manifest,null,2) + '\n',{ flag: 'wx' })
  fs.renameSync(temp,path.join(out,'manifest.json'))
  fs.rmdirSync(path.dirname(temp))
  console.log(JSON.stringify(stats))
  if (process.argv.includes('--require-complete')) ensure(!gaps,'Unresolved actions: ' + gaps)
}
