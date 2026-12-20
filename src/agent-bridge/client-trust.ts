import * as fs from 'fs'
import * as path from 'path'
import { randomUUID } from 'crypto'
import { clientTrustProtection,installationProtection,type DpapiRunner } from '../infrastructure/windows-user-protection.ts'
import { identity,readVerified,sha } from './local-target.ts'
import { connectorLine,connectorVersion,protocol,type Permission } from './protocol.ts'

export const isolatedKeys: readonly Permission[]=['resources','closeTabs','documentOpen','documentSaveAs','documentCreate','documentHistory','export',
  'moduleInspect','moduleManage','workflowRun','workflowExport','workflowManage','configRead','configWrite','imageConvert','workflowImages']
export const qaResourceKeys: readonly Permission[]=['imageConvert','workflowImages','sourceImages','imagePlace',
  'repositoryRead','repositoryCreate','repositoryUpdate','imageDownload','imageUpload']
type ResourceDelta = { keys:Permission[]; repositories:{slot:number;cli:true;create:'private';update:'private';upload:'private';digest:string}[];
  directories:Record<string,string>; resources:[string,string][] }
// A resource increment can bind one private test target, never replace an existing scope.
function applyIncrement(data:{permissions:Permission[];automation:string;boundary:string;choice:string;preset:string;root:string;
    repositories:unknown[];resources:unknown[];directories:Record<string,string>}, extra:Permission[]|ResourceDelta) {
  const local=Array.isArray(extra), keys=local?extra:extra.keys
  if (!Array.isArray(keys) || !keys.length || new Set(keys).size!==keys.length ||
      keys.some(k=>!(local?isolatedKeys:qaResourceKeys).includes(k)||data.permissions.includes(k))) return invalid()
  if (!local) {
    const repo=extra.repositories?.[0]
    if (data.automation!=='unattended-test' || data.boundary!=='folder' || data.choice!=='save' || data.preset!=='develop' ||
        data.repositories.length || data.resources.length || Object.keys(data.directories).length ||
        extra.repositories.length!==1 || !repo || repo.slot!==0 || repo.cli!==true || repo.create!=='private' ||
        repo.update!=='private' || repo.upload!=='private' || !/^[a-f0-9]{64}$/.test(repo.digest) ||
        Object.keys(repo).sort().join()!=='cli,create,digest,slot,update,upload' ||
        !qaResourceKeys.every(k=>keys.includes(k)||data.permissions.includes(k)) ||
        Object.keys(extra.directories).sort().join()!=='downloadRoot,sourceRoot' || extra.resources.length!==2 ||
        extra.resources.some(([role,stamp],i)=>role!==['downloadRoot','sourceRoot'][i] || !stamp ||
          extra.directories[role]!==path.join(data.root,role==='sourceRoot'?'QA-Images':'QA-Downloads'))) return invalid()
    data.repositories=extra.repositories; data.directories=extra.directories; data.resources=extra.resources
  }
  data.permissions.push(...keys)
}
const limit=128*1024
const invalid=():never=>{throw Error('TRUST_UNAVAILABLE')}
const purpose='InkChapter/client-trust/1'
const compatibility=connectorLine(connectorVersion)
// Existing desktop batch receipts opted in to future compatible QA builds.
// Per-build and legacy standalone installation decisions stay version-exact.
export function compatibleReceipt(data:{version:unknown;compatibility?:unknown;payload:string},protection:DpapiRunner) {
  if (data.version===connectorVersion) return true
  if (!compatibility || connectorLine(data.version)!==compatibility) return false
  if (protection===clientTrustProtection) return data.compatibility===compatibility
  if (protection!==installationProtection) return false
  const record=JSON.parse(data.payload)
  return record?.purpose==='inkchapter-qa-installation/1' && !!record.clientReceipt && !!record.source
}
export interface TrustReceipt { fingerprint:string; revision:string }

/** Host-private storage. Never take a directory, filename, cipher or approval from an MCP request. */
export class ClientTrust {
  private readonly folder:string
  private readonly parent:string
  private readonly base:string
  private readonly protection:DpapiRunner
  constructor(base:string,protection:DpapiRunner=clientTrustProtection) {
    this.base=base
    this.protection=protection
    this.parent=identity(base,true)
    this.folder=path.join(base,'ClientTrust')
  }
  private root(create=false) {
    if (identity(this.base,true)!==this.parent) invalid()
    if (create && !fs.existsSync(this.folder)) {
      try { fs.mkdirSync(this.folder,{mode:0o700}) }
      catch (error) { if ((error as NodeJS.ErrnoException).code!=='EEXIST') throw error }
    }
    return identity(this.folder,true,this.base)
  }
  private target(fingerprint:string) {
    if (!/^[a-f0-9]{64}$/.test(fingerprint)) invalid()
    return path.join(this.folder,fingerprint+'.grant')
  }
  private receipt(fingerprint:string):TrustReceipt {
    const folder=this.root(),file=this.target(fingerprint)
    return {fingerprint,revision:folder+'|'+identity(file,false,this.folder)}
  }
  list():TrustReceipt[] {
    if (!fs.existsSync(this.folder)) return []
    this.root()
    const all=fs.readdirSync(this.folder).filter(s=>/^[a-f0-9]{64}\.grant$/.test(s))
    if (all.length>64) invalid()
    return all.map(name=>this.receipt(name.slice(0,64)))
  }
  active(r:TrustReceipt) {
    try {return this.receipt(r.fingerprint).revision===r.revision} catch {return false}
  }
  private pauseFile(r:TrustReceipt) {
    if (!this.active(r)) return invalid()
    return path.join(this.folder,r.fingerprint+'.'+sha(Uint8Array.from(Buffer.from(r.revision)))+'.paused')
  }
  paused(r:TrustReceipt) {
    try {return fs.existsSync(this.pauseFile(r))} catch {return true}
  }
  pause(r:TrustReceipt) {
    const file=this.pauseFile(r)
    if (!fs.existsSync(file)) fs.writeFileSync(file,'paused',{flag:'wx',mode:0o600})
    if (!this.paused(r)) invalid()
  }
  resume(r:TrustReceipt) {
    const file=this.pauseFile(r)
    identity(file,false,this.folder)
    fs.unlinkSync(file)
    if (this.paused(r)) invalid()
  }
  private marker(fingerprint:string,bytes:Buffer) {
    return path.join(this.folder,fingerprint+'.'+sha(Uint8Array.from(bytes))+'.revoked')
  }
  async read(fingerprint:string) {
    const file=this.target(fingerprint)
    if (!fs.existsSync(file)) return
    const receipt=this.receipt(fingerprint),bytes=readVerified(file,limit,this.folder),marker=this.marker(fingerprint,bytes)
    if (fs.existsSync(marker)) return invalid()
    const text=await this.protection.unprotect(bytes.toString('utf8'))
    const data=JSON.parse(text)
    if (data?.purpose!==purpose || data.fingerprint!==fingerprint || data.protocol!==protocol ||
        !compatibleReceipt(data,this.protection) ||
        data.base!==this.parent || typeof data.payload!=='string' || !this.active(receipt) || fs.existsSync(marker)) return invalid()
    return {receipt,payload:data.payload as string}
  }
  // A permission increment is not a client identity. Seal it in a subordinate
  // vault keyed by the exact parent revision and preceding payload. No rewrite
  // of the original receipt (also held by the offline installer) is required.
  async document(fingerprint:string) {
    const saved=await this.read(fingerprint)
    if (!saved) return
    const {receipt}=saved, data=JSON.parse(saved.payload)
    if (!data.automation) return saved
    const increments=new ClientTrust(this.rootFolder(),this.protection)
    for (let i=0;i<=32;i++) {
      const key=this.incrementKey(receipt,JSON.stringify(data))
      const row=await increments.read(key)
      if (!this.active(receipt)) return invalid()
      if (!row) return {receipt,payload:JSON.stringify(data)}
      applyIncrement(data,JSON.parse(row.payload))
    }
    return invalid()
  }
  private rootFolder() { this.root();return this.folder }
  private incrementKey(receipt:TrustReceipt,payload:string) {
    return sha(Uint8Array.from(Buffer.from(JSON.stringify(['permissions/1',receipt,payload]))))
  }
  async addPermissions(saved:{receipt:TrustReceipt;payload:string},keys:Permission[]|ResourceDelta,current:()=>boolean) {
    const {receipt,payload}=saved
    const valid=()=>this.active(receipt) && !this.paused(receipt) && current()
    applyIncrement(JSON.parse(payload),keys)
    if (!valid() || (await this.document(receipt.fingerprint))?.payload!==payload) return invalid()
    const increments=new ClientTrust(this.rootFolder(),this.protection)
    const child=await increments.save(this.incrementKey(receipt,payload),JSON.stringify(keys),valid)
    return ()=>increments.revoke(child)
  }
  async save(fingerprint:string,payload:string,current:()=>boolean) {
    const file=this.target(fingerprint)
    if (Buffer.byteLength(payload)>48*1024 || !current() || this.list().length>=32 || fs.existsSync(file)) return invalid()
    const text=JSON.stringify({purpose,protocol,version:connectorVersion,...(this.protection===clientTrustProtection && {compatibility}),base:this.parent,fingerprint,payload})
    const cipher=await this.protection.protect(text)
    if (!cipher || cipher.length>limit || !/^[A-Za-z0-9+/]+={0,2}$/.test(cipher) || await this.protection.unprotect(cipher)!==text || !current()) return invalid()
    const folder=this.root(true)
    if (!current() || folder!==this.root() || fs.existsSync(this.marker(fingerprint,Buffer.from(cipher)))) return invalid()
    const staged=path.join(this.folder,randomUUID()+'.pending')
    const fd=fs.openSync(staged,'wx',0o600)
    const original=fs.fstatSync(fd,{bigint:true})
    try {
      try { fs.writeFileSync(fd,cipher,'utf8');fs.fsyncSync(fd) } finally {fs.closeSync(fd)}
      if (folder!==this.root() || readVerified(staged,limit,this.folder).toString('utf8')!==cipher || !current()) return invalid()
      // The grant is unreadable while linked twice. Publishing cannot overwrite another window's decision.
      fs.linkSync(staged,file)
    } finally {
      const live=fs.lstatSync(staged,{bigint:true})
      if (this.root()===folder && original.ino===live.ino && original.dev===live.dev && live.isFile()) fs.unlinkSync(staged)
    }
    const receipt=this.receipt(fingerprint)
    try {
      if (folder!==this.root() || readVerified(file,limit,this.folder).toString('utf8')!==cipher || !current()) return invalid()
      return receipt
    } catch (error) {
      if (this.active(receipt)) this.revoke(receipt)
      throw error
    }
  }
  revoke(r:TrustReceipt) {
    if (!this.active(r)) return false
    const file=this.target(r.fingerprint),bytes=readVerified(file,limit,this.folder),marker=this.marker(r.fingerprint,bytes)
    if (!fs.existsSync(marker)) fs.writeFileSync(marker,'revoked',{flag:'wx',mode:0o600})
    if (!this.active(r)) return false
    fs.unlinkSync(file)
    return !fs.existsSync(file)
  }
}
