import {describe,expect,it} from 'vitest'
import {mkdtempSync,realpathSync,renameSync,rmSync,writeFileSync} from 'fs'
import {dirname,join} from 'path'
import {tmpdir} from 'os'
import {opaque} from './document'
import {signedSession,signer} from './instance-fixture'
import {verifyInstance} from './instance-proof'

const basic={history:false,exports:false,management:false}
const label='codex-mcp-client'
function fixture(run:(f:ReturnType<typeof signedSession>,file:string,fp:string)=>void) {
  const base=realpathSync(tmpdir()),dir=mkdtempSync(join(base,'ink-access-')),file=join(dir,'review.md')
  try {
    writeFileSync(file,'# Sample')
    const key=signer(),h={host:opaque(),instance:opaque(),challenge:opaque(),label:'local-setup',version:'1'}
    run(signedSession(file,undefined,key),file,verifyInstance(h,key(h))!)
  } finally {
    if(dirname(dir)!==base || realpathSync(dir)!==dir) throw Error('fixture')
    rmSync(dir,{recursive:true})
  }
}

describe('local collaboration',()=>{
  it('survives the old prompt deadline; a fresh session never owns the editor',()=>fixture(({sessions,pair,advance},_,fp)=>{
    const invite=sessions.prepareAccess('codex',basic)
    expect(sessions.registerAccess(invite,fp)).toBe(true)
    advance(90000);sessions.tick()
    const c=pair({label}),token=c.reply().token
    expect(c.call('get_capabilities',token).data.authorization).toMatchObject({lifetime:'task',scope:'document',preset:'operate',continuous:true,canSave:true})
    expect(c.call('get_edit_state',token).data.mine).toBe(false)
    expect(sessions.localInvitations()).toHaveLength(0)
    expect(sessions.trustedTasks()[0].permissions).toEqual([])
    sessions.drop(c.id)
    const next=pair({label}),fresh=next.reply().token
    expect(fresh).not.toBe(token)
    expect(next.call('get_edit_state',fresh).data.mine).toBe(false)
    sessions.revoke(next.id)
    expect(pair({label}).reply()).toBeUndefined()
  }))
  it.each(['legacy','inbox','key','client','expiry','stop','withdraw','switch','replace','before-copy'])('does not silently authorize %s',event=>fixture(({sessions,pair,live,advance},file,fp)=>{
    const invite=sessions.prepareAccess('codex',basic)
    if(event==='before-copy') live.generation++
    expect(sessions.registerAccess(invite,fp)).toBe(event!=='before-copy')
    if(event==='switch') live.generation++
    if(event==='replace'){renameSync(file,file+'.old');writeFileSync(file,'# Sample')}
    if(event==='expiry') advance(900000)
    if(event==='stop') sessions.reset()
    if(event==='withdraw') sessions.cancelInvitation(invite.id)
    const p=pair({label:event==='client'?'trae':label,key:event==='key'?signer():undefined,legacy:event==='legacy',inbox:event==='inbox'})
    expect(p.reply()).toBeUndefined()
    expect(sessions.trustedTasks()).toEqual([])
    if(['legacy','inbox','key','client'].includes(event)) {
      sessions.drop(p.id)
      expect(pair({label}).reply().token).toBeTruthy()
    }
  }))
  it('replaces only a pending copy, after validation; an old configuration cannot connect',()=>fixture(({sessions,pair},_,fp)=>{
    const old=sessions.prepareAccess('codex',basic),other=sessions.prepareAccess('dsh',basic)
    const second=signer(),h={host:opaque(),instance:opaque(),challenge:opaque(),label:'local-setup',version:'1'}
    expect(sessions.registerAccess(old,fp)).toBe(true)
    expect(sessions.registerAccess(other,'b'.repeat(64))).toBe(true)
    expect(sessions.registerAccess(sessions.prepareAccess('codex',basic),'invalid')).toBe(false)
    expect(sessions.localInvitations().map(t=>t.id)).toEqual([old.id,other.id])
    const fresh=sessions.prepareAccess('codex',basic)
    expect(sessions.registerAccess(fresh,verifyInstance(h,second(h))!)).toBe(true)
    sessions.cancelInvitation(old.id)
    expect(sessions.localInvitations().map(t=>t.id)).toEqual([other.id,fresh.id])
    expect(pair({label}).reply()).toBeUndefined()
    expect(pair({label,key:second}).reply().token).toBeTruthy()
    expect(sessions.localInvitations().map(t=>t.id)).toEqual([other.id])
  }))
  it('retires the read token before the signed reconnect and rejects stale UI',()=>fixture(({sessions,pair})=>{
    const p=pair({label});sessions.decide(p.id,'read')
    const token=p.reply().token,session=sessions.list()[0].session,invite=sessions.prepareAccess('codex',basic)
    expect(sessions.replaceRead(p.id,opaque(),invite)).toBe(false)
    expect(p.call('get_capabilities',token).data.authorization.canSave).toBe(false)
    expect(sessions.replaceRead(p.id,session,invite)).toBe(true)
    expect(p.call('get_active_document',token).error.code).toBe('AUTH_REQUIRED')
    const next=pair({label}),fresh=next.reply().token
    expect(fresh).not.toBe(token)
    expect(next.call('get_capabilities',fresh).data.authorization.canSave).toBe(true)
    expect(next.call('get_edit_state',fresh).data.mine).toBe(false)
  }))
})
