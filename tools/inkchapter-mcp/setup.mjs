// Bundled separately. No setup method is registered on the MCP server.
import fs from 'node:fs'
import { isolatedTarget } from './isolated.mjs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { execFileSync,spawnSync } from 'node:child_process'
import { reviewFailureMessage,reviewResponse } from '../inkchapter-broker/review-result.mjs'
import { configPublication,directBatchRecoveryPending,publishDirectBatch,recoverDirectBatch,snapshotConfig,validateDirectRows } from './direct-batch.mjs'
import { reviewDirectBatch } from './direct-batch-review.mjs'
import { resolveImageSettings } from '../../src/image-management/image-settings.ts'
import { composeConfig,nativeConfigs } from './config-plan.mjs'
import { checkConnector } from './connector-check.mjs'
import { ClientTrust,isolatedKeys,qaResourceKeys } from '../../src/agent-bridge/client-trust.ts'
import { identity,readVerified } from '../../src/agent-bridge/local-target.ts'
import { instanceDigest,verifyInstance } from '../../src/agent-bridge/instance-proof.ts'
import { effectivePermissions,missingPermissions,resolvePreset } from '../../src/agent-bridge/access-presets.ts'
import { TaskGrant,dynamicPlan,untilRevoked } from '../../src/agent-bridge/task-grant.ts'
import { permissions,connectorVersion } from '../../src/agent-bridge/protocol.ts'
import { bindDirectories,directoryRoles } from '../../src/agent-bridge/image-directories.ts'

const random=()=>randomBytes(16).toString('hex')
const ensure=value=>{if (!value) throw Error('INVALID_SETUP')}
const base=path.join(process.env.LOCALAPPDATA,'InkChapter')
const exe=path.join(base,'AgentBridge','InkChapterBroker.exe')
const entry=path.join(base,'AgentBridge','inkchapter-mcp.cjs')
const options={encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','ignore'],maxBuffer:1024}
function review(lines) {
  ensure(lines.every(line=>typeof line==='string' && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(line)))
  const result=spawnSync(exe,['review-local-trust'],{...options,input:lines.join('\n'),timeout:180000})
  reviewResponse(result,output=>ensure(output===''))
}
function planConfig(client,file,instance) {
  const name={codex:'config.toml',trae:'mcp.json',dsh:'cordis.patch.yml'}[client]
  const toml=client==='trae' && /^(?:[a-z0-9-]+\.)?traecli\.toml$/i.test(path.basename(file))
  ensure(toml || path.basename(file)===name)
  const dir=path.dirname(file),parent=identity(dir,true)
  const snapshot=snapshotConfig(file,dir)
  const previous=snapshot?.bytes
  const {next,migration,preview}=composeConfig(client,entry,instance,previous,toml)
  const current=()=>{
    if (identity(dir,true)!==parent) return false
    const live=snapshotConfig(file,dir)
    return snapshot ? live?.binding===snapshot.binding && live.bytes.equals(previous) : live===null
  }
  return {current,migration,preview,batchPublication:()=>configPublication({file,dir,parent,previous:snapshot,next,current}),publish() {
    ensure(current())
    const backup=file+'.before-inkchapter-'+random()
    if (previous) fs.writeFileSync(backup,previous,{flag:'wx',mode:0o600})
    const staged=file+'.pending-'+random()
    fs.writeFileSync(staged,next,{flag:'wx',mode:0o600})
    ensure(current() && readVerified(staged,2*1024*1024,dir).toString('utf8')===next)
    if (previous) fs.renameSync(staged,file)
    else {fs.linkSync(staged,file);fs.unlinkSync(staged)}
    ensure(readVerified(file,2*1024*1024,dir).toString('utf8')===next)
    return previous?path.basename(backup):null
  }}
}
function repositories(items) {
  ensure(Array.isArray(items) && items.length<=12 && new Set(items.map(r=>r.slot)).size===items.length)
  return items.map(item=>{
    ensure(Object.keys(item).every(k=>['slot','dataRoot','cli','share','create','update','upload'].includes(k)))
    const {slot,cli,share,create,update,upload}=item
    ensure(Number.isInteger(slot) && slot>=0 && slot<12 && typeof cli==='boolean')
    const root=item.dataRoot.replaceAll('/',path.sep)
    const raw=JSON.parse(readVerified(path.join(root,'ranzhi.inkchapter.json'),4*1024*1024,root).toString('utf8'))
    const settings=resolveImageSettings(raw?.settings?.image),profile=settings.remoteProfiles[slot]
    ensure(settings.enabled && settings.initialized && profile?.enabled && profile.branch && profile.urlStrategy!=='custom')
    const risks={share,create,update,upload}
    ensure(Object.values(risks).every(v=>v===undefined || v==='private' || v==='public'))
    const label=[root,profile.owner+'/'+profile.repository,profile.branch,profile.remoteDirectory||'/',cli?'GitHub CLI':'Windows 凭据',JSON.stringify(risks)].join(' · ')
    return {label,choice:{slot,cli,...risks,binding:JSON.stringify([root,profile])}}
  })
}
async function existing(store,client,instance) {
  const hello={host:random(),instance,challenge:random(),label:'local-setup',version:connectorVersion}
  const fingerprint=verifyInstance(hello,execFileSync(exe,['prove',instance,instanceDigest(hello)],{...options,timeout:5000}))
  ensure(fingerprint)
  const saved=await store.document(fingerprint)
  ensure(saved && !store.paused(saved.receipt))
  const prior=JSON.parse(saved.payload)
  ensure(prior.context===JSON.stringify(['direct-v1',client]) && prior.expires===untilRevoked && prior.choice==='save')
  return {fingerprint,saved,prior}
}
// The desktop batch reviewer uses the existing instance and original grant generation.
export async function prepareResources(file) {
  const {client,instance}=JSON.parse(readVerified(file,16384).toString('utf8'))
  ensure(['codex','trae','dsh'].includes(client) && typeof instance==='string' && /^[a-f0-9]{32}$/.test(instance))
  const store=new ClientTrust(base),{fingerprint,saved,prior}=await existing(store,client,instance)
  ensure(prior.automation==='unattended-test' && prior.preset==='develop' && prior.boundary==='folder' && prior.launch &&
    prior.permissions.includes('workflowRun'))
  const missing=missingPermissions(effectivePermissions(prior.permissions),qaResourceKeys)
  const dataRoot=path.join(prior.root,'.typora','data'),document=prior.launch.document
  const directories={downloadRoot:path.join(prior.root,'QA-Downloads'),sourceRoot:path.join(prior.root,'QA-Images')}
  const compute=()=>{
    ensure(JSON.stringify(isolatedTarget(base,document,prior.launch.exe))===JSON.stringify(prior.launch))
    const [item]=repositories([{slot:0,dataRoot,cli:true,create:'private',update:'private',upload:'private'}])
    const [,profile]=JSON.parse(item.choice.binding)
    ensure(profile.provider==='github' && /^[a-zA-Z0-9_-]+$/.test(profile.owner) && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(profile.repository) &&
      [profile.branch,profile.remoteDirectory].every(v=>v && v.split('/').every(s=>/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(s))))
    const peer={fingerprint,client:{id:client,label:'',version:''}},lease={key:document,markdown:''}
    const access={choice:'save',preset:'develop',permissions:[...prior.permissions,...missing],directories,selected:[item.choice]}
    const task=new TaskGrant(peer,lease,'folder',access,untilRevoked,prior.automation,prior.launch)
    const next=JSON.parse(task.serialize(prior.issued))
    ensure(prior.anchor===next.anchor && prior.root===next.root)
    if (!missing.length) ensure(JSON.stringify(next)===saved.payload)
    else ensure(!prior.repositories.length && !prior.resources.length && !Object.keys(prior.directories).length)
    const delta={keys:missing,repositories:next.repositories,directories,resources:next.resources}
    return {delta,next,profile}
  }
  const state=compute(),{delta,next,profile}=state
  const current=()=>JSON.stringify(compute())===JSON.stringify(state) && store.active(saved.receipt) && !store.paused(saved.receipt)
  const details=['仅新增以下权限，原有身份、编辑策略和安装授权保持不变。','隔离文库：'+prior.root,
    '仅限私有仓库（GitHub CLI）：'+profile.owner+'/'+profile.repository,'分支：'+profile.branch,'资源子目录：'+profile.remoteDirectory,
    '允许列举、读取、新建和更新，不允许删除、公开分享或更改可见性。',
    ...Object.entries(directories).map(([k,v])=>directoryRoles[k]+'：'+v),...missing.map(k=>permissions[k])]
  return {client,fingerprint,root:prior.root,details,delta,changed:!!missing.length,saved,current,expected:JSON.stringify(next)}
}
async function extend(store,arg) {
  const raw=readVerified(arg,16384),request=JSON.parse(raw.toString('utf8'))
  const {client,instance,permissions:keys}=request
  ensure(Object.keys(request).sort().join()==='client,instance,permissions' && ['codex','trae','dsh'].includes(client) &&
    typeof instance==='string' && /^[a-f0-9]{32}$/.test(instance) && Array.isArray(keys) && keys.length &&
    keys.length<=Object.keys(permissions).length && keys.every(k=>typeof k==='string' && Object.hasOwn(permissions,k)))
  const {fingerprint,saved,prior}=await existing(store,client,instance)
  const missing=missingPermissions(effectivePermissions(prior.permissions),keys)
  ensure(resolvePreset(prior.choice,[...prior.permissions,...missing],prior.preset) && missing.every(k=>isolatedKeys.includes(k)))
  if (!missing.length) return {changed:false}
  if (prior.boundary==='dynamic') dynamicPlan(client,prior.policy,
    {...prior,permissions:[...prior.permissions,...missing],selected:[]},prior.automation,prior.issued)
  const current=()=>readVerified(arg,16384).equals(raw) && (!prior.launch ||
    JSON.stringify(isolatedTarget(base,prior.launch.document,prior.launch.exe))===JSON.stringify(prior.launch))
  ensure(current())
  review(['仅增加下列权限，沿用原有身份及目标，持续至撤销。',client+' · '+fingerprint,
    prior.preset+' · '+prior.automation+' · '+prior.boundary+' · '+(prior.root??'原审阅的任务范围'),...missing.map(key=>permissions[key]),
    '不改变目录、仓库及部署范围。是否确认？'])
  await store.addPermissions(saved,missing,current)
  const after=await store.document(fingerprint)
  ensure(after && after.receipt.revision===saved.receipt.revision && missing.every(k=>JSON.parse(after.payload).permissions.includes(k)))
  return {changed:true,added:missing}
}
async function main([command,...args]) {
  if (command==='discover') {
    ensure(process.platform==='win32' && args.length<=1)
    const clients=Object.entries(nativeConfigs(process.env,args[0])).map(([client,file])=>{
      try {
        if (!file || !fs.existsSync(path.dirname(file))) return {client,state:'directory-unavailable'}
        const plan=planConfig(client,file,random())
        ensure(plan.current())
        return {client,state:'ready',preview:plan.preview}
      } catch (error) {
        return {client,state:error.message==='CONFIG_CONFLICT'?'conflict':'unavailable'}
      }
    })
    return {configured:false,clients}
  }
  ensure(process.platform==='win32' && !path.relative(path.join(base,'AgentBridge'),__dirname))
  const brokerBinding=identity(exe,false,base),entryBinding=identity(entry,false,base)
  const store=new ClientTrust(base)
  if (command==='recover-batch') {
    ensure(!args.length)
    const result=await recoverDirectBatch(store,base)
    if (['RECOVERY_REQUIRED','RECOVERY_BUSY'].includes(result.status)) process.exitCode=1
    return result
  }
  if (command==='setup-batch' && directBatchRecoveryPending(base)) throw Error('RECOVERY_REQUIRED')
  if (command==='check-batch' || command==='setup-batch') {
    ensure(args.length===3)
    const checked=args.map(file=>prepareClient(file,true,true))
    validateDirectRows(checked)
    if (command==='check-batch') return {configured:false,clients:checked.map(({client,preset,automation,boundary,migration,preview})=>({client,preset,automation,boundary,migration,preview}))}
    const plans=checked.map((item,index)=>{
      ensure(item.requestCurrent() && item.configCurrent())
      const row=prepareClient(args[index],false,true)
      ensure(item.requestCurrent() && item.configCurrent())
      const binariesCurrent=()=>identity(exe,false,base)===brokerBinding && identity(entry,false,base)===entryBinding
      return {...row,requestCurrent:()=>item.requestCurrent() && row.requestCurrent() && binariesCurrent()}
    })
    const result=await publishDirectBatch(plans,store,base,reviewDirectBatch,undefined,{
      async beforeCommit(client,fingerprint) {
        const row=plans.find(item=>item.client===client && item.fingerprint===fingerprint)
        await checkConnector(entry,client,row.instance)
        return true
      },
    })
    return {...result,connectorHealth:'verified',clientRefresh:'required'}
  }
  const [arg,...extra]=args
  ensure(!extra.length)
  if (command==='extend') return extend(store,arg)
  if (command==='status' && !arg) return {clients:store.list().map(row=>row.fingerprint)}
  if (command==='revoke' || command==='resume') {
    const row=store.list().find(item=>item.fingerprint===arg)
    ensure(row)
    if (command==='resume') {
      review(['恢复以下客户端的自动编辑策略？',arg])
      store.resume(row)
      return {resumed:true}
    }
    review(['撤销以下客户端的本机授权？',arg])
    ensure(store.revoke(row))
    return {revoked:true}
  }
  ensure(command==='setup' || command==='check')
  const item=prepareClient(arg,command==='check')
  if (command==='check') return item
  const {lines,fingerprint,payload,current,plan}=item
  review(lines)
  const receipt=await store.save(fingerprint,payload,current)
  try {
    fs.writeFileSync(path.join(base,fingerprint+'.wake'),fingerprint,{flag:'wx',mode:0o600})
    return {configured:true,fingerprint,backup:plan.publish()}
  }
  catch (error) {store.revoke(receipt);throw error}
}

// The independent QA installer reuses the same validated plan. This does not grant trust.
export function prepareClient(arg,checkOnly,directBatch=false) {
  const requestBinding=identity(arg)
  const raw=readVerified(arg,16384),request=JSON.parse(raw.toString('utf8'))
  ensure(identity(arg)===requestBinding)
  const inputCurrent=()=>identity(arg)===requestBinding && readVerified(arg,16384).equals(raw) && identity(arg)===requestBinding
  const {client,boundary,preset,automation,permissions:keys=[],directories={}}=request
  const dynamic=boundary==='dynamic'
  ensure(dynamic ? directBatch && !Object.hasOwn(request,'document') && !Object.hasOwn(request,'repositories') : !Object.hasOwn(request,'policy'))
  const config=request.config.replaceAll('/',path.sep),document=dynamic?undefined:request.document.replaceAll('/',path.sep)
  ensure(Object.keys(request).every(k=>['client','config','document','boundary','preset','automation','permissions','directories','repositories','typora','policy'].includes(k)))
  ensure(['codex','trae','dsh'].includes(client) && ['read','operate','manage','develop'].includes(preset))
  ensure(['manual','auto-when-safe','unattended-test'].includes(automation))
  if (directBatch) ensure(automation!=='unattended-test' && request.typora===undefined)
  ensure(Array.isArray(keys) && keys.every(key=>typeof key==='string' && Object.hasOwn(permissions,key)) && new Set(keys).size===keys.length)
  ensure(directories && typeof directories==='object' && !Array.isArray(directories) && Object.keys(directories).every(k=>Object.hasOwn(directoryRoles,k)))
  ensure(resolvePreset(preset==='read'?'inspect':'save',keys,preset) && (preset!=='read' || automation==='manual'))
  bindDirectories(directories)
  const approved=repositories(request.repositories??[])
  const selected=approved.map(row=>row.choice)
  const launch=()=>automation==='unattended-test'?isolatedTarget(base,document,request.typora.replaceAll('/',path.sep)):undefined
  ensure(request.typora===undefined || automation==='unattended-test')
  if (automation==='unattended-test') {
    ensure(!selected.length && !Object.keys(directories).length &&
      keys.every(k=>isolatedKeys.includes(k)))
  }
  const instance=random(),plan=planConfig(client,config,instance)
  const access={choice:preset==='read'?'inspect':'save',preset,permissions:keys,directories,selected}
  const policyPlan=()=>dynamicPlan(client,request.policy,access,automation,issued)
  const issued=Date.now(),scope=dynamic?policyPlan():undefined
  const scopeCurrent=()=>!dynamic || JSON.stringify(scope)===JSON.stringify(policyPlan())
  if (checkOnly) {
    ensure(plan.current() && ['document','folder','dynamic'].includes(boundary))
    if (!dynamic) identity(document)
    ensure(preset!=='read' || automation==='manual')
    return {client,preset,automation,boundary,migration:plan.migration,preview:plan.preview,isolated:!!launch(),configured:false,
      ...(directBatch && {config,document,plan,instance,policy:scope?.policy,requestFile:arg,requestCurrent:()=>inputCurrent() && scopeCurrent(),configCurrent:plan.current})}
  }
  const hello={host:random(),instance,challenge:random(),label:'local-setup',version:connectorVersion}
  const fingerprint=verifyInstance(hello,execFileSync(exe,['prove',instance,instanceDigest(hello)],{...options,timeout:5000}))
  ensure(fingerprint)
  const peer={fingerprint,client:{id:client,label:'',version:''}}
  const prepare=()=>dynamic?undefined:new TaskGrant(peer,{key:document,markdown:''},boundary,access,untilRevoked,automation,launch())
  const task=prepare(),payload=dynamic?JSON.stringify(scope):task.serialize(issued)
  const lines=['授权至主动撤销。允许本机签名实例连接、在范围内恢复服务。',client+' · '+fingerprint,
    (plan.migration?'备份并迁移旧临时配置（不继承授权）：':'客户端配置：')+config,'连接入口：'+entry,'权限：'+preset+' · '+automation+(preset==='read'?' · 读取与检查':' · 读取、修改与保存'),
    ...(dynamic?dynamicDetails(scope.policy):[(boundary==='folder'?'本层所有 Markdown 文件：':'单个文档：')+task.root]),
    ...(task?.launch?['允许启动：'+task.launch.exe,'隔离用户目录：'+task.launch.data,'验收稿：'+task.launch.document,...(keys.includes('closeTabs')?['允许仅有已保存验收稿时正常退出隔离窗口，以便重启。']:[])]:[]),
    ...approved.map(row=>row.label),...effectivePermissions(keys).map(k=>permissions[k]),...Object.entries(directories).map(([k,v])=>directoryRoles[k]+'：'+v),
    ...(directBatch?[...configDetails(client,plan.preview,instance),'每端独立授权。可在墨章联通设置中撤销单端授权，使用本机设置工具审阅新增本地权限。',
      '文档与资源操作须通过宿主检查。模块安装、卸载、升级与回退通过受保护的本机安装流程另行核准。']:[]),
    '同一 Windows 用户下可共用实例。获准内容可能发送至外部模型。是否确认？']
  const requestCurrent=()=>inputCurrent() &&
    JSON.stringify(approved)===JSON.stringify(repositories(request.repositories??[])) && (dynamic?scopeCurrent():prepare().serialize(issued)===payload)
  const current=()=>plan.current() && requestCurrent()
  return {client,config,document,preset,automation,boundary,instance,fingerprint,payload,lines,current,plan,
    ...(directBatch && {requestCurrent,requestFile:arg,policy:scope?.policy,isolated:!!task?.launch})}
}
export function configDetails(client,preview,instance) {
  const action={create:'新建',append:'追加',migrate:'迁移旧邀请'}[preview.action]
  return [action+' '+preview.format+' · '+preview.namespace+' · '+preview.priorBytes+' → '+preview.nextBytes+' 字节',
    'stdio · node "'+entry+'" --discover '+(client==='dsh'?'':'--'+client+' ')+'--instance='+instance,
    '当前未连接原生会话。运行时核验客户端与可用工作区，离线审阅不授予任意项目权限。',
    '本批不安装或更新模块。配置冲突将停止。授权生效前连接器自检失败将尝试逐文件回退。',
    preview.backup?'回退点为配置旁 .before-inkchapter- 随机后缀备份。':'回退时仅移除本批新建且未改动的配置。',
    '生效后请在客户端刷新 MCP 或重启连接。宿主唤醒与联通须另行确认，不会关闭文稿。']
}
export function dynamicDetails(policy) {
  return ['动态任务范围。每次任务须明确选择窗口与目标。结束任务释放编辑权，保留本机信任。',
    '当前窗口打开的任意非敏感 Markdown（含项目外）：'+(policy.current?'允许明确选择当前稿':'不允许按当前稿访问'),
    '项目内目标须同时匹配以下已审阅目录及原生工作区。没有可靠工作区时只允许已核准单稿或当前稿。',
    ...policy.projects.map(root=>'项目（含子目录）：'+root),...policy.documents.map(file=>'明确允许的单稿：'+file),
    ...policy.excluded.map(file=>'始终排除：'+file),'禁止访问隐藏目录、系统与应用数据目录。新建和另存须单独授权并明确目标。']
}
if (require.main===module) main(process.argv.slice(2)).then(result=>console.log(JSON.stringify(result)),error=>{
  const known=['RECOVERY_REQUIRED','CONNECTOR_CHECK_FAILED','CONFIG_CONFLICT']
  console.error(reviewFailureMessage(error)??(known.includes(error.message)?error.message:'SETUP_NOT_COMPLETED'));process.exitCode=1
})
