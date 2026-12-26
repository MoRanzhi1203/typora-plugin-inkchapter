import { describe,expect,it,vi } from 'vitest'
import { existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { navigationFiles } from '../modules/navigation-files'
import { client,source } from './session-fixture'
import { assetServices } from './assets'
import { opaque } from './document'
import { digest } from '../infrastructure/document-version-io'

describe('directory bound Markdown copy',()=>{
  it.each(['closed','active','dirty','recovery','foreign','outside','changed','existing','raced','hardlink','open','input','revoke','inactive','corrupt','permission','expired','swap','unknown'])('checks both endpoints: %s',async event=>{
    const root = mkdtempSync(join(realpathSync(tmpdir()),'ink-file-'))
    try {
      const from = join(root,'in'),to = join(root,'out'),name = '笔记.markdown',file = join(from,name),out = join(to,name)
      mkdirSync(from);mkdirSync(to)
      const body = '\uFEFF'+source
      writeFileSync(file,event==='dirty'?'older':body)
      const activeFile = event==='active' || event==='dirty' ? file : join(root,'draft.md')
      const api = navigationFiles({activeFile,rootSplit:event==='unknown' ? {type:'tabs'} : {children:event==='open' ? [{state:{path:file}}] : []}})
      let enabled = true
      const services = assetServices({installed:()=>false,convert:()=>undefined,library:()=>undefined,navigationFiles:()=>enabled ? api : undefined,
        protectedDocument:()=>event==='recovery'})
      const c = client('operate',{services},false,false,event==='permission'?[]:['markdownCopy'],activeFile,undefined,undefined,{markdownSource:from,markdownTarget:to})
      const run = async (tool:string,params:Record<string,unknown>)=>{
        const args = {...c.ref,clientId:opaque(),...params},start = c.call(tool,args)
        if (start.error) return start.error
        const {taskId} = start.data,status = ()=>c.call('get_task_status',{taskId}).data
        await vi.waitFor(()=>expect(['RUNNING','CANCELLING']).not.toContain(status().status),{interval:5,timeout:1500})
        const result = status()
        expect(JSON.stringify(result)).not.toContain('ink-file-')
        if (result.status==='SUCCEEDED') expect(c.call(tool,args).data.taskId).toBe(taskId)
        return result
      }
      if (event==='hardlink') linkSync(file,join(root,'alias.md'))
      if (event==='existing') writeFileSync(out,'keep')
      const preview = await run('plan_markdown_copy',{name:event==='outside'?'../note.md':event==='foreign'?'other.exe':name,conflict:'reject'})
      if (['dirty','recovery','foreign','outside','existing','hardlink','open','permission','unknown'].includes(event)) {
        expect(preview.code ?? preview.reason).toBeTruthy(); expect(existsSync(out)).toBe(event==='existing');return
      }
      expect(preview.status,JSON.stringify(preview)).toBe('SUCCEEDED');expect(existsSync(out)).toBe(false)
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const ownerEpoch = c.call('get_edit_state').data.ownerEpoch
      if (event==='changed') writeFileSync(file,'other')
      if (event==='swap') {renameSync(to,to+'-old');mkdirSync(to)}
      if (event==='input') c.port.inputClear=async()=>false
      if (event==='raced') c.port.inputClear=async()=>{writeFileSync(out,'winner',{flag:'wx'});return true}
      if (event==='revoke') c.sessions.reclaim()
      if (event==='expired') c.expire()
      if (event==='inactive') enabled=false
      if (event==='corrupt') {
        const copy = api.copy.copyOne.bind(api.copy)
        vi.spyOn(api.copy,'copyOne').mockImplementation(async (...args)=>{const result=await copy(...args);writeFileSync(out,'changed');return result})
      }
      const result = await run('execute_markdown_copy',{ownerEpoch,planId:preview.outputs[0].planId,candidateHash:preview.outputs[0].sha256})
      if (event==='active' || event==='closed') {
        expect(result.status,JSON.stringify(result)).toBe('SUCCEEDED');expect(result.outputs[0].sha256).toBe(digest(body))
        expect(readFileSync(out,'utf8')).toBe(body);expect(readFileSync(file,'utf8')).toBe(body);return
      }
      expect(result.reason ?? result.code).toBeTruthy()
      if (event==='raced') expect(readFileSync(out,'utf8')).toBe('winner')
      else if (event==='corrupt') expect(result.status).toBe('UNCERTAIN')
      else expect(existsSync(out)).toBe(false)
    } finally { rmSync(root,{recursive:true,force:true}) }
  })
})
