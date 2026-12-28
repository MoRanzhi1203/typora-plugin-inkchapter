import * as fs from 'fs'
import * as path from 'path'
import { randomUUID } from 'crypto'
import { clientTrustProtection,installationProtection,type DpapiRunner } from '../infrastructure/windows-user-protection.ts'
import { identity,readVerified,sha } from './local-target.ts'
import { connectorLine,connectorVersion,protocol,type Permission } from './protocol.ts'

export const isolatedKeys: readonly Permission[]=['resources','closeTabs','documentOpen','documentSaveAs','documentCreate','documentHistory','export',
  'documentProperties','moduleInspect','moduleManage','workflowRun','workflowExport','workflowManage','configRead','configWrite','imageConvert','workflowImages']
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
const batchPurpose='InkChapter/direct-batch-trust/1'
const commitPurpose='InkChapter/direct-batch-commit/1'
const batchName=/^batch-[a-f0-9-]{36}$/
const grantName=/^[a-f0-9]{64}\.grant$/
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
interface DirectBatchWitness { batch:string; root:string; directory:string }
export interface TrustReceipt { fingerprint:string; revision:string; batch?:string }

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
  private grantPath(fingerprint:string,batch?:string) {
    const file=this.target(fingerprint)
    if (!batch) return file
    if (!batchName.test(batch)) return invalid()
    return path.join(this.folder,batch,path.basename(file))
  }
  private batches() {return fs.readdirSync(this.folder).filter(name=>batchName.test(name))}
  private locate(fingerprint:string) {
    const file=this.target(fingerprint)
    if (!fs.existsSync(this.folder)) return
    const root=this.root()
    const matches=this.batches().filter(batch=>fs.existsSync(this.grantPath(fingerprint,batch)))
    const standalone=fs.existsSync(file)
    if (matches.length>1 || standalone && matches.length) return invalid()
    if (standalone) return {fingerprint,revision:root+'|'+identity(file,false,this.folder)}
    if (!matches.length) return
    const batch=matches[0],dir=path.join(this.folder,batch)
    const revision=[root,identity(dir,true,this.folder),identity(path.join(dir,'activated'),false,this.folder),
      identity(this.grantPath(fingerprint,batch),false,this.folder)].join('|')
    return {fingerprint,revision,batch}
  }
  list():TrustReceipt[] {
    if (!fs.existsSync(this.folder)) return []
    this.root()
    const all=fs.readdirSync(this.folder).filter(name=>grantName.test(name))
    for (const batch of this.batches()) {
      const dir=path.join(this.folder,batch)
      identity(dir,true,this.folder)
      all.push(...fs.readdirSync(dir).filter(name=>grantName.test(name)))
      if (all.length>64) return invalid()
    }
    if (all.length>64 || new Set(all).size!==all.length) return invalid()
    return all.map(name=>this.locate(name.slice(0,64)) ?? invalid())
  }
  private sameReceipt(r:TrustReceipt) {
    const live=this.locate(r.fingerprint)
    return live?.batch===r.batch && live?.revision===r.revision
  }
  active(r:TrustReceipt) {
    try {
      if (!this.sameReceipt(r)) return false
      return !r.batch || !fs.existsSync(this.marker(r.fingerprint,readVerified(this.grantPath(r.fingerprint,r.batch),limit,this.folder)))
    } catch {return false}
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
    const receipt=this.locate(fingerprint)
    if (!receipt) return
    const file=this.grantPath(fingerprint,receipt.batch),bytes=readVerified(file,limit,this.folder),marker=this.marker(fingerprint,bytes)
    if (fs.existsSync(marker)) return invalid()
    const data=JSON.parse(await this.protection.unprotect(bytes.toString('utf8')))
    if (data?.purpose!==(receipt.batch ? batchPurpose : purpose) || data.fingerprint!==fingerprint || data.protocol!==protocol ||
        !compatibleReceipt(data,this.protection) || data.base!==this.parent || typeof data.payload!=='string') return invalid()
    if (receipt.batch) {
      const dir=path.join(this.folder,receipt.batch),grant=identity(file,false,this.folder)
      const stamp=readVerified(path.join(dir,'activated'),limit,this.folder)
      const commit=JSON.parse(await this.protection.unprotect(stamp.toString('utf8')))
      if (data.batch!==receipt.batch || data.directory!==identity(dir,true,this.folder) || commit?.purpose!==commitPurpose ||
          commit.base!==this.parent || commit.directory!==data.directory || commit.batch!==data.batch ||
          !Array.isArray(commit.members) || commit.members.length!==3 ||
          !commit.members.some(([key,revision,digest]:[string,string,string])=>key===fingerprint && revision===grant && digest===sha(Uint8Array.from(bytes)))) return invalid()
    }
    if (!this.active(receipt) || fs.existsSync(marker)) return invalid()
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
    if (Buffer.byteLength(payload)>48*1024 || !current() || this.list().length>=32 || this.locate(fingerprint)) return invalid()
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
    const receipt=this.locate(fingerprint) ?? invalid()
    try {
      if (folder!==this.root() || readVerified(file,limit,this.folder).toString('utf8')!==cipher || !current()) return invalid()
      return receipt
    } catch (error) {
      if (this.active(receipt)) this.revoke(receipt)
      throw error
    }
  }
  async directBatchState(witness:DirectBatchWitness):Promise<'pending'|'committed'|'discarded'|'unknown'> {
    try {
      const {batch,root,directory}=witness
      if (!batchName.test(batch) || this.root()!==root) return 'unknown'
      const visible=path.join(this.folder,batch),pending=path.join(this.folder,'.pending-'+batch)
      const present=(dir:string)=>{
        try {fs.lstatSync(dir);return true} catch (error) {
          if ((error as NodeJS.ErrnoException).code==='ENOENT') return false
          throw error
        }
      }
      if (present(visible)) {
        if (present(pending) || identity(visible,true,this.folder)!==directory) return 'unknown'
        const marker=path.join(visible,'activated'),stamp=identity(marker,false,visible)
        const data=JSON.parse(await this.protection.unprotect(readVerified(marker,limit,visible).toString('utf8')))
        if (this.root()===root && identity(visible,true,this.folder)===directory && identity(marker,false,visible)===stamp &&
            data?.purpose===commitPurpose && data.base===this.parent && data.batch===batch && data.directory===directory &&
            Array.isArray(data.members) && data.members.length===3 && !present(pending)) return 'committed'
        return 'unknown'
      }
      if (present(pending)) {
        if (identity(pending,true,this.folder)===directory && !present(visible)) return 'pending'
        return 'unknown'
      }
      if (!present(visible)) return 'discarded'
    } catch { /* Leave uncertain or changed files for manual recovery. */ }
    return 'unknown'
  }
  async prepareDirectBatchDiscard(witness:DirectBatchWitness,fingerprints:readonly string[],current:()=>boolean) {
    const {batch,root,directory}=witness
    if (!batchName.test(batch) || fingerprints.length!==3 || new Set(fingerprints).size!==3) return invalid()
    const files=new Map(fingerprints.map(key=>[path.basename(this.target(key)),key]))
    const pending=path.join(this.folder,'.pending-'+batch),visible=path.join(this.folder,batch)
    const ownsPending=()=>{
      if (!current() || this.root()!==root || identity(pending,true,this.folder)!==directory) return false
      try {fs.lstatSync(visible);return false} catch (error) {
        if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw error
        return true
      }
    }
    if (!ownsPending()) return invalid()
    const names=fs.readdirSync(pending)
    if (names.length>4 || names.some(name=>name!=='activated' && !files.has(name))) return invalid()
    const records=new Map<string,{revision:string;digest:string}>()
    let activation:{revision:string;digest:string;members:unknown}|undefined
    for (const name of names) {
      if (!ownsPending()) return invalid()
      const file=path.join(pending,name),revision=identity(file,false,pending),bytes=readVerified(file,limit,pending)
      const data=JSON.parse(await this.protection.unprotect(bytes.toString('utf8')))
      if (!ownsPending() || identity(file,false,pending)!==revision || data?.base!==this.parent ||
          data.batch!==batch || data.directory!==directory) return invalid()
      const digest=sha(Uint8Array.from(bytes))
      if (name==='activated') {
        if (data.purpose!==commitPurpose) return invalid()
        activation={revision,digest,members:data.members}
      } else {
        if (data.purpose!==batchPurpose || data.protocol!==protocol || data.fingerprint!==files.get(name)) return invalid()
        records.set(name,{revision,digest})
      }
    }
    if (activation) {
      const {members,revision,digest}=activation
      if (!Array.isArray(members) || JSON.stringify(members)!==JSON.stringify(fingerprints.map(key=>{
        const row=records.get(path.basename(this.target(key)))
        return [key,row?.revision,row?.digest]
      }))) return invalid()
      // Remove the hidden activation marker first. A retry can then verify the remaining grants independently.
      const remainder=[...records]
      records.clear()
      records.set('activated',{revision,digest})
      for (const [name,stamp] of remainder) records.set(name,stamp)
    }
    const matches=(name:string,stamp:{revision:string;digest:string})=>{
      const file=path.join(pending,name)
      return identity(file,false,pending)===stamp.revision && sha(Uint8Array.from(readVerified(file,limit,pending)))===stamp.digest &&
        identity(file,false,pending)===stamp.revision
    }
    return ()=>{
      if (!ownsPending() || fs.readdirSync(pending).length!==records.size ||
          [...records].some(([name,stamp])=>!matches(name,stamp))) return invalid()
      for (const [name,stamp] of records) {
        if (!ownsPending() || !matches(name,stamp)) return invalid()
        fs.unlinkSync(path.join(pending,name))
      }
      if (!ownsPending()) return invalid()
      fs.rmdirSync(pending)
    }
  }
  // The same-volume rename publishes every reviewed grant at once.
  beginDirectBatch() {
    if (this.protection===installationProtection || this.list().length>29) return invalid()
    const root=this.root(true),batch='batch-'+randomUUID()
    const visible=path.join(this.folder,batch),pending=path.join(this.folder,'.pending-'+batch)
    fs.mkdirSync(pending,{mode:0o700})
    const directory=identity(pending,true,this.folder)
    const ownsPending=()=>this.root()===root && identity(pending,true,this.folder)===directory
    const files:{file:string;bytes:Uint8Array;device:bigint;inode:bigint}[]=[]
    const members:[string,string,string][]=[]
    let committed=false
    const write=async (name:string,text:string,current:()=>boolean)=>{
      const cipher=await this.protection.protect(text)
      if (!cipher || cipher.length>limit || !/^[A-Za-z0-9+/]+={0,2}$/.test(cipher) ||
          await this.protection.unprotect(cipher)!==text || !current() || !ownsPending()) return invalid()
      const file=path.join(pending,name),bytes=Uint8Array.from(Buffer.from(cipher)),fd=fs.openSync(file,'wx',0o600)
      try {
        const original=fs.fstatSync(fd,{bigint:true})
        files.push({file,bytes,device:original.dev,inode:original.ino})
        fs.writeFileSync(fd,bytes);fs.fsyncSync(fd)
      } finally {fs.closeSync(fd)}
      const revision=identity(file,false,pending)
      if (!readVerified(file,limit,pending).equals(bytes) || !ownsPending() || !current()) return invalid()
      return {revision,digest:sha(bytes)}
    }
    return {
      witness:{batch,root,directory},
      stage:async(fingerprint:string,payload:string,current:()=>boolean)=>{
        const file=path.basename(this.target(fingerprint))
        if (committed || members.length>=3 || members.some(([key])=>key===fingerprint) ||
            Buffer.byteLength(payload)>48*1024 || this.locate(fingerprint) || !current()) return invalid()
        const record=JSON.parse(payload)
        if (!['manual','auto-when-safe'].includes(record?.automation) || record.launch) return invalid()
        const text=JSON.stringify({purpose:batchPurpose,protocol,version:connectorVersion,batch,directory,
          ...(this.protection===clientTrustProtection && {compatibility}),base:this.parent,fingerprint,payload})
        const {revision,digest}=await write(file,text,current)
        members.push([fingerprint,revision,digest])
      },
      commit:async(current:()=>boolean)=>{
        if (committed || members.length!==3 || !current()) return invalid()
        const text=JSON.stringify({purpose:commitPurpose,base:this.parent,batch,directory,members})
        const stamp=await write('activated',text,current),marker=path.join(pending,'activated')
        if (!ownsPending() || identity(marker,false,pending)!==stamp.revision || sha(Uint8Array.from(readVerified(marker,limit,pending)))!==stamp.digest ||
            this.list().length>29 || fs.existsSync(visible) || members.some(([key,revision,digest])=>{
              const file=path.join(pending,path.basename(this.target(key)))
              return !!this.locate(key) || identity(file,false,pending)!==revision || sha(Uint8Array.from(readVerified(file,limit,pending)))!==digest
            }) || !current()) return invalid()
        try {fs.renameSync(pending,visible)} catch (error) {
          if (fs.existsSync(pending) || !fs.existsSync(visible) || identity(visible,true,this.folder)!==directory) throw error
        }
        committed=true
      },
      rollback:()=>{
        if (committed || !ownsPending()) return invalid()
        let complete=true
        for (const {file,bytes,device,inode} of files.reverse()) {
          try {
            const live=fs.lstatSync(file,{bigint:true})
            if (!ownsPending() || !live.isFile() || live.nlink!==1n || live.dev!==device || live.ino!==inode ||
                !readVerified(file,limit,pending).equals(bytes)) invalid()
            fs.unlinkSync(file)
          } catch {complete=false}
        }
        if (!complete || !ownsPending()) return invalid()
        fs.rmdirSync(pending)
      },
    }
  }
  revoke(r:TrustReceipt) {
    if (!this.active(r)) return false
    const file=this.grantPath(r.fingerprint,r.batch),bytes=readVerified(file,limit,this.folder),marker=this.marker(r.fingerprint,bytes)
    if (!fs.existsSync(marker)) fs.writeFileSync(marker,'revoked',{flag:'wx',mode:0o600})
    if (!this.sameReceipt(r)) return false
    fs.unlinkSync(file)
    return !fs.existsSync(file)
  }
}
