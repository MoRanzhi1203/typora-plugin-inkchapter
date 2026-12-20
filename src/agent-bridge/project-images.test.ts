import { describe,expect,it,vi } from 'vitest'
import { appendFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { projectAccess } from '../image-management/project-access'
import { client } from './session-fixture'
import { assetServices } from './assets'
import { opaque } from './document'
import { taskNeedsInputCheck } from './protocol'

describe('paired project transactions',()=>{
  it.each(['rollback','cleanup','all','open','recovery','unknown','ime','revoke','expired','drift','foreign','swap','journal','late','limits','permission','removed','edit','handoff','inputRace'])('binds migration to the exact project: %s',async event=>{
    const root = mkdtempSync(join(realpathSync(tmpdir()),'ink-project-'))
    try {
      const project = join(root,'drafts'), old = join(project,'old'), target = join(project,'new'), backup = join(root,'private')
      const doc = join(project,'chapter.md'), file = join(old,'p.png'), next = join(target,'p.png')
      const body = '# Draft\r\n\r\n![x](old/p.png)\r\n'
      mkdirSync(old,{recursive:true}); mkdirSync(target)
      writeFileSync(file,'image'); writeFileSync(join(old,'unused.png'),'other'); writeFileSync(doc,body)
      const workspace = {activeFile:join(root,'outside.md'),rootSplit:event==='unknown' ? { type:'split' } : { children:event==='open' ? [{ state:{path:doc} }] : [] }}
      const api = projectAccess(workspace,backup)
      let present = true
      const services = assetServices({installed:()=>false,convert:()=>undefined,library:()=>undefined,project:()=>present ? api : undefined,
        protectedDocument:()=>event==='recovery'})
      const c = client('operate',{services},false,false,event==='permission' ? ['projectMigrate'] : ['projectMigrate','projectCleanup','projectRollback'],
        workspace.activeFile,undefined,undefined,{migrationProject:project,migrationSource:old,migrationTarget:target})
      const run = async (tool:string,params:Record<string,unknown>)=>{
        const args = {...c.ref,clientId:opaque(),...params}, start = c.call(tool,args)
        if (start.error) return start.error
        const {taskId} = start.data, status = ()=>c.call('get_task_status',{taskId}).data
        await vi.waitFor(()=>expect(['RUNNING','CANCELLING']).not.toContain(status().status),{interval:5,timeout:3000})
        const result = status()
        expect(JSON.stringify(result)).not.toMatch(/ink-project-|chapter\.md|projmig_/)
        expect(c.call(tool,args).data?.taskId).toBe(taskId)
        return result
      }
      const plan = await run('plan_project_migrate',{ method:event==='all' ? 'all' : 'referenced' })
      expect(existsSync(backup)).toBe(false); expect(existsSync(next)).toBe(false)
      if (['open','recovery','unknown'].includes(event)) { expect(plan.reason).toBe('PROTECTED_SOURCE'); return }
      expect(plan.status,JSON.stringify(plan)).toBe('SUCCEEDED')
      expect(plan.outputs[0].details.images).toBe(event==='all' ? 2 : 1)
      if (event!=='handoff') expect(await c.sessions.handoff(c.id)).toBe(true)
      const ownerEpoch = c.call('get_edit_state').data.ownerEpoch ?? opaque()
      const execute = (action:string,output:{planId:string;sha256:string})=>run('execute_project_'+action,{ownerEpoch,planId:output.planId,candidateHash:output.sha256})
      if (event==='ime') c.port.inputClear=async()=>false
      if (event==='revoke') c.sessions.reclaim()
      if (event==='expired') c.expire()
      if (event==='drift') writeFileSync(file,'changed')
      if (event==='swap') { renameSync(target,target+'-old'); mkdirSync(target) }
      if (event==='removed') present=false
      if (event==='inputRace') { let n=0; c.port.inputClear=async()=>++n<3 }
      if (event==='limits') {
        expect(c.call('plan_project_migrate',{...c.ref,clientId:opaque(),method:'all',path:root}).error).toBeTruthy(); return
      }
      const applied = await execute('migrate',plan.outputs[0])
      if (['ime','revoke','expired','drift','swap','removed','handoff','inputRace'].includes(event)) {
        expect(applied.code ?? applied.reason).toBeTruthy(); expect(applied.code ?? applied.reason).not.toBe('TASK_BUSY'); expect(readFileSync(doc,'utf8')).toBe(body); expect(existsSync(next)).toBe(false); return
      }
      expect(applied.status,JSON.stringify(applied)).toBe('SUCCEEDED')
      expect(readFileSync(doc,'utf8')).toBe(body.replace('old/','new/')); expect(readFileSync(next,'utf8')).toBe('image')
      expect(existsSync(file)).toBe(true); expect(existsSync(join(target,'unused.png'))).toBe(event==='all')
      const resourceId = event==='foreign' ? opaque() : applied.outputs[0].details.resourceId
      if (event==='journal') appendFileSync(join(backup,readdirSync(backup).find(x=>x.endsWith('.json'))!),' ')
      if (event!=='rollback' && event!=='all') {
        const cleanup = await run('plan_project_cleanup',{resourceId})
        if (['foreign','permission','journal'].includes(event)) { expect(cleanup.code ?? cleanup.reason).toBeTruthy(); expect(existsSync(file)).toBe(true); return }
        if (event==='late') writeFileSync(join(project,'late.md'),'[link](old/p.png)')
        if (event==='edit') appendFileSync(doc,'new text')
        const cleaned = await execute('cleanup',cleanup.outputs[0])
        if (event==='late' || event==='edit') { expect(cleaned.status).not.toBe('SUCCEEDED'); expect(existsSync(file)).toBe(true); return }
        expect(cleaned.status,JSON.stringify(cleaned)).toBe('SUCCEEDED'); expect(existsSync(file)).toBe(false)
      }
      const rollback = await run('plan_project_rollback',{resourceId})
      const restored = await execute('rollback',rollback.outputs[0])
      expect(restored.status,JSON.stringify(restored)).toBe('SUCCEEDED')
      expect(existsSync(next)).toBe(false); expect(readFileSync(file,'utf8')).toBe('image'); expect(readFileSync(doc,'utf8')).toBe(body)
      expect(c.write).not.toHaveBeenCalled()
    } finally { rmSync(root,{recursive:true,force:true}) }
  })
  it.each(['migrate','cleanup','rollback'])('requires an input check before executing %s',method=>{
    expect(taskNeedsInputCheck('inkchapter_execute_project_'+method)).toBe(true)
    expect(taskNeedsInputCheck('inkchapter_plan_project_'+method)).toBe(false)
  })
})
