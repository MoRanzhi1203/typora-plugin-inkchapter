import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { spawn,execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { build } from 'esbuild'
import { publishDirectBatch,recoverDirectBatch } from '../tools/inkchapter-mcp/direct-batch.mjs'
import { ClientTrust } from '../src/agent-bridge/client-trust.ts'

const root=fs.realpathSync(process.cwd())
const dir=fs.mkdtempSync(path.join(root,'ink-connector-'))
const base=path.join(dir,'InkChapter'),bridge=path.join(base,'AgentBridge')
const entry=path.join(bridge,'inkchapter-mcp.cjs')
const isolated={protect:async v=>Buffer.from(v).toString('base64'),unprotect:async v=>Buffer.from(v,'base64').toString()}
const approve=cards=>cards.map(({Key:key,Review:review})=>({key,review,install:false}))
const clients=['codex','trae','dsh']
async function exclusive(file,assertBlocked) {
  const script="$ErrorActionPreference='Stop';$s=[IO.File]::Open($env:TEST_CONFIG,'Open','Read','None');try{[Console]::WriteLine('locked');[Console]::ReadLine()|Out-Null}finally{$s.Dispose()}"
  const child=spawn(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,TEST_CONFIG:file},windowsHide:true,timeout:15000})
  const done=once(child,'exit')
  try {
    const [line]=await Promise.race([once(child.stdout,'data'),done])
    assert.equal(String(line).trim(),'locked')
    assertBlocked()
  } finally {child.stdin.end('\n');assert.equal((await done)[0],0)}
}
try {
  fs.mkdirSync(bridge,{recursive:true})
  for (const file of ['inkchapter-mcp.cjs','inkchapter-setup.cjs','InkChapterBroker.exe'])
    fs.copyFileSync(path.join(root,'artifacts/agent',file),path.join(bridge,file))
  const bundle=path.join(dir,'bridge.cjs')
  await build({stdin:{contents:[
    "export {prepareClient,configDetails,dynamicDetails} from './tools/inkchapter-mcp/setup.mjs'",
    "export {composeConfig,nativeConfigs} from './tools/inkchapter-mcp/config-plan.mjs'",
    "export {checkConnector} from './tools/inkchapter-mcp/connector-check.mjs'",
    "export {configuration} from './src/agent-bridge/agents.ts'",
    "export {dynamicPlan} from './src/agent-bridge/task-grant.ts'",
    "export {DirectService} from './src/agent-bridge/direct-service.ts'",
  ].join('\n'),resolveDir:root},outfile:bundle,bundle:true,platform:'node',format:'cjs',
    define:{'process.env.LOCALAPPDATA':JSON.stringify(dir)}})
  const {prepareClient,composeConfig,nativeConfigs,configuration,configDetails,dynamicDetails,
    checkConnector,dynamicPlan,DirectService}=createRequire(import.meta.url)(bundle)
  const id='1'.repeat(32),old='2'.repeat(32)
  const contents=['\uFEFF[projects."D:/inkchapter"]\r\ntrust_level = "trusted"\r\n# untouched\r\n',
    '\uFEFF{\r\n "mcpServers":{"other":{"n":9007199254740993111}}, "custom":-0.00e3\r\n}\r\n',
    '# unknown\r\n[] # unchanged comment\r\n']
  for (const [i,client] of clients.entries()) {
    const compose=raw=>composeConfig(client,entry,id,raw===undefined?undefined:Buffer.from(raw))
    const added=compose()
    assert.equal(added.preview.action,'create')
    assert.throws(()=>compose(added.next),/CONFIG_CONFLICT/)
    const migrated=compose(configuration(client,entry,old))
    assert(migrated.migration && migrated.next.includes('--discover') && !migrated.next.includes(old))
    for (const bad of [['[broken','mcp_servers = 3','x=1\nx=2','[mcp_servers."inkchapter"]\ncustom=1'],
      ['null','[]','{"mcpServers":null}','{"mcpServers":{},"mcpServers":{}}','{"servers":{"inkchapter":{}}}','{"mcpServers":{"inkchapter":null}}'],
      ['a: [','a: 3','- a: 3\n  a: 4','- insert:\n    - id: mcp-inkchapter\n      name: other']][i])
      assert.throws(()=>compose(bad),/CONFIG_CONFLICT/)
    assert.throws(()=>composeConfig(client,entry,id,Buffer.from([255,255])),/CONFIG_CONFLICT/)
  }
  assert.throws(()=>nativeConfigs({},'../invalid'))
  const cli=composeConfig('trae',entry,id,Buffer.from('other = true'),true)
  assert.equal(cli.preview.format,'toml')
  assert(cli.next.includes('--trae'))
  const store=new ClientTrust(base,isolated)
  const doc=path.join(dir,'demo.md')
  fs.writeFileSync(doc,'# Demo')
  let starts=0
  const service=new DirectService(base,{read:()=>({key:doc,markdown:'# Draft'})},()=>starts++,()=>{})
  service.store=store // Test double for OS protection only. No keys or host process.
  const policy={current:true,projects:[],documents:[],excluded:[]}
  const requests=clients.map((client,i)=>{
    const config=path.join(dir,['config.toml','mcp.json','cordis.patch.yml'][i])
    const file=path.join(dir,client+'.json')
    fs.writeFileSync(config,contents[i])
    fs.writeFileSync(file,JSON.stringify({client,config,boundary:'dynamic',policy,preset:'read',automation:'manual',permissions:[]}))
    return {file,config}
  })
  const preflight=()=>requests.map(({file},i)=>{
    const row=prepareClient(file,true,true)
    const payload=JSON.stringify(dynamicPlan(row.client,policy,{choice:'inspect',preset:'read',permissions:[],directories:{},selected:[]},'manual',100))
    const lines=[...configDetails(row.client,row.preview,row.instance),...dynamicDetails(row.policy)]
    assert(lines.some(s=>s.includes(row.preview.namespace)) && lines.some(s=>s.includes('--instance='+row.instance)))
    return {...row,payload,lines,fingerprint:String(i+1).repeat(64)}
  })
  const setup=path.join(bridge,'inkchapter-setup.cjs')
  const checked=JSON.parse(execFileSync(process.execPath,[setup,'check-batch',...requests.map(r=>r.file)],
    {windowsHide:true,env:{...process.env,LOCALAPPDATA:dir},encoding:'utf8'}))
  assert.deepEqual(checked.clients.map(c=>c.preview.format),['toml','json','yaml'])
  assert(!JSON.stringify(checked).includes(dir.split(path.sep).at(-1)))
  await exclusive(requests[0].config,()=>assert.throws(preflight))
  console.log('Connector preflight passed: Windows exclusive lock, legacy migrations, malformed inputs, duplicate names, three formats')
  const unchanged=()=>requests.forEach(({config},i)=>assert.equal(fs.readFileSync(config,'utf8'),contents[i]))
  unchanged()
  await assert.rejects(publishDirectBatch(preflight(),store,base,cards=>{
    fs.appendFileSync(requests[1].config,' ')
    return approve(cards)
  },isolated))
  assert.equal(fs.readFileSync(requests[1].config,'utf8'),contents[1]+' ')
  fs.writeFileSync(requests[1].config,contents[1])
  const rows=preflight()
  const probe=async (client,key,fail=false)=>{
    assert.equal(store.list().length,0)
    await service.check(key)
    assert.equal(starts,0)
    const row=rows.find(r=>r.client===client)
    const result=await checkConnector(fail?path.join(bridge,'absent.cjs'):entry,client,row.instance)
    assert(result.initialized && result.listed && result.closed && result.protocol && result.status==='unbound')
    return true
  }
  await assert.rejects(publishDirectBatch(rows,store,base,approve,isolated,{
    beforeCommit:(client,key)=>probe(client,key,client==='trae'),
  }),/CONNECTOR_CHECK_FAILED/)
  unchanged()
  assert.deepEqual(store.list(),[])
  assert.equal((await recoverDirectBatch(store,base,isolated)).status,'NO_RECOVERY')
  rows.splice(0,3,...preflight())
  const receipt=await publishDirectBatch(rows,store,base,approve,isolated,{beforeCommit:probe})
  assert.equal(receipt.hostHealth,'unverified')
  assert(service.standby)
  const published=rows.map(({client,config,fingerprint,instance},i)=>{
    const raw=fs.readFileSync(config,'utf8')
    assert(raw.includes('--instance='+instance) && !/(?<!\r)\n/.test(raw))
    if (client==='codex') assert(raw.startsWith(contents[i]))
    if (client==='trae') assert(raw.includes('"other":{"n":9007199254740993111}') && raw.includes('-0.00e3') && raw.startsWith('\uFEFF'))
    if (client==='dsh') assert(raw.includes('# unchanged comment'))
    assert.equal(fs.readFileSync(path.join(dir,receipt.clients[i].backup),'utf8'),contents[i])
    assert.equal(fs.readFileSync(path.join(base,fingerprint+'.wake'),'utf8'),fingerprint)
    return raw
  })
  assert.throws(preflight,/CONFIG_CONFLICT/)
  for (const row of rows) {
    assert.equal((await store.document(row.fingerprint)).payload,row.payload)
    await service.check(row.fingerprint)
  }
  assert.equal(starts,3)
  const key=rows[0].fingerprint
  const waiting=service.check(key)
  service.toggle(false)
  service.toggle(true)
  await waiting
  assert.equal(starts,3)
  service.toggle(false)
  assert(!service.standby)
  await service.check(key)
  assert.equal(starts,3)
  service.toggle(true)
  assert(store.revoke((await store.document(key)).receipt))
  await service.check(key)
  assert.equal(starts,3)
  await service.check(rows[2].fingerprint)
  assert.equal(starts,4)
  service.dispose()
  assert.equal((await recoverDirectBatch(store,base,isolated)).status,'NO_RECOVERY')
  requests.forEach(({config},i)=>assert.equal(fs.readFileSync(config,'utf8'),published[i]))
  console.log('Connector integration passed: 3 live stdio self-checks, failed startup compensation, isolated scope publication and standby checks')
} finally {
  assert.equal(path.dirname(dir),root)
  assert.equal(fs.realpathSync(dir),dir)
  fs.rmSync(dir,{recursive:true})
}
