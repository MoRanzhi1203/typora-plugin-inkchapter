// Bundled separately. No setup method is registered on the MCP server.
import fs from 'node:fs'
import { isolatedTarget } from './isolated.mjs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { resolveImageSettings } from '../../src/image-management/image-settings.ts'
import { configuration,migrateInvitation } from '../../src/agent-bridge/agents.ts'
import { ClientTrust,isolatedKeys,qaResourceKeys } from '../../src/agent-bridge/client-trust.ts'
import { identity,readVerified } from '../../src/agent-bridge/local-target.ts'
import { instanceDigest,verifyInstance } from '../../src/agent-bridge/instance-proof.ts'
import { effectivePermissions,missingPermissions,resolvePreset } from '../../src/agent-bridge/access-presets.ts'
import { TaskGrant,untilRevoked } from '../../src/agent-bridge/task-grant.ts'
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
  execFileSync(exe,['review-local-trust'],{...options,input:lines.join('\n'),timeout:180000})
}
function planConfig(client,file,instance) {
  const name={codex:'config.toml',trae:'mcp.json',dsh:'cordis.patch.yml'}[client]
  const toml=client==='trae' && /^(?:[a-z0-9-]+\.)?traecli\.toml$/i.test(path.basename(file))
  ensure(toml || path.basename(file)===name)
  const dir=path.dirname(file),parent=identity(dir,true)
  const existing=()=>{
    if (!fs.existsSync(file)) return null
    const before=identity(file,false,dir)
    if (fs.lstatSync(file).size) return readVerified(file,1024*1024,dir)
    ensure(before===identity(file,false,dir))
    return Buffer.alloc(0)
  }
  const previous=existing()
  const prior=previous?.toString('utf8') ?? ''
  ensure(!prior.includes('\uFFFD'))
  const addition=configuration(client,entry,'--discover',instance,toml)
  let next=prior+(prior?'\n':'')+addition+'\n'
  const migration=/inkchapter/i.test(prior)
  if (migration) next=migrateInvitation(client,entry,prior,instance,toml)
  else if (client==='trae' && !toml) {
    const data=JSON.parse(prior||'{}')
    ensure(data && typeof data==='object' && !Array.isArray(data))
    data.mcpServers ??= {}
    ensure(typeof data.mcpServers==='object' && !Array.isArray(data.mcpServers))
    Object.assign(data.mcpServers,JSON.parse(addition).mcpServers)
    next=JSON.stringify(data,null,2)+'\n'
  }
  if (client==='dsh' && prior) ensure(/^\s*- /m.test(prior) && !/^\.\.\./m.test(prior))
  const current=()=>identity(dir,true)===parent && (previous?existing()?.equals(previous):!fs.existsSync(file))
  return {current,migration,publish() {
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
  const current=()=>readVerified(arg,16384).equals(raw) && (!prior.launch ||
    JSON.stringify(isolatedTarget(base,prior.launch.document,prior.launch.exe))===JSON.stringify(prior.launch))
  ensure(current())
  review(['仅增加下列权限，沿用原有身份及目标，持续至撤销。',client+' · '+fingerprint,
    prior.preset+' · '+prior.automation+' · '+prior.boundary+' · '+prior.root,...missing.map(key=>permissions[key]),
    '不改变目录、仓库及部署范围。是否确认？'])
  await store.addPermissions(saved,missing,current)
  const after=await store.document(fingerprint)
  ensure(after && after.receipt.revision===saved.receipt.revision && missing.every(k=>JSON.parse(after.payload).permissions.includes(k)))
  return {changed:true,added:missing}
}
async function main([command,arg,...extra]) {
  ensure(process.platform==='win32' && !extra.length && !path.relative(path.join(base,'AgentBridge'),__dirname))
  identity(exe,false,base);identity(entry,false,base)
  const store=new ClientTrust(base)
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
export function prepareClient(arg,checkOnly) {
  const raw=readVerified(arg,16384),request=JSON.parse(raw.toString('utf8'))
  const {client,boundary,preset,automation,permissions:keys=[],directories={}}=request
  const config=request.config.replaceAll('/',path.sep),document=request.document.replaceAll('/',path.sep)
  ensure(Object.keys(request).every(k=>['client','config','document','boundary','preset','automation','permissions','directories','repositories','typora'].includes(k)))
  ensure(['codex','trae','dsh'].includes(client) && ['read','operate','manage','develop'].includes(preset))
  ensure(['manual','auto-when-safe','unattended-test'].includes(automation))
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
  if (checkOnly) {
    ensure(plan.current() && ['document','folder'].includes(boundary))
    identity(document)
    ensure(preset!=='read' || automation==='manual')
    return {client,preset,automation,boundary,migration:plan.migration,isolated:!!launch(),configured:false}
  }
  const hello={host:random(),instance,challenge:random(),label:'local-setup',version:connectorVersion}
  const fingerprint=verifyInstance(hello,execFileSync(exe,['prove',instance,instanceDigest(hello)],{...options,timeout:5000}))
  ensure(fingerprint)
  const peer={fingerprint,client:{id:client,label:'',version:''}}
  const access={choice:preset==='read'?'inspect':'save',preset,permissions:keys,directories,selected}
  const prepare=()=>new TaskGrant(peer,{key:document,markdown:''},boundary,access,untilRevoked,automation,launch())
  const task=prepare(),issued=Date.now(),payload=task.serialize(issued)
  const lines=['授权至主动撤销。允许本机签名实例连接、在范围内恢复服务。',client+' · '+fingerprint,
    (plan.migration?'备份并迁移旧临时配置（不继承授权）：':'客户端配置：')+config,'权限：'+preset+' · '+automation+(preset==='read'?' · 读取与检查':' · 读取、修改与保存'),
    (boundary==='folder'?'本层所有 Markdown 文件：':'单个文档：')+task.root,
    ...(task.launch?['允许启动：'+task.launch.exe,'隔离用户目录：'+task.launch.data,'验收稿：'+task.launch.document,...(keys.includes('closeTabs')?['允许仅有已保存验收稿时正常退出隔离窗口，以便重启。']:[])]:[]),
    ...approved.map(row=>row.label),...keys.map(k=>permissions[k]),...Object.entries(directories).map(([k,v])=>directoryRoles[k]+'：'+v),
    '同一 Windows 用户下可共用实例。获准内容可能发送至外部模型。是否确认？']
  const current=()=>plan.current() && readVerified(arg,16384).equals(raw) &&
    JSON.stringify(approved)===JSON.stringify(repositories(request.repositories??[])) && prepare().serialize(issued)===payload
  return {client,config,document,preset,automation,boundary,instance,fingerprint,payload,lines,current,plan}
}
if (require.main===module) main(process.argv.slice(2)).then(result=>console.log(JSON.stringify(result)),()=>{
  console.error('SETUP_NOT_COMPLETED');process.exitCode=1
})
