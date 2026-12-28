import { describe,it,expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { tmpdir } from 'os'
import { randomBytes } from 'crypto'
import { ClientTrust,compatibleReceipt } from './client-trust'
import { clientTrustProtection,installationProtection,type DpapiRunner } from '../infrastructure/windows-user-protection'

import { connectorVersion } from './protocol'

const fake:DpapiRunner={protect:async s=>Buffer.from(s).toString('base64'),unprotect:async s=>Buffer.from(s,'base64').toString()}
const fp=()=>randomBytes(32).toString('hex')
async function sample(run:(base:string)=>Promise<void>) {
  const temp=fs.realpathSync(tmpdir()),base=fs.mkdtempSync(path.join(temp,'ink-trust-'))
  try {await run(base)}finally {
    if(path.dirname(base)!==temp||fs.realpathSync(base)!==base)throw Error('unexpected fixture')
    fs.rmSync(base,{recursive:true})
  }
}
describe('host-private trust receipts',()=>{
  it('publishes all three staged direct grants together and revokes one independently',async()=>sample(async base=>{
    const store=new ClientTrust(base,fake),keys=[fp(),fp(),fp()],batch=store.beginDirectBatch()
    const payload=JSON.stringify({automation:'manual',permissions:[]})
    await batch.stage(keys[0],payload,()=>true)
    await expect(batch.commit(()=>true)).rejects.toThrow()
    for (const key of keys.slice(1)) await batch.stage(key,payload,()=>true)
    const reopened=new ClientTrust(base,fake)
    expect(reopened.list()).toEqual([])
    for (const key of keys) expect(await reopened.read(key)).toBeUndefined()
    await batch.commit(()=>true)
    const grants=await Promise.all(keys.map(key=>reopened.read(key)))
    expect(grants.map(row=>row?.payload)).toEqual([payload,payload,payload])
    expect(reopened.list()).toHaveLength(3)
    const receipt=grants[1]!.receipt
    expect(reopened.revoke({...receipt,revision:receipt.revision+'stale'})).toBe(false)
    expect(reopened.revoke(receipt)).toBe(true)
    expect(await reopened.read(keys[1])).toBeUndefined()
    for (const index of [0,2]) expect(reopened.active(grants[index]!.receipt)).toBe(true)
    const folder=path.join(base,'ClientTrust')
    const bytes=fs.readFileSync(path.join(folder,grants[0]!.receipt.batch!,keys[0]+'.grant'),'utf8')
    const legacyFiles=fs.readdirSync(folder).filter(name=>/^[a-f0-9]{64}\.grant$/.test(name))
    expect(legacyFiles).toEqual([])
    expect(JSON.parse(await fake.unprotect(bytes)).purpose).not.toBe('InkChapter/client-trust/1')
    fs.writeFileSync(path.join(folder,keys[1]+'.grant'),bytes)
    await expect(reopened.read(keys[1])).rejects.toThrow()
  }))
  it('keeps interrupted direct batches invisible and compensates exact staged files',async()=>sample(async base=>{
    const vault=new ClientTrust(base,fake),batch=vault.beginDirectBatch(),keys=[fp(),fp(),fp()]
    const payload=JSON.stringify({automation:'manual',permissions:[]})
    await expect(batch.stage(fp(),JSON.stringify({automation:'unattended-test'}),()=>true)).rejects.toThrow()
    for (const key of keys) await batch.stage(key,payload,()=>true)
    let checks=0
    await expect(batch.commit(()=>++checks<3)).rejects.toThrow()
    const reopened=new ClientTrust(base,fake)
    expect(reopened.list()).toEqual([])
    for (const key of keys) expect(await reopened.read(key)).toBeUndefined()
    batch.rollback()
    expect(fs.readdirSync(path.join(base,'ClientTrust'))).toEqual([])
  }))
  it('limits patch compatibility to batch QA receipts; legacy short installs remain exact',()=>{
    const version=connectorVersion.replace(/\d+$/,n=>String(Number(n)+1))
    const payload=JSON.stringify({purpose:'inkchapter-qa-installation/1',source:{},clientReceipt:{}})
    expect(compatibleReceipt({version,payload},installationProtection)).toBe(true)
    expect(compatibleReceipt({version:'99.0.1',payload},installationProtection)).toBe(false)
    expect(compatibleReceipt({version,payload:'{}'},installationProtection)).toBe(false)
    expect(compatibleReceipt({version,payload},clientTrustProtection)).toBe(false)
  })
  it('isolates increments by parent revision and refuses stale or paused requests',async()=>sample(async base=>{
    const vault=new ClientTrust(base,fake),key=fp(),payload=JSON.stringify({automation:'auto-when-safe',permissions:['resources']})
    const receipt=await vault.save(key,payload,()=>true),saved={receipt,payload}
    await expect(vault.addPermissions(saved,['repositoryUpdate'],()=>true)).rejects.toThrow()
    vault.pause(receipt)
    await expect(vault.addPermissions(saved,['imageConvert'],()=>true)).rejects.toThrow()
    vault.resume(receipt)
    await vault.addPermissions(saved,['imageConvert','workflowImages'],()=>true)
    expect(vault.list()).toEqual([receipt])
    expect(JSON.parse((await vault.document(key))!.payload).permissions).toEqual(['resources','imageConvert','workflowImages'])
    await expect(vault.addPermissions(saved,['moduleManage'],()=>true)).rejects.toThrow()
    expect(vault.revoke(receipt)).toBe(true)
    expect(await vault.document(key)).toBeUndefined()
  }))
  it.runIf(process.platform==='win32')('keeps offline installation grants separate from document trust on the same account',async()=>sample(async base=>{
    const vault=new ClientTrust(base,installationProtection),key=fp(),value='离线模块-'+fp()
    const receipt=await vault.save(key,value,()=>true)
    await expect(new ClientTrust(base,clientTrustProtection).read(key)).rejects.toThrow()
    expect((await new ClientTrust(base,installationProtection).read(key))?.payload).toBe(value)
    expect(vault.revoke(receipt)).toBe(true)
    expect(await vault.read(key)).toBeUndefined()
  }),45000)
  it.runIf(process.platform==='win32')('protects real Unicode records across instances, revokes and refuses replay',async()=>sample(async base=>{
    const vault=new ClientTrust(base),key=fp(),value='合成任务-'+fp(),file=path.join(base,'ClientTrust',key+'.grant')
    const receipt=await vault.save(key,value,()=>true),bytes=fs.readFileSync(file)
    expect(bytes.toString()).not.toContain(value)
    const reopened=new ClientTrust(base)
    expect((await reopened.read(key))?.payload).toBe(value)
    expect(reopened.revoke(receipt)).toBe(true)
    expect(vault.active(receipt)).toBe(false)
    fs.writeFileSync(file,Uint8Array.from(bytes),{flag:'wx'})
    await expect(vault.read(key)).rejects.toThrow()
  }),30000)
  it.each(['path','collision','interrupted','wrong-user','revoked','copy','swap','linked','corrupt','replaced','double','wrong-key','stale-revoke'])('rejects %s',async event=>sample(async base=>{
    const key=fp(),file=path.join(base,'ClientTrust',key+'.grant'),vault=new ClientTrust(base,fake)
    if(event==='path') {
      await expect(vault.save('../outside','value',()=>true)).rejects.toThrow()
      expect(fs.readdirSync(base)).toEqual([])
      return
    }
    if(event==='double') {
      const results=await Promise.allSettled([vault.save(key,'a',()=>true),vault.save(key,'b',()=>true)])
      expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1)
      expect(vault.list()).toHaveLength(1)
      return
    }
    if(event==='interrupted'||event==='wrong-user') {
      const bad=new ClientTrust(base,event==='wrong-user'?{...fake,unprotect:async()=>{throw Error()}}:fake)
      let active=true
      await expect(bad.save(key,'value',()=>{const previous=active;active=false;return previous})).rejects.toThrow()
      expect(vault.list()).toHaveLength(0)
      return
    }
    const receipt=await vault.save(key,'value',()=>true)
    if(event==='collision') {
      await expect(vault.save(key,'other',()=>true)).rejects.toThrow()
      expect((await vault.read(key))?.payload).toBe('value')
      return
    }
    if(event==='revoked'||event==='stale-revoke') {
      const reading=vault.read(key)
      expect(vault.revoke(receipt)).toBe(true)
      await expect(reading).rejects.toThrow()
      if(event==='stale-revoke') {
        await vault.save(key,'second',()=>true)
        expect(vault.revoke(receipt)).toBe(false)
        expect((await vault.read(key))?.payload).toBe('second')
      }
      return
    }
    if(event==='wrong-key') {
      const next=fp()
      fs.copyFileSync(file,path.join(base,'ClientTrust',next+'.grant'))
      await expect(vault.read(next)).rejects.toThrow()
      return
    }
    if(event==='copy') {
      const target=path.join(base,'other')
      fs.mkdirSync(target);fs.mkdirSync(path.join(target,'ClientTrust'))
      fs.copyFileSync(file,path.join(target,'ClientTrust',key+'.grant'))
      await expect(new ClientTrust(target,fake).read(key)).rejects.toThrow()
      return
    }
    if(event==='linked')fs.linkSync(file,file+'.copy')
    if(event==='corrupt')fs.writeFileSync(file,'invalid')
    if(event==='swap'){fs.renameSync(file,file+'.prior');fs.writeFileSync(file,'other')}
    if(event==='replaced'){fs.renameSync(path.dirname(file),path.join(base,'before'));fs.mkdirSync(path.dirname(file))}
    expect(vault.active(receipt)).toBe(false)
    if(event!=='replaced')await expect(vault.read(key)).rejects.toThrow()
  }))
})
