// Independent desktop installer only. No request can supply an approval or an installation path.
import { spawnSync } from 'node:child_process'
import { reviewResponse } from '../tools/inkchapter-broker/review-result.mjs'
import { createRequire } from 'node:module'
import { existsSync,unlinkSync,writeFileSync } from 'node:fs'
import path from 'node:path'
import { ClientTrust } from '../src/agent-bridge/client-trust.ts'
import { identity,readVerified } from '../src/agent-bridge/local-target.ts'
import { ensure,fingerprint,root,workspace } from './development-workspace.mjs'
import { profilePath } from './development-candidate.mjs'
import { reviewAuthority } from './installation-grant.mjs'

const labels = {codex:'Codex',trae:'TRAE',dsh:'DSH'}
const deny = ok => ensure(ok,'BATCH_REJECTED')
export function selection(rows,answer) {
  deny(Array.isArray(answer) && answer.length && answer.length<=rows.length)
  const seen=new Set()
  return answer.map(item=>{
    deny(item && Object.keys(item).sort().join() === 'install,key,review' && typeof item.install==='boolean')
    const row=rows.find(r=>r.fingerprint===item.key && r.review.reviewId===item.review)
    deny(row && !seen.has(row.client))
    seen.add(row.client)
    return {...row,install:item.install}
  })
}

function card(row,w) {
  const {review,request,lines}=row
  const details=[...lines.slice(2,-1),'输入中或状态不明时暂停写入。收回后不会自动抢回。',
    '同一 Windows 用户下可共用实例。']
  const deployment=['源码工作区：'+root,'分支：'+w.branch,'起始提交：'+w.head,
    '仅此隔离安装目录：'+request.config,'当前包：'+review.previous,'可回退包：'+review.rollback,
    '允许安装此来源后续通过校验的兼容候选及回退；不含正式安装。停用此客户端信任后不能继续使用。']
  deny([...details,...deployment].every(s=>typeof s==='string' && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s)))
  return {Client:labels[row.client],Key:row.fingerprint,Review:review.reviewId,
    Details:details.join('\n'),Deployment:deployment.join('\n')}
}

function reviewCards(plans,cards) {
  const ui=path.join(root,'artifacts','agent-review','InkChapterReview.exe')
  identity(ui,false,root)
  // WinExe has no console. SW_HIDE here also hides its only consent window.
  const result=spawnSync(ui,[],{input:JSON.stringify(cards),encoding:'utf8',windowsHide:false,timeout:300000,maxBuffer:2048,stdio:['pipe','pipe','ignore']})
  return reviewResponse(result,output=>selection(plans,JSON.parse(output)))
}

// One decision for a common protected source, never a client or deployment grant.
export function reviewSource(rows,plan,config) {
  const details=['受保护源码迁移 · 仅原隔离目标，保留原权限、撤销及回退。',
    'session.ts：自动取权遇到保存、资源任务或审阅忙时等待，重试仍需核验授权与输入状态。',
    '本机管理器：新增三端统一源码审阅及附属签收；不修改既有客户端或安装授权。',
    '工作区：'+root,'分支：'+plan.branch,'隔离目标：'+config,'已验证基线：'+plan.base,'新提交：'+plan.head,
    '受保护集合 SHA-256：'+plan.boundary,'候选 SHA-256：'+plan.digest,
    '仅此提交及其受保护集合相同、验证通过的兼容后继。原回执停用或撤销即不可用。',
    '全部文件变化（Git 内容 SHA-256）：',...plan.changes.flatMap(file=>[file.name,'旧 '+file.before,'新 '+file.after])]
  deny(details.every(line=>!/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(line)))
  const plans=rows.map(row=>({client:row.client,fingerprint:row.key,review:{reviewId:fingerprint([plan,row.parent])}}))
  const chosen=reviewCards(plans,plans.map(row=>({Client:labels[row.client],Key:row.fingerprint,Review:row.review.reviewId,
    Details:details.join('\n'),Deployment:'',Migration:true})))
  deny(chosen.length===3 && chosen.every(row=>!row.install))
}

// A second operation on the same desktop surface. Only new, sealed resource
// increments are committed; no config publication, new identity or install grant.
export async function extendQaBatch(files,checkOnly=false) {
  deny(process.platform==='win32' && files.length>=1 && files.length<=3 && typeof checkOnly==='boolean')
  const w=await workspace()
  deny(!w.dirty && w.branch && !['main','master'].includes(w.branch))
  const planner=path.join(root,'artifacts','agent','inkchapter-setup.cjs')
  identity(planner,false,root)
  const {prepareResources}=createRequire(import.meta.url)(planner)
  const plans=[]
  for (const file of files) {
    const row=await prepareResources(file)
    deny(!plans.some(p=>p.client===row.client || p.fingerprint===row.fingerprint || p.root!==row.root))
    deny(path.join(row.root,'.typora')===await profilePath(path.basename(row.root)))
    plans.push({...row,review:{reviewId:fingerprint([row.saved.receipt,row.delta,row.details])}})
  }
  const pending=plans.filter(p=>p.changed)
  if (checkOnly || !pending.length) return {pending:pending.map(p=>p.client),changed:[]}
  const selected=reviewCards(pending,pending.map(p=>({Client:labels[p.client],Key:p.fingerprint,
    Review:p.review.reviewId,Details:p.details.join('\n'),Deployment:'',Increment:true})))
  return transaction(async undo=>{
    const store=new ClientTrust(path.join(process.env.LOCALAPPDATA,'InkChapter'))
    for (const row of selected) {
      deny(!row.install && row.current())
      const rollback=await store.addPermissions(row.saved,row.delta,row.current)
      undo.push(()=>deny(rollback()))
      deny(row.current() && (await store.document(row.fingerprint))?.payload===row.expected)
    }
    return {changed:selected.map(p=>p.client)}
  })
}

async function reviewQaBatch(files,checkOnly) {
  deny(process.platform==='win32' && Array.isArray(files) && files.length>=1 && files.length<=3)
  const w=await workspace()
  deny(!w.dirty && w.branch && !['main','master'].includes(w.branch))
  const base=path.join(process.env.LOCALAPPDATA,'InkChapter')
  for (const name of ['InkChapterBroker.exe','inkchapter-mcp.cjs']) identity(path.join(base,'AgentBridge',name),false,base)
  const planner=path.join(root,'artifacts','agent','inkchapter-setup.cjs')
  identity(planner,false,root)
  const {prepareClient}=createRequire(import.meta.url)(planner)
  const clients=new Set(),targets=new Set(),rows=[]
  for (const file of files) {
    const item=prepareClient(file,true)
    const {config,document}=JSON.parse(readVerified(file,16384).toString('utf8'))
    const target=config.replaceAll('/',path.sep),vault=path.dirname(document.replaceAll('/',path.sep))
    deny(item.isolated && item.automation==='unattended-test' && item.preset==='develop' && item.boundary==='folder' &&
      !clients.has(item.client) && !targets.has(target.toLowerCase()) && !existsSync(target) && !item.migration &&
      path.join(vault,'.typora')===await profilePath(path.basename(vault)))
    clients.add(item.client);targets.add(target.toLowerCase())
    rows.push({file,target,client:item.client,vault})
  }
  deny(rows.every(row=>row.vault===rows[0].vault))
  if (checkOnly) return {clients:[...clients],configured:false}
  const plans=[]
  for (const {file,target,client,vault} of rows) {
    const plan=prepareClient(file,false)
    deny(plan.client===client && plan.config===target && plan.document===path.join(vault,'Review.md') &&
      plan.preset==='develop' && plan.automation==='unattended-test' && plan.boundary==='folder' &&
      !existsSync(target) && plan.current())
    const request={config:path.join(vault,'.typora'),instance:plan.instance,jobs:[],allowRollback:true,future:true}
    const review=await reviewAuthority(w,request)
    deny(review.key===plan.fingerprint && review.previous && review.rollback)
    plans.push({...plan,request,review})
  }
  const chosen=reviewCards(plans,plans.map(plan=>card(plan,w)))
  for (const row of chosen) {
    deny(row.current() && !existsSync(row.config))
    deny((await reviewAuthority(await workspace(),row.request)).reviewId===row.review.reviewId)
  }
  return chosen
}

// Only undo files created in this transaction, never a replacement or an existing configuration.
function trackFile(undo,file) {
  const stamp=identity(file)
  undo.push(()=>{if (identity(file)===stamp) unlinkSync(file);else deny(false)})
}
export async function transaction(run) {
  const undo=[]
  try {return await run(undo)} catch (error) {
    let incomplete=false
    for (const rollback of undo.reverse()) try {await rollback()} catch {incomplete=true}
    if (incomplete) throw Error('RECOVERY_REQUIRED')
    throw error
  }
}

export async function setupQaBatch(files,checkOnly,issue) {
  const rows=await reviewQaBatch(files,checkOnly)
  if (checkOnly) return rows
  const base=path.join(process.env.LOCALAPPDATA,'InkChapter'),store=new ClientTrust(base)
  return transaction(async undo=>{
    const configured=[]
    for (const row of rows) {
      const {client,fingerprint,payload,current,plan,config}=row
      deny(!existsSync(config) && current())
      const receipt=await store.save(fingerprint,payload,current)
      undo.push(()=>deny(store.revoke(receipt)))
      if (row.install) await issue(row,receipt,undo)
      deny(store.active(receipt) && current() && !existsSync(config))
      const wake=path.join(base,fingerprint+'.wake')
      writeFileSync(wake,fingerprint,{flag:'wx',mode:0o600})
      trackFile(undo,wake)
      deny(plan.publish()===null)
      trackFile(undo,config)
      configured.push({client,fingerprint,installation:row.install})
    }
    return {configured}
  })
}
