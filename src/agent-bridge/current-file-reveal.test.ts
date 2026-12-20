import { describe,expect,it,vi } from 'vitest'
import { mkdtempSync,realpathSync,rmSync,writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname,join } from 'path'
import { navigationFiles } from '../modules/navigation-files'
import { assetServices } from './assets'
import { valid } from './protocol'
import { client,source } from './session-fixture'

describe('current document selection',()=>{
  it.each(['tree','explorer','permission','missing','input','reclaim','stale','unknown','throw','inactive','changed','unavailable','unload','busy'])('verifies native selection: %s',async event=>{
    const base = realpathSync(tmpdir()),dir = mkdtempSync(join(base,'ink-selection-')),file = join(dir,'示例.md')
    try {
      writeFileSync(file,source)
      const api = navigationFiles({activeFile:file})
      let active = true
      const services = assetServices({installed:()=>false,convert:()=>undefined,library:()=>undefined,navigationFiles:()=>active ? api : undefined})
      const c = client('operate',{services},false,false,event==='permission'?[]:['fileReveal'],file)
      const reveal = vi.spyOn(api,'reveal').mockImplementation(()=>{
        if (event==='throw') throw Error('private path')
        if (event==='changed') writeFileSync(file,'different')
        if (event==='unload') active = false
        if (event==='unavailable') return
        return Promise.resolve(event!=='unknown')
      })
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const ownerEpoch = c.call('get_edit_state').data.ownerEpoch
      const args = {...c.ref,ownerEpoch,generation:event==='stale'?1:0,target:event==='explorer'?'explorer':'tree'}
      expect(valid('inkchapter_reveal_file',{...args,path:file})).toBe(false)
      expect(valid('inkchapter_reveal_file',{...args,target:'folder'})).toBe(false)
      if (event==='reclaim') c.sessions.reclaim()
      if (event==='inactive') active=false
      if (event==='missing') delete args.ownerEpoch
      const discovery=c.call('get_capabilities').data
      expect(discovery.available.includes('inkchapter_reveal_file')).toBe(!['permission','inactive'].includes(event))
      expect(discovery.unavailable.inkchapter_close_tabs).toBe('PERMISSION_DENIED')
      if (event==='inactive') expect(discovery.unavailable.inkchapter_reveal_file).toBe('CAPABILITY_UNAVAILABLE')
      c.call('reveal_file',args,event!=='input')
      if (event==='busy') expect(c.call('reveal_file',args).error.code).toBe('TASK_BUSY')
      await Promise.resolve()
      const denied: Record<string,string> = {permission:'PERMISSION_DENIED',missing:'INVALID_REQUEST',input:'IME_ACTIVE',reclaim:'EDIT_OWNERSHIP_REQUIRED',stale:'STALE_PLAN',inactive:'CAPABILITY_UNAVAILABLE',unavailable:'CAPABILITY_UNAVAILABLE'}
      if (denied[event]) expect(c.reply()?.error?.code).toBe(denied[event])
      else expect(c.reply()?.data).toEqual({status:['tree','explorer','busy'].includes(event)?'SELECTION_VERIFIED':'OUTCOME_UNKNOWN',target:args.target})
      if (denied[event] && event!=='unavailable') expect(reveal).not.toHaveBeenCalled()
      else {
        expect(reveal).toHaveBeenCalledTimes(1)
        expect(reveal).toHaveBeenCalledWith(file,args.target)
      }
      expect(c.write).not.toHaveBeenCalled()
    } finally {
      if (dirname(dir)!==base || realpathSync(dir)!==dir) throw Error('unexpected fixture')
      rmSync(dir,{recursive:true})
    }
  })
})
