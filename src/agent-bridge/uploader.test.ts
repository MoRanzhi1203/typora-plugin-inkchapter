import { describe,expect,it,vi } from 'vitest'
import { appendFileSync,existsSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { createHash } from 'crypto'
import { uploaderAccess } from '../image-management/uploader-access'
import { decodeTyporaProfileData,encodeTyporaProfileData } from '../image-management/typora-uploader-switch'
import { client } from './session-fixture'
import { assetServices } from './assets'
import { opaque } from './document'

describe('native uploader control',()=>{
  it.each(['roundtrip','restart','repeat','drift','ime','revoke','module','late','hash','tamper','expire','backup','another','intent','permission','switch','injected'])('protects local settings and command binding: %s',async event=>{
    const root = mkdtempSync(join(realpathSync(tmpdir()),'ink-uploader-'))
    try {
      const profilePath = join(root,'profile.data'), settingsFile = join(root,'ranzhi.inkchapter.json')
      const cliPath = join(root,'upload-cli.cjs'),nodeExecutable = join(root,'node.exe')
      const before = { image_uploader:'picgo-cli',image_save_location:'ipic',other:'private-value' }
      const original = encodeTyporaProfileData(before), profile = ()=>decodeTyporaProfileData(readFileSync(profilePath,'utf8'))!
      writeFileSync(profilePath,original);writeFileSync(cliPath,'adapter');writeFileSync(settingsFile,'{}');writeFileSync(nodeExecutable,'fixture')
      const hash = createHash('sha256').update('adapter').digest('hex'), option:Record<string,unknown> = {}
      const api = uploaderAccess({profilePath,settingsFile,cliPath,nodeExecutable},hash,
        {request:async (_:string,run:()=>Promise<unknown>)=>run()} as unknown as LockManager,event==='restart' ? {} : {option})
      let enabled = true
      const services = assetServices({installed:()=>false,convert:()=>undefined,library:()=>undefined,uploader:()=>enabled ? api : undefined})
      const c = client('operate',{services},false,false,event==='permission' ? [] : ['uploaderSwitch'],join(root,'draft.md'))
      const run = async (tool:string,params:Record<string,unknown>)=>{
        const args = {...c.ref,clientId:opaque(),...params}, start = c.call(tool,args)
        if (start.error) return start.error
        const {taskId} = start.data,status = ()=>c.call('get_task_status',{taskId}).data
        await vi.waitFor(()=>expect(['RUNNING','CANCELLING']).not.toContain(status().status),{interval:5,timeout:2000})
        const result = status()
        expect(JSON.stringify(result)).not.toMatch(/private-value|profile\.data|ink-uploader-|node\.exe|--settings|picgo-cli/)
        if (result.status==='SUCCEEDED') expect(c.call(tool,args).data.taskId).toBe(taskId)
        return result
      }
      if (event==='hash') appendFileSync(cliPath,'tampered')
      if (event==='injected') {
        expect(c.call('plan_uploader',{...c.ref,clientId:opaque(),method:'select',command:'other'}).error).toBeTruthy();return
      }
      const plan = await run('plan_uploader',{method:event==='another' ? 'restore' : 'select'})
      if (['permission','another','hash'].includes(event)) { expect(plan.code ?? plan.reason).toBeTruthy();expect(profile()).toEqual(before);return }
      expect(plan.status,JSON.stringify(plan)).toBe('SUCCEEDED');expect(profile()).toEqual(before)
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const ownerEpoch = c.call('get_edit_state').data.ownerEpoch
      const apply = (output:{planId:string;sha256:string})=>run('execute_uploader',{ownerEpoch,planId:output.planId,candidateHash:output.sha256})
      if (event==='ime') c.port.inputClear=async()=>false
      if (event==='late') { let reads=0; c.port.inputClear=async()=>++reads<3 }
      if (event==='module') enabled=false
      if (event==='revoke') c.sessions.reclaim()
      if (event==='expire') c.expire()
      if (event==='tamper') appendFileSync(cliPath,'modified')
      if (event==='drift') writeFileSync(profilePath,encodeTyporaProfileData({...before,other:'new'}))
      if (event==='intent') plan.outputs[0].sha256='0'.repeat(64)
      const selected = await apply(plan.outputs[0])
      if (['ime','late','module','revoke','expire','tamper','drift','intent'].includes(event)) {
        expect(selected.reason ?? selected.code).toBeTruthy();expect(profile().image_uploader).toBe('picgo-cli');expect(option).toEqual({});return
      }
      expect(selected.status,JSON.stringify(selected)).toBe('SUCCEEDED')
      expect(profile().custom_image_uploader).toBe(api.command)
      expect(selected.outputs[0].details.restartRequired).toBe(event==='restart')
      if (event==='restart') return
      expect(option.customImageUploader).toBe(api.command)
      if (event==='repeat') {
        const same = await run('plan_uploader',{method:'select'})
        expect((await apply(same.outputs[0])).outputs[0].details.changed).toBe(false)
      }
      const backups = readdirSync(root).filter(x=>x.includes('.inkchapter-backup-'))
      expect(backups).toHaveLength(1)
      if (event==='switch') writeFileSync(profilePath,original)
      else writeFileSync(profilePath,encodeTyporaProfileData({...profile(),other:'later'}))
      const restore = await run('plan_uploader',{method:'restore'})
      if (event==='switch') { expect(restore.reason).toBe('RESOURCE_CHANGED');return }
      expect(restore.status,JSON.stringify(restore)).toBe('SUCCEEDED')
      if (event==='backup') appendFileSync(join(root,backups[0]),' ')
      const restored = await apply(restore.outputs[0])
      if (event==='backup') {expect(restored.reason).toBe('RESOURCE_CHANGED');expect(profile().image_uploader).toBe('custom');return}
      expect(restored.status,JSON.stringify(restored)).toBe('SUCCEEDED')
      expect(profile()).toEqual({...before,other:'later'});expect(option.imageUploader).toBe('picgo-cli')
      expect(existsSync(join(root,backups[0]))).toBe(true);expect(c.write).not.toHaveBeenCalled()
    } finally { rmSync(root,{recursive:true,force:true}) }
  })
})
