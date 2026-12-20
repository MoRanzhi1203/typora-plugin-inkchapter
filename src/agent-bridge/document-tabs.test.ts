// @vitest-environment jsdom
import { it,expect,describe,vi } from 'vitest'
import { mkdtempSync,realpathSync,rmSync,writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname,join } from 'path'
import { client,source } from './session-fixture'
import { navigationFiles } from '../modules/navigation-files'
import { assetServices } from './assets'
import { valid } from './protocol'

describe('planned native closing',()=>{
  it.each(['complete','permission','dirty','unknown','untitled','recovery','duplicate','second-editor','missing','replaced','reopened',
    'added','expired','cancel','forged','input','reclaim','partial','late-recovery','late-input','late-revoke','unloaded','exception'])('binds every tab: %s',async event=>{
    const base=realpathSync(tmpdir()),dir=mkdtempSync(join(base,'ink-tabs-'))
    try {
      const active=join(dir,'active.md'),other=join(dir,'second.md')
      for (const file of [active,other]) writeFileSync(file,source)
      const header=document.createElement('div')
      document.body.replaceChildren(header)
      const tabs=[active,other].map((file,i)=>{
        const tab=document.createElement('div')
        tab.className='typ-tab'+(!i?' active':'')
        tab.dataset.id=file
        header.append(tab)
        return tab
      })
      const leaves=[active,other].map((file,i)=>({type:'leaf',state:{path:file},viewType:'core.markdown',view:{isEditor:()=>!i || event==='second-editor'}}))
      const closed:string[]=[]
      const group={type:'tabs',activeLeaf:leaves[0],children:[...leaves],tabHeader:{containerEl:header},removeTab(file:string,tab:HTMLElement){
        if (event==='exception') throw Error('private')
        if (event==='cancel') return
        closed.push(file)
        tab.remove()
        this.children=this.children.filter(l=>l.state.path!==file)
        if (!this.children.length) {
          const blank={type:'leaf',viewType:'core.empty',state:{path:'typ://new'},view:{isEditor:()=>false}}
          Object.assign(blank,{parent:this})
          this.activeLeaf=blank
          this.children.push(blank)
          const tab=document.createElement('div')
          tab.className='typ-tab active'
          tab.dataset.id=blank.state.path
          header.append(tab)
        }
      }}
      leaves.forEach(leaf=>Object.assign(leaf,{parent:group}))
      const ws={activeFile:active,activeLeaf:leaves[0],rootSplit:{type:'split',children:[group]}},api=navigationFiles(ws)
      let enabled=true,protectedState=event==='recovery'
      const services=assetServices({installed:()=>false,convert:()=>undefined,library:()=>undefined,navigationFiles:()=>enabled?api:undefined,
        protectedDocument:()=>protectedState || event==='late-recovery' && closed.length>0})
      const c=client('operate',{services},false,false,event==='permission'?[]:['closeTabs'],active)
      if (event==='dirty') c.conflict()
      if (event==='unknown') leaves[1].viewType='custom'
      if (event==='untitled') tabs[1].dataset.id=leaves[1].state.path=''
      if (event==='duplicate') tabs[1].dataset.id=leaves[1].state.path=active
      if (event==='missing') tabs[1].remove()
      const ref={...c.ref,generation:0},params={...ref,target:'window',unsaved:'reject'}
      expect(valid('inkchapter_plan_close_tabs',{...params,unsaved:'discard'})).toBe(false)
      const discovery=c.call('get_capabilities').data
      expect(discovery.unavailable.inkchapter_reveal_file).toBe('PERMISSION_DENIED')
      for (const name of ['inkchapter_plan_close_tabs','inkchapter_close_tabs']) expect(discovery.available.includes(name)).toBe(event!=='permission')
      const plan=c.call('plan_close_tabs',params)
      if (['dirty','permission','unknown','untitled','duplicate','missing','recovery','second-editor'].includes(event)) {
        expect(plan.error.code).toBe(event==='dirty'?'SOURCE_DISK_CONFLICT':event==='permission'?'PERMISSION_DENIED':'TARGET_UNSAFE')
        expect(closed).toEqual([])
        return
      }
      expect(plan.data.count).toBe(2)
      expect(JSON.stringify(plan.data)).not.toContain('.md')
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const ownerEpoch=c.call('get_edit_state').data.ownerEpoch
      if (event==='replaced') writeFileSync(other,'changed')
      if (event==='reopened') tabs[1].replaceWith(tabs[1].cloneNode())
      if (event==='added') header.append(tabs[1].cloneNode())
      if (event==='reclaim') c.sessions.reclaim()
      if (event==='expired') c.expire()
      if (event==='unloaded') enabled=false
      c.port.inputClear=async()=>{
        if (closed.length && event==='late-revoke') c.sessions.reclaim()
        if (closed.length && event==='partial') throw Error('unknown')
        return event!=='late-input' || !closed.length
      }
      const args={...ref,ownerEpoch,planId:event==='forged'?ownerEpoch:plan.data.planId}
      c.call('close_tabs',args,event!=='input')
      await vi.waitFor(()=>expect(c.reply()).toBeTruthy(),{interval:5})
      if (event==='complete') {
        expect(c.reply().data).toEqual({status:'TABS_CLOSED_VERIFIED',closed:2,reconnect:true})
        expect(closed).toEqual([other,active])
      } else if (event.startsWith('late-') || event==='partial') {
        expect(c.reply().data).toMatchObject({status:'PARTIAL',closed:1})
        expect(closed).toEqual([other])
      } else {
        if (event==='exception' || event==='cancel') expect(c.reply().data.status).toBe('OUTCOME_UNKNOWN')
        else expect(c.reply().error.code).toBeTruthy()
        expect(closed).toEqual([])
      }
      if (c.reply().data) expect(c.sessions.list()).toHaveLength(0)
      expect(c.write).not.toHaveBeenCalled()
    } finally {
      document.body.replaceChildren()
      if (dirname(dir)!==base || realpathSync(dir)!==dir) throw Error('unexpected fixture')
      rmSync(dir,{recursive:true})
    }
  })
})
