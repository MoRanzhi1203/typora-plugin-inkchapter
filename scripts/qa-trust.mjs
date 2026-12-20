// Independent desktop installer only. No request can supply an approval or an installation path.
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync,unlinkSync,writeFileSync } from 'node:fs'
import path from 'node:path'
import { ClientTrust } from '../src/agent-bridge/client-trust.ts'
import { identity,readVerified } from '../src/agent-bridge/local-target.ts'
import { ensure,root,workspace } from './development-workspace.mjs'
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

async function reviewQaBatch(files,checkOnly) {
  deny(process.platform==='win32' && Array.isArray(files) && files.length>=1 && files.length<=3)
  const w=await workspace()
  deny(!w.dirty && w.branch && !['main','master'].includes(w.branch))
  const base=path.join(process.env.LOCALAPPDATA,'InkChapter')
  for (const name of ['InkChapterBroker.exe','inkchapter-mcp.cjs']) identity(path.join(base,'AgentBridge',name),false,base)
  const ui=path.join(root,'artifacts','agent-review','InkChapterReview.exe')
  const planner=path.join(root,'artifacts','agent','inkchapter-setup.cjs')
  identity(ui,false,root);identity(planner,false,root)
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
  const input=JSON.stringify(plans.map(plan=>card(plan,w)))
  // WinExe has no console. SW_HIDE here also hides its only consent window.
  const answer=execFileSync(ui,[],{input,encoding:'utf8',windowsHide:false,timeout:300000,maxBuffer:2048,stdio:['pipe','pipe','ignore']})
  const chosen=selection(plans,JSON.parse(answer))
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
