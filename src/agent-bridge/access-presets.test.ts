import { it,expect,describe } from 'vitest'
import { signedSession } from './instance-fixture'
import { effectivePermissions,permitsChoice,resolvePreset } from './access-presets'
import { decision, failure, permissions,type Permission } from './protocol'
import type { Preset } from './authority'

describe('local access presets',()=>{
  it('keeps repository and workflow boundaries when resolving included permissions',()=>{
    const granted=effectivePermissions(['repositoryUpdate','workflowManage','printManage','imageConvert'])
    expect(granted).toEqual(expect.arrayContaining(['repositoryList','repositoryCheck','workflowRun','printRead','printWrite']))
    for (const key of ['repositoryCreate','repositoryRead','repositoryShare','imageUpload','workflowImages','workflowExport'])
      expect(granted).not.toContain(key)
  })
  it('distinguishes a missing choice from invalid identity, input conflict and unknown effects',()=>{
    expect(decision()).toBe('ALLOW')
    expect(decision('PERMISSION_DENIED',['imageConvert'])).toBe('NEEDS_DECISION')
    expect(decision('PLATFORM_UNSUPPORTED')).toBe('EXTERNAL_BLOCKED')
    for (const code of ['EDIT_BUSY','IME_ACTIVE','TASK_BUSY']) expect(decision(code)).toBe('WAIT')
    for (const code of ['PERMISSION_DENIED','AUTH_REQUIRED','TARGET_UNSAFE','CANCELLED','OUTCOME_UNKNOWN','NEW_ERROR'])
      expect(decision(code)).toBe('DENY')
    expect(failure('call','TIMEOUT').error.retryable).toBe(false)
  })
  it('classifies every existing permission without silently granting new ones',()=>{
    for(const key of Object.keys(permissions) as Permission[])expect(permitsChoice('develop',key),key).toBe(true)
    expect(permitsChoice('develop','future' as Permission)).toBe(false)
    expect(resolvePreset('read',['moduleInspect','configRead'])).toBe('read')
    expect(resolvePreset('operate',['documentHistory','viewControl'])).toBe('operate')
    expect(resolvePreset('operate',['moduleManage'])).toBe('manage')
  })
  it.each(['read','operate','manage','develop'] as const)('%s never implies checkbox grants or an editing lease',async preset=>{
    const {sessions,pair}=signedSession('draft.md'),p=pair()
    sessions.decide(p.id,preset==='read'?'inspect':'propose',[],{},[],undefined,preset)
    const token=p.reply().token,cap=p.call('get_capabilities',token).data
    expect(cap.authorization).toMatchObject({preset,policy:'perOperation',continuous:false,canSave:false,lifetime:'connection',scope:'document',verifiedInstance:true})
    expect(cap.available).not.toContain('inkchapter_apply_modules')
    expect(cap.available).not.toContain('inkchapter_execute_operation')
    expect(cap.available).not.toContain('inkchapter_save_document')
    expect(JSON.stringify(cap.authorization)).not.toContain(sessions.list()[0].fingerprint!)
    expect(await sessions.handoff(p.id)).toBe(false)
  })
  it.each(['operate','manage','develop'] as const)('allows a separate continuous grant for %s',preset=>{
    const {sessions,pair}=signedSession('draft.md'),p=pair()
    sessions.decide(p.id,'operate',['viewControl'],{},[],undefined,preset)
    const token=p.reply().token,cap=p.call('get_capabilities',token).data
    expect(cap.authorization).toMatchObject({preset,policy:'preAuthorized',continuous:true,canSave:false})
    expect(p.call('get_edit_state',token).data.mine).toBe(false)
  })
  it.each([['read','recordsClear'],['read','documentOpen'],['read','moduleManage'],['operate','imageGlobal'],['operate','profileManage'],
    ['operate','configWrite'],['operate','workflowManage'],['operate','moduleManage'],['develop','moduleInspect']])('rejects %s with unapproved %s', (preset,permission)=>{
    const {sessions,pair}=signedSession('draft.md'),p=pair({legacy:preset==='develop'})
    sessions.decide(p.id,'read',[permission as Permission],{},[],undefined,preset as Preset)
    expect(p.reply().error.code).toBe('PERMISSION_DENIED')
    expect(sessions.list()).toHaveLength(0)
  })
})
