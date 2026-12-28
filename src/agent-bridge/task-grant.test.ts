import { describe,it,expect } from 'vitest'
import { mkdtempSync,realpathSync,rmSync,mkdirSync,writeFileSync,renameSync } from 'fs'
import { dirname,join } from 'path'
import { tmpdir } from 'os'
import { signedSession,signer } from './instance-fixture'

describe('instance-bound task grants',()=>{
  it.each(['same','folder','document','reopen','subfolder','moved','asset','replace','other','label','anonymous','legacy','inbox','concurrent','expiry','reset','revoke','ending','downgrade','handoff','proposal','post-swap','folder-swap','parent-swap'])('freshly binds only matching sessions: %s',async event=>{
    const base=realpathSync(tmpdir()),dir=mkdtempSync(join(base,'ink-task-'))
    try {
      const root=join(dir,'drafts'),input=join(dir,'images'),child=join(root,'chapter'),file=join(root,'a.md'),other=join(root,'b.md')
      for(const folder of [root,input,child])mkdirSync(folder)
      for(const path of [file,other,join(child,'a.md')])writeFileSync(path,'# Sample')
      const {sessions,pair,live,advance}=signedSession(file),first=pair({legacy:event==='legacy'})
      expect(first.reply()).toBeUndefined()
      sessions.decide(first.id,event==='proposal'?'propose':'operate',[],{sourceRoot:input},[],['folder','subfolder','moved','folder-swap'].includes(event)?'folder':'document')
      if(event==='legacy') {
        expect(first.reply().error.code).toBe('PERMISSION_DENIED')
        expect(sessions.trustedTasks()).toHaveLength(0)
        return
      }
      const token=first.reply().token,original=first.call('get_active_document',token).data
      expect(sessions.trustedTasks()).toHaveLength(1)
      const task=sessions.trustedTasks()[0]
      if(event==='handoff') expect(await sessions.handoff(first.id)).toBe(true)
      if(event==='revoke') sessions.revoke(first.id)
      else if(event!=='concurrent') sessions.drop(first.id,'CANCELLED',true)
      if(event==='folder'||event==='document')live.key=other
      if(event==='subfolder')live.key=join(child,'a.md')
      if(event==='moved'){renameSync(root,join(dir,'previous'));mkdirSync(root);writeFileSync(file,'# Sample')}
      if(event==='asset'){renameSync(input,join(dir,'old'));mkdirSync(input)}
      if(event==='replace'){renameSync(file,join(root,'old.md'));writeFileSync(file,'# Sample')}
      if(event==='reset')sessions.reset()
      if(event==='expiry')advance(900001)
      if(event==='ending')sessions.endTask(task.id)
      if(event==='reopen')live.generation+=2
      advance(500)
      const next=pair({key:event==='other'?signer():undefined,label:event==='label'?'other':undefined,legacy:event==='anonymous',inbox:event==='inbox'})
      if (!['folder','same','reopen','handoff','proposal','post-swap','folder-swap','parent-swap','downgrade'].includes(event)) {
        expect(next.reply()).toBeUndefined()
        expect(sessions.list().find(p=>p.id===next.id)?.pending).toBe(true)
        return
      }
      const fresh=next.reply().token
      expect(fresh).not.toBe(token)
      expect(sessions.list()[0].expires).toBe(task.expires)
      const current=next.call('get_active_document',fresh).data
      expect(current.id).not.toBe(original.id)
      const state=next.call('get_edit_state',fresh).data
      expect(state).toMatchObject({mine:false,policy:event==='proposal'?'perOperation':'perTask'})
      if(event==='proposal')expect(await sessions.handoff(next.id)).toBe(false)
      if(event==='downgrade')expect(next.call('get_active_document',token).error.code).toBe('AUTH_REQUIRED')
      if(event==='post-swap'||event==='folder-swap') {
        renameSync(file,join(root,'old.md'));writeFileSync(file,'# Sample')
        expect(next.call('get_active_document',fresh).error.code).toBe('DOC_NOT_AUTHORIZED')
      }
      if(event==='parent-swap') {
        const oldRoot=join(dir,'old-drafts')
        renameSync(root,oldRoot)
        mkdirSync(root)
        renameSync(join(oldRoot,'a.md'),file)
        expect(next.call('get_active_document',fresh).error.code).toBe('DOC_NOT_AUTHORIZED')
        expect(sessions.list()).toHaveLength(0)
      }
      sessions.endTask(task.id)
      expect(sessions.list()).toHaveLength(0)
      expect(sessions.trustedTasks()).toHaveLength(0)
    } finally {
      if(dirname(dir)!==base||realpathSync(dir)!==dir)throw Error('unexpected fixture')
      rmSync(dir,{recursive:true})
    }
  })
})
