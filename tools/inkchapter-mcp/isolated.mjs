import path from 'node:path'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { execFile,spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { ClientTrust } from '../../src/agent-bridge/client-trust.ts'
import { checkedLocal,identity,readVerified } from '../../src/agent-bridge/local-target.ts'

const ensure=ok=>{if (!ok) throw Error('ISOLATION_REQUIRED')}
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const read=file=>JSON.parse(readVerified(file,1024*1024).toString('utf8'))

// No caller-selected flags, working directory, profile or arbitrary executable.
export function isolatedTarget(base,document,exe) {
  const vault=path.dirname(document),id=path.basename(vault)
  const profiles=path.dirname(vault),artifacts=path.dirname(path.dirname(profiles))
  ensure(/^qa-[a-f0-9-]{36}$/.test(id) && path.basename(document)==='Review.md' &&
    profiles===path.join(artifacts,'development','profiles') && path.basename(artifacts)==='artifacts')
  const marker=read(path.join(vault,'profile.json'))
  ensure(marker.profile===id && marker.schema===1 && marker.workspace===sha(JSON.stringify(path.dirname(artifacts))))
  const config=path.join(vault,'.typora'),data=path.join(artifacts,'profile-test-'+id)
  const env=read(path.join(config,'env.json'))
  ensure(Object.keys(env).length===1 && env.PLUGIN_GLOBAL_DIR==='{VAULT}/.typora/no-global-plugins')
  ensure(!fs.existsSync(path.join(config,'no-global-plugins')) && path.basename(exe)==='Typora.exe')
  const folder=path.join(config,'plugins','ranzhi.inkchapter'),receipt=readVerified(path.join(folder,'installation.json'),1<<20)
  const stat=fs.lstatSync(config,{bigint:true}),key=sha(String(stat.dev)+':'+stat.ino)
  // Trust is under LOCALAPPDATA/InkChapter, but the journal belongs to the installer account.
  ensure(path.basename(base)==='InkChapter' && path.dirname(base)===process.env.LOCALAPPDATA)
  const journal=path.join(path.dirname(base),'.inkchapter-installer')
  ensure(!fs.existsSync(path.join(journal,key+'.pending')) && !fs.existsSync(path.join(config,'.inkchapter-install.lock')))
  const verified=read(path.join(journal,key+'.verified')),index=JSON.parse(receipt.toString('utf8'))
  ensure(verified.schema===1 && verified.key===key && verified.config===sha(config) && verified.next===sha(receipt))
  ensure(index.id==='ranzhi.inkchapter' && index.modules.some(m=>m.id==='agent-bridge') &&
    read(path.join(config,'plugins.json'))[index.id]===true && Object.hasOwn(index.resources,'main.js'))
  for (const [name,digest] of Object.entries(index.resources)) {
    ensure(/^[a-zA-Z0-9_.-]+$/.test(name) && sha(readVerified(path.join(folder,name),32<<20,folder))===digest)
  }
  const loader=path.join(data,'plugins','loader.js')
  const file=checkedLocal(document)
  const binding=sha(JSON.stringify([identity(vault,true),identity(config,true),identity(data,true),[file.dev,file.ino,file.birthtimeNs].join(':'),
    sha(readVerified(loader,4<<20)),identity(exe),sha(readVerified(exe,512*1024*1024))]))
  return {exe,document,data,binding}
}
export async function launchApproved(base,fingerprint,client,signal) {
  const store=new ClientTrust(base),saved=await store.read(fingerprint)
  if (!saved) throw 'AUTH_REQUIRED'
  const data=JSON.parse(saved.payload),target=data.launch
  if (!target) return false
  if (data.automation!=='unattended-test' || !client || data.context!==JSON.stringify(['direct-v1',client]) ||
      data.issued>Date.now() || data.expires<=Date.now() || store.paused(saved.receipt)) throw 'AUTH_REQUIRED'
  const allowed=()=>!signal.aborted && store.active(saved.receipt) && !store.paused(saved.receipt) &&
    !fs.existsSync(path.join(base,'service.disabled'))
  if (!allowed()) throw 'AUTH_REQUIRED'
  const lock=path.join(base,'launch.lock')
  let handle
  try {handle=fs.openSync(lock,'wx',0o600)} catch (err) {if (err.code==='EEXIST') return false;throw err}
  const held=fs.fstatSync(handle,{bigint:true})
  try {
    return await startIsolated(base,target,signal,allowed)
  } finally {
    fs.closeSync(handle)
    const live=fs.lstatSync(lock,{bigint:true})
    if (held.ino===live.ino && held.dev===live.dev && live.isFile() && live.nlink===1n) fs.unlinkSync(lock)
  }
}
async function startIsolated(base,target,signal,allowed) {
  const {stdout}=await promisify(execFile)(path.join(process.env.SystemRoot,'System32','tasklist.exe'),
    ['/FI','IMAGENAME eq Typora.exe','/FO','CSV','/NH'],{timeout:5000,windowsHide:true,signal,encoding:'utf8'})
  if (!stdout.trim() || /Typora\.exe/i.test(stdout)) return false
  const checked=isolatedTarget(base,target.document,target.exe)
  if (JSON.stringify(target)!==JSON.stringify(checked) || !allowed()) throw 'AUTH_REQUIRED'
  const env={...process.env,INKCHAPTER_QA_VAULT:path.dirname(checked.document),INKCHAPTER_QA_DATA:checked.data}
  for (const k of Object.keys(env)) if (/^(NODE_OPTIONS|NODE_INSPECT.*|ELECTRON_.*|VSCODE_INSPECTOR_OPTIONS)$/i.test(k)) delete env[k]
  // A hidden GUI has no visible editor for the broker's IME check. Only hide the console probe above.
  const child=spawn(checked.exe,['--user-data-dir='+checked.data,'--force-renderer-accessibility',checked.document],
    {cwd:path.dirname(checked.document),env,windowsHide:false,detached:true,stdio:'ignore'})
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)})
  child.unref()
  return true // The caller still has to discover, authenticate and bind the actual window.
}
