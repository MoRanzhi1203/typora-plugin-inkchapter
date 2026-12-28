import { Operations } from './operations'
import { describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, linkSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join, dirname } from 'path'
import { tmpdir } from 'os'
import { createHash } from 'crypto'
import { editor } from 'typora'
import { storageReader } from '../image-management/library-overview'
import { LocalLibrary } from '../image-management/local-library'
import { IMAGE_LIBRARY_MARKER } from '../image-management/image-library-inspection'
import { assetServices } from './assets'
import { convertImageReferences } from '../image-management/image-inline'
import { UiConfiguration } from '../settings/ui-configuration'
import { imageListActions } from '../modules/image-list-actions'
import { figureBindings, firstFigureName } from '../image-management/managed-figure'
import { imageEditAction } from '../modules/image-actions'
import { CaptionDomAdapter } from '../heading-numbering/caption-dom-adapter'
import { loadCaptionStore } from '../heading-numbering/caption-store'
import type { CaptionRecord } from '../heading-numbering/caption-system'
import { diagnosticLocate, diagnosticPanel } from '../modules/diagnostic-actions'
import { DocumentDiagnosticLocator } from '../document-utilities/document-diagnostic-locator'
import { resolveDiagnosticLocation } from '../document-utilities/document-diagnostic-location'
import { captionActions } from '../modules/numbering-actions'
import { ObjectNumberPersistenceService } from '../heading-numbering/object-number-persistence-service'
import { defaultObjectNumberingSettings } from '../heading-numbering/object-numbering-settings'
import { outlineActions } from '../modules/outline-actions'
import { headingActions } from '../modules/heading-source-actions'
import { NumberingPersistenceService } from '../heading-numbering/numbering-persistence-service'
import { getPresetLevels } from '../heading-numbering/presets'
import { headingRules } from '../modules/heading-rules'
import { objectPolicies } from '../modules/object-policies'
import { objectRules } from '../modules/object-rules'
import type { NumberingSection, InkChapterSettings } from '../settings/settings-model'
import { ruleActions } from '../modules/rule-actions'
import { foldActions } from '../modules/code-fold-actions'
import { navigationActions } from '../modules/navigation-actions'
import { planTocInsertion } from '../navigation/insert-toc'
import { ModuleRuntime, type ModuleSpec } from '../core/module-runtime'
import { ModuleManager } from '../core/module-manager'
import { CapabilityRegistry } from '../core/capability-registry'
import { commitSource } from '../infrastructure/document-source-transaction'
import type { DocumentDiagnosticsSnapshot } from '../document-utilities/diagnostics-types'
import { analyzeInternalBlankLineGaps, internalBlankGapIdentity } from '../document-utilities/document-diagnostic-internal-blank-lines-v1'
import { buildFigureSourceOccurrences, computeDocumentDiagnostics } from '../document-utilities/document-diagnostics'
import { parseImageSourceOccurrences } from '../document-utilities/document-resource-scanner'
import { planAgentFixes } from '../document-utilities/agent-fix-plan'
import { DocumentFiles } from './document-files'
import { Refusal, opaque } from './document'
import type { SourcePort } from './document'
import { candidate } from './patches'
import { valid, type Permission } from './protocol'
import { client,source,changes,replace } from './session-fixture'
import { agentWriter } from './writer'
import type { SourceSession } from '../modules/source-session'



describe('scoped document files',() => {
  const plan = { method:'save-as',name:'副本.md',target:'document-directory',conflict:'reject' }
  const original = '\uFEFF# Old\r\n正文\r\n'
  async function withFile(run:(file:string,dir:string) => Promise<void>) {
    const base = realpathSync(tmpdir()), dir = mkdtempSync(join(base,'ink-document-')), file = join(dir,'draft.md')
    try { writeFileSync(file,original); await run(file,dir) }
    finally {
      if (dirname(dir) !== base || realpathSync(dir) !== dir) throw Error('unexpected fixture')
      rmSync(dir,{ recursive:true })
    }
  }
  const openArgs = { name:'Next.md',target:'document-directory',unsaved:'reject' }
  const nextText = '# 新文档\n\nSecond.\n'
  function openClient(file:string,dir:string) {
    const next = join(dir,openArgs.name), dispatch = vi.fn((_file:string) => {})
    writeFileSync(next,nextText)
    const c = client('operate',{},false,false,'documentOpen',file,undefined,dispatch)
    c.live.markdown = original.slice(1)
    const ref = { ...c.ref,version:c.call('get_active_document').data.version }
    const preview = (name = openArgs.name) => c.call('plan_open_document',{ ...ref,...openArgs,name })
    return { c,dispatch,ref,next,preview }
  }
  it.each(['dirty','forged','swapped','original','edited','expired','reclaimed','input','unsupported','bound','missing','other','mismatch','baseline','no-open','no-copy','overwrite'])('only switches an exact verified draft: %s',event=>withFile(async (file,dir)=>{
    const dispatch = vi.fn(), load = vi.fn((actual:string)=>{
      c.sessions.reclaim(); c.live.key = actual; c.live.generation++
      if (event==='mismatch') c.live.markdown='different'
      c.sessions.tick()
    })
    const c = client('operate',{},false,false,event==='no-copy' ? ['documentOpen'] : event==='no-open' ? ['documentSaveAs'] : ['documentSaveAs','documentOpen'],file,undefined,dispatch)
    const {ref} = c, target = join(dir,plan.name)
    const writer = c.port.writer!
    writer.clean = lease=>lease.key!==file
    writer.savedCopyLoader = ()=>event==='unsupported' ? undefined : load
    const preview = () => c.call('plan_open_document',{...ref,...openArgs,name:plan.name,unsaved:'verified-copy',copyPlanId:opaque()})
    if (event==='no-copy') { expect(preview().error.code).toBe('PERMISSION_DENIED');return }
    const copyPlanId = c.call('plan_document_file',{...ref,...plan}).data.planId
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    const copy = c.call('save_document_as',{...ref,ownerEpoch,planId:copyPlanId}).data
    expect(copy.status).toBe('FILE_VERIFIED')
    const args = {...ref,...openArgs,name:plan.name,unsaved:'verified-copy',copyPlanId}
    if (event==='no-open') { expect(c.call('plan_open_document',args).error.code).toBe('PERMISSION_DENIED');return }
    expect(c.call('plan_open_document',{...ref,...openArgs,name:plan.name}).error.code).toBe('SOURCE_DISK_CONFLICT')
    expect(valid('inkchapter_plan_open_document',{...args,unsaved:'reject'})).toBe(false)
    expect(valid('inkchapter_plan_open_document',{...ref,...openArgs,unsaved:'verified-copy'})).toBe(false)
    if (event==='forged') { expect(preview().error.code).toBe('STALE_PLAN');return }
    if (event==='missing') { rmSync(target);expect(c.call('plan_open_document',args).error.code).toBe('RESOURCE_CHANGED');return }
    if (event==='other') { expect(c.call('plan_open_document',{...args,name:'other.md'}).error.code).toBe('STALE_PLAN');return }
    if (event==='bound') { c.call('plan_document_file',{...ref,...plan,name:'another.md'});expect(c.call('plan_open_document',args).error.code).toBe('STALE_PLAN');return }
    if (event==='swapped') { const bytes = readFileSync(target);renameSync(target,target+'.old');writeFileSync(target,new Uint8Array(bytes));expect(c.call('plan_open_document',args).error.code).toBe('RESOURCE_CHANGED');return }
    const checked = c.call('plan_open_document',args)
    expect(checked.data?.unsaved,JSON.stringify(checked)).toBe('verified-copy')
    if (event==='original') writeFileSync(file,'changed')
    if (event==='edited') c.live.markdown+='changed'
    if (event==='expired') c.expire()
    if (event==='reclaimed') c.sessions.reclaim()
    if (event==='overwrite') writeFileSync(target,'another')
    if (event==='baseline') c.conflict()
    vi.useFakeTimers()
    try {
      const result = c.call('open_document',{...ref,planId:checked.data.planId,ownerEpoch},event!=='input')
      expect(dispatch).not.toHaveBeenCalled();expect(c.write).not.toHaveBeenCalled()
      if (event!=='dirty' && event!=='mismatch') { expect(result?.error?.code).toBeTruthy();expect(load).not.toHaveBeenCalled();return }
      expect(load).toHaveBeenCalledExactlyOnceWith(target)
      await vi.advanceTimersByTimeAsync(4000)
      expect(c.reply().data.status).toBe(event==='dirty'?'OPEN_VERIFIED':'OUTCOME_UNKNOWN')
      expect(c.call('get_active_document').error.code).toBe('AUTH_REQUIRED')
      expect(readFileSync(file,'utf8')).toBe(original)
      expect(readFileSync(target,'utf8')).toBe('\uFEFF'+source)
    } finally { vi.useRealTimers() }
  }))
  it('withholds open permission from existing file grants and rejects non-Markdown and self targets',() => withFile(async (file,dir) => {
    const old = client('save',{},false,false,['documentSaveAs','documentCreate'],file)
    expect(old.call('plan_open_document',{ ...old.ref,...openArgs }).error.code).toBe('PERMISSION_DENIED')
    const { preview,next } = openClient(file,dir)
    for (const name of ['draft.md','../Next.md','Next.md:stream','x.exe','missing.md']) expect(preview(name).error.code).toBe('TARGET_UNSAFE')
    writeFileSync(next,'bad\0text')
    expect(preview().error.code).toBe('TARGET_UNSAFE')
    expect(valid('inkchapter_plan_open_document',{ ...old.ref,...openArgs,unsaved:'save' })).toBe(false)
  }))
  it.each(['input','dirty','changed','reclaimed','expiry'])('refuses to dispatch on %s',event => withFile(async (file,dir) => {
    const { c,dispatch,ref,next,preview } = openClient(file,dir)
    const { planId } = preview().data
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    if (event === 'dirty') c.conflict()
    if (event === 'changed') writeFileSync(next,'replaced')
    if (event === 'reclaimed') c.sessions.reclaim()
    if (event === 'expiry') c.expire()
    const result = c.call('open_document',{ ...ref,planId,ownerEpoch },event !== 'input')
    expect(result.error.code).toBe(({ input:'IME_ACTIVE',dirty:'SOURCE_DISK_CONFLICT',changed:'RESOURCE_CHANGED',reclaimed:'EDIT_OWNERSHIP_REQUIRED',expiry:'STALE_PLAN' })[event])
    expect(dispatch).not.toHaveBeenCalled()
  }))
  it.each(['verified','old-buffer','wrong-file','changed','exception','disconnect'])('checks fresh renderer binding and ends old access: %s',event => withFile(async (file,dir) => {
    const { c,dispatch,ref,next,preview } = openClient(file,dir)
    const plan = preview().data
    expect(Object.keys(plan).sort()).toEqual(['expiresAt','name','planId','reconnect','status','target','unsaved'])
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    dispatch.mockImplementation(actual => {
      if (event === 'exception') throw Error('host')
      c.sessions.reclaim()
      c.live.key = event === 'wrong-file' ? file : actual
      c.live.generation++
      if (event !== 'old-buffer') c.live.markdown = nextText
      if (event === 'changed') writeFileSync(next,'different')
      c.sessions.tick()
    })
    vi.useFakeTimers()
    try {
      c.call('open_document',{ ...ref,ownerEpoch,planId:plan.planId })
      expect(dispatch).toHaveBeenCalledExactlyOnceWith(next)
      if (event === 'disconnect') { c.sessions.drop(c.id); await vi.advanceTimersByTimeAsync(4000); expect(c.reply()).toBeNull(); return }
      if (event !== 'exception') expect(c.call('get_active_document').error.code).toBe('TASK_BUSY')
      await vi.advanceTimersByTimeAsync(4000)
      expect(c.reply().data).toEqual({ status:event === 'verified' ? 'OPEN_VERIFIED' : 'OUTCOME_UNKNOWN',name:openArgs.name,planId:plan.planId,reconnect:true })
      expect(c.sessions.list()).toEqual([])
      expect(c.call('get_active_document').error.code).toBe('AUTH_REQUIRED')
      expect(readFileSync(file,'utf8')).toBe(original)
      expect(c.write).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  }))
  it('does not infer file permissions from saving, or saving from file permissions',() => withFile(async file => {
    for (const [allowed,forbidden] of [['documentCreate','save-as'],['documentSaveAs','create'],[undefined,'create']] as const) {
      const c = client('save',{},false,false,allowed,file)
      expect(c.call('plan_document_file',{ ...c.ref,...plan,method:forbidden }).error.code).toBe('PERMISSION_DENIED')
      const list = c.call('get_capabilities').data.available
      expect(list.includes('inkchapter_create_document')).toBe(allowed === 'documentCreate')
      expect(list.includes('inkchapter_save_document_as')).toBe(allowed === 'documentSaveAs')
    }
    const c = client('operate',{},false,false,'documentSaveAs',file)
    expect(c.call('get_capabilities').data.available).not.toContain('inkchapter_save_document')
  }))
  it('saves a dirty buffer with the original BOM and CRLF and creates an empty file, without switching or saving the draft',() => withFile(async (file,dir) => {
    const key = file.replaceAll('\\','/')
    const c = client('operate',{},false,false,['documentSaveAs','documentCreate'],key)
    c.live.markdown = '# 改稿\n\n未保存\n'; c.live.revision++
    const ref = { ...c.ref,version:c.call('get_active_document').data.version }
    const preview = c.call('plan_document_file',{ ...ref,...plan }).data
    expect(preview).toMatchObject({ status:'PLANNED',encoding:'utf8-bom',eol:'CRLF' })
    expect(JSON.stringify(preview)).not.toContain('未保存')
    expect(c.call('save_document_as',{ ...ref,planId:preview.planId,ownerEpoch:opaque() }).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
    expect(readdirSync(dir)).toEqual(['draft.md'])
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const ownerEpoch = c.call('get_edit_state').data.ownerEpoch, args = { ...ref,planId:preview.planId,ownerEpoch }
    const receipt = c.call('save_document_as',args).data
    const expected = '\uFEFF# 改稿\r\n\r\n未保存\r\n'
    expect(receipt).toMatchObject({ status:'FILE_VERIFIED',sha256:createHash('sha256').update(expected).digest('hex'),bytes:Buffer.byteLength(expected) })
    expect(readFileSync(join(dir,plan.name),'utf8')).toBe(expected)
    expect(c.call('get_document_file_status',{ planId:args.planId }).data).toEqual(receipt)
    const other = client('operate',{},false,false,'documentSaveAs',file)
    expect(other.call('get_document_file_status',{ planId:args.planId }).error.code).toBe('STALE_PLAN')
    const { planId } = c.call('plan_document_file',{ ...ref,...plan,name:'新稿.markdown',method:'create' }).data
    expect(c.call('create_document',{ ...ref,planId,ownerEpoch }).data).toMatchObject({ status:'FILE_VERIFIED',bytes:0 })
    expect(readFileSync(join(dir,'新稿.markdown'))).toHaveLength(0)
    expect(c.call('create_document',{ ...ref,planId,ownerEpoch }).error.code).toBe('STALE_PLAN')
    expect(readFileSync(file,'utf8')).toBe(original); expect(c.live.key).toBe(key); expect(c.write).not.toHaveBeenCalled()
  }))
  it('rejects traversal, devices, alternate streams, existing files, links and malformed contracts',() => withFile(async (file,dir) => {
    const c = client('operate',{},false,false,'documentSaveAs',file)
    for (const name of ['../x.md','a\\b.md','con.md','LPT².md','a:stream.md','draft.md','.hidden.md','file.js','a. .md','z\u202e.md']) {
      expect(c.call('plan_document_file',{ ...c.ref,...plan,name }).error.code).toBe('TARGET_UNSAFE')
    }
    for (const extra of [{ target:'elsewhere' },{ conflict:'overwrite' },{ path:file },{ method:'save' }])
      expect(valid('inkchapter_plan_document_file',{ ...c.ref,...plan,...extra })).toBe(false)
    linkSync(file,join(dir,'other.md'))
    expect(c.call('plan_document_file',{ ...c.ref,...plan }).error.code).toBe('TARGET_UNSAFE')
    expect(c.call('plan_document_file',{ ...c.ref,...plan,conflict:'overwrite' }).error.code).toBe('INVALID_REQUEST')
    expect(c.call('get_active_document').error.code).toBe('AUTH_REQUIRED')
  }))
  it('never overwrites a late arrival or retries an uncertain result after the file has been created',() => withFile(async (file,dir) => {
    const c = client('operate',{},false,false,'documentSaveAs',file), files = new DocumentFiles(() => 1)
    const lease = c.port.read(), args = { ...c.ref,name:plan.name }, name = join(dir,plan.name)
    const first = files.preview(lease,args,'save-as',1)
    expect(() => files.publish(lease,{ ...args,planId:first.planId },'save-as',1,() => writeFileSync(name,'winner'))).toThrow('TARGET_UNSAFE')
    expect(readFileSync(name,'utf8')).toBe('winner')
    const next = { ...args,name:'second.md' }, { planId } = files.preview(lease,next,'save-as',1)
    let count = 0
    const publish = () => files.publish(lease,{ ...next,planId },'save-as',1,() => { if (++count === 2) throw Error() })
    expect(publish()).toMatchObject({ status:'OUTCOME_UNKNOWN',sha256:null,bytes:null })
    expect(files.status(planId).status).toBe('OUTCOME_UNKNOWN')
    expect(publish).toThrow('STALE_PLAN')
    expect(readFileSync(join(dir,next.name),'utf8')).toBe('\uFEFF' + source)
  }))
  it.each(['ime','version','external','reclaim','expiry','occupied','wrong-method','switch'])('blocks publication on %s',event => withFile(async (file,dir) => {
    const c = client('operate',{},false,false,['documentCreate','documentSaveAs'],file)
    await c.sessions.handoff(c.id)
    const ownerEpoch = c.call('get_edit_state').data.ownerEpoch, target = join(dir,plan.name)
    const { planId } = c.call('plan_document_file',{ ...c.ref,...plan }).data
    if (event === 'version') c.live.revision++
    if (event === 'external') writeFileSync(file,'changed')
    if (event === 'reclaim') c.sessions.reclaim()
    if (event === 'expiry') c.expire()
    if (event === 'occupied') writeFileSync(target,'other')
    if (event === 'switch') c.live.key = target
    const result = c.call(event === 'wrong-method' ? 'create_document' : 'save_document_as',{ ...c.ref,ownerEpoch,planId },event !== 'ime')
    expect(result.error.code).toBeTruthy()
    if (event === 'ime') expect(result.error.code).toBe('IME_ACTIVE')
    if (event === 'occupied') expect(readFileSync(target,'utf8')).toBe('other')
    else expect(readdirSync(dir)).toEqual(['draft.md'])
  }))
})

describe('window transfer facts and current document path',() => {
  function setup(permissions:Permission[], owner = 'navigation') {
    const actions = new CapabilityRegistry(), end = new AbortController()
    let active = 'D:\\Vault\\Sub\\Draft.md', root:string | null = 'D:\\Vault', attached = true
    const stats = { attached:true,processing:false,externalDropCount:3,copiedCount:2,failedCount:1,
      lastDestination:'private-directory',highlighted:false,internalDragActive:false }
    const probe = vi.fn(() => ({ nativeDragOut:'DELEGATED_TO_TYPORA' as const,ipcRendererAvailable:true,platform:'win32',
      electronReachable:true,sourceCopyGuarantee:'OS_DELEGATED' as const,reason:'private-error',fallback:'private-info' }))
    actions.bind({ id:owner,version:'1',required:{} },navigationActions(() => true,{
      root:() => root,active:() => active,bridge:() => ({ probe }),adapter:() => attached ? { getInvariant:() => stats } : undefined,
    }),end.signal)
    const c = client('read',{ actions },false,false,permissions,'d:/vault/sub/draft.md')
    const generation = actions.generation
    return { run:(capabilityId:string,input = {}) => c.call('invoke_action',{ ...c.ref,capabilityId,input,generation,schemaVersion:1 }),
      list:() => c.call('list_actions',c.ref).data.items.map((item:any) => item.id),probe,
      switch:() => { active = 'D:\\Other\\Draft.md' },root:(next:string | null) => { root = next },
      detach:() => { attached = false },stop:() => end.abort() }
  }
  it('does not reveal the path or window counters under plain read or an unrelated owner',() => {
    for (const f of [setup([]),setup(['filePath','fileTransferStatus'],'ext-fake')]) {
      expect(f.list()).not.toContain('file.copy-path')
      expect(f.list()).not.toContain('file.transfer-status')
      expect(f.run('file.copy-path',{ kind:'absolute' }).error.code).toBe('PERMISSION_DENIED')
      expect(f.run('file.transfer-status').error.code).toBe('PERMISSION_DENIED')
      expect(f.probe).not.toHaveBeenCalled()
    }
  })
  it('uses the current tree root, preserves spelling and rejects path substitution or a tab switch',() => {
    const f = setup(['filePath']), read = (kind:string) => f.run('file.copy-path',{ kind })
    expect(f.run('file.transfer-status').error.code).toBe('PERMISSION_DENIED')
    expect(read('absolute').data.result.text).toBe('D:\\Vault\\Sub\\Draft.md')
    expect(read('relative').data.result).toEqual({ kind:'relative',text:'Sub/Draft.md' })
    expect(f.run('file.copy-path',{ kind:'absolute',path:'other' }).error.code).toBe('INVALID_REQUEST')
    for (const root of ['D:\\Vaul',null,'E:\\Vault']) {
      f.root(root); expect(read('relative').error.code).toBe('CAPABILITY_UNAVAILABLE')
    }
    f.switch(); expect(read('absolute').error.code).toBe('CAPABILITY_UNAVAILABLE')
    f.stop(); expect(read('relative').error.code).toBe('STALE_PLAN')
  })
  it('projects only real channel facts and explicitly reports an absent local drop adapter',() => {
    const f = setup(['fileTransferStatus'])
    expect(f.run('file.copy-path',{ kind:'relative' }).error.code).toBe('PERMISSION_DENIED')
    const row = f.run('file.transfer-status').data.result
    expect(row).toMatchObject({ nativeDragOut:'DELEGATED_TO_TYPORA',ipc:true,adapter:true,dropped:3,copied:2,failed:1 })
    expect(JSON.stringify(row)).not.toContain('private')
    f.detach()
    expect(f.run('file.transfer-status').data.result).toMatchObject({ adapter:false,attached:false,dropped:0 })
  })
})

describe('read-only storage inspection',() => {
  it('counts all rows, computes cache quota and reports scopes without paths, task IDs, profile IDs or raw UI text',async () => {
    const base = realpathSync(tmpdir()), root = mkdtempSync(join(base,'ink-overview-'))
    const data = join(root,'image'), file = join(root,'private-notes.md'), cache = join(root,'private-cache')
    const text = '![private-alt](https://example.invalid/private-image.png)\n'.repeat(110)
    try {
      mkdirSync(data); mkdirSync(join(cache,'objects'),{ recursive:true })
      writeFileSync(join(cache,'objects','private-name'),'sample')
      writeFileSync(join(data,'image-scopes.json'),JSON.stringify({ schemaVersion:1,entries:[
        { kind:'folder',path:root,overrides:{ namingStrategy:'original-name',referenceMode:'remote-url' } },
        { kind:'document',path:file,overrides:{ referenceMode:'inline' } },
      ] }))
      const record = { kind:'upload',taskId:'private-task',assetId:'private-id',attempt:0,maxAttempts:3,createdAt:'today',updatedAt:'today' }
      writeFileSync(join(data,'transfer-tasks.json'),JSON.stringify({ schemaVersion:1,tasks:['running','failed'].map(status => ({ ...record,status })) }))
      const reader = storageReader(() => root,() => ({ enabled:true,initialized:true,defaultRemoteProfileId:'private-profile',
        cache:{ root:cache,mode:'smart',maxSizeMB:64 },offline:{ root:join(cache,'offline') } }))
      const services = assetServices({ storage:() => reader,installed:() => false,library:() => undefined,convert:() => undefined })
      const c = client('read',{ services },false,false,'libraryStats',file)
      c.live.markdown = text
      const ref = { ...c.ref,version:c.call('get_active_document').data.version }
      const inspect = async (method:string) => {
        const args = { ...ref,clientId:opaque(),method }, { taskId } = c.call('inspect_image_storage',args).data
        const status = () => c.call('get_task_status',{ taskId }).data
        await vi.waitFor(() => expect(status().status).not.toBe('RUNNING'),{ interval:5 })
        const done = status()
        expect(c.call('inspect_image_storage',args).data.taskId).toBe(taskId)
        expect(JSON.stringify(done)).not.toMatch(/private-|example\.invalid|ink-overview-/)
        return done
      }
      const summary = await inspect('summary')
      expect(summary.outputs[0].details).toMatchObject({ remote:'recorded-only',views:[
        { id:'document',total:110,unknown:110 },{ id:'local-library',total:0 },{ id:'cloud-library',total:0 },
        { id:'tasks-diagnostics',total:2,pending:1,failed:1 },
      ] })
      const usage = (await inspect('usage')).outputs[0].details
      expect(usage.cache).toMatchObject({ complete:true,maxBytes:67108864,totalBytes:6,fileCount:1,overLimit:false })
      expect(usage.conflicts).toContainEqual({ a:'cache',b:'offline',kind:'nested' })
      const effective = (await inspect('effective')).outputs[0].details
      expect(effective.fields).toContainEqual({ key:'referenceMode',value:'inline',origin:'document' })
      expect(effective.fields).toContainEqual({ key:'namingStrategy',value:'original-name',origin:'folder' })
      expect(c.call('list_library',{ ...ref,clientId:opaque() }).error.code).toBe('PERMISSION_DENIED')
      const other = client('read',{ services },false,false,'gallery',file)
      expect(other.call('inspect_image_storage',{ ...other.ref,method:'summary',clientId:opaque() }).error.code).toBe('PERMISSION_DENIED')
      writeFileSync(join(data,'image-scopes.json'),'bad')
      expect((await inspect('effective')).status).toBe('FAILED')
      expect(readdirSync(data).sort()).toEqual(['image-scopes.json','transfer-tasks.json'])
      expect(c.write).not.toHaveBeenCalled()
    } finally { if (dirname(root) === base && realpathSync(root) === root) rmSync(root,{ recursive:true }) }
  })
})

describe('select and index local library images',() => {
  const bytes = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'))
  it.each(['index','read','changed','reclaim','input','other','switch','cancel','cancel-local','publish','missing','paged'])('guards the listing and index publication: %s',async event => {
    const base = realpathSync(tmpdir()), root = mkdtempSync(join(base,'ink-gallery-')), images = join(root,'images')
    const index = join(root,'image','image-assets.json'), file = join(images,'样图.png')
    let enabled = true
    try {
      mkdirSync(images); writeFileSync(file,bytes)
      if (event !== 'missing') writeFileSync(join(root,IMAGE_LIBRARY_MARKER),JSON.stringify({ schemaVersion:1,createdBy:'inkchapter' }))
      if (event === 'paged') for (let i = 0;i < 67;i++) writeFileSync(join(images,'图'+i+'.png'),bytes)
      const library = new LocalLibrary(root,index)
      const services = assetServices({ installed:() => false,convert:() => undefined,library:() => enabled ? {
        root,index,list:signal => library.list(signal),open:async () => library,
      } : undefined })
      const c = client(event === 'read' ? 'read' : 'operate',{ services },false,false,event === 'read' ? 'libraryRead' : 'libraryIndex')
      const other = client('operate',{ services },false,false,'libraryIndex')
      const old = client('operate',{ services },false,false,'gallery')
      expect(old.call('list_library',{ ...old.ref,clientId:opaque() }).error.code).toBe('PERMISSION_DENIED')
      const wait = async (taskId:string) => {
        const status = () => c.call('get_task_status',{ taskId }).data
        await vi.waitFor(() => expect(['RUNNING','CANCELLING']).not.toContain(status().status),{ interval:5,timeout:3000 })
        return status()
      }
      const list = async () => wait(c.call('list_library',{ ...c.ref,clientId:opaque() }).data.taskId)
      const first = await list()
      if (event === 'missing') { expect(first.status).toBe('FAILED'); return }
      expect(JSON.stringify(first)).not.toContain(root)
      if (event === 'paged') {
        const page = c.call('get_task_status',{ taskId:first.taskId,offset:first.nextOffset }).data
        expect(first.items.length).toBe(64); expect(page.items.length).toBe(4)
        expect(new Set([...first.items,...page.items].map(row => row.resourceId)).size).toBe(68); return
      }
      const { resourceId } = first.items[0]
      expect(first.items).toEqual([{ resourceId,name:'样图.png',kind:'image',state:'unindexed',bytes:bytes.length }])
      expect(other.call('verify_library',{ ...other.ref,clientId:opaque(),resourceId }).error.code).toBe('STALE_PLAN')
      const verify = async () => wait(c.call('verify_library',{ ...c.ref,clientId:opaque(),resourceId }).data.taskId)
      const checked = await verify(), { planId,sha256 } = checked.outputs[0]
      expect(checked.outputs[0]).toMatchObject({ result:'NOT_INDEXED',sha256:createHash('sha256').update(bytes).digest('hex') })
      expect(existsSync(index)).toBe(false)
      const req = { ...c.ref,resourceId,planId,clientId:opaque(),ownerEpoch:opaque() }
      const run = () => c.call('index_library',req)
      expect(run().error.code).toBe(event === 'read' ? 'PERMISSION_DENIED' : 'EDIT_OWNERSHIP_REQUIRED')
      if (event === 'read') return
      expect(await c.sessions.handoff(c.id)).toBe(true)
      req.ownerEpoch = c.call('get_edit_state').data.ownerEpoch
      if (event === 'other') { await list(); expect(run().error.code).toBe('STALE_PLAN'); return }
      if (event === 'switch') { enabled = false; expect(run().error.code).toBe('PERMISSION_DENIED'); return }
      if (event === 'changed') writeFileSync(file,new Uint8Array([...bytes,0]))
      if (event === 'reclaim') { c.sessions.reclaim(); expect(run().error.code).toBe('EDIT_OWNERSHIP_REQUIRED'); return }
      if (event === 'input') c.port.inputClear = async () => false
      if (event === 'publish') {
        const verify = library.verifyItem.bind(library)
        vi.spyOn(library,'verifyItem').mockImplementation((item,add,current,gate) => verify(item,add,current,() => { c.sessions.reclaim(); gate!() }))
      }
      const { taskId } = run().data
      if (event === 'cancel') c.call('cancel_task',{ taskId })
      if (event === 'cancel-local') {
        const session = c.sessions.list()[0].session
        expect(c.sessions.activity(c.id)).toMatchObject([{kind:'resource',id:taskId,cancellable:true}])
        expect(c.sessions.cancelActivity(c.id,opaque(),'resource',taskId)).toBe(false)
        expect(c.sessions.cancelActivity(c.id,session,'resource',taskId)).toBe(true)
      }
      const result = await wait(taskId)
      expect(c.write).not.toHaveBeenCalled()
      if (event !== 'index') {
        expect(result.status).toBe(event === 'cancel' || event === 'cancel-local' ? 'CANCELLED' : 'FAILED')
        expect(existsSync(index)).toBe(false); expect(existsSync(index+'.tmp')).toBe(false); return
      }
      expect(result.outputs).toEqual([{ result:'INDEX_VERIFIED',bytes:bytes.length,sha256 }])
      expect(JSON.parse(readFileSync(index,'utf8')).assets[0].locations[0]).toMatchObject({ locator:file,type:'library' })
      expect(run().data).toEqual(result)
      expect((await verify()).outputs[0].result).toBe('INDEX_VERIFIED')
      expect((await list()).items[0].state).toBe('indexed'); expect(readFileSync(file)).toEqual(Buffer.from(bytes))
    } finally { if (dirname(root) === base && realpathSync(root) === root) rmSync(root,{ recursive:true }) }
  })
})

describe('delegated selection of document images',() => {
  const services = assetServices({ installed:() => false,library:() => undefined,convert:() => convertImageReferences })
  const policy = { target:'document-directory',conflict:'reject' }
  const payload = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
  const bytes = new Uint8Array(Buffer.from(payload,'base64')), sha = createHash('sha256').update(bytes).digest('hex')
  it('does not infer conversion from old grants and rejects arbitrary destinations or remote actions',() => {
    const c = client('operate',{ services },false,false,['resources','migrate'])
    const plan = { ...c.ref,...policy,clientId:opaque(),action:'embed',targets:[{ resourceId:opaque() }] }
    expect(c.call('plan_image_conversion',plan).error.code).toBe('PERMISSION_DENIED')
    expect(c.call('get_capabilities').data.available).not.toContain('inkchapter_execute_image_conversion')
    for (const extra of [{ path:'a' },{ target:'elsewhere' },{ action:'upload' },{ conflict:'overwrite' },{ targets:[] }])
      expect(valid('inkchapter_plan_image_conversion',{ ...plan,...extra })).toBe(false)
  })
  it('saves a mixed selection by content without changing the buffer, disk source or edit history',async()=>{
    const base=realpathSync(tmpdir()), dir=mkdtempSync(join(base,'ink-copy-')), file=join(dir,'paper.md')
    const text='![A](pic.gif)\n\n![B](data:image/gif;base64,'+payload+')\n\n![C](pic.gif)\n'
    vi.stubGlobal('Image',class {naturalWidth=1;naturalHeight=1;async decode(){} })
    try {
      writeFileSync(file,text);writeFileSync(join(dir,'pic.gif'),bytes)
      const c=client('operate',{services},false,false,['imageConvert'],file)
      c.live.markdown=text
      const ref={...c.ref,version:c.call('get_active_document').data.version}
      const targets=c.call('inspect_resources',ref).data.items.map(({resourceId}:{resourceId:string})=>({resourceId}))
      const request={...ref,...policy,action:'save',targets,clientId:opaque()}
      expect(valid('inkchapter_propose_resource_transfer',request)).toBe(false)
      expect(c.call('get_capabilities').data.access.conversions).toContain('save')
      const plan=c.call('plan_image_conversion',request).data
      expect(plan).toMatchObject({status:'PLANNED',selected:3,action:'save',...policy})
      const taskId=plan.taskId
      expect(c.call('execute_image_conversion',{taskId,ownerEpoch:opaque()}).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const ownerEpoch=c.call('get_edit_state').data.ownerEpoch
      c.call('execute_image_conversion',{taskId,ownerEpoch})
      const status=()=>c.call('get_task_status',{taskId}).data
      await vi.waitFor(()=>expect(status().status).toBe('SUCCEEDED'),{interval:5})
      expect(status().outputs).toEqual([{result:'FILE_VERIFIED',sha256:sha,bytes:bytes.length}])
      expect(readFileSync(join(dir,sha+'.gif'))).toEqual(Buffer.from(bytes))
      expect(readFileSync(file,'utf8')).toBe(text)
      expect(c.live.markdown).toBe(text)
      expect(c.call('get_active_document').data.version).toBe(ref.version)
      expect(c.write).not.toHaveBeenCalled()
    } finally {vi.unstubAllGlobals();if (dirname(dir)===base && realpathSync(dir)===dir) rmSync(dir,{recursive:true})}
  })
  it.each(['embed','relative','absolute','extract','migrate','input','cancel','reclaim','conflict','unknown','old','stale'])('converts just the selected occurrence or stops safely: %s',async event => {
    const base = realpathSync(tmpdir()), dir = mkdtempSync(join(base,'ink-images-')), file = join(dir,'paper.md'), image = join(dir,'pic.gif')
    const action = ['relative','absolute','extract','migrate'].includes(event) ? event : 'embed'
    const uri = 'data:image/gif;base64,'+payload, absolute = image.replaceAll('\\','/')
    const untouched = '![A](pic.gif)\n\n', text = untouched + '![B](' + (action === 'extract' ? uri : action === 'relative' ? absolute : 'pic.gif') + ')\n'
    let onDecode = () => {}
    vi.stubGlobal('Image',class { naturalWidth=1; naturalHeight=1; async decode(){ onDecode() } })
    try {
      writeFileSync(file,text); writeFileSync(image,bytes)
      const c = client('operate',{ services },false,false,event === 'absolute' ? ['imageConvert','filePath'] : ['imageConvert'],file)
      c.live.markdown = text
      const ref = { ...c.ref,version:c.call('get_active_document').data.version }
      const ids = c.call('inspect_resources',ref).data.items
      const request = { ...ref,...policy,clientId:opaque(),action,targets:[{ resourceId:ids[1].resourceId }] }
      if (event !== 'absolute') expect(c.call('plan_image_conversion',{ ...request,action:'absolute' }).error.code).toBe('PERMISSION_DENIED')
      const plan = c.call('plan_image_conversion',request).data, taskId = plan.taskId
      expect(plan).toMatchObject({ status:'PLANNED',selected:1,action,...policy })
      expect(c.call('apply_resource_transfer',{ taskId }).error.code).toBe('PERMISSION_DENIED')
      expect(c.call('execute_image_conversion',{ taskId,ownerEpoch:opaque() }).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const ownerEpoch = c.call('get_edit_state').data.ownerEpoch, execute = () => c.call('execute_image_conversion',{ taskId,ownerEpoch }).data
      if (event === 'old') c.sessions.reclaim()
      if (event === 'stale') writeFileSync(image,'bad')
      if (event === 'unknown') c.corrupt()
      onDecode = () => {
        if (event === 'input') c.port.inputClear = async () => false
        if (event === 'reclaim') c.sessions.reclaim()
        if (event === 'cancel') c.call('cancel_task',{ taskId })
        if (event === 'conflict') c.conflict()
      }
      execute()
      const status = () => c.call('get_task_status',{ taskId }).data
      await vi.waitFor(() => expect(['PLANNED','RUNNING','CANCELLING']).not.toContain(status().status),{ interval:5 })
      const done = status()
      expect(execute()).toEqual(done)
      expect(JSON.stringify(done)).not.toContain(dir)
      expect(readFileSync(file,'utf8')).toBe(text)
      expect(c.sessions.list()[0].task).toBeUndefined()
      if (event === 'unknown') {
        expect(done).toMatchObject({ status:'UNCERTAIN',reason:'OUTCOME_UNKNOWN' })
        expect(c.write).toHaveBeenCalledTimes(1); return
      }
      if (action !== event) {
        expect(done.status).toBe(event === 'cancel' ? 'CANCELLED' : 'FAILED')
        if (event === 'input') expect(done.reason).toBe('IME_ACTIVE')
        expect(c.write).not.toHaveBeenCalled(); expect(readdirSync(dir)).toHaveLength(2); return
      }
      expect(done.status).toBe('SUCCEEDED'); expect(c.write).toHaveBeenCalledTimes(1)
      expect(done.version).toBe(c.call('get_active_document').data.version)
      expect(done.outputs).toContainEqual({ result:'BUFFER_VERIFIED' })
      expect(c.live.markdown.startsWith(untouched)).toBe(true)
      if (action === 'extract' || action === 'migrate') {
        expect(done.outputs).toContainEqual({ result:'FILE_VERIFIED',sha256:sha,bytes:bytes.length })
        expect(readFileSync(join(dir,sha+'.gif'))).toEqual(Buffer.from(bytes))
        expect(c.live.markdown).toContain(sha+'.gif')
      } else if (action === 'embed') expect(c.live.markdown).toContain(uri)
      else if (action === 'relative') expect(c.live.markdown).toContain('![B](pic.gif)')
      else expect(c.live.markdown).toContain(absolute)
    } finally { vi.unstubAllGlobals(); if (dirname(dir) === base && realpathSync(dir) === dir) rmSync(dir,{ recursive:true }) }
  })
})

describe('session workflows', () => {
  const definition = { schema: 1, steps: [
    { id: 'scan', action: 'ext-terms.check', input: {}, schemaVersion: 1 },
    { id: 'fix', action: 'ext-terms.fix', input: {}, schemaVersion: 1, from: 'scan', when: { step: 'scan', count: 'positive' } },
    { id: 'save', action: 'document.save', input: {}, schemaVersion: 1 },
  ] }
  async function setup(recipe = definition as { schema: number; steps: object[] }, prepare?: (c: ReturnType<typeof client>) => void,
    resources?: { services?: SourcePort['services']; permissions: Permission[]; key?: string }) {
    let data: unknown
    const settings: Partial<InkChapterSettings> = {}
    const store = { configurationRevision: 0, storedUi: () => ({}), commitUi: vi.fn(), storedWorkflows: () => data,
      get: <K extends keyof InkChapterSettings>(key: K) => settings[key] as InkChapterSettings[K],
      commitNumbering<K extends NumberingSection>(key: K, value: InkChapterSettings[K], check: () => void) {
        check(); settings[key] = value; this.configurationRevision++
      },
      commitWorkflows(next: unknown, check: () => void) { check(); data = next; this.configurationRevision++ } }
    const configuration = () => new UiConfiguration({ store, enabled: () => true, generation: () => 1,
      numbering: kind => kind === 'heading' ? headingRules(store,() => 'doc',undefined,undefined,
        () => ({ markdown: source, headings: [{ key: 'one', level: 1, text: 'Draft' }] })) : kind === 'object' ? objectPolicies(store,() => 'doc') : objectRules(kind,store), tocKey: () => 'doc', checkKey: () => 'doc', refresh: vi.fn() })
    const actions = new CapabilityRegistry(), ctrl = new AbortController()
    const c = client('save',{ configuration, actions, services: resources?.services },false,false,['workflowManage',...resources?.permissions ?? []],resources?.key)
    const spec = { api: 1, kind: 'terms', id: 'ext-terms', name: 'Terms', version: '1.0.0', configVersion: 2,
      rules: [{ from: 'First', to: 'One', boundary: 'word' }] }
    const a = ruleActions(spec,() => true,() => c.live.markdown,() => ({}))
    actions.bind({ ...spec, required: {} },[a.check,a.fix],ctrl.signal)
    let disk = source
    c.port.writer!.clean = lease => lease.markdown === disk
    const save = c.port.writer!.save = vi.fn(async lease => {
      disk = lease.markdown
      return { status: 'DISK_VERIFIED' as const, bytes: Buffer.byteLength(disk) }
    })
    prepare?.(c)
    Object.assign(c.ref,{ version: c.call('get_active_document').data.version })
    const state = c.call('get_workflow',{ ...c.ref, method: 'list' }).data
    if (!resources?.permissions.includes('configWrite')) expect(c.call('get_settings',c.ref).error.code).toBe('PERMISSION_DENIED')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    const create = { ...c.ref, ownerEpoch, name: 'paper', definition: recipe, method: 'create', configVersion: state.configVersion }
    expect(c.call('change_workflow',create).data.status).toBe('WORKFLOWS_VERIFIED')
    const plan = (ref = c.ref) => c.call('get_workflow',{ ...ref, name: 'paper', method: 'plan' }).data
    const args = { ...c.ref, ownerEpoch, planId: plan().planId, clientId: opaque() }
    const run = (input = args) => c.call('run_workflow',input)
    const result = async (clientId = args.clientId) => {
      const check = () => c.call('get_workflow_status',{ clientId }).data
      await vi.waitFor(() => expect(['RUNNING','CANCELLING']).not.toContain(check().status),{ interval: 10 })
      return check()
    }
    return { c, ctrl, configuration, actions, save, plan, args, run, result }
  }
  it('limits local progress to counts and cancels only the displayed session and run', async () => {
    const { c,args,run,result,save } = await setup()
    const session = c.sessions.list()[0].session
    expect(run().data.status).toBe('RUNNING')
    const activity = c.sessions.activity(c.id)
    expect(activity).toMatchObject([{kind:'workflow',id:args.planId,total:3,done:0,cancellable:true}])
    expect(JSON.stringify(activity)).not.toContain(args.clientId)
    expect(JSON.stringify(activity)).not.toMatch(/scan|paper|ext-terms|First/)
    expect(c.sessions.cancelActivity(c.id,opaque(),'workflow',args.planId)).toBe(false)
    expect(c.sessions.cancelActivity(c.id,session,'workflow',opaque())).toBe(false)
    expect(c.sessions.cancelActivity(c.id,session,'workflow',args.planId)).toBe(true)
    expect(c.sessions.cancelActivity(c.id,session,'workflow',args.planId)).toBe(false)
    expect((await result()).status).toBe('CANCELLED')
    expect(c.sessions.activity(c.id)).toMatchObject([{status:'CANCELLED',cancellable:false}])
    expect(save).not.toHaveBeenCalled()
    expect(c.write).not.toHaveBeenCalled()
  })
  it('binds a shared skill without changing the draft or invalidating a reviewed plan', async () => {
    const {c,save,run,result} = await setup()
    const { skill } = c.call('get_workflow',{ ...c.ref, method:'export',name:'paper' }).data
    const bind = (bindings:object) => c.call('get_workflow',{ ...c.ref, method:'bind',definition:{skill,bindings} })
    expect(bind({}).error.code).toBe('INVALID_REQUEST')
    expect(bind({'@extension1':'ext-missing'}).error.code).toBe('CAPABILITY_UNAVAILABLE')
    expect(bind({'@extension1':'ext-terms'}).data).toMatchObject({status:'BOUND',definition:{steps:[
      { action:'ext-terms.check' }, { action:'ext-terms.fix',from:'step1' }, { action:'document.save' }]}})
    expect(c.write).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    expect(run().data.status).toBe('RUNNING')
    await result()
    expect(save).toHaveBeenCalledTimes(1)
  })
  it('applies object persistence through the settings grant, without modifying the draft', async () => {
    const input = { scope:'document', persistence:{ codeOnly:false,storageMode:'source',syncTiming:'manual',existingCaptionPolicy:'preserve' } }
    const steps = [{ id:'objects',action:'object.rules',schemaVersion:1,input }]
    const { c, run, result } = await setup({ schema:1,steps },undefined,{ permissions:['configWrite'] })
    expect(run().data.status).toBe('RUNNING')
    expect((await result()).steps[0].status).toBe('SETTINGS_VERIFIED')
    expect(c.call('get_settings',c.ref).data.numbering).toContainEqual(expect.objectContaining({ kind:'object',persistence:expect.objectContaining({
      effective:expect.objectContaining(input.persistence) }) }))
    expect(c.write).not.toHaveBeenCalled()
  })
  it('executes object write, idempotent synchronization and save in one handoff', async () => {
    const steps = ['object.write','object.sync','code.facts','document.save'].map((action,i) => ({ id:'step-'+i,action,input:{},schemaVersion:1 }))
    const { c,run,result } = await setup({ schema:1,steps },client => {
      client.live.markdown = '# Book\n## Chapter\n\n~~~js\nx()\n~~~'
      attachObjects(client,client.port.actions!)
    })
    expect(run().data.status).toBe('RUNNING')
    expect((await result()).steps.map((s: { status: string }) => s.status)).toEqual(['BUFFER_VERIFIED','UNCHANGED','READ','DISK_VERIFIED'])
    expect(c.write).toHaveBeenCalledTimes(1)
    expect(c.live.markdown).toContain('代码 1-1\n\n~~~js')
  })
  it('executes a heading workflow once, verifies no-op replay, then saves the same source version', async () => {
    const steps = ['heading.write','heading.fill','heading.facts','document.save'].map((action,index) =>
      ({ action, id: 'step-' + index, schemaVersion: 1, input: {} }))
    const { run, result, c, save } = await setup({ schema: 1, steps },client => {
      client.live.markdown = '# Root\n## Intro'
      attachHeadings(client,client.port.actions!)
    })
    expect(run().data.status).toBe('RUNNING')
    expect((await result()).steps.map((s: { status: string }) => s.status)).toEqual(['BUFFER_VERIFIED','UNCHANGED','READ','DISK_VERIFIED'])
    expect(c.write).toHaveBeenCalledTimes(1); expect(save).toHaveBeenCalledTimes(1)
    expect(c.live.markdown).toBe('# Root\n## 1. Intro')
  })
  it.each([false,true])('keeps format deletion distinct from setting writes (delete grant %s)', async allowed => {
    const { c, args } = await setup(definition,undefined,{ permissions: allowed ? ['configWrite','formatDelete'] : ['configWrite'] })
    const list = () => c.call('get_settings',{ ...c.ref, formatOffset: 0 }).data
    const modify = (settings: object, configVersion = list().configVersion) => c.call('change_settings',{
      ...c.ref, ownerEpoch: args.ownerEpoch, configVersion, operation: 'format', settings })
    const before = list()
    expect(before).toMatchObject({ total: 0, nextOffset: null })
    const added = modify({ action: 'create', name: 'Example', base: 'roman-mixed' }).data
    const id = added.format.id
    expect(list().items[0]).toMatchObject({ id, name: 'Example', global: false, references: 0 })
    const remove = modify({ action: 'delete', id })
    if (allowed) {
      expect(remove).toMatchObject({ data: { status: 'SETTINGS_VERIFIED' } }); expect(list().total).toBe(0)
      const undo = c.call('change_settings',{ ...c.ref, operation: 'undo', ownerEpoch: args.ownerEpoch, configVersion: list().configVersion })
      expect(undo.data.status).toBe('SETTINGS_VERIFIED')
    } else {
      expect(remove.error.code).toBe('PERMISSION_DENIED')
      expect(modify({ action: 'reset', expectedCount: 1 }).error.code).toBe('PERMISSION_DENIED')
    }
    expect(modify({ action: 'rename', id, name: 'Another' },before.configVersion).error.code).toBe('STALE_PLAN')
    expect(c.call('get_edit_state').data).toMatchObject({ state: 'INVALIDATED', mine: false })
    expect(modify({ action: 'rename', id, name: 'Another' }).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
    expect(list().items[0].id).toBe(id); expect(c.write).not.toHaveBeenCalled()
  })
  it('binds heading overrides to the planned document, clears only exceptions and supports one-step undo', async () => {
    const steps = [
      { id: 'exclude', action: 'heading.override', input: { scope: 'document', line: 1, level: 1, range: 'subtree', mode: 'unnumbered' } },
      { id: 'reset', action: 'heading.clear', input: { scope: 'document', clearOverrides: true } },
    ].map(s => ({ ...s, schemaVersion: 1 }))
    const { c, run, result, args } = await setup({ schema: 1, steps },undefined,{ permissions: ['configWrite'] })
    expect(run().data.status).toBe('RUNNING')
    expect((await result()).steps.map((s: {status: string}) => s.status)).toEqual(['SETTINGS_VERIFIED','SETTINGS_VERIFIED'])
    const after = c.call('get_settings',c.ref).data
    expect(after.numbering.find((row: {kind:string}) => row.kind === 'heading').overrideCount).toBe(0)
    const undo = c.call('change_settings',{ ...c.ref, ownerEpoch: args.ownerEpoch, configVersion: after.configVersion, operation: 'undo' })
    expect(undo.data.numbering.find((row: {kind:string}) => row.kind === 'heading').overrideCount).toBe(1)
    expect(c.write).not.toHaveBeenCalled()
  })
  it('applies heading switches independently and verifies the current scope without editing the document', async () => {
    const steps = [
      { id: 'base', action: 'heading.rules', input: { scope: 'global', preset: 'roman-mixed', numberingStart: 'h1' } },
      { id: 'range', action: 'heading.settings', input: { scope: 'document', maxLevel: 4 } },
      { id: 'counter', action: 'heading.settings', input: { scope: 'global', unnumberedCounterPolicy: 'consume' } },
      { id: 'policy', action: 'heading.settings', input: { scope: 'document', persistence: { adaptiveNumberingStyle: 'document' } } },
      { id: 'stop', action: 'heading.automatic', input: { scope: 'document', enabled: false } },
      { id: 'hide', action: 'heading.visibility', input: { scope: 'document', headingNumberingVisible: false } },
    ].map(step => ({ ...step, schemaVersion: 1 }))
    const { c, run, result, args } = await setup({ schema: 1, steps },undefined,{ permissions: ['configWrite'] })
    expect(run().data.status).toBe('RUNNING')
    expect((await result()).steps.map((s: { status: string }) => s.status)).toEqual(Array(6).fill('SETTINGS_VERIFIED'))
    const after = c.call('get_settings',c.ref).data
    expect(after.numbering.find((row: {kind:string}) => row.kind === 'heading')).toMatchObject({ kind: 'heading', source: 'document', global: { enabled: true, headingNumberingVisible: true },
      range: { global: 6, effective: 4 }, unnumberedCounterPolicy: 'consume',
      persistence: { effective: { adaptiveNumberingStyle: 'document' }, adaptiveStyleExplicit: true },
      effective: { preset: 'roman-mixed', numberingStart: 'h1', enabled: false, headingNumberingVisible: false } })
    const undo = c.call('change_settings',{ ...c.ref, ownerEpoch: args.ownerEpoch, configVersion: after.configVersion, operation: 'undo' })
    expect(undo.data.numbering.find((row: {kind:string}) => row.kind === 'heading').effective).toMatchObject({ enabled: false, headingNumberingVisible: true })
    expect(c.write).not.toHaveBeenCalled()
  })
  it('applies all four numbering rules under the live config grant and reuses the updated version on rerun', async () => {
    const steps = ['figure','table','code','formula'].map(id => ({ id, action: id + '.rules', schemaVersion: 1,
      input: { enabled: true, preset: 'section-dash', startAt: 2 } }))
    const { c, run, args, result, plan } = await setup({ schema: 1, steps },undefined,{ permissions: ['configWrite'] })
    const before = c.call('get_settings',c.ref).data
    expect(run().data.status).toBe('RUNNING')
    expect((await result()).steps.map((s: { status: string }) => s.status)).toEqual(Array(4).fill('SETTINGS_VERIFIED'))
    const after = c.call('get_settings',c.ref).data
    expect(after.configVersion).not.toBe(before.configVersion)
    expect(after.numbering).toMatchObject([...steps.map(s => ({ kind: s.id, ...s.input })),{ kind: 'heading' },{ kind:'object',persistence:{effective:{codeOnly:true}} }])
    const clientId = opaque()
    expect(run({ ...args, clientId, planId: plan().planId }).data.status).toBe('RUNNING')
    expect((await result(clientId)).steps.map((s: { status: string }) => s.status)).toEqual(Array(4).fill('UNCHANGED'))
    const request = { ...c.ref, ownerEpoch: args.ownerEpoch, configVersion: after.configVersion, operation: 'numbering',
      settings: { kind: 'figure', patch: { prefix: '图示' } } }
    const changed = c.call('change_settings',request).data
    expect(changed.numbering[0].prefix).toBe('图示')
    expect(c.call('change_settings',request).error.code).toBe('STALE_PLAN')
    expect(c.write).not.toHaveBeenCalled()
  })
  const convertStep = { id: 'images', action: 'image.convert', schemaVersion: 1, input: { mode: 'embed', selection: 'allLocal' } }
  const htmlStep = { id: 'web', action: 'export.html', schemaVersion: 1, input: { target: 'document-directory', overwrite: false } }
  const services = assetServices({ installed: format => format === 'html', library: () => undefined, convert: () => convertImageReferences })
  it('does not use per-operation image or export choices as unattended workflow permission', async () => {
    const { c } = await setup(definition,undefined,{ services, permissions: ['export','resources','migrate'] })
    for (const step of [convertStep,htmlStep,{ ...htmlStep,action:'heading.export' },{ ...htmlStep,action:'object.export' }]) {
      const check = c.call('get_workflow',{ ...c.ref, method: 'validate', definition: { schema: 1, steps: [step] } })
      expect(check.error.code).toBe('PERMISSION_DENIED')
    }
    expect(c.write).not.toHaveBeenCalled()
  })
  it('exports both numbered Markdown copies with real planners, preserving links and the draft', async () => {
    const base = realpathSync(tmpdir()), dir = mkdtempSync(join(base,'ink-copies-')), file = join(dir,'paper.md')
    const text = ['# 文档','## 第一章','','![示例图片](assets/example.png)','','~~~md','## 围栏','~~~','','## 9. 原编号'].join('\r\n')
    const steps = ['heading','object'].map(id => ({ ...htmlStep,id,action:id + '.export' }))
    let headings: NumberingPersistenceService, objects: ObjectNumberPersistenceService
    const services = assetServices({ installed: () => false, library: () => undefined, convert: () => undefined,
      copies: { exportRevision: () => '1', numbering: kind => kind === 'heading-md'
        ? { owner: headings, render: md => headings.materializeHeadingCopy(md).nextMarkdown }
        : { owner: objects, render: md => objects.materializeNumberedMarkdown(md).objectPlan.nextMarkdown } } })
    const inspect = vi.spyOn(services,'inspect')
    try {
      writeFileSync(file,text)
      const { c,run,result,save } = await setup({ schema:1,steps },c => {
        c.live.markdown = text
        headings = attachHeadings(c,c.port.actions!).service
        objects = attachObjects(c,c.port.actions!).service
      },{ services,key:file,permissions:['workflowExport'] })
      expect(run().data.status).toBe('RUNNING')
      const done = await result()
      expect(done).toMatchObject({ status:'COMPLETED',artifacts:[{format:'heading-md'},{format:'object-md'}] })
      expect(run().data).toEqual(done)
      for (const row of done.artifacts) {
        const copy = readFileSync(join(dir,row.relative),'utf8')
        expect(copy).toContain('## 1. 第一章'); expect(copy).toContain('## 9. 原编号')
        expect(copy).toContain('](assets/example.png)'); expect(copy).toContain('~~~md\r\n## 围栏\r\n~~~')
        expect(copy.includes('图 1 示例图片')).toBe(row.format === 'object-md')
        expect(copy).toBe(row.format === 'object-md' ? objects!.materializeNumberedMarkdown(text).objectPlan.nextMarkdown
          : headings!.materializeHeadingCopy(text).nextMarkdown)
        expect(row).toMatchObject({ bytes:Buffer.byteLength(copy),sha256:createHash('sha256').update(copy).digest('hex') })
      }
      expect(readdirSync(dir)).toHaveLength(3); expect(readFileSync(file,'utf8')).toBe(text)
      expect(inspect).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled(); expect(c.write).not.toHaveBeenCalled()
      expect(JSON.stringify(done)).not.toContain(dir); expect(JSON.stringify(done)).not.toContain('第一章')
    } finally { if (dirname(dir) === base && realpathSync(dir) === dir) rmSync(dir,{ recursive:true }) }
  })
  it.each(['run','ime','reclaim','conflict','cancel','unconfirmed'])('converts a real local image and verifies the new HTML file or stops on %s', async event => {
    const base = realpathSync(tmpdir()), dir = mkdtempSync(join(base,'ink-workflow-'))
    const file = join(dir,'paper.md'), image = join(dir,'img.gif')
    const text = '![fig](img.gif)\n', payload = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
    const html = '<html><body>Paper</body></html>'
    const render = vi.fn(async () => event === 'unconfirmed' ? 'incomplete' : html)
    let decoded = () => {}
    vi.stubGlobal('Image',class { naturalWidth = 1; naturalHeight = 1; async decode() { decoded() } })
    Object.assign(editor,{ export: { exportToHTML: render }, localSettingBridge: { loadExportOption: () => ({}) } })
    try {
      writeFileSync(file,text); writeFileSync(image,new Uint8Array(Buffer.from(payload,'base64')))
      const { c, run, args, result, save } = await setup({ schema: 1, steps: [convertStep,definition.steps[2],htmlStep] },c => {
        c.live.markdown = text
      },{ services, key: file, permissions: ['workflowImages','workflowExport'] })
      decoded = () => {
        if (event === 'ime') c.port.inputClear = async () => false
        if (event === 'reclaim') c.sessions.reclaim()
        if (event === 'conflict') c.conflict()
        if (event === 'cancel') c.call('cancel_workflow',{ clientId: args.clientId })
      }
      expect(run().data.status).toBe('RUNNING')
      const done = await result()
      expect(run().data).toEqual(done)
      if (event !== 'run' && event !== 'unconfirmed') {
        expect(done.reason).toBe(({ ime: 'IME_ACTIVE', reclaim: 'EDIT_OWNERSHIP_REQUIRED', conflict: 'SOURCE_DISK_CONFLICT', cancel: 'CANCELLED' } as Record<string,string>)[event])
        expect(c.write).not.toHaveBeenCalled(); expect(save).not.toHaveBeenCalled(); expect(render).not.toHaveBeenCalled()
        expect(readdirSync(dir)).toHaveLength(2)
        return
      }
      expect(c.live.markdown).toBe('![fig](data:image/gif;base64,' + payload + ')\n')
      expect(c.write).toHaveBeenCalledTimes(1); expect(render).toHaveBeenCalledTimes(1)
      if (event === 'unconfirmed') {
        expect(done).toMatchObject({ status: 'UNCERTAIN', reason: 'OUTCOME_UNKNOWN', artifacts: [] })
        return
      }
      expect(done).toMatchObject({ status: 'COMPLETED', artifacts: [{ format: 'html', step: 'web', bytes: Buffer.byteLength(html),
        sha256: createHash('sha256').update(html).digest('hex') }] })
      expect(readFileSync(join(dir,done.artifacts[0].relative),'utf8')).toBe(html)
      expect(JSON.stringify(done)).not.toContain(dir)
    } finally {
      vi.unstubAllGlobals(); Reflect.deleteProperty(editor,'export'); Reflect.deleteProperty(editor,'localSettingBridge')
      if (dirname(dir) === base && realpathSync(dir) === dir) rmSync(dir,{ recursive: true })
    }
  })
  it.each(['finish','ime','cancel','stale'])('rechecks the live document between bounded automatic batches: %s', async event => {
    const steps = [{ id:'fix', action:'diagnostic.fix', schemaVersion:1,input:{ mode:'allSafe' } },
      { id:'save', action:'document.save',schemaVersion:1,input:{} }]
    const parts = Array.from({ length:28 },(_,i) => 'paragraph ' + i), original = parts.join('\n\n\n\n')
    let refreshed = 0, cancel = () => {}
    const { c,args,run,result,save } = await setup({ schema:1,steps },c => {
      c.live.markdown = original
      c.port.checking = () => true; c.port.planner = () => planAgentFixes
      let snap:DocumentDiagnosticsSnapshot | null = null
      c.port.inputClear = async () => !(event === 'ime' && c.write.mock.calls.length > 0)
      c.port.checked = (markdown,refresh) => {
        if (!refresh) return snap
        refreshed++
        const documentKey = c.live.key
        const diagnostics = analyzeInternalBlankLineGaps(event === 'stale' ? original : markdown).map(gap => ({
          id:'gap-' + gap.firstBlankLine,documentKey,targetIdentity:internalBlankGapIdentity(gap),
          severity:'warning',category:'document',code:'EXCESSIVE_INTERNAL_BLANK_LINES',
          location:{ kind:'source-range',startLine:gap.nextBlockStartLine,startColumn:0 },metadata:{ ...gap,passMaxBlankLines:1 } }))
        if (event === 'cancel' && refreshed === 2) queueMicrotask(() => cancel())
        return snap = { documentKey,structuralVerified:true,revision:refreshed,diagnostics } as unknown as DocumentDiagnosticsSnapshot
      }
    })
    cancel = () => c.call('cancel_workflow',{ clientId:args.clientId })
    expect(run().data.status).toBe('RUNNING')
    const outcome = await result()
    expect(outcome.steps[0]).toMatchObject({ status:'BUFFER_VERIFIED',count:event === 'finish' ? 27 : 24 })
    if (event === 'finish') {
      expect(outcome.status).toBe('COMPLETED'); expect(refreshed).toBe(3)
      expect(c.live.markdown).toBe(parts.join('\n\n')); expect(save).toHaveBeenCalledTimes(1)
    } else {
      expect(outcome.status).toBe(event === 'cancel' ? 'CANCELLED' : 'PARTIAL')
      expect(outcome.reason).toBe(event === 'cancel' ? 'CANCELLED' : event === 'ime' ? 'IME_ACTIVE' : 'STALE_DIAGNOSTICS')
      expect(c.write).toHaveBeenCalledTimes(1); expect(save).not.toHaveBeenCalled()
      expect(analyzeInternalBlankLineGaps(c.live.markdown)).toHaveLength(3)
    }
  })
  it.each([false,true])('reads through all pages and preserves the commit when rechecking fails: %s', async fail => {
    const steps = ['document.read','diagnostic.list','diagnostic.fix','document.save'].map((action,i) => ({
      id: 's' + i, action, schemaVersion: 1, input: i === 2 ? { mode: 'allSafe' } : {},
    }))
    let refreshed = 0
    const text = '建模📎'.repeat(15000)
    const { c, run, result, save } = await setup({ schema: 1, steps },c => {
      c.live.markdown = text
      let snap: DocumentDiagnosticsSnapshot | null = null
      c.port.checking = () => true; c.port.planner = () => planAgentFixes
      c.port.checked = (markdown,refresh) => {
        if (refresh) {
          refreshed++
          if (fail && refreshed > 1) return null
          const documentKey = c.live.key
          const codes = Array<string>(101).fill('FIGURE_MISSING_NAME')
          if (!markdown.endsWith('\n')) codes.push('DOCUMENT_TERMINAL_NEWLINE_MISSING')
          snap = { documentKey, structuralVerified: true, revision: refreshed,
            diagnostics: codes.map((code,i) => ({ id: String(i), documentKey, code })) } as unknown as DocumentDiagnosticsSnapshot
        }
        return snap
      }
    })
    expect(run().data.status).toBe('RUNNING')
    const done = await result()
    expect(done.steps[0].count).toBe(text.length)
    expect(done.steps[1].count).toBe(102)
    expect(refreshed).toBe(2)
    expect(c.write).toHaveBeenCalledTimes(1)
    expect(c.live.markdown).toBe(text + '\n')
    expect(done.steps[2]).toMatchObject({ status: 'BUFFER_VERIFIED', completed: 1 })
    if (fail) {
      expect(done).toMatchObject({ status: 'PARTIAL', reason: 'STALE_DIAGNOSTICS' })
      expect(save).not.toHaveBeenCalled()
    } else {
      expect(done.status).toBe('COMPLETED')
      expect(done.steps[2]).toMatchObject({ remaining: 101, issues: [{ code: 'FIGURE_MISSING_NAME', count: 101 }] })
      expect(save).toHaveBeenCalledTimes(1)
    }
  })
  it('pins the approved version, changes the buffer once, verifies disk, deduplicates and skips a clean rerun', async () => {
    const { c, args, run, save, result, plan } = await setup()
    expect(run().data.status).toBe('RUNNING')
    expect(run().data.status).toBe('RUNNING')
    const done = await result()
    expect(done).toMatchObject({ status: 'COMPLETED', steps: [{ count: 1 },{ status: 'BUFFER_VERIFIED' },{ status: 'DISK_VERIFIED' }] })
    expect(run().data).toEqual(done)
    expect(c.live.markdown).toBe(source.replace('First','One'))
    expect(save).toHaveBeenCalledTimes(1)
    const ref = { ...c.ref, version: done.version }
    const retry = { ...args, ...ref, planId: plan(ref).planId, clientId: opaque() }
    expect(run(retry).data.status).toBe('RUNNING')
    const next = await result(retry.clientId)
    expect(next.steps[1].status).toBe('SKIPPED')
    expect(next.steps[2].status).toBe('DISK_UNCHANGED')
    expect(save).toHaveBeenCalledTimes(1)
    expect(c.write).toHaveBeenCalledTimes(1)
  })
  it.each(['cancel','input','reclaim','disable','stale'] as const)('stops before any write after %s', async event => {
    const { c, ctrl, args, run, save, result } = await setup()
    if (event === 'input') c.port.inputClear = async () => false
    expect(run().data.status).toBe('RUNNING')
    if (event === 'cancel') c.call('cancel_workflow',{ clientId: args.clientId })
    if (event === 'reclaim') c.sessions.reclaim()
    if (event === 'disable') ctrl.abort()
    if (event === 'stale') c.live.revision++
    const done = await result()
    if (event === 'cancel') expect(done.status).toBe('CANCELLED')
    else expect(done.reason).toBe(({ input: 'IME_ACTIVE', reclaim: 'EDIT_OWNERSHIP_REQUIRED', disable: 'STALE_PLAN', stale: 'STALE_SOURCE' })[event])
    expect(c.write).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })
  it('does not let a run-only user manage definitions or inherit stored write permissions', async () => {
    const { configuration, actions } = await setup()
    const r = client('inspect',{ configuration, actions },false,false,'workflowRun')
    const ref = { ...r.ref, name: 'paper' }
    expect(r.call('get_workflow',{ ...ref, method: 'inspect' }).data.definition).toEqual(definition)
    const exported = r.call('get_workflow',{ ...ref, method:'export' }).data
    expect(exported.status).toBe('EXPORTED')
    expect(JSON.stringify(exported.skill)).not.toMatch(/ext-terms|scan|paper/)
    const portable = { skill:exported.skill, bindings:{ '@extension1':'ext-terms' } }
    expect(r.call('get_workflow',{ ...r.ref, method:'bind', definition:portable }).error.code).toBe('PERMISSION_DENIED')
    expect(r.call('get_workflow',{ ...ref, method: 'plan' }).error.code).toBe('PERMISSION_DENIED')
    expect(r.call('change_workflow',{ ...ref, method: 'delete', ownerEpoch: opaque(), configVersion: opaque() }).error.code).toBe('PERMISSION_DENIED')
  })
})

it('keeps template discovery, metadata edits and application inside the configuration and ownership gates', async () => {
  let templates: unknown, value = {}
  const store = { configurationRevision: 0, storedUi: () => value, storedTemplates: () => templates,
    commitUi(next: object, check: () => void) { check(); value = next; this.configurationRevision++ },
    commitTemplates(next: unknown, check: () => void) { check(); templates = next; this.configurationRevision++ } }
  const configuration = () => new UiConfiguration({ store, enabled: () => true, generation: () => 1, moduleVersion: () => '1.0.0',
    tocKey: () => 'doc', checkKey: () => 'doc', refresh: vi.fn() })
  const blocked = client('read',{ configuration })
  expect(blocked.call('get_template',{ ...blocked.ref, method: 'list' }).error.code).toBe('PERMISSION_DENIED')
  const reader = client('inspect',{ configuration },false,false,'configRead')
  const c = client('operate',{ configuration },false,false,'configWrite')
  const list = c.call('get_template',{ ...c.ref, method: 'list' }).data
  const definition = { schema: 1, changes: [{ key: 'codeBlockPreviewLines', scope: 'global', value: 5 }] }
  const create = { ...c.ref, ownerEpoch: opaque(), configVersion: list.configVersion, name: 'paper', method: 'create', definition }
  expect(reader.call('change_template',{ ...create, ...reader.ref }).error.code).toBe('PERMISSION_DENIED')
  expect(c.call('change_template',create).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
  expect(await c.sessions.handoff(c.id)).toBe(true)
  create.ownerEpoch = c.call('get_edit_state').data.ownerEpoch
  expect(c.call('change_template',create,false).error.code).toBe('IME_ACTIVE')
  expect(templates).toBeUndefined()
  expect(await c.sessions.handoff(c.id)).toBe(true)
  create.ownerEpoch = c.call('get_edit_state').data.ownerEpoch
  expect(c.call('change_template',create).data.status).toBe('TEMPLATES_VERIFIED')
  expect(reader.call('get_template',{ ...reader.ref, method: 'inspect', name: 'paper' }).data.definition).toMatchObject(definition)
  const portable = reader.call('get_template',{ ...reader.ref, method:'export',name:'paper' }).data
  expect(portable.template).toMatchObject(definition)
  expect(JSON.stringify(portable.template)).not.toMatch(/paper|configVersion|revision|docId/)
  const plan = c.call('get_template',{ ...c.ref, method: 'preview', name: 'paper' }).data
  expect(plan.diff).toMatchObject([{ before: null, value: 5 }])
  const apply = { ...c.ref, method: 'apply', name: 'paper', ownerEpoch: create.ownerEpoch, configVersion: plan.configVersion }
  expect(c.call('change_template',apply).data.status).toBe('SETTINGS_VERIFIED')
  expect(value).toEqual({ codeBlockPreviewLines: 5 })
  expect(c.call('change_template',create).error.code).toBe('STALE_PLAN')
  expect(c.call('change_template',apply).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
  expect(store.configurationRevision).toBe(2)
  expect(c.write).not.toHaveBeenCalled()
})

it('keeps configuration read independent, scopes changes to one approved handoff and supports one-step undo', async () => {
  for (const settings of [undefined,'configRead','configWrite'] as const) {
    let value = {}
    const store = { configurationRevision: 0, storedUi: () => value,
      commitUi(next: object, check: () => void) { check(); value = next; this.configurationRevision++ } }
    const configuration = () => new UiConfiguration({ store, enabled: () => true, generation: () => 1,
      tocKey: () => 'doc', checkKey: () => 'doc', refresh: vi.fn() })
    const c = client(settings === 'configRead' ? 'read' : 'operate',{ configuration },false,false,settings)
    const before = c.call('get_settings',c.ref)
    if (!settings) { expect(before.error.code).toBe('PERMISSION_DENIED'); continue }
    expect(before.data.items.length).toBeGreaterThan(0)
    const batch = { ...c.ref, configVersion: before.data.configVersion, operation: 'batch', ownerEpoch: opaque(),
      settings: { changes: [{ key: 'bodyTocVisible', scope: 'document', value: false }] } }
    const denied = c.call('change_settings',batch)
    if (settings === 'configRead') { expect(denied.error.code).toBe('PERMISSION_DENIED'); continue }
    expect(denied.error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    batch.ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    expect(c.call('change_settings',batch,false).error.code).toBe('IME_ACTIVE')
    expect(c.call('change_settings',batch).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
    expect(value).toEqual({})
    expect(await c.sessions.handoff(c.id)).toBe(true)
    batch.ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    const receipt = c.call('change_settings',batch).data
    expect(receipt.status).toBe('SETTINGS_VERIFIED')
    expect(value).toEqual({ bodyTocOverrides: { doc: false } })
    const undo = { ...c.ref, operation: 'undo', ownerEpoch: batch.ownerEpoch, configVersion: receipt.configVersion }
    expect(c.call('change_settings',undo).data.canUndo).toBe(false)
    expect(value).toEqual({})
    expect(c.call('change_settings',batch).error.code).toBe('STALE_PLAN')
    expect(c.write).not.toHaveBeenCalled()
  }
})

it('locates the issued duplicate section, never a lookalike in a fence or a replaced DOM',async () => {
  const { JSDOM } = require('jsdom')
  const dom = new JSDOM('<main><div id="write"><h1>Root</h1><h2>Same</h2><pre><h2>Same</h2></pre><h2>Same</h2></div></main>')
  const doc: Document = dom.window.document, main = doc.querySelector('main')!, headings = doc.querySelectorAll('h2')
  try {
    for (const [k,v] of Object.entries({ document:doc,Element:dom.window.Element,innerHeight:500,innerWidth:800 })) vi.stubGlobal(k,v)
    const rect = { top:10,bottom:80,left:10,right:100,width:90,height:70 } as DOMRect
    main.getBoundingClientRect = () => rect
    for (const h of headings) {
      h.scrollIntoView = vi.fn(); h.getClientRects = () => [rect] as unknown as DOMRectList; h.getBoundingClientRect = () => rect
    }
    const actions = new CapabilityRegistry(), c = client('operate',{ actions },false,true)
    actions.bind({ id:'navigation',version:'1',required:{} },navigationActions(() => true),new AbortController().signal)
    c.live.markdown = '# Root\n\n## Same\n\n~~~\n## Same\n~~~\n\n## Same'
    const ref = { ...c.ref,version:c.call('get_active_document').data.version }
    const { items } = c.call('get_outline',ref).data
    expect(items).toHaveLength(3)
    const run = (sectionId:string) => c.call('invoke_action',{ ...ref,ownerEpoch:c.call('get_edit_state').data.ownerEpoch,
      generation:actions.generation,schemaVersion:1,capabilityId:'section.locate',input:{ sectionId } })
    expect(await c.sessions.handoff(c.id)).toBe(true)
    expect(run(items[2].sectionId).data).toMatchObject({ status:'VIEW_VERIFIED',result:{ visible:true,line:9,level:2 } })
    expect(headings[2].scrollIntoView).toHaveBeenCalledTimes(1)
    expect(headings[0].scrollIntoView).not.toHaveBeenCalled(); expect(headings[1].scrollIntoView).not.toHaveBeenCalled()
    expect(run(opaque()).error.code).toBe('INVALID_REQUEST')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    headings[2].scrollIntoView = () => headings[2].replaceWith(headings[2].cloneNode(true))
    expect(run(items[2].sectionId).error.code).toBe('READBACK_FAILED')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    headings[0].textContent = 'changed'
    expect(run(items[0].sectionId).error.code).toBe('CAPABILITY_UNAVAILABLE')
    expect(c.write).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals(); dom.window.close() }
})

it('folds the issued native branch once and refuses flat, ambiguous or unconfirmed changes', async () => {
  const { JSDOM } = require('jsdom')
  const dom = new JSDOM('<div id="typora-sidebar"><div id="outline-content"></div></div><main><div id="write"></div></main>')
  const doc: Document = dom.window.document, tree = doc.getElementById('outline-content')!, write = doc.getElementById('write')!
  try {
    for (const [k,v] of Object.entries({ document:doc,Element:dom.window.Element,getComputedStyle:dom.window.getComputedStyle.bind(dom.window) })) vi.stubGlobal(k,v)
    Object.defineProperty(tree,'offsetParent',{ get:() => doc.body })
    const nodes = [1,2,1,2].map((level,i) => {
      write.insertAdjacentHTML('beforeend','<h' + level + ' cid="n' + i + '">Same</h' + level + '>')
      const row = doc.createElement('div'); row.className = 'outline-item-wrapper outline-h' + level + ' outline-item-open'
      row.innerHTML = '<div class="outline-item"><span class="outline-expander"></span><span class="outline-label" data-ref="n' + i + '">Same</span></div><ul class="outline-children"></ul>'
      const toggle = row.querySelector('span')!, children = row.querySelector('ul')!
      Object.defineProperties(toggle,{ offsetWidth:{ value:16 },offsetHeight:{ value:23 } })
      Object.defineProperty(children,'offsetHeight',{ get:() => children.style.display === 'none' ? 0 : 58 })
      const change = vi.fn(() => { children.style.display = row.classList.toggle('outline-item-open') ? 'block' : 'none' })
      toggle.addEventListener('click',change)
      return { row,toggle,children,change }
    })
    for (const i of [0,2]) { tree.append(nodes[i].row); nodes[i].children.append(nodes[i+1].row) }
    const actions = new CapabilityRegistry(), c = client('operate',{ actions },false,true)
    actions.bind({ id:'navigation',version:'1',required:{} },navigationActions(() => true),new AbortController().signal)
    c.live.markdown = '# Same\n\n## Same\n\n# Same\n\n## Same'
    const ref = { ...c.ref,version:c.call('get_active_document').data.version }
    const { items } = c.call('get_outline',ref).data
    const run = (folded:boolean) => c.call('invoke_action',{ ...ref,ownerEpoch:c.call('get_edit_state').data.ownerEpoch,
      generation:actions.generation,schemaVersion:1,capabilityId:'section.fold',input:{ sectionId:items[2].sectionId,folded } })
    expect(await c.sessions.handoff(c.id)).toBe(true)
    expect(run(true).data).toMatchObject({ status:'VIEW_VERIFIED',result:{ line:5,level:1,folded:true,changed:true } })
    expect(run(true).data.result.changed).toBe(false); expect(nodes[2].change).toHaveBeenCalledOnce()
    expect(run(false).data.result.folded).toBe(false)
    tree.classList.add('no-collapse-outline')
    expect(run(true).error.code).toBe('CAPABILITY_UNAVAILABLE')
    tree.classList.remove('no-collapse-outline')
    const first = nodes[0].row.querySelector<HTMLElement>('.outline-label')!
    first.dataset.ref = 'n2'
    expect(await c.sessions.handoff(c.id)).toBe(true)
    expect(run(true).error.code).toBe('CAPABILITY_UNAVAILABLE')
    first.dataset.ref = 'n0'
    nodes[2].toggle.removeEventListener('click',nodes[2].change)
    expect(await c.sessions.handoff(c.id)).toBe(true)
    expect(run(true).error.code).toBe('READBACK_FAILED')
    expect(nodes[0].change).not.toHaveBeenCalled(); expect(c.write).not.toHaveBeenCalled()
  } finally { vi.unstubAllGlobals(); dom.window.close() }
})

it('requires the current view handoff for outline sync and stops at an input signal', async () => {
  const frame = vi.fn(() => undefined), actions = new CapabilityRegistry(), stop = new AbortController()
  actions.bind({ id:'headings',version:'1',required:{} },outlineActions(() => true,frame),stop.signal)
  const args = { generation:actions.generation,schemaVersion:1,input:{} }
  const reader = client('read',{ actions })
  for (const capabilityId of ['outline.inspect','outline.dump'])
    expect(reader.call('invoke_action',{ ...reader.ref,...args,capabilityId }).error.code).toBe('PERMISSION_DENIED')
  const c = client('operate',{ actions },false,true)
  const run = (ownerEpoch: string, clear=true) => c.call('invoke_action',{ ...c.ref,...args,ownerEpoch,capabilityId:'outline.sync' },clear)
  expect(run(opaque()).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
  expect(await c.sessions.handoff(c.id)).toBe(true)
  const epoch = c.call('get_edit_state').data.ownerEpoch
  expect(run(epoch,false).error.code).toBe('IME_ACTIVE')
  expect(run(epoch).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
  expect(frame).not.toHaveBeenCalled(); expect(c.write).not.toHaveBeenCalled()
  stop.abort()
})

it('requires an active view grant and current ownership before changing the check panel',async () => {
  const actions = new CapabilityRegistry(), apply = vi.fn((next: Parameters<Parameters<typeof diagnosticPanel>[1]>[0]) => ({ ...next,total:0,rendered:0 }))
  actions.bind({ id:'check',version:'1',required:{} },[diagnosticPanel(() => true,apply)],new AbortController().signal)
  for (const allowed of [false,true]) {
    const c = client('operate',{ actions },false,allowed)
    const run = (ownerEpoch:string,clear = true) => c.call('invoke_action',{ ...c.ref,ownerEpoch,generation:actions.generation,
      capabilityId:'diagnostic.panel',schemaVersion:1,input:{ open:true,type:'heading' } },clear)
    expect(run(opaque()).error.code).toBe(allowed ? 'EDIT_OWNERSHIP_REQUIRED' : 'PERMISSION_DENIED')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const epoch = c.call('get_edit_state').data.ownerEpoch
    if (!allowed) expect(run(epoch).error.code).toBe('PERMISSION_DENIED')
    else {
      expect(run(epoch).data).toMatchObject({ status:'VIEW_VERIFIED',result:{ open:true,type:'heading',severity:'all' } })
      expect(run(epoch,false).error.code).toBe('IME_ACTIVE')
      expect(run(epoch).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
    }
    expect(c.write).not.toHaveBeenCalled()
  }
  expect(apply).toHaveBeenCalledTimes(1)
})

it('locates only verified diagnostic handles, with exact multi-target indices and viewport readback', async () => {
  const { JSDOM } = require('jsdom')
  const dom = new JSDOM('<main><div id="write"><h2>target</h2></div></main>'), doc: Document = dom.window.document
  const container = doc.querySelector('main')!, heading = doc.querySelector('h2')!, scroll = vi.fn()
  const rect = { width:100,height:40,left:0,right:100,top:0,bottom:40 } as DOMRect
  const locator = new DocumentDiagnosticLocator({ getContainer:() => container })
  try {
    for (const [k,v] of Object.entries({ document:doc,HTMLElement:dom.window.HTMLElement,innerHeight:200,innerWidth:300 })) vi.stubGlobal(k,v)
    container.getBoundingClientRect = heading.getBoundingClientRect = () => rect
    Object.defineProperties(container,{ clientHeight:{ value:100 },scrollHeight:{ value:500 } })
    heading.getClientRects = () => [rect] as unknown as DOMRectList
    heading.scrollIntoView = scroll
    const actions = new CapabilityRegistry(), c = client('operate',{ actions },false,true)
    let snapshot = { documentKey:c.live.key,structuralVerified:true,revision:1,diagnostics:[{ id:'private',documentKey:c.live.key,
      code:'HEADING_GAP',severity:'warning',category:'heading',location:{ kind:'multi-target',targets:[{ kind:'document-end' },
        { kind:'canonical-node',stableIdentity:'private' }] } }] } as unknown as DocumentDiagnosticsSnapshot
    c.port.checked = () => snapshot; c.port.checking = () => true
    const action = diagnosticLocate(() => true,() => ({ snapshot,locator,resolve:(item,index) => resolveDiagnosticLocation(item,item.location,{
      documentKey:c.live.key,getRoot:() => doc.getElementById('write'),resolveHeadingIdentity:k => k === 'private' ? heading : null,
      resolveSourceLine:() => null,resolveBlockIdentity:() => null },index) }))
    actions.bind({ id:'check',version:'1',required:{} },[action],new AbortController().signal)
    const [row] = c.call('get_diagnostics',c.ref).data.items
    expect(row.targetCount).toBe(2); expect(JSON.stringify(row)).not.toContain('private')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    let ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    const renew = async () => {
      expect(await c.sessions.handoff(c.id)).toBe(true)
      ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    }
    const run = (targetIndex:number, diagnosticId = row.diagnosticId) => c.call('invoke_action',{ ...c.ref,ownerEpoch,
      generation:actions.generation,schemaVersion:1,capabilityId:'diagnostic.locate',input:{ diagnosticId,targetIndex } })
    expect(run(0,opaque()).error.code).toBe('INVALID_REQUEST')
    expect(run(0).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
    await renew()
    expect(run(2).error.code).toBe('INVALID_REQUEST')
    await renew()
    expect(run(0).data.result).toEqual({ targetIndex:0,target:'bottom',visible:true })
    expect(container.scrollTop).toBe(400)
    expect(run(1).data).toMatchObject({ status:'VIEW_VERIFIED',result:{ targetIndex:1,target:'element',visible:true } })
    expect(scroll).toHaveBeenCalledWith({ block:'center',behavior:'instant' })
    heading.getBoundingClientRect = () => ({ ...rect,top:500,bottom:540 }) as DOMRect
    expect(run(1).error.code).toBe('READBACK_FAILED')
    await renew()
    snapshot = { ...snapshot,revision:2 }
    expect(run(1).error.code).toBe('STALE_DIAGNOSTICS')
    expect(scroll).toHaveBeenCalledTimes(2); expect(c.write).not.toHaveBeenCalled()
  } finally { locator.clearHighlight(); vi.unstubAllGlobals(); dom.window.close() }
})

it('controls the view only under its own scope, active handoff and a clear input probe', async () => {
  for (const view of [false,true]) {
    const actions = new CapabilityRegistry(), change = vi.fn()
    actions.bind({ id: 'code-fold', version: '1', required: {} },foldActions(() => ({
      foldState: () => ({ blocks: 2, folded: change.mock.calls.length }), setAllCodeFolded: change,
      codeBlock: () => undefined, setCodeFolded: () => false,
    })),new AbortController().signal)
    const c = client('operate',{ actions },false,view)
    const args = { ...c.ref, generation: actions.generation, schemaVersion: 1, capabilityId: 'code.fold.set', input: { folded: true } }
    const run = (ownerEpoch: string, clear = true) => c.call('invoke_action',{ ...args, ownerEpoch },clear)
    expect(c.call('list_actions',c.ref).data.items.some((a: { id: string }) => a.id === args.capabilityId)).toBe(view)
    expect(run(opaque()).error.code).toBe(view ? 'EDIT_OWNERSHIP_REQUIRED' : 'PERMISSION_DENIED')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const epoch = c.call('get_edit_state').data.ownerEpoch
    expect(run(epoch,false).error.code).toBe('IME_ACTIVE')
    expect(change).not.toHaveBeenCalled()
    expect(run(epoch).error.code).toBe(view ? 'EDIT_OWNERSHIP_REQUIRED' : 'PERMISSION_DENIED')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const renewed = c.call('get_edit_state').data.ownerEpoch
    expect(renewed).not.toBe(epoch)
    if (view) expect(run(renewed).data).toMatchObject({ status: 'VIEW_VERIFIED', result: { folded: 1 } })
    else expect(run(renewed).error.code).toBe('PERMISSION_DENIED')
    c.sessions.reclaim()
    expect(run(renewed).ok).toBe(false)
    expect(change).toHaveBeenCalledTimes(view ? 1 : 0)
    expect(c.write).not.toHaveBeenCalled()
  }
})

describe('managed module switches', () => {
  function managed(manage = true, disconnect = false) {
    const actions = new CapabilityRegistry(), base: ModuleSpec = { id: 'render', name: 'render', core: '1', version: '1',
      activation: 'open', optional: [], provides: [], required: {}, host: [], settings: [], resources: [] }
    const order = [base,{ ...base,id: 'print',required: { render: '1' } },{ ...base,id: 'agent-bridge' }]
    const runtime = new ModuleRuntime(order,actions), commits: object[] = []
    runtime.start({ render: () => {}, print: () => {}, 'agent-bridge': scope => {
      scope.own(() => c.sessions.transportClosed())
    } })
    const modules = new ModuleManager(order,actions,{ runtime, prefs: {
      commitModules(delta,activate) { activate(); commits.push(delta) },
    } },'1',new Set())
    const c = client('operate',{ actions, modules },manage && !disconnect,false,disconnect ? ['moduleManage','moduleDisconnect'] : [])
    const plan = (moduleId = 'render', intent = 'disable') => c.call('plan_modules',{ ...c.ref, generation: actions.generation, moduleId, intent })
    const apply = (planId: string, ownerEpoch: string, clear = true) => c.call('apply_modules',{ ...c.ref, planId, ownerEpoch },clear)
    const epoch = () => c.call('get_edit_state').data.ownerEpoch
    return { c, actions, runtime, commits, plan, apply, epoch }
  }
  it('does not elevate an operate grant or accept a client-supplied graph', () => {
    const { c, plan, apply, commits } = managed(false)
    expect(c.call('get_capabilities').data.available).not.toContain('inkchapter_apply_modules')
    expect(plan().error.code).toBe('PERMISSION_DENIED')
    expect(apply(opaque(),opaque()).error.code).toBe('PERMISSION_DENIED')
    expect(valid('inkchapter_apply_modules',{ ...c.ref, planId: opaque(), ownerEpoch: opaque(), steps: ['render'] })).toBe(false)
    expect(commits).toHaveLength(0)
  })
  it('keeps the bridge alive until receipt delivery, then drains the session after committing the switch', async () => {
    const { c, runtime, commits, plan, apply, epoch } = managed(true,true)
    const proposal = plan('agent-bridge').data
    expect(proposal.reason).toBe('DISCONNECT')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const ownerEpoch = epoch()
    const accepted = apply(proposal.planId,ownerEpoch).data
    expect(accepted).toMatchObject({ status:'ACCEPTED_DISCONNECT',changed:[],planId:proposal.planId })
    expect(accepted.receiptId).toMatch(/^[a-f0-9]{32}$/)
    expect(runtime.state('agent-bridge')).toBe('active')
    expect(commits).toHaveLength(0)
    expect(apply(proposal.planId,ownerEpoch).error.code).toBe('STALE_PLAN')
    const ack = (receiptId:string) => c.call('apply_modules',{ ...c.ref, planId:proposal.planId, ownerEpoch, receiptId })
    expect(ack(opaque()).error.code).toBe('STALE_PLAN')
    expect(commits).toHaveLength(0)
    expect(ack(accepted.receiptId).data.status).toBe('SETTINGS_VERIFIED')
    expect(runtime.state('agent-bridge')).toBe('disabled')
    expect(commits).toEqual([{ 'agent-bridge':false }])
    await Promise.resolve()
    expect(c.sessions.list()).toEqual([])
    expect(c.sessions.editing.busy).toBe(false)
    expect(c.write).not.toHaveBeenCalled()
  })
  it.each(['input','reclaim','disk','version','lost'] as const)('refuses bridge shutdown after %s before acknowledgement',async failure => {
    const { c, runtime, commits, plan, apply, epoch } = managed(true,true)
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const {planId} = plan('agent-bridge').data, ownerEpoch = epoch()
    const {receiptId} = apply(planId,ownerEpoch).data
    if (failure === 'reclaim') c.sessions.reclaim()
    if (failure === 'disk') c.conflict()
    if (failure === 'version') c.live.revision++
    if (failure === 'lost') c.sessions.drop(c.id)
    const reply = c.call('apply_modules',{...c.ref,planId,ownerEpoch,receiptId},failure !== 'input')
    expect(reply.ok).toBe(false)
    expect(runtime.state('agent-bridge')).toBe('active')
    expect(commits).toHaveLength(0)
  })
  it('reloads only active dependents under both switch permissions without changing settings', async () => {
    const { c, actions, runtime, commits, plan, apply, epoch } = managed()
    expect(plan('agent-bridge','reload').error.code).toBe('PERMISSION_DENIED')
    const reload = plan('render','reload').data
    expect(reload).toMatchObject({ reload:true, steps:['print','render'], start:['render','print'] })
    expect(apply(reload.planId,opaque()).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const previous = epoch(), generation = actions.generation
    expect(apply(reload.planId,previous).data).toMatchObject({ status:'RUNTIME_VERIFIED', changed:['print','render'] })
    expect(epoch()).not.toBe(previous)
    expect(actions.generation).toBeGreaterThan(generation)
    expect(apply(reload.planId,epoch()).error.code).toBe('STALE_PLAN')
    expect(commits).toHaveLength(0)
    expect(runtime.state('print')).toBe('active')
    expect(apply(plan('print').data.planId,epoch()).ok).toBe(true)
    expect(plan('print','reload').error.code).toBe('CAPABILITY_UNAVAILABLE')
    expect(plan('render','reload').data.steps).toEqual(['render'])
    expect(c.write).not.toHaveBeenCalled()
  })
  it('rotates the epoch after each verified switch under one handoff; rejects replay, IME, self-stop and reclaim', async () => {
    const { c, plan, apply, epoch, commits } = managed()
    expect(c.call('get_capabilities').data.available).toContain('inkchapter_apply_modules')
    expect(plan('agent-bridge').error.code).toBe('PERMISSION_DENIED')
    const first = plan().data
    expect(first.steps).toEqual(['print','render'])
    expect(apply(first.planId,opaque()).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const e1 = epoch()
    expect(apply(first.planId,e1,false).error.code).toBe('IME_ACTIVE')
    expect(commits).toHaveLength(0)
    expect(apply(first.planId,e1).error.code).toBe('STALE_PLAN')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const renewed = plan().data, next = epoch()
    expect(apply(first.planId,next).error.code).toBe('STALE_PLAN')
    expect(apply(renewed.planId,next).data.status).toBe('SETTINGS_VERIFIED')
    expect(apply(renewed.planId,next).error.code).toBe('STALE_PLAN')
    const second = plan('print','enable').data, e2 = epoch()
    expect(e2).not.toBe(next)
    expect(apply(second.planId,next).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
    expect(apply(second.planId,e2).data.changed).toEqual(['render','print'])
    const third = plan().data, e3 = epoch()
    c.sessions.reclaim()
    expect(apply(third.planId,e3).error.code).toBe('STALE_PLAN')
    expect(commits).toEqual([{ print: false, render: false },{ render: true, print: true }])
    expect(c.write).not.toHaveBeenCalled()
  })
  it.each(['dirty','expired','generation'])('blocks a %s target before changing runtime or settings', async mode => {
    const { c, actions, runtime, commits, plan, apply, epoch } = managed()
    await c.sessions.handoff(c.id)
    const e = epoch(), first = plan().data
    if (mode === 'dirty') c.conflict()
    if (mode === 'expired') c.expire()
    if (mode === 'generation') actions.invalidate()
    expect(apply(first.planId,e).error.code).toBe(mode === 'dirty' ? 'SOURCE_DISK_CONFLICT' : 'STALE_PLAN')
    expect(runtime.state('print')).toBe('active')
    expect(commits).toHaveLength(0)
  })
})

describe('explicit whole-document replacement', () => {
  const open = (scope:'propose'|'operate' = 'propose') => client(scope,undefined,false,false,['replaceDocument'])
  const part = (chunk:string,offset = 0,totalLength = chunk.length) => ({ overwrite:'current-buffer',chunk,offset,totalLength })
  it('does not inherit whole-document authority from ordinary edit or save grants', () => {
    for (const scope of ['propose','operate','save'] as const) {
      const c = client(scope), args = { ...c.ref,...part('# New') }
      expect(c.call('get_capabilities').data.available).not.toContain('inkchapter_propose_replacement')
      expect(c.call('propose_replacement',args).error.code).toBe('PERMISSION_DENIED')
      expect(c.call('propose_edits',{ ...c.ref,changes:[{ start:0,end:source.length,before:source,after:'New' }] }).error.code).toBe('PROTECTED_SOURCE')
      expect(c.write).not.toHaveBeenCalled()
    }
    const c = open(), args = { ...c.ref,...part('New') }
    expect(c.call('get_capabilities').data.aliases['document.replace']).toBe('inkchapter_propose_replacement')
    for (const invalid of [{ overwrite:'disk' },{ file:'output.md' },{ totalLength:524289 },{ chunk:'\uD800' },{ offset:-1 }]) {
      const bad = open()
      expect(bad.call('propose_replacement',{ ...args,...bad.ref,...invalid }).error.code).toBe('INVALID_REQUEST')
      expect(bad.write).not.toHaveBeenCalled()
    }
    expect(c.call('propose_replacement',{ ...c.ref,...part('文'.repeat(1000)) }).error.code).toBe('LIMIT_EXCEEDED')
    expect(c.call('propose_replacement',{ ...c.ref,...part(source) }).data.status).toBe('UNCHANGED')
    expect(c.write).not.toHaveBeenCalled()
  })
  it('assembles a paged draft, binds the exact hash and commits once under delegated ownership', async () => {
    const c = open('operate'), literal = '\r\n~~~ts\r\nconst foo = 1\r\n~~~\r\n', original = source + literal
    c.live.markdown = original
    const ref = { ...c.ref,version:c.call('get_active_document').data.version }
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    const chunks = ['# 新稿\r\n\r\n',...Array(40).fill('甲乙😀'.repeat(240) + '\r\n'),literal], text = chunks.join('')
    let data:any, offset = 0
    for (const chunk of chunks) {
      const args = { ...ref,...part(chunk,offset,text.length),...(data && { proposalId:data.proposalId }) }
      expect(Buffer.byteLength(JSON.stringify(args))).toBeLessThan(3500)
      data = c.call('propose_replacement',args).data
      offset += chunk.length
      if (offset < text.length) expect(data).toMatchObject({ status:'RECEIVING',nextOffset:offset,bufferVerified:false })
    }
    const { proposalId,candidateHash } = data
    expect(data).toMatchObject({ status:'PREVIEW_READY',paged:true,candidateHash:createHash('sha256').update(text).digest('hex') })
    let preview = '', cursor = 0, pages = 0
    do {
      const page = c.call('preview_edits',{ proposalId,offset:cursor }).data
      expect(page).toMatchObject({ beforeLength:original.length,afterLength:text.length,candidateHash })
      expect(Buffer.byteLength(JSON.stringify(JSON.stringify(page)))).toBeLessThan(65536)
      preview += page.markdown; cursor = page.nextOffset; pages++
    } while (cursor != null && pages < 20)
    expect(pages).toBeGreaterThan(1); expect(preview).toBe(original + text); expect(c.write).not.toHaveBeenCalled()
    const apply = () => c.call('execute_operation',{ ...ref,proposalId,candidateHash,ownerEpoch })
    expect(apply().data).toMatchObject({ status:'BUFFER_VERIFIED',saveRequested:false })
    expect(c.live.markdown).toBe(text); expect(apply().ok).toBe(false); expect(c.write).toHaveBeenCalledOnce()
  })
  it.each(['cancel','ime','expire','stale','disk','approve','reject'])('guards incomplete and reviewed drafts: %s', event => {
    const c = open(), first = { ...c.ref,...part('稿',0,2) }
    const { proposalId } = c.call('propose_replacement',first).data
    const next = { ...c.ref,proposalId,...part('件',1,2) }
    expect(c.call('request_apply',{ proposalId }).error.code).toBe('APPROVAL_REQUIRED')
    expect(c.call('preview_edits',{ proposalId }).error.code).toBe('APPROVAL_REQUIRED')
    for (const invalid of [{ offset:0 },{ totalLength:3 },{ chunk:'too much' }])
      expect(c.call('propose_replacement',{ ...next,...invalid }).error.code).toBe('INVALID_REQUEST')
    if (event === 'cancel') c.call('cancel_operation',{ proposalId })
    if (event === 'expire') { c.expire(); c.expire(); c.expire() }
    if (event === 'stale') c.live.revision++
    if (event === 'disk') c.conflict()
    const done = c.call('propose_replacement',next,event !== 'ime')
    if (event === 'approve' || event === 'reject') {
      expect(done.data.status).toBe('PREVIEW_READY')
      expect(c.call('request_apply',{ proposalId }).data.status).toBe('AWAITING_APPROVAL')
      expect(c.review()).toMatchObject({ replacement:true,groups:[{ changes:[{ before:source,after:'稿件' }] }] })
      c.approve(c.review().revision,event === 'approve')
    } else expect(done.error.code).toBe(event === 'ime' ? 'IME_ACTIVE' : event === 'disk' ? 'SOURCE_DISK_CONFLICT' : 'STALE_PLAN')
    expect(c.write).toHaveBeenCalledTimes(event === 'approve' ? 1 : 0)
  })
  it.each(['','\r\n','~~~\nchanged\n~~~','![image](https://example.invalid)','<img src="file">','\u202E'])('rejects protected content or blank drafts: %j', after => {
    const c = open()
    expect(c.call('propose_replacement',{ ...c.ref,...part(after,0,after.length || 1) }).error.code).toBe(after ? 'PROTECTED_SOURCE' : 'INVALID_REQUEST')
    expect(c.write).not.toHaveBeenCalled()
  })
})

describe('delegated operation sessions', () => {
  it('cancels a pending review on remote disconnect', () => {
    const c = client()
    c.request()
    const review = c.review().revision
    const cancel = vi.spyOn(Operations.prototype, 'cancelPending')
    try {
      c.sessions.drop(c.id, 'CANCELLED', true)
      expect(cancel).toHaveBeenCalledOnce()
      expect(c.sessions.list()).toEqual([])
      c.approve(review)
      expect(c.write).not.toHaveBeenCalled()
    } finally { cancel.mockRestore() }
  })
  const plan = (c: ReturnType<typeof client>, before = 'First', after = 'One') => {
    const version = c.call('get_active_document').data.version
    const ref = { ...c.ref, version }
    const { proposalId, candidateHash } = c.call('propose_edits',{ ...ref, changes: [replace(before,after,c.live.markdown)] }).data
    return { ...ref, proposalId, candidateHash }
  }
  async function nativeHistory(run: (h: {
    c: ReturnType<typeof client>; stack: { index: number; commandStack: unknown[]; undo: ReturnType<typeof vi.fn> }
    write: (before?: string,after?: string) => void; state: () => any; args: (direction: 'undo' | 'redo') => any
    faults: { ime?: boolean; disk?: boolean; wrong?: boolean; stuck?: boolean }
  }) => void | Promise<void>) {
    const faults: { ime?: boolean; disk?: boolean; wrong?: boolean; stuck?: boolean } = {}
    type Step = { tag: string; undo: { type: string }[]; redo: { type: string }[]; before: string; after: string }
    let c: ReturnType<typeof client>
    const stack = { commandStack: [{ tag: 'user' }] as Step[], index: 0,
      undo: vi.fn(() => {
        const step = stack.commandStack[stack.index]
        if (!faults.stuck) stack.index--
        c.write(faults.wrong ? 'wrong' : step.before)
      }), redo: vi.fn(() => c.write(stack.commandStack[++stack.index].after)) }
    Object.assign(editor,{ undo: stack })
    vi.stubGlobal('document',{ hasFocus: () => true, body: { classList: { contains: () => false } } })
    try {
      const host = { delegated:true, composing:false, userLocked: () => false, isCurrent: () => true, protection:true,
        disk: { base: {}, bound:'fixture/a.md', allows: () => !faults.disk }, binding: () => ({ activePath:'fixture/a.md' }),
        lease: (): unknown => c.port.read(), refreshAfterAgent: () => {} }
      const native = agentWriter(host as unknown as SourceSession,undefined,() => !!faults.ime).history!
      c = client('operate',undefined,false,false,'documentHistory','fixture/a.md',native)
      const commit = c.port.writer!.commit
      c.port.writer!.commit = (...args) => {
        commit(...args)
        stack.commandStack.splice(++stack.index,Infinity,{ tag:'reload',undo:[{ type:'reload' }],redo:[{ type:'reload' }],
          before:args[0].markdown,after:args[1] })
      }
      const state = () => c.call('get_edit_state').data
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const { ownerEpoch } = state()
      const write = (before?: string,after?: string) => {
        expect(c.call('execute_operation',{ ...plan(c,before,after), ownerEpoch }).data.status).toBe('BUFFER_VERIFIED')
      }
      const args = (direction: 'undo' | 'redo') => ({ ...c.ref,version:c.call('get_active_document').data.version,
        ownerEpoch,commandId:state().history[direction] })
      await run({ c, stack, write, state, args, faults })
    } finally { Reflect.deleteProperty(editor,'undo'); vi.unstubAllGlobals() }
  }
  it('walks only verified reloads, refuses stale versions and forks redo on a new write', () => nativeHistory(({ c,write,state,args,stack }) => {
    expect(state().history).toEqual({ undo:null,redo:null })
    expect(c.call('get_capabilities').data.available).toContain('inkchapter_undo_document')
    write(); write('Second','Two')
    const old = args('undo')
    expect(c.call('undo_document',old).data).toMatchObject({ status:'BUFFER_VERIFIED', disk:'DISK_UNCONFIRMED' })
    expect(c.call('undo_document',old).error.code).toBe('STALE_SOURCE')
    expect(c.live.markdown).toBe(source.replace('First','One'))
    expect(c.call('undo_document',args('undo')).data.version).not.toBe(c.ref.version)
    expect(c.live.markdown).toBe(source)
    expect(state().history.undo).toBeNull()
    expect(stack.index).toBe(0)
    expect(c.call('redo_document',args('redo')).data.status).toBe('BUFFER_VERIFIED')
    expect(c.live.markdown).toBe(source.replace('First','One'))
    write('One','Branch')
    expect(state().history.redo).toBeNull()
    expect(c.call('undo_document',{ ...args('undo'),commandId:old.commandId }).error.code).toBe('STALE_PLAN')
    expect(stack.undo).toHaveBeenCalledTimes(2)
  }))
  it.each(['foreign','replaced','ime','disk','unknown','wrong','stuck','reclaim','document'] as const)(
    'fails closed on native history interference: %s', mode => nativeHistory(async ({ c,write,args,state,stack,faults }) => {
      write()
      const request = args('undo')
      if (mode === 'reclaim') {
        c.sessions.reclaim()
        expect(await c.sessions.handoff(c.id)).toBe(true)
        expect(state().history).toEqual({ undo:null,redo:null })
      } else if (mode === 'foreign') stack.commandStack[++stack.index] = {}
      else if (mode === 'replaced') stack.commandStack[stack.index] = { ...(stack.commandStack[stack.index] as object) }
      else if (mode === 'document') c.live.generation++
      else if (mode !== 'unknown') faults[mode] = true
      const result = c.call('undo_document',request,mode !== 'unknown')
      const issued = mode === 'wrong' || mode === 'stuck'
      expect(result.error.code).toBe(issued ? 'READBACK_FAILED' : mode === 'disk' ? 'SOURCE_DISK_CONFLICT' :
        mode === 'unknown' || mode === 'ime' ? 'IME_ACTIVE' : mode === 'reclaim' ? 'EDIT_OWNERSHIP_REQUIRED' :
        mode === 'document' ? 'DOC_NOT_AUTHORIZED' : 'STALE_PLAN')
      if (mode !== 'document' && mode !== 'reclaim') expect(state().mine).toBe(false)
      expect(stack.undo).toHaveBeenCalledTimes(issued ? 1 : 0)
    }))
  it.each(['verified','unknown','other-reload','existing'] as const)('never crosses a native prelude on first reload: %s', mode =>
    nativeHistory(({c,stack,write,state,args})=>{
      if (mode !== 'existing') { stack.commandStack.length=0; stack.index=-1 }
      const commit=c.port.writer!.commit
      let witnessed:unknown
      c.port.writer!.history!.witnessed=command=>command===witnessed
      c.port.writer!.commit=(...args)=>{
        stack.commandStack[++stack.index]=mode === 'other-reload'
          ? {tag:'reload',undo:[{type:'reload'}],redo:[{type:'reload'}]} : {tag:'native'}
        commit(...args)
        if (mode !== 'unknown') witnessed=stack.commandStack[stack.index]
      }
      write()
      if (mode !== 'verified') {
        expect(state().history.undo).toBeNull()
        expect(stack.undo).not.toHaveBeenCalled()
        return
      }
      expect(c.call('undo_document',args('undo')).data.status).toBe('BUFFER_VERIFIED')
      expect(c.live.markdown).toBe(source)
      expect(stack.index).toBe(0)
      expect(state().history.undo).toBeNull()
      expect(c.call('redo_document',args('redo')).data.status).toBe('BUFFER_VERIFIED')
      expect(stack.index).toBe(1)
    }))
  it('keeps history out of ordinary continuous grants', () => {
    const c = client('operate')
    expect(c.call('get_capabilities').data.unavailable.inkchapter_redo_document).toBe('PERMISSION_DENIED')
    expect(c.call('redo_document',{ ...c.ref,commandId:opaque(),ownerEpoch:opaque() }).error.code).toBe('PERMISSION_DENIED')
  })
  it('keeps old proposal permissions separate and never acquires control remotely', async () => {
    const c = client(), proposal = plan(c)
    expect(c.call('get_capabilities').data.available).not.toContain('inkchapter_execute_operation')
    expect(await c.sessions.handoff(c.id)).toBe(false)
    expect(c.call('execute_operation',{ ...proposal, ownerEpoch: opaque() }).error.code).toBe('PERMISSION_DENIED')
    expect(c.write).not.toHaveBeenCalled()
  })
  it('requires a handoff, verifies two writes, refuses replay and stops after reclaim', async () => {
    const c = client('operate'), proposal = plan(c)
    const state = () => c.call('get_edit_state').data
    expect(state()).toEqual({ state: 'USER_OWNED', mine: false, policy: 'preAuthorized' })
    expect(c.call('execute_operation',{ ...proposal, ownerEpoch: opaque() }).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const { ownerEpoch } = state()
    const first = { ...proposal, ownerEpoch }
    const r = c.call('execute_operation',first)
    expect(r.data).toMatchObject({ status: 'BUFFER_VERIFIED', bufferVerified: true, disk: 'DISK_UNCONFIRMED' })
    expect(r.data.version).not.toBe(proposal.version)
    expect(c.call('execute_operation',first).error.code).toBe('STALE_SOURCE')
    const second = { ...plan(c,'Second','Two'), ownerEpoch }
    expect(c.call('execute_operation',second).data.status).toBe('BUFFER_VERIFIED')
    const third = { ...plan(c,'One','Three'), ownerEpoch }
    c.sessions.reclaim()
    expect(c.call('execute_operation',third).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
    expect(c.call('get_operation_status',{ proposalId: third.proposalId }).data.status).toBe('CANCELLED')
    expect(c.live.markdown).toBe(source.replace('First','One').replace('Second','Two'))
    expect(c.write).toHaveBeenCalledTimes(2)
    expect(c.review()).toBeUndefined()
  })
  it.each(['native', 'unknown', 'guard', 'request'])('retires a held epoch and pending edits on %s input uncertainty without a source change', async mode => {
    const c = client('save'), proposal = plan(c), guard = vi.fn(() => true), release = vi.fn()
    c.port.lockEditor = () => ({ current: guard, release })
    const save = c.port.writer!.save = vi.fn(async () => ({ status: 'DISK_VERIFIED' as const }))
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    if (mode === 'request') {
      expect(c.call('execute_operation',{ ...proposal, ownerEpoch },false).error.code).toBe('IME_ACTIVE')
    } else {
      if (mode === 'guard') guard.mockReturnValue(false)
      c.port.inputClear = async () => { if (mode === 'unknown') throw Error('timeout'); return mode === 'guard' }
      c.sessions.tick()
      await Promise.resolve()
    }
    expect(release).toHaveBeenCalledTimes(1)
    expect(c.call('get_edit_state').data).toMatchObject({ state: 'INVALIDATED', mine: false })
    expect(c.call('get_operation_status',{ proposalId: proposal.proposalId }).data.status).toBe('CANCELLED')
    expect(c.call('save_document',{ ...c.ref, ownerEpoch, clientId: opaque() }).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
    expect(c.call('execute_operation',{ ...proposal, ownerEpoch }).error.code).toBe('EDIT_OWNERSHIP_REQUIRED')
    expect(c.live.markdown).toBe(source)
    expect(c.write).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })
  it('does not let a delayed native failure revoke a subsequent handoff', async () => {
    const c = client('operate')
    await c.sessions.handoff(c.id)
    let finish!: (clear: boolean) => void
    c.port.inputClear = () => new Promise(resolve => { finish = resolve })
    c.sessions.tick()
    c.sessions.reclaim()
    c.port.inputClear = async () => true
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const current = c.call('get_edit_state').data.ownerEpoch
    finish(false)
    await Promise.resolve()
    expect(c.call('get_edit_state').data.ownerEpoch).toBe(current)
  })
  it('reserves only at handoff and retains dirty files until an independent clean readback', async () => {
    const c = client('operate')
    let clean = false
    c.port.writer!.clean = () => clean
    plan(c)
    expect(c.reserve).not.toHaveBeenCalled()
    expect(await c.sessions.handoff(c.id)).toBe(true)
    c.sessions.reclaim()
    expect(c.unlock).not.toHaveBeenCalled()
    c.sessions.tick()
    expect(c.unlock).not.toHaveBeenCalled()
    clean = true
    c.sessions.tick()
    c.sessions.tick()
    expect(c.unlock).toHaveBeenCalledExactlyOnceWith(c.id)
    expect(c.call('get_active_document').data.id).toBe(c.ref.docId)
  })
  it('releases a delayed acquisition after local cancellation without granting control', async () => {
    const c = client('operate')
    c.port.writer!.clean = () => true
    c.delay()
    const pending = c.sessions.handoff(c.id)
    c.sessions.reclaim()
    c.release()
    expect(await pending).toBe(false)
    expect(c.unlock).toHaveBeenCalledExactlyOnceWith(c.id)
    expect(c.sessions.editing.busy).toBe(false)
  })
  it.each(['DISK_VERIFIED','OUTCOME_UNKNOWN'] as const)('does not release a save in flight until %s', async status => {
    const c = client('save')
    let settle!: (v: { status: typeof status }) => void
    c.port.writer!.clean = () => true
    c.port.writer!.save = () => new Promise(resolve => { settle = resolve })
    await c.sessions.handoff(c.id)
    const args = { ...c.ref, clientId: opaque(), ownerEpoch: c.call('get_edit_state').data.ownerEpoch }
    expect(c.call('save_document',args).data.status).toBe('SAVE_PENDING')
    c.sessions.reclaim()
    c.sessions.tick()
    expect(c.unlock).not.toHaveBeenCalled()
    settle({ status })
    await Promise.resolve()
    c.sessions.tick()
    expect(c.unlock).toHaveBeenCalledTimes(status === 'DISK_VERIFIED' ? 1 : 0)
    expect(await c.sessions.handoff(c.id)).toBe(status === 'DISK_VERIFIED')
  })
  it('requires separate save scope and binds one native dispatch to each intent', async () => {
    for (const scope of ['operate','save'] as const) {
      const c = client(scope), save = vi.fn(async () => ({ status: 'DISK_VERIFIED' as const }))
      c.port.writer!.save = save
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const args = { ...c.ref, clientId: opaque(), ownerEpoch: c.call('get_edit_state').data.ownerEpoch }
      const available = c.call('get_capabilities').data.available
      if (scope === 'operate') {
        expect(available).not.toContain('inkchapter_save_document')
        expect(c.call('save_document',args).error.code).toBe('PERMISSION_DENIED')
        expect(save).not.toHaveBeenCalled()
        continue
      }
      expect(available).toContain('inkchapter_save_document')
      expect(c.call('save_document',args).data.status).toBe('SAVE_PENDING')
      expect(c.call('save_document',{ ...args, clientId: opaque() }).error.code).toBe('TASK_BUSY')
      await Promise.resolve()
      expect(c.call('get_save_status',{ clientId: args.clientId }).data.status).toBe('DISK_VERIFIED')
      expect(c.call('save_document',args).data.status).toBe('DISK_VERIFIED')
      expect(c.call('save_document',{ ...args, version: opaque() }).error.code).toBe('INVALID_REQUEST')
      expect(save).toHaveBeenCalledTimes(1)
    }
  })
  it.each(['ime','reclaim','disconnect','input','lock'])('does not finish a handoff after %s', async mode => {
    const c = client('operate')
    let finish!: (value: boolean) => void
    c.port.inputClear = () => new Promise(resolve => { finish = resolve })
    const result = c.sessions.handoff(c.id)
    await Promise.resolve()
    if (mode === 'reclaim') c.sessions.reclaim()
    if (mode === 'disconnect') c.sessions.drop(c.id)
    if (mode === 'input') c.live.revision++
    if (mode === 'lock') c.port.lockEditor = () => { throw Error('locked') }
    finish(mode !== 'ime')
    expect(await result).toBe(false)
    expect(c.sessions.editing.busy).toBe(false)
    expect(c.write).not.toHaveBeenCalled()
  })
})

function attachObjects(c: ReturnType<typeof client>, actions: CapabilityRegistry) {
  const stop = new AbortController(), data: Partial<InkChapterSettings> = {}
  const service = new ObjectNumberPersistenceService({
    settings: { get: (key: keyof InkChapterSettings) => data[key], set: (key: string,value: unknown) => Object.assign(data,{ [key]: value }) } as never,
    getDocumentKey: () => 'private-doc', getMarkdown: () => c.live.markdown,
    getHeadingSettings: () => ({ preset: 'decimal-hierarchical', maxDepth: 6, enabled:true, numberingStart:'h2', levels:getPresetLevels('decimal-hierarchical') }),
    getSourceOverrideEntries: () => ({ entries:[],counterPolicy:'skip' }),
    getObjectNumberingConfigs: () => defaultObjectNumberingSettings().types,
  })
  actions.bind({ id:'code-caption',version:'1',required:{} },captionActions('code',() => service),stop.signal)
  return { service,stop }
}

describe('versioned document object queries', () => {
  const source = ['# Draft','## Results','见[图 1](#fig-a "ic:ref")。另见[旧表](#tab-lost "ic:ref")。',
    '![说明](sample.svg)','[图 1 信号](#fig-a "ic:figure")','[表 2 参数](#tab-a "ic:table")',
    '| A | B |\r\n| :--- | ---: |\r\n| 1 | 2 |','~~~js\r\nx()\r\n~~~','$$\r\nx=1\r\n$$'].join('\r\n\r\n')
  function setup(scope: 'read' | 'inspect' | 'propose' | 'operate' = 'inspect', text = source, images = false) {
    const actions = new CapabilityRegistry(), c = client(scope,{ actions },false,false,images ? ['resources'] : [])
    c.live.markdown = text
    const { stop } = attachObjects(c,actions)
    const ref = { ...c.ref, version:c.call('get_active_document').data.version }
    const call = (id:string,input = {}, clear = true) => c.call('invoke_action',{
      ...ref, generation:actions.generation, schemaVersion:1, capabilityId:'object.'+id, input },clear)
    return { c, call, ref, stop }
  }
  it('queries the same four objects, source boundaries, references and diagnostics without a write', () => {
    const { c,call } = setup()
    const list = call('list').data.result.items
    expect(list.map((x:{kind:string}) => x.kind)).toEqual(['figure','table','code','formula'])
    expect(call('list',{ name:'信',kind:'figure',number:'1',id:'fig-a' }).data.result.items).toEqual([list[0]])
    expect(list[0]).toMatchObject({ heading:'Results', references:1, name:'信号' })
    expect(call('read',{ id:'tab-a' }).data.result.items[0]).toMatchObject({ rows:1,alignment:'left|right',markdown:source.split('\r\n\r\n')[6] })
    for (const [i,block] of [[0,3],[2,7],[3,8]]) expect(call('read',{handle:list[i].handle}).data.result.items[0].markdown).toBe(source.split('\r\n\r\n')[block])
    expect(call('links',{ id:'fig-a' }).data.result.items[0]).toMatchObject({ text:'图 1',state:'current' })
    expect(call('links',{ issues:true }).data.result.items).toContainEqual(expect.objectContaining({state:'missing'}))
    expect(JSON.stringify(list)).not.toContain('private-doc')
    expect(c.write).not.toHaveBeenCalled()
  })
  it('refuses plain read grants, stale versions, other grants, input activity and unavailable modules', () => {
    expect(setup('read').call('list').error.code).toBe('PERMISSION_DENIED')
    const { c,call,ref,stop } = setup()
    const handle = call('list').data.result.items[0].handle
    expect(setup().call('read',{handle}).error.code).toBe('STALE_PLAN')
    expect(call('list',{path:'other.md'}).error.code).toBe('INVALID_REQUEST')
    expect(call('read',{handle,id:'fig-a'}).error.code).toBe('INVALID_REQUEST')
    expect(call('list',{},false).error.code).toBe('IME_ACTIVE')
    c.live.revision++
    expect(call('read',{handle}).error.code).toBe('STALE_SOURCE')
    ref.version = c.call('get_active_document').data.version
    expect(call('read',{handle}).error.code).toBe('STALE_PLAN')
    stop.abort()
    expect(call('list').error.code).toBe('CAPABILITY_UNAVAILABLE')
    expect(c.write).not.toHaveBeenCalled()
  })
  it('binds a new ID once for a reviewed reference, even after preview revalidation', () => {
    const text = '结果见。\r\n\r\n![样本](a.png)'
    const { c,call } = setup('propose',text)
    const handle = call('list').data.result.items[0].handle
    const p = call('insert-reference',{handle,at:3,display:'ref'}).data
    expect(p).toMatchObject({status:'PREVIEW_READY',selectedChanges:2})
    const key = {proposalId:p.proposalId}
    expect(c.call('preview_edits',key).data.candidateHash).toBe(p.candidateHash)
    expect(c.call('request_apply',key).data.status).toBe('AWAITING_APPROVAL')
    expect(c.review().groups).toHaveLength(1)
    expect(c.live.markdown).toBe(text)
    c.approve()
    expect(c.call('get_operation_status',key).data).toMatchObject({status:'BUFFER_VERIFIED',saveRequested:false,reason:undefined})
    const ids = c.live.markdown.match(/#fig-[0-9a-f]{24}/g)
    expect(ids).toHaveLength(2)
    expect(ids![0]).toBe(ids![1])
    expect(c.write).toHaveBeenCalledTimes(1)
  })
  it('reviews title and linked text together and invalidates an edit after a source revision', () => {
    const text = source.replace('[图 1](#fig-a "ic:ref")','[信号](#fig-a "ic:name")')
    const { c,call } = setup('propose',text)
    const preview = call('edit-caption',{id:'fig-a',name:'电流',mode:'auto'})
    expect(preview.error).toBeUndefined()
    const p = preview.data
    expect(p).toMatchObject({status:'PREVIEW_READY',selectedChanges:2})
    c.call('request_apply',{proposalId:p.proposalId}); c.approve()
    expect(c.live.markdown).toBe(text.replaceAll('信号','电流'))
    const stale = setup('propose',text)
    const edit = stale.call('edit-caption',{id:'fig-a',name:'电压',mode:'manual',number:'8'}).data
    stale.c.call('request_apply',{proposalId:edit.proposalId})
    const revision = stale.c.review().revision
    stale.c.live.revision++
    stale.c.approve(revision)
    expect(stale.c.write).not.toHaveBeenCalled()
  })
  it('refuses non-proposers, foreign handles, protected offsets, arbitrary patches and direct execution', async () => {
    expect(setup().call('repair',{id:'fig-a'}).error.code).toBe('PERMISSION_DENIED')
    const { c,call,ref } = setup('operate')
    const handle = setup().call('list').data.result.items[0].handle
    expect(call('repair',{handle}).error.code).toBe('STALE_PLAN')
    expect(call('repair',{id:'fig-a',patches:[]}).error.code).toBe('INVALID_REQUEST')
    expect(call('insert-reference',{id:'fig-a',at:source.indexOf('x()'),display:'ref'}).error.code).toBe('PROTECTED_SOURCE')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    const repair = call('repair',{id:'tab-a'})
    expect(repair.error).toBeUndefined()
    const {proposalId,candidateHash} = repair.data
    expect(c.call('execute_operation',{...ref,ownerEpoch,proposalId,candidateHash}).error.code).toBe('APPROVAL_REQUIRED')
    expect(c.write).not.toHaveBeenCalled()
  })
  it.each([
    ['code','x()','f()\ng()'],['formula','x=1','x=2'],['table','| 1 | 2 |','| 1 | 9 |'],
  ])('previews and applies just one %s body or cell with local consent', (kind,before,after) => {
    const { c,call } = setup('propose')
    const handle = call('list',{kind}).data.result.items[0].handle
    const preview = kind === 'table' ? call('edit-cell',{handle,row:1,column:1,text:'9'}) : call('edit-body',{handle,text:after})
    expect(preview.error).toBeUndefined()
    expect(preview.data).toMatchObject({status:'PREVIEW_READY',selectedChanges:1})
    const key = { proposalId:preview.data.proposalId }
    expect(c.call('request_apply',key).data.status).toBe('AWAITING_APPROVAL')
    expect(c.write).not.toHaveBeenCalled()
    c.approve()
    expect(c.call('get_operation_status',key).data).toMatchObject({status:'BUFFER_VERIFIED',reason:undefined,saveRequested:false})
    expect(c.live.markdown).toBe(source.replace(before,() => after.replace(/\n/g,'\r\n')))
    expect(c.write).toHaveBeenCalledTimes(1)
  })
  it('keeps delimiters, protected metadata, cell structure and delegated body writes out of reach', async () => {
    const { c,call,ref } = setup('operate')
    const list = call('list').data.result.items
    const code = list[2].handle, formula = list[3].handle
    for (const [handle,text] of [[code,'~~~\nother\n~~~'],[formula,'x\\tag{1}'],[formula,'x\\label{eq-a}'],[formula,'a\n$$\n\n$$\nb']]) {
      expect(call('edit-body',{handle,text}).error.code).toBe('PROTECTED_SOURCE')
    }
    for (const text of ['2 | 3','<img src=x>','x\ny','[a](#b)'])
      expect(call('edit-cell',{id:'tab-a',row:1,column:1,text}).error.code).toBe('PROTECTED_SOURCE')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    const {proposalId,candidateHash} = call('edit-body',{handle:code,text:'y()'}).data
    expect(c.call('execute_operation',{...ref,ownerEpoch,proposalId,candidateHash}).error.code).toBe('APPROVAL_REQUIRED')
    expect(c.write).not.toHaveBeenCalled()
  })
  it('reuses only an authorized local occurrence and keeps alt text, caption and links', () => {
    const text = source + '\r\n\r\n![备用](images/other.png)'
    const denied = setup('propose',text)
    const fromHandle = denied.call('list',{kind:'figure'}).data.result.items[1].handle
    expect(denied.call('reuse-image',{id:'fig-a',fromHandle}).error.code).toBe('PERMISSION_DENIED')
    const { c,call } = setup('propose',text,true)
    const donor = call('list',{kind:'figure'}).data.result.items[1].handle
    expect(call('reuse-image',{id:'fig-a',fromHandle}).error.code).toBe('STALE_PLAN')
    expect(call('reuse-image',{id:'fig-a',fromHandle:donor,path:'other.png'}).error.code).toBe('INVALID_REQUEST')
    const preview = call('reuse-image',{id:'fig-a',fromHandle:donor})
    expect(preview.error).toBeUndefined()
    expect(JSON.stringify(preview.data)).not.toContain('other.png')
    const key = {proposalId:preview.data.proposalId}
    expect(JSON.stringify(c.call('preview_edits',key).data)).not.toContain('other.png')
    c.call('request_apply',key)
    expect(c.review().groups[0].changes[0]).toMatchObject({before:'sample.svg',after:'images/other.png'})
    c.approve()
    expect(c.live.markdown).toBe(text.replace('sample.svg','images/other.png'))
    const external = setup('propose',text.replace('images/other.png','../other.png'),true)
    const foreign = external.call('list',{kind:'figure'}).data.result.items[1].handle
    expect(external.call('reuse-image',{id:'fig-a',fromHandle:foreign}).error.code).toBe('PROTECTED_SOURCE')
  })
  it('pages long code without splitting surrogate pairs or including the next paragraph', () => {
    const fence = '~~~js\n' + 'a'.repeat(5993) + '🌐'.repeat(18000) + '\n~~~'
    const { call } = setup('inspect',fence+'\n\nAfter')
    const handle = call('list').data.result.items[0].handle
    const first = call('read',{handle}).data.result
    expect(first.more).toBe(true)
    expect(call('read',{handle,offset:first.next}).error.code).toBe('STALE_PLAN')
    const last = call('read',{handle,offset:first.next,snapshot:first.snapshot}).data.result
    expect([...first.items,...last.items].map(p => p.markdown).join('')).toBe(fence)
  })
})

describe('document-local table and code names', () => {
  function setup(names = true, continuous = false) {
    const vault = mkdtempSync(join(realpathSync(tmpdir()),'ink-caption-')), key = 'draft.md', file = join(vault,key)
    const text = '| A | B |\n| --- | --- |\n| C | D |\n\n~~~js\nx()\n~~~\n'
    writeFileSync(file,text)
    const { JSDOM } = require('jsdom')
    const dom = new JSDOM(), document: Document = dom.window.document
    const area = document.createElement('div')
    area.innerHTML = '<table><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table><pre class="md-fences">x()</pre>'
    document.body.append(area)
    const adapter = new CaptionDomAdapter(() => area), actions = new CapabilityRegistry(), stop = new AbortController()
    let records: CaptionRecord[] = []
    const c = client(continuous ? 'operate' : 'propose',{ actions },false,false,names ? ['captionNames'] : [],file)
    c.live.markdown = text
    const { service } = attachObjects(c,new CapabilityRegistry())
    for (const kind of ['table','code'] as const) actions.bind({ id:kind+'-caption',version:'1',required:{} },captionActions(kind,() => service,
      () => ({ vault,key,file,adapter,records,publish(next) { records = next } })),stop.signal)
    const ref = () => ({ ...c.ref,version:c.call('get_active_document').data.version })
    const run = (title:string,kind = 'table',line = kind === 'table' ? 1 : 5) => c.call('invoke_action',{ ...ref(),generation:actions.generation,
      schemaVersion:1,capabilityId:kind+'.caption',input:{ ordinal:0,line,title } })
    const request = (title:string,kind = 'table') => {
      const plan = run(title,kind).data
      const arg = { proposalId:plan.proposalId }
      expect(c.call('request_apply',arg).data.status).toBe('AWAITING_APPROVAL')
      return () => c.call('get_operation_status',arg).data
    }
    const clean = () => {
      area.remove(); dom.window.close()
      if (dirname(vault) !== realpathSync(tmpdir()) || realpathSync(vault) !== vault) throw Error('boundary')
      rmSync(vault,{ recursive:true })
    }
    return { c,vault,area,stop,run,request,ref,clean,read:() => loadCaptionStore(key,vault) ?? [] }
  }
  function missing(names = true) {
    const h = setup(names), { c, ref } = h
    const documentKey = c.live.key
    let snap = { documentKey,structuralVerified:true,revision:1,diagnostics:['table','code'].map(kind => ({
      id:kind,documentKey,code:kind.toUpperCase()+'_MISSING_NAME',targetIdentity:'block:'+kind+':0',severity:'warning',category:kind,
      location:{ kind:'block-node',blockKind:kind,stableIdentity:'block:'+kind+':0' } })) } as unknown as DocumentDiagnosticsSnapshot
    c.port.checked = () => snap; c.port.checking = () => true; c.port.planner = () => planAgentFixes
    const reference = ref(), list = () => c.call('get_diagnostics',reference).data.items
    const use = (kind:string,diagnosticId:string,title:string,extra={}) => c.call('invoke_action',{ ...reference,
      generation:c.port.actions!.generation,schemaVersion:1,capabilityId:kind+'.caption',input:{ diagnosticId,title,...extra } })
    return { ...h, list, use, recheck:() => { snap = { ...snap,revision:snap.revision + 1 } } }
  }
  it.each(['table','code'])('fills exactly one diagnosed missing %s name, never renames through a stale miss', kind => {
    const { c,list,use,read,clean } = missing()
    try {
      const rows = list(), i = kind === 'table' ? 0 : 1, { diagnosticId,repairAction,repair } = rows[i]
      expect(repair).toBe('USER_INPUT_REQUIRED')
      expect(repairAction).toBe(kind+'.caption')
      expect(use(kind,rows[1-i].diagnosticId,'x').error.code).toBe('INVALID_REQUEST')
      expect(use(kind,diagnosticId,'x',{ ordinal:0 }).error.code).toBe('INVALID_REQUEST')
      expect(use(kind,diagnosticId,'').error.code).toBe('INVALID_REQUEST')
      const plan = use(kind,diagnosticId,'补名').data
      expect(plan.caption).toMatchObject({ kind,ordinal:0,line:i ? 5 : 1,before:'',after:'补名' })
      const id = { proposalId:plan.proposalId }
      c.call('request_apply',id); expect(read()).toEqual([]); c.approve()
      expect(c.call('get_operation_status',id).data.captionVerified).toBe(true)
      expect(use(kind,diagnosticId,'覆盖').error.code).toBe('STALE_PLAN')
      expect(read().map(r => [r.type,r.title])).toEqual([[kind,'补名']])
      expect(c.write).not.toHaveBeenCalled()
    } finally { clean() }
  })
  it('does not disclose unauthorized repair actions or retain a name repair across rechecks', () => {
    const denied = missing(false), h = missing()
    try {
      const other = denied.list()[0]
      expect(other.repairAction).toBeUndefined()
      expect(denied.use('table',other.diagnosticId,'x').error.code).toBe('PERMISSION_DENIED')
      const row = h.list()[0]
      expect(h.use('table',other.diagnosticId,'x').error.code).toBe('INVALID_REQUEST')
      const id = { proposalId:h.use('table',row.diagnosticId,'x').data.proposalId }
      h.c.call('request_apply',id)
      const revision = h.c.review().revision
      h.recheck(); expect(h.c.review()).toBeUndefined(); h.c.approve(revision)
      expect(h.c.call('get_operation_status',id).data.status).toBe('STALE')
      expect(h.read()).toEqual([])
    } finally { denied.clean(); h.clean() }
  })
  it('selects a name, edits it in place and clears it independently of code and Markdown', () => {
    const { c,vault,request,read,run,clean } = setup()
    try {
      const check = request('数据列')
      expect(readdirSync(vault)).toEqual(['draft.md'])
      expect(c.review().caption).toMatchObject({ line:1,before:'',after:'数据列' })
      c.sessions.select(c.id,c.review().revision,0); expect(c.review().selectedChanges).toBe(0)
      c.sessions.select(c.id,c.review().revision,0); c.approve()
      expect(check()).toMatchObject({ captionVerified:true,status:'BUFFER_VERIFIED' })
      expect(JSON.stringify(check())).not.toContain('数据列')
      const id = read()[0].captionId
      expect(run('数据列').data.status).toBe('UNCHANGED')
      request('示例','code'); c.approve()
      request('新表名'); c.approve()
      expect(read()[0]).toMatchObject({ captionId:id,title:'新表名' })
      request(''); c.approve()
      expect(read().map(r => r.title)).toEqual(['示例'])
      expect(c.write).not.toHaveBeenCalled()
    } finally { clean() }
  })
  it('never overwrites a concurrently changed or corrupt caption store', () => {
    const { c,vault,run,request,clean } = setup()
    try {
      request('original'); c.approve()
      const dir = join(vault,'.typora','inkchapter','captions'), file = join(dir,readdirSync(dir)[0])
      const status = request('planned')
      const external = readFileSync(file,'utf8').replace('original','external')
      writeFileSync(file,external); c.approve()
      expect(status()).toMatchObject({ status:'STALE',captionVerified:false })
      expect(readFileSync(file,'utf8')).toBe(external)
      writeFileSync(file,'{')
      expect(run('retry').ok).toBe(false)
      expect(readFileSync(file,'utf8')).toBe('{')
    } finally { clean() }
  })
  it('binds a delegated name to a single owner epoch and cannot replay it', async () => {
    const { c,ref,read,run,clean } = setup(true,true)
    try {
      expect(await c.sessions.handoff(c.id)).toBe(true)
      const ownerEpoch = c.call('get_edit_state').data.ownerEpoch
      const { proposalId,candidateHash } = run('授权名','code').data
      const apply = () => c.call('execute_operation',{ ...ref(),ownerEpoch,proposalId,candidateHash })
      expect(apply().data.captionVerified).toBe(true)
      expect(apply().ok).toBe(false)
      expect(read().map(r => r.title)).toEqual(['授权名'])
      expect(c.write).not.toHaveBeenCalled()
    } finally { clean() }
  })
  it('checks separate consent, line, live root, module lifetime and approval', () => {
    const denied = setup(false)
    try { expect(denied.run('x').error.code).toBe('PERMISSION_DENIED') } finally { denied.clean() }
    const { c,area,run,request,read,stop,clean } = setup()
    try {
      expect(run('x','table',5).error.code).toBe('STALE_PLAN')
      expect(run('x\n').error.code).toBe('INVALID_REQUEST')
      const cancelled = request('a'); c.approve(undefined,false); expect(cancelled().status).toBe('REJECTED')
      const stale = request('a'), table = area.firstElementChild!
      table.replaceWith(table.cloneNode(true)); c.approve(); expect(stale().status).toBe('STALE')
      const expired = request('a'); stop.abort(); c.approve(); expect(expired().captionVerified).toBe(false)
      expect(read()).toEqual([])
    } finally { clean() }
  })
})

describe('object source proposals', () => {
  const base = '# Book\r\n## Section\r\n\r\n![A](a.png)'
  const numbered = base + '\r\n\r\n图 1'
  function open(text: string, kind: 'propose' | 'inspect' | 'operate' = 'propose') {
    const actions = new CapabilityRegistry(), c = client(kind,{ actions }); c.live.markdown = text
    const { service,stop } = attachObjects(c,actions)
    service.setSettings({ storageMode:'source',codeOnly:false,existingCaptionPolicy:'adopt',syncTiming:'manual' })
    const ref = () => ({ ...c.ref,version:c.call('get_active_document').data.version })
    const run = (action:string,clear=true) => c.call('invoke_action',{ ...ref(),capabilityId:'object.'+action,
      generation:actions.generation,schemaVersion:1,input:{} },clear)
    const request = (p: {proposalId:string}) => {
      const arg = { proposalId:p.proposalId }
      expect(c.call('request_apply',arg).data.status).toBe('AWAITING_APPROVAL')
      return () => c.call('get_operation_status',arg).data
    }
    return { c,ref,service,stop,run,request }
  }
  it('reviews and adopts a correct caption without a reload, then removes only managed captions', () => {
    const { c,run,request,service } = open(numbered)
    const p = run('adopt').data
    expect(p).toMatchObject({ ownershipOnly:true,adoptionLines:[6],status:'PREVIEW_READY',selectedChanges:1 })
    expect(c.call('preview_edits',{ proposalId:p.proposalId }).data).toMatchObject({ adoptionLines:[6],changes:[] })
    const status = request(p)
    expect(c.review().adoptionLines).toEqual([6])
    expect(service.getDiagnosticsFacts().ownership).toEqual({})
    c.sessions.select(c.id,c.review().revision,0)
    expect(c.review().selectedChanges).toBe(0)
    c.sessions.select(c.id,c.review().revision,0); c.approve()
    expect(status()).toMatchObject({ status:'BUFFER_VERIFIED',ownershipOnly:true,reason:undefined })
    expect(c.write).not.toHaveBeenCalled()
    expect(run('adopt').data.status).toBe('UNCHANGED')
    const removed = request(run('remove').data); c.approve()
    expect(removed().status).toBe('BUFFER_VERIFIED'); expect(c.live.markdown).toBe(base)
    expect(c.write).toHaveBeenCalledTimes(1)
  })
  it('keeps a generated figure title removable without re-adopting it', () => {
    const { c,run,request,service } = open(base)
    service.setSettings({ existingCaptionPolicy:'preserve' })
    const written = request(run('write').data); c.approve()
    expect(written().reason).toBeUndefined()
    expect(c.live.markdown).toContain('图 1 A')
    expect(run('sync').data.status).toBe('UNCHANGED')
    const removed = request(run('remove').data); c.approve()
    expect(removed().status).toBe('BUFFER_VERIFIED')
    expect(c.live.markdown).toBe(base)
  })
  it('adopts a mismatched caption only with an explicit preview of its new number', () => {
    const { run,c,request } = open(numbered + '-1 标题')
    const p = run('adopt').data
    expect(p).toMatchObject({ adoptionLines:[6], ownershipOnly:false, selectedChanges:1 })
    const status = request(p); c.approve()
    expect(status().reason).toBeUndefined()
    expect(c.live.markdown).toBe(numbered + ' 标题')
    expect(run('adopt').data.status).toBe('UNCHANGED')
  })
  it('writes a code caption with delegated authority without rewriting the fence or formula', async () => {
    const tail = '~~~ts\r\nlet x=1\r\n~~~\r\n\r\n$$\r\na+b\r\n$$'
    const { c,ref,service,run } = open(base+'\r\n\r\n'+tail,'operate')
    service.setSettings({codeOnly:true,existingCaptionPolicy:'preserve'})
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    const { proposalId,candidateHash } = run('write').data
    expect(c.call('execute_operation',{ ...ref(),ownerEpoch,proposalId,candidateHash }).data).toMatchObject({ bufferVerified:true, reason:undefined })
    expect(c.live.markdown).toBe(base+'\r\n\r\n代码 1-1\r\n\r\n'+tail)
    expect(run('sync').data.status).toBe('UNCHANGED')
  })
  it.each(['module','policy','rejected','readback'])('does not publish a ledger after %s', event => {
    const { c,service,run,request,stop } = open(base)
    const status = request(run('sync').data), revision = c.review().revision
    if (event === 'module') stop.abort()
    if (event === 'policy') service.setSettings({ syncTiming:'edit' })
    if (event === 'readback') c.corrupt()
    c.approve(revision,event !== 'rejected')
    expect(status().status).not.toBe('BUFFER_VERIFIED')
    expect(service.getDiagnosticsFacts().ownership).toEqual({})
    expect(c.write).toHaveBeenCalledTimes(event === 'readback' ? 1 : 0)
  })
  it('denies absent grants, active IME and implicit policy changes', () => {
    expect(open(base,'inspect').run('sync').error.code).toBe('PERMISSION_DENIED')
    const { service,run } = open(numbered)
    expect(run('adopt',false).error.code).toBe('IME_ACTIVE')
    service.setSettings({existingCaptionPolicy:'preserve'})
    expect(run('adopt').error.code).toBe('CAPABILITY_UNAVAILABLE')
    expect(service.getSettings().existingCaptionPolicy).toBe('preserve')
  })
})

function attachHeadings(c: ReturnType<typeof client>, actions: CapabilityRegistry) {
  const stop = new AbortController(), settings: Partial<InkChapterSettings> = {}
  const commitNumbering = vi.fn((key: string,value:unknown,check:()=>void) => { check(); Object.assign(settings,{ [key]:value }) })
  const service = new NumberingPersistenceService({
    settings: { commitNumbering,get: (key: keyof InkChapterSettings) => settings[key], set: (key: string,value: unknown) => Object.assign(settings,{ [key]: value }) } as never,
    getDocumentKey: () => 'private-doc', getMarkdown: () => c.live.markdown,
    getHeadingSettings: () => ({ preset: 'decimal-hierarchical', maxDepth: 6, enabled: true, numberingStart: 'h2',
      levels: getPresetLevels('decimal-hierarchical') }),
    getSourceOverrideEntries: () => ({ entries: [], counterPolicy: 'skip' }),
  })
  actions.bind({ id: 'headings', version: '1', required: {} },headingActions(() => service),stop.signal)
  return { service, settings, stop, commitNumbering }
}

it.each(['ok','inline','file','version','module','disconnect','permission','remote','size','invalid','timeout'] as const)(
  'validates exact authorized bytes and suppresses stale async results: %s', async event => {
    const dir = mkdtempSync(join(realpathSync(tmpdir()),'ink-decode-')), file = join(dir,'paper.md'), image = join(dir,'pic.gif')
    const payload = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', bytes = Buffer.from(payload,'base64')
    const target = event === 'inline' ? 'data:image/gif;base64,' + payload : event === 'remote' ? 'https://example.invalid/private' : 'pic.gif'
    const stop = new AbortController(), actions = new CapabilityRegistry()
    const services = assetServices({ installed: () => false, library: () => undefined, convert: () => undefined })
    const validate = vi.spyOn(services,'validateImage'), remove = vi.fn()
    const decode = vi.fn(async () => {
      if (event === 'file') {
        const other = Buffer.from(payload,'base64'); other[13] ^= 1
        writeFileSync(image,new Uint8Array(other))
      }
      if (event === 'version') c.live.revision++
      if (event === 'module') stop.abort()
      if (event === 'disconnect') c.sessions.drop(c.id)
      if (event === 'timeout') await new Promise<void>(() => {})
    })
    vi.stubGlobal('Image',class { naturalWidth = event === 'size' ? 50000000 : 1; naturalHeight = 1; decode = decode; removeAttribute = remove })
    const c = client('inspect',{ actions,services },false,false,event === 'permission' ? [] : ['resources'],file)
    try {
      actions.bind({ id:'image-edit', version:'1', required:{} },imageListActions(),stop.signal)
      c.live.markdown = '![fig](' + target + ')'
      writeFileSync(file,c.live.markdown); writeFileSync(image,new Uint8Array(bytes))
      const args = { ...c.ref,version:c.call('get_active_document').data.version, generation:actions.generation,schemaVersion:1,
        capabilityId:'image.validate',input:{ index:0,line:1,...(event === 'invalid' && { path:'another.gif' }) } }
      if (event === 'timeout') vi.useFakeTimers()
      expect(c.call('invoke_action',args)).toBeNull()
      if (event === 'timeout') {
        expect(c.call('invoke_action',args).error.code).toBe('TASK_BUSY')
        await vi.advanceTimersByTimeAsync(3600)
        expect(remove).toHaveBeenCalledWith('src')
      } else if (event === 'disconnect') {
        await new Promise(resolve => setTimeout(resolve,10))
        expect(remove).toHaveBeenCalledWith('src')
        expect(c.reply()).toBeNull(); return
      } else await vi.waitFor(() => expect(c.reply()).toBeTruthy(),{ interval:5 })
      if (event === 'ok' || event === 'inline') {
        expect(c.reply().data.result).toEqual({ index:0,line:1,width:1,height:1,bytes:bytes.length,format:'gif',sha256:createHash('sha256').update(new Uint8Array(bytes)).digest('hex') })
      } else {
        expect(c.reply().error.code).toBe(({ file:'RESOURCE_CHANGED', version:'STALE_SOURCE', module:'STALE_PLAN', permission:'PERMISSION_DENIED',
          remote:'TARGET_UNSAFE', size:'TARGET_UNSAFE', invalid:'INVALID_REQUEST', timeout:'TIMEOUT' } as const)[event])
      }
      if (event === 'permission' || event === 'invalid') expect(validate).not.toHaveBeenCalled()
      if (event === 'remote') expect(decode).not.toHaveBeenCalled()
      expect(c.write).not.toHaveBeenCalled()
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); rmSync(dir,{ recursive:true,force:true }) }
  })

it('only resolves resource metadata for a scoped image search, never during discovery or an unowned locate', () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()),'ink-image-query-')), file = join(dir,'draft.md')
  const services = assetServices({ installed: () => false, library: () => undefined, convert: () => undefined })
  const inspect = vi.spyOn(services,'inspect')
  const text = '![local](pic.png)\n![web](https://example.invalid/image.jpg?signature=private)\n![outside](../outside.png)'
  try {
    writeFileSync(file,text); writeFileSync(join(dir,'pic.png'),'sample')
    const actions = new CapabilityRegistry(), stop = new AbortController()
    actions.bind({ id:'image-edit', version:'1', required:{} },imageListActions(),stop.signal)
    for (const allowed of [false,true]) {
      const c = client('operate',{ actions, services },false,false,allowed ? ['resources','viewControl'] : [],file)
      c.live.markdown = text
      const ref = { ...c.ref, version: c.call('get_active_document').data.version }
      const args = { ...ref,generation:actions.generation,schemaVersion:1,capabilityId:'image.search',input:{} }
      expect(c.call('list_actions',ref).data.items.some((a: { id: string }) => a.id === args.capabilityId)).toBe(allowed)
      expect(c.call('invoke_action',{ ...args,capabilityId:'image.locate',input:{ index:0,line:1 },ownerEpoch:opaque() }).error.code)
        .toBe(allowed ? 'EDIT_OWNERSHIP_REQUIRED' : 'PERMISSION_DENIED')
      expect(inspect).not.toHaveBeenCalled()
      const response = c.call('invoke_action',args)
      if (allowed) {
        expect(response.data.result.items).toMatchObject([{ index:0,bytes:6 },{ source:'remote', status:'remote_unchecked' },{ status:'outside_or_unsafe' }])
        expect(JSON.stringify(response)).not.toMatch(/example.invalid|signature|private|outside.png/)
      } else expect(response.error.code).toBe('PERMISSION_DENIED')
      expect(c.write).not.toHaveBeenCalled()
    }
    expect(inspect).toHaveBeenCalledTimes(1)
  } finally { rmSync(dir,{ recursive:true,force:true }) }
})

describe('image source proposals', () => {
  function open(scope: 'inspect' | 'propose' | 'operate' = 'propose', owner = 'figure-caption') {
    const actions = new CapabilityRegistry(), stop = new AbortController(), c = client(scope,{ actions })
    const { service } = attachObjects(c,new CapabilityRegistry())
    actions.bind({ id: owner, version: '1', required: {} },[imageEditAction('figure.caption',figureBindings,firstFigureName.bind(null,service))],stop.signal)
    actions.bind({ id: 'image-edit', version: '1', required: {} },[imageEditAction('image.style')],stop.signal)
    c.live.markdown = '![old](https://example.invalid/a?private=hidden)\n\n图 1 旧名\n\n~~~\n![old](b.png)\n~~~'
    const ref = () => ({ ...c.ref, version: c.call('get_active_document').data.version })
    const run = (input: object, clear = true, capabilityId = 'figure.caption') => c.call('invoke_action',
      { ...ref(), capabilityId,input: { index: 0,line: 1,...input },generation: actions.generation,schemaVersion: 1 },clear)
    return { c, stop, ref, run }
  }
  it.each([
    ['![原名](photo.svg)', '![图 1 新名](photo.svg "ic:figure#")'],
    ['![新名](photo.svg)', '![图 1 新名](photo.svg "ic:figure#")'],
    ['<img src="photo.svg" alt="原名" width="90">', '<img src="photo.svg" alt="图 1 新名" width="90" title="ic:figure#">'],
    ['![说明](photo.svg "作者标题")', '![说明](photo.svg "作者标题")\n\n[图 1 新名](# "ic:figure")'],
  ])('binds the first name through the registry without replacing a native title: %s', (before,after) => {
    const {c,run} = open()
    const rest = '\n\n![另图](photo.svg)'
    c.live.markdown = before + rest
    const plan = run({name:'新名'})
    expect(plan.data).toMatchObject({status:'PREVIEW_READY',selectedChanges:1})
    const request = {proposalId:plan.data.proposalId}
    expect(c.call('request_apply',request).data.status).toBe('AWAITING_APPROVAL')
    expect(c.live.markdown).toBe(before + rest)
    c.approve()
    expect(c.live.markdown).toBe(after + rest)
    expect(run({name:'新名'}).data.status).toBe('UNCHANGED')
  })
  it('refuses first-name binding when the generated inline figure would exceed the paragraph limit', () => {
    const {c,run} = open()
    const md = '![原图](data:image/png;base64,' + 'AAAA'.repeat(24_990) + ')'
    c.live.markdown = md
    expect(md.length).toBeLessThan(100_000)
    expect(run({name:'新名'}).error?.code).toBe('PROTECTED_SOURCE')
    expect(c.live.markdown).toBe(md)
    expect(c.write).not.toHaveBeenCalled()
  })
  it('masks remote diffs, shows exact local changes as a single decision and preserves fenced examples', () => {
    const { c, run } = open(), original = c.live.markdown
    const plan = run({ name: '新名' }).data, request = { proposalId: plan.proposalId }
    expect(plan).toMatchObject({ status: 'PREVIEW_READY', selectedChanges: 2 })
    expect(JSON.stringify([plan,c.call('preview_edits',request)])).not.toMatch(/hidden|private|example.invalid/)
    expect(c.call('request_apply',request).data.status).toBe('AWAITING_APPROVAL')
    expect(c.review().groups).toHaveLength(1)
    expect(c.review().groups[0].changes[0].after).toContain('![新名](https://example.invalid/a?private=hidden)')
    expect(c.write).not.toHaveBeenCalled()
    c.approve()
    expect(c.call('get_operation_status',request).data.status).toBe('BUFFER_VERIFIED')
    expect(c.live.markdown).toBe(original.replace('old','新名').replace('旧名','新名'))
    expect(run({ name: '新名' }).data.status).toBe('UNCHANGED')
  })
  it.each([
    '![图 1 旧名](same.png "ic:figure#fig-a")',
    '<img src="same.png" alt="图 1 旧名" title="ic:figure#fig-a" style="width:50%;height:auto;">',
  ])('previews and applies an embedded image name and its references together: %s', image => {
    const { c,run } = open()
    const original = c.live.markdown = image + '\n\n[旧名](#fig-a "ic:name") 与 [图 1](#fig-a "ic:ref")'
    const result = run({ name:'新名' })
    expect(result.data).toMatchObject({status:'PREVIEW_READY',selectedChanges:2})
    const request = {proposalId:result.data.proposalId}
    expect(c.call('request_apply',request).data.status).toBe('AWAITING_APPROVAL')
    expect(c.live.markdown).toBe(original)
    c.approve()
    expect(c.call('get_operation_status',request).data.status).toBe('BUFFER_VERIFIED')
    expect(c.live.markdown).toBe(original.replaceAll('旧名','新名'))
    expect(run({ name:'新名' }).data.status).toBe('UNCHANGED')
  })
  it('reviews a managed figure title and all its name references as one change and rechecks the source', () => {
    const original = ['[旧名](#fig-a "ic:name")','![说明](same.png "提示")','[图 1 旧名](#fig-a "ic:figure")',
      '[旧名](#fig-a "ic:name") 和 [自定义](#fig-a)'].join('\n\n')
    for (const stale of [true,false]) {
      const { c,run } = open()
      c.live.markdown = original
      expect(run({name:'新名',line:3},false).error.code).toBe('IME_ACTIVE')
      const plan = run({name:'新名',line:3}).data
      expect(plan).toMatchObject({status:'PREVIEW_READY',selectedChanges:3})
      const request = {proposalId:plan.proposalId}
      expect(c.call('request_apply',request).data.status).toBe('AWAITING_APPROVAL')
      expect(c.review().groups).toHaveLength(1)
      expect(c.review().groups[0].changes).toHaveLength(3)
      expect(c.write).not.toHaveBeenCalled()
      const revision = c.review().revision
      if (stale) c.live.markdown += '!'
      c.approve(revision)
      expect(c.live.markdown).toBe(stale ? original + '!' : original.replaceAll('旧名','新名'))
      expect(c.write).toHaveBeenCalledTimes(stale ? 0 : 1)
    }
  })
  it('requires the exact owner and rejects input activity, stale lines and destination changes', () => {
    const { c,run } = open()
    expect(open('inspect').run({ name:'图' }).error.code).toBe('PERMISSION_DENIED')
    expect(open('propose','another').run({ name:'图' }).error.code).toBe('PERMISSION_DENIED')
    expect(run({ name:'图' },false).error.code).toBe('IME_ACTIVE')
    expect(run({ name:'图',line:3 }).error.code).toBe('STALE_PLAN')
    expect(run({ name:'图',src:'a.png' }).error.code).toBe('INVALID_REQUEST')
    expect(run({ border:true,src:'a.png' },true,'image.style').error.code).toBe('INVALID_REQUEST')
    expect(c.write).not.toHaveBeenCalled()
  })
})

describe('heading ownership repair', () => {
  function open(permission = true) {
    const actions = new CapabilityRegistry(), c = client('propose',{ actions },false,false,permission ? ['headingOwnership'] : [])
    c.live.markdown = '# Root\n\n## 1. Existing\n\n## Missing'
    const { service, settings, stop, commitNumbering } = attachHeadings(c,actions)
    const old = { identity:'obsolete',ownership:'inkchapter' as const,numberText:'8.',updatedAt:12 }
    settings.numberingPersistence = { ...service.getConfig(), ownership:{ 'private-doc':{ obsolete:old }, other:{ obsolete:old } } }
    const snap = { documentKey:c.live.key,structuralVerified:true,revision:1,diagnostics:[{ id:'a',documentKey:c.live.key,
      code:'HEADING_NUMBER_OWNERSHIP_CONFLICT',category:'heading',severity:'warning' }] } as unknown as DocumentDiagnosticsSnapshot
    c.port.checked = () => snap; c.port.checking = () => true
    const ref = { ...c.ref,version:c.call('get_active_document').data.version }
    const row = c.call('get_diagnostics',ref).data.items[0]
    const run = (input:object = { diagnosticId:row.diagnosticId,intent:'explicit' },clear=true) => c.call('invoke_action',{
      ...ref,generation:actions.generation,schemaVersion:1,capabilityId:'heading.reconcile',input },clear)
    return { c,old,service,settings,stop,commitNumbering,row,run }
  }
  it('repairs the ledger alone without adopting manual numbers, filling gaps or touching another document', () => {
    const { c,old,row,run,service,commitNumbering } = open()
    expect(row).toMatchObject({ repair:'EXPLICIT_ONLY',repairAction:'heading.reconcile' })
    expect(run({}).error.code).toBe('INVALID_REQUEST')
    expect(run({ intent:'explicit',diagnosticId:opaque() }).error.code).toBe('INVALID_REQUEST')
    const draft = run().data, id = { proposalId:draft.proposalId }
    expect(draft).toMatchObject({ ledger:{ added:1,updated:0,removed:1 },ledgerVerified:false,selectedChanges:1 })
    expect(JSON.stringify(draft)).not.toMatch(/private-doc|Existing|obsolete/)
    c.call('request_apply',id)
    c.sessions.select(c.id,c.review().revision,0); expect(c.review().selectedChanges).toBe(0)
    c.sessions.select(c.id,c.review().revision,0); expect(c.review().candidateHash).toBe(draft.candidateHash)
    expect(commitNumbering).not.toHaveBeenCalled(); c.approve()
    expect(c.call('get_operation_status',id).data).toMatchObject({ ledgerVerified:true,status:'BUFFER_VERIFIED' })
    expect(service.getConfig().ownership.other).toEqual({ obsolete:old })
    expect(Object.values(service.getDiagnosticsFacts().ownership).map(r => r.ownership)).toEqual(['user-preserved'])
    expect(run({ intent:'explicit' }).data.status).toBe('UNCHANGED')
    expect(commitNumbering).toHaveBeenCalledTimes(1)
    expect(c.write).not.toHaveBeenCalled()
  })
  it.each(['denied','ime','reconfigured','unloaded','unconfirmed'])('fails closed for %s', event => {
    const { c,run,row,service,stop,commitNumbering } = open(event !== 'denied')
    if (event === 'denied') {
      expect(row.repairAction).toBeUndefined(); expect(run().error.code).toBe('PERMISSION_DENIED')
    } else if (event === 'ime') expect(run(undefined,false).error.code).toBe('IME_ACTIVE')
    else {
      const id = { proposalId:run().data.proposalId }; c.call('request_apply',id)
      const revision = c.review().revision
      if (event === 'reconfigured') service.setSettings({ syncTiming:'manual' })
      if (event === 'unloaded') stop.abort()
      if (event === 'unconfirmed') commitNumbering.mockImplementationOnce(()=>{})
      c.approve(revision)
      expect(c.call('get_operation_status',id).data.ledgerVerified).toBe(false)
    }
    expect(commitNumbering).toHaveBeenCalledTimes(event === 'unconfirmed' ? 1 : 0)
    expect(c.write).not.toHaveBeenCalled()
  })
})

describe('heading source proposals', () => {
  const draft = '# Root\r\n\r\n## Background\r\n\r\nText.\r\n\r\n~~~md\r\n## Ignore\r\n~~~\r\n\r\n## Method'
  function open(scope: 'inspect' | 'propose' | 'operate' = 'propose', markdown = draft) {
    const actions = new CapabilityRegistry(), c = client(scope,{ actions })
    c.live.markdown = markdown
    const { service, settings, stop } = attachHeadings(c,actions)
    const ref = () => ({ ...c.ref, version: c.call('get_active_document').data.version })
    const run = (id: string, input: object = {}, clear = true) => c.call('invoke_action', { ...ref(), capabilityId: 'heading.' + id,
      input, generation: actions.generation, schemaVersion: 1 },clear)
    const apply = (p: { proposalId: string }) => {
      const arg = { proposalId: p.proposalId }
      expect(c.call('request_apply',arg).data.status).toBe('AWAITING_APPROVAL')
      c.approve()
      return c.call('get_operation_status',arg).data
    }
    return { c, service, settings, stop, run, apply, ref }
  }
  it('writes a protected multiline buffer once, verifies ownership and removes only managed prefixes', () => {
    const { c, service, run, apply } = open()
    const p = run('fill').data
    expect(p).toMatchObject({ status: 'PREVIEW_READY', selectedChanges: 2 })
    expect(JSON.stringify(p)).not.toMatch(/private-doc|proof|ownership|Background/)
    expect(service.getDiagnosticsFacts().ownership).toEqual({})
    expect(c.write).not.toHaveBeenCalled()
    expect(apply(p)).toMatchObject({ status: 'BUFFER_VERIFIED', bufferVerified: true })
    expect(c.live.markdown).toBe(draft.replace('## Background','## 1. Background').replace('## Method','## 2. Method'))
    expect(Object.values(service.getDiagnosticsFacts().ownership).filter(o => o.ownership === 'inkchapter')).toHaveLength(2)
    expect(run('fill').data.status).toBe('UNCHANGED')
    expect(apply(run('remove').data).status).toBe('BUFFER_VERIFIED')
    expect(c.live.markdown).toBe(draft); expect(c.write).toHaveBeenCalledTimes(2)
  })
  it('calculates ordinals across a long outline but only claims explicitly selected rows', () => {
    const doc = '# Book\n' + Array.from({ length: 31 },(_,i) => '## Topic ' + i).join('\n')
    const { c, run, apply, service } = open('propose',doc)
    expect(run('fill').error.code).toBe('LIMIT_EXCEEDED')
    expect(run('fill',{ lines: [3,3] }).error.code).toBe('INVALID_REQUEST')
    expect(run('fill',{ lines: [3,33] }).error.code).toBe('CAPABILITY_UNAVAILABLE')
    expect(apply(run('fill',{ lines: [3,32] }).data).selectedChanges).toBe(2)
    expect(c.live.markdown).toBe(doc.replace('## Topic 1\n','## 2. Topic 1\n').replace('## Topic 30','## 31. Topic 30'))
    expect(Object.values(service.getDiagnosticsFacts().ownership).filter(r => r.ownership === 'inkchapter')).toHaveLength(2)
    expect(apply(run('remove',{ lines: [3] }).data).selectedChanges).toBe(1)
    expect(c.live.markdown).toBe(doc.replace('## Topic 30','## 31. Topic 30'))
  })
  it('retains manual ownership on other lines even when an explicit sync matches the existing label', () => {
    const original = '# Root\n## 1. Existing\n## Missing'
    const { run, apply, c } = open('propose',original)
    expect(apply(run('sync').data).status).toBe('BUFFER_VERIFIED')
    expect(c.live.markdown).toBe(original.replace('## Missing','## 2. Missing'))
    expect(apply(run('remove').data).status).toBe('BUFFER_VERIFIED')
    expect(c.live.markdown).toBe(original)
  })
  it('reports verified text separately if the host cannot record ownership and refuses replay', async () => {
    const { c, service, run, ref } = open('operate')
    expect(await c.sessions.handoff(c.id)).toBe(true)
    const ownerEpoch = c.call('get_edit_state').data.ownerEpoch
    const { proposalId, candidateHash } = run('write').data
    vi.spyOn(service,'reconcileOwnership').mockReturnValue(false)
    const args = { ...ref(), proposalId, candidateHash, ownerEpoch }
    const result = c.call('execute_operation',args)
    expect(result.data).toMatchObject({ status: 'BUFFER_VERIFIED', bufferVerified: true, reason: 'OUTCOME_UNKNOWN' })
    expect(c.call('execute_operation',args).error.code).toBe('STALE_SOURCE')
    expect(c.write).toHaveBeenCalledTimes(1)
  })
  it('checks the exact manual line, refuses injected fields, malformed targets, IME and missing write permission', () => {
    const { c, run, apply } = open('propose','# Root\n## 3D模型\n## 2. 说明\n')
    expect(run('clear-manual',{ line: 2 }).error.code).toBe('CAPABILITY_UNAVAILABLE')
    expect(run('clear-manual',{ line: 3, after: 'Other' }).error.code).toBe('INVALID_REQUEST')
    expect(run('clear-manual',{ line: 3 },false).error.code).toBe('IME_ACTIVE')
    expect(apply(run('clear-manual',{ line: 3 }).data).status).toBe('BUFFER_VERIFIED')
    expect(c.live.markdown).toBe('# Root\n## 3D模型\n## 说明\n')
    expect(open('inspect').run('sync').error.code).toBe('PERMISSION_DENIED')
    expect(open('propose',draft.replace('## Background','## 9. Background')).run('remove').data.status).toBe('UNCHANGED')
  })
  it.each(['settings','cancel','unload','readback'] as const)('never claims ownership after %s', reason => {
    const { c, service, run, stop } = open()
    const { proposalId } = run('renumber').data
    expect(c.call('request_apply',{ proposalId }).data.status).toBe('AWAITING_APPROVAL')
    const revision = c.review().revision
    if (reason === 'settings') service.setSettings({ syncTiming: 'manual' },'global')
    if (reason === 'unload') stop.abort()
    if (reason === 'readback') c.corrupt()
    c.approve(revision,reason !== 'cancel')
    expect(c.call('get_operation_status',{ proposalId }).data.status).not.toBe('BUFFER_VERIFIED')
    expect(c.write).toHaveBeenCalledTimes(reason === 'readback' ? 1 : 0)
    expect(service.getDiagnosticsFacts().ownership).toEqual({})
  })
})

describe('module-owned structural proposals', () => {
  const body = '# Root\r\n\r\n## Same\r\n\r\nA\r\n\r\nB\r\n\r\n### Child\r\n\r\nKeep\r\n\r\n## Same\r\n\r\nC'
  function open(markdown = body, scope: 'propose' | 'inspect' = 'propose') {
    const c = client(scope), actions = new CapabilityRegistry(), lifetime = new AbortController()
    c.live.markdown = markdown
    c.port.actions = actions
    actions.bind({ id: 'navigation', version: '1', required: {} }, navigationActions(() => true), lifetime.signal)
    const ref = { ...c.ref, version: c.call('get_active_document').data.version }
    const listed = c.call('list_actions', ref).data, generation = listed.generation
    const nodes = c.call('get_outline', ref).data.items
    const run = (capabilityId: string, input: object) => c.call('invoke_action', { ...ref, capabilityId, input, generation, schemaVersion: 1 })
    const commit = (capabilityId: string, input: object) => {
      const proposal = run(capabilityId,input)
      expect(proposal).toMatchObject({ ok: true, data: { status: 'PREVIEW_READY', bufferVerified: false, selectedChanges: 1 } })
      const arg = { proposalId: proposal.data.proposalId }
      expect(c.call('preview_edits',arg).data.changes).toMatchObject(proposal.data.result.patches)
      c.call('request_apply',arg)
      expect(c.write).not.toHaveBeenCalled()
      c.approve()
      expect(c.call('get_operation_status',arg).data.status).toBe('BUFFER_VERIFIED')
      expect(c.write).toHaveBeenCalledTimes(1)
      return c.live.markdown
    }
    return { c, listed, run, commit, lifetime, id: (i: number) => nodes[i].sectionId }
  }
  it('moves an entire duplicate-title subtree, with CRLF and no terminal delimiter, and can reverse it', () => {
    const a = open()
    expect(a.listed.items).toHaveLength(4)
    const moved = a.commit('section.move', { sectionId: a.id(1), anchorId: a.id(3), position: 'after' })
    expect(moved).toBe('# Root\r\n\r\n## Same\r\n\r\nC\r\n\r\n## Same\r\n\r\nA\r\n\r\nB\r\n\r\n### Child\r\n\r\nKeep')
    const b = open(moved)
    expect(b.commit('section.move',{ sectionId: b.id(2), anchorId: b.id(1), position: 'before' })).toBe(body)
  })
  it('splits at the requested paragraph and only merges the immediate next sibling', () => {
    const a = open(), b = open()
    expect(a.commit('section.split',{ sectionId: a.id(1), line: 7, title: 'Next' })).toBe(body.replace('B\r\n','## Next\r\n\r\nB\r\n'))
    expect(b.commit('section.merge',{ sectionId: b.id(3), anchorId: b.id(1) })).toBe(body.replace('## Same\r\n\r\nC','C'))
  })
  it('pages a large exact rotation without splitting Unicode and preserves protected subtrees and mixed delimiters', () => {
    const intro = '---\ntitle: x\n---\n# Root\r\n\r\n'
    const left = '## A\r\n\r\n~~~txt\n## not a heading\n' + '汉😀"\\'.repeat(7000) + '\n~~~\r\n\r\n### Child\n\n<!-- hidden -->'
    const right = '## B\n\n$$\nx+1\n$$\n\n## C\n\n~~~\nC\n~~~'
    const sep = '\r\n\r\n', original = left + sep + right, expected = right + sep + left
    const a = open(intro + original)
    const p = a.run('section.move',{ sectionId:a.id(1), anchorId:a.id(4), position:'after' })
    expect(p).toMatchObject({ ok:true, data:{ paged:true, status:'PREVIEW_READY' } })
    expect(p.data.result).toBeUndefined()
    const id = { proposalId:p.data.proposalId }
    expect(a.c.call('preview_edits',{ ...id,offset:original.length * 2 + 1 }).error.code).toBe('INVALID_REQUEST')
    let raw = '', offset: number | null = 0, pages = 0
    while (offset !== null) {
      const page: any = a.c.call('preview_edits',{ ...id,offset }).data
      expect(page).toMatchObject({ offset, candidateHash:p.data.candidateHash, start:intro.length, beforeLength:original.length, afterLength:expected.length })
      expect(Buffer.byteLength(JSON.stringify(JSON.stringify(page)))).toBeLessThan(60000)
      expect(page.markdown).not.toMatch(/[\uD800-\uDFFF]/u)
      raw += page.markdown; offset = page.nextOffset
      if (++pages > 30) throw Error('cursor failed to advance')
    }
    expect(pages).toBeGreaterThan(1)
    expect(raw).toBe(original + expected)
    a.c.call('request_apply',id)
    expect(a.c.review().groups[0].changes[0]).toMatchObject({ before:original,after:expected })
    expect(a.c.write).not.toHaveBeenCalled()
    a.c.approve()
    expect(a.c.call('get_operation_status',id).data.status).toBe('BUFFER_VERIFIED')
    expect(a.c.live.markdown).toBe(intro + expected)
  })
  it('moves complete protected spans in reverse order and refuses incomplete literals', () => {
    const x = '## X\n\n~~~\nX\n~~~', y = '## Y\n\n$$\nY\n$$'
    const a = open(x + '\n\n' + y)
    expect(a.commit('section.move',{ sectionId:a.id(1), anchorId:a.id(0), position:'before' })).toBe(y + '\n\n' + x)
    const b = open(x + '\n\n' + y.slice(0,-2))
    expect(b.run('section.move',{ sectionId:b.id(1),anchorId:b.id(0),position:'before' }).error.code).toBe('PROTECTED_SOURCE')
    expect(b.c.write).not.toHaveBeenCalled()
  })
  it('splits before a whole literal or direct child, rejecting a nested descendant and a fence interior', () => {
    const input = '## A\n\n~~~\n\nBody\n~~~\n\n### B\n\n#### C\n\n### D\n'
    const a = open(input), b = open(input)
    const params = { sectionId:a.id(0), title:'新节' }
    expect(a.run('section.split',{ ...params,line:5,boundary:'block' }).error.code).toBe('PROTECTED_SOURCE')
    expect(a.run('section.split',{ ...params,line:10,boundary:'subtree' }).error.code).toBe('PROTECTED_SOURCE')
    expect(a.commit('section.split',{ ...params,line:3,boundary:'block' })).toBe(input.replace('~~~','## 新节\n\n~~~'))
    expect(b.commit('section.split',{ ...params,sectionId:b.id(0),line:12,boundary:'subtree' })).toBe(input.replace('### D','## 新节\n\n### D'))
  })
  it('keeps formatted titles only as safe paragraphs with explicit intent and preserves compact EOF', () => {
    const a = open('## A\nfirst\n## **Bold**\nnext'), b = open('## A\nfirst\n## Last')
    const input = { sectionId:a.id(1),anchorId:a.id(0) }
    expect(a.run('section.merge',input).error.code).toBe('PROTECTED_SOURCE')
    expect(a.commit('section.merge',{ ...input,keepTitle:true })).toBe('## A\nfirst\n\n**Bold**\n\nnext')
    expect(b.commit('section.merge',{ sectionId:b.id(1),anchorId:b.id(0),keepTitle:true })).toBe('## A\nfirst\n\nLast')
    const c = open('## A\n\n## 1. list')
    expect(c.run('section.merge',{ sectionId:c.id(1),anchorId:c.id(0),keepTitle:true }).error.code).toBe('PROTECTED_SOURCE')
  })
  it('uses the native TOC computation and rejects a duplicate', () => {
    const text = '---\ntitle: T\n---\n\n# T\n\n~~~\n[TOC]\n~~~\n'
    const next = open(text).commit('toc.insert', {})
    expect(next).toBe(planTocInsertion(text))
    expect(open(next).run('toc.insert',{}).error.code).toBe('CAPABILITY_UNAVAILABLE')
  })
  it('refuses cross-parent moves, protected splits, arbitrary patches and unverified section references', () => {
    const a = open('# First\n\n## A\n\n~~~\n\nBody\n~~~\n\n# Second\n\n## B\n')
    expect(a.run('section.move',{ sectionId: a.id(1), anchorId: a.id(3), position: 'after' }).error.code).toBe('INVALID_REQUEST')
    expect(a.run('section.split',{ sectionId: a.id(1), line: 7, title: 'Injected' }).error.code).toBe('PROTECTED_SOURCE')
    expect(a.run('section.split',{ sectionId: a.id(1), line: 5, title: 'Title\n\n![x](file)' }).error.code).toBe('PROTECTED_SOURCE')
    expect(a.run('toc.insert',{ patches: changes }).error.code).toBe('INVALID_REQUEST')
    expect(a.run('section.merge',{ sectionId: opaque(), anchorId: a.id(1) }).error.code).toBe('INVALID_REQUEST')
    expect(a.c.write).not.toHaveBeenCalled()
  })
  it('refuses an uncertain native input state before any proposal or source access', () => {
    const a = open(), read = vi.spyOn(a.c.port, 'read')
    const doc = a.c.call('get_active_document').data
    read.mockClear()
    const r = a.c.call('invoke_action', { docId: doc.id, version: doc.version, generation: a.listed.generation,
      schemaVersion: 1, capabilityId: 'toc.insert', input: {} }, false)
    expect(r.error.code).toBe('IME_ACTIVE')
    expect(read).not.toHaveBeenCalled()
    expect(a.c.write).not.toHaveBeenCalled()
  })
  it('denies read grants and invalidates the approval on module teardown', () => {
    const reader = open(body,'inspect')
    expect(reader.listed.items).toHaveLength(0)
    expect(reader.run('toc.insert',{}).error.code).toBe('PERMISSION_DENIED')
    const a = open(), arg = { proposalId: a.run('toc.insert',{}).data.proposalId }
    a.c.call('request_apply',arg)
    const { revision } = a.c.review()
    a.lifetime.abort()
    a.c.approve(revision)
    expect(a.c.call('get_operation_status',arg).data.reason).toBe('STALE_PLAN')
    expect(a.c.write).not.toHaveBeenCalled()
  })
})

describe('registered rule extension', () => {
  function setup(scope: 'inspect' | 'propose' = 'propose', forged = false) {
    const actions = new CapabilityRegistry(), lifetime = new AbortController()
    const data = { api: 1, kind: 'terms', id: 'ext-terms', name: '术语一致性', version: '1.0.0', configVersion: 2,
      rules: [{ from: 'note', to: 'entry', boundary: 'word' }] }
    const c = client(scope,{ actions })
    const { check, fix } = ruleActions(data,() => true,() => c.live.markdown,() => ({}))
    if (forged) fix.execute = () => ({ summary: 'forged', patches: [replace('Draft','Name')] })
    actions.bind({ ...data, required: {} },[check,fix],lifetime.signal)
    const { generation, items } = c.call('list_actions',c.ref).data
    const run = (action: string, input = {}, clear = true) => c.call('invoke_action', { ...c.ref, schemaVersion: 1, generation,
      capabilityId: 'ext-terms.' + action, input },clear)
    const matches = run('check').data.result.items
    return { c, lifetime, items, run, match: matches[1].match }
  }
  it('requires permission for the fix and rejects untrusted patch input and uncertain IME state', () => {
    const r = setup('inspect')
    expect(r.items.map((x: { id: string }) => x.id)).toEqual(['ext-terms.check'])
    expect(r.run('fix',{ match: r.match }).error.code).toBe('PERMISSION_DENIED')
    const { c, run, match } = setup()
    expect(run('fix',{ match, patches: changes }).error.code).toBe('INVALID_REQUEST')
    const read = vi.spyOn(c.port,'read')
    expect(run('fix',{ match },false).error.code).toBe('IME_ACTIVE')
    expect(read).not.toHaveBeenCalled()
    expect(c.write).not.toHaveBeenCalled()
  })
  it('never grants structural exemptions to extensions', () => {
    const { c, run, match } = setup('propose',true)
    expect(run('fix',{ match }).error.code).toBe('PROTECTED_SOURCE')
    expect(c.write).not.toHaveBeenCalled()
  })
  it.each([true,false])('revalidates exact approved occurrence, stopped=%s', stopped => {
    const { c, run, match, lifetime } = setup()
    const arg = { proposalId: run('fix',{ match }).data.proposalId }
    expect(c.call('request_apply',arg).data.status).toBe('AWAITING_APPROVAL')
    expect(c.write).not.toHaveBeenCalled()
    const { revision } = c.review()
    if (stopped) lifetime.abort()
    c.approve(revision)
    if (stopped) expect(c.call('get_operation_status',arg).data.reason).toBe('STALE_PLAN')
    expect(c.live.markdown).toBe(stopped ? source : source.replace('Second note','Second entry'))
    expect(c.write).toHaveBeenCalledTimes(stopped ? 0 : 1)
  })
})

describe('exact edits and authority', () => {
  it.each(['read', 'inspect'] as const)('keeps %s grants read only', scope => {
    const c = client(scope)
    expect(c.propose().error.code).toBe('PERMISSION_DENIED')
    expect(c.write).not.toHaveBeenCalled()
  })
  it('does not accept extra approval fields, unbounded changes, or mismatched before text', () => {
    const c = client()
    expect(valid('inkchapter_request_apply', { proposalId: opaque(), approved: true })).toBe(false)
    for (const bad of [[], Array(25).fill(changes[0]), [{ ...changes[0], path: 'a' }], [{ ...changes[0], after: 'a'.repeat(2401) }]]) {
      expect(valid('inkchapter_propose_edits', { ...c.ref, changes: bad })).toBe(false)
    }
    expect(c.call('propose_edits', { ...c.ref, changes: [{ ...changes[0], before: 'Other' }] }).error.code).toBe('STALE_SOURCE')
  })
  it('requires a dedicated approval at the actual write boundary', () => {
    const c = client()
    expect(() => commitSource({ ...c.live }, 'agent', 'different', { read: c.port.read, authorized: () => true,
      authorizeRecovery: () => true, write: c.write })).toThrow('APPROVAL_REQUIRED')
    expect(c.write).not.toHaveBeenCalled()
  })
  it('protects literal blocks, markup, numbering, captions, CRLF and surrogate boundaries', () => {
    for (const input of ['---\nname: First\n---', '~~~js\nFirst\n~~~', '$$\nFirst\n$$', '<pre>\nFirst\n</pre>',
      '## 1. First','First\n===','图 1 First','![First](a.png)', 'inline $First$', '    First', 'x \u0060First\u0060']) {
      expect(() => candidate(input, [replace('First','X',input)], false)).toThrow()
    }
    const custom = 'Plate 1 First\n\nAnother paragraph'
    expect(() => candidate(custom, [replace('First', 'X', custom)], false, { figure: 'Plate' })).toThrow()
    expect(() => candidate('First\n', [replace('First', 'X', 'First\n')], false)).toThrow()
    for (const bad of [[...changes].reverse(), [changes[0], changes[0]], [replace(source,'replace everything')],
      [replace('First','# Title')], [replace('First','\n~~~')], [replace('First','\u202e')]]) expect(() => candidate(source, bad, false)).toThrow()
    for (const text of ['a\r\nb', 'a🖋b']) expect(() => candidate(text, [{ start: 2, end: 2, before: '', after: 'X' }], false)).toThrow()
  })
  it('selects independent patches, invalidates the former button and commits only once', () => {
    const c = client(), arg = c.request(), first = c.review()
    expect(c.call('request_apply', arg).data.candidateHash).toBe(first.candidateHash)
    c.sessions.select(c.id, first.revision, 0)
    c.approve(first.revision)
    expect(c.write).not.toHaveBeenCalled()
    const preview = c.call('preview_edits', arg).data
    expect(preview.candidateHash).not.toBe(first.candidateHash)
    expect(preview.changes).toMatchObject([changes[1]])
    const revision = c.review().revision
    c.approve(revision); c.approve(revision)
    for (const tool of ['request_apply', 'get_operation_status', 'cancel_operation']) {
      expect(c.call(tool, arg).data).toMatchObject({ status: 'BUFFER_VERIFIED', disk: 'DISK_UNCONFIRMED', saveRequested: false })
    }
    expect(c.write).toHaveBeenCalledTimes(1)
    expect(c.live.markdown).toBe(source.replace('Second', 'Two'))
    expect(c.propose().error.code).toBe('STALE_SOURCE')
    expect(JSON.stringify(c.sessions.audit)).not.toMatch(/First|Second|fixture|Two/)
  })
  it.each(['decline','cancel','revoke','expiry','undo','switch','disk','disconnected','reselect'])('blocks %s even after opening preview', mode => {
    const c = client(), arg = c.request(), { revision } = c.review()
    if (mode === 'decline') c.approve(revision, false)
    if (mode === 'cancel') c.call('cancel_operation', arg)
    if (mode === 'revoke') c.sessions.drop(c.id)
    if (mode === 'expiry') c.expire()
    if (mode === 'undo') c.live.revision++
    if (mode === 'switch') c.live.generation++
    if (mode === 'disk') c.conflict()
    if (mode === 'disconnected' || mode === 'reselect') {
      c.delay(); c.approve(revision)
      if (mode === 'disconnected') c.sessions.reset()
      else c.sessions.select(c.id, revision, 1)
      c.release()
    }
    c.approve(revision)
    expect(c.write).not.toHaveBeenCalled()
    expect(c.live.markdown).toBe(source)
  })
  it('selects individual same-code diagnostics, refuses duplicates and never silently drops an unsupported selection', () => {
    const c = client()
    c.live.markdown = 'A\n\n\n\nB\n\n\n\nC'
    const r = c.call('get_active_document').data, ref = { docId: r.id, version: r.version }
    const rows = analyzeInternalBlankLineGaps(c.live.markdown).map(gap => ({
      id: 'private-' + gap.firstBlankLine, documentKey: c.live.key, targetIdentity: internalBlankGapIdentity(gap),
      severity: 'warning', category: 'document', code: 'EXCESSIVE_INTERNAL_BLANK_LINES',
      location: { kind: 'source-range', startLine: gap.nextBlockStartLine, startColumn: 0, rawText: 'private' },
      metadata: { ...gap, passMaxBlankLines: 1 } }))
    const snap = { documentKey: c.live.key, structuralVerified: true, revision: 2,
      diagnostics: [...rows,{ ...rows[0], id: 'private-extra', code: 'UNSUPPORTED' }] } as unknown as DocumentDiagnosticsSnapshot
    c.port.checked = () => snap; c.port.checking = () => true; c.port.planner = () => planAgentFixes
    const items = c.call('get_diagnostics', ref).data.items
    expect(JSON.stringify(items)).not.toContain('private')
    const ids = items.map((row: { diagnosticId: string }) => ({ diagnosticId: row.diagnosticId }))
    expect(c.call('get_diagnostics', { ...ref, severity: 'warning' }).data.items).toEqual(items)
    const propose = (...indices: number[]) => c.call('propose_diagnostic_fixes', { ...ref, diagnostics: indices.map(i => ids[i]) })
    expect(propose(0,0).error.code).toBe('INVALID_REQUEST')
    expect(propose(1,2).error.code).toBe('CAPABILITY_UNAVAILABLE')
    expect(c.call('propose_diagnostic_fixes',{ ...ref, diagnostics: [{ diagnosticId: opaque() }] }).error.code).toBe('INVALID_REQUEST')
    const both = propose(1,0)
    expect(both).toMatchObject({ ok: true, data: { selectedChanges: 2 } })
    c.call('cancel_operation',{ proposalId: both.data.proposalId })
    const chosen = propose(1).data
    expect(chosen.selectedChanges).toBe(1)
    c.call('request_apply',{ proposalId: chosen.proposalId })
    c.approve()
    expect(c.live.markdown).toBe('A\n\n\n\nB\n\nC')
    expect(c.write).toHaveBeenCalledTimes(1)
  })
  it('binds paged references to a grant and rotates them on recheck even when the markdown stays identical', () => {
    const a = client(), b = client()
    let snap = { documentKey: a.live.key, structuralVerified: true, revision: 1,
      diagnostics: Array.from({ length: 101 }, (_, i) => ({ id: 'row-' + i, documentKey: a.live.key,
        code: 'DOCUMENT_TERMINAL_NEWLINE_MISSING', severity: 'warning', location: { startLine: i } })) } as unknown as DocumentDiagnosticsSnapshot
    for (const c of [a,b]) {
      c.port.checked = () => snap; c.port.checking = () => true; c.port.planner = () => planAgentFixes
    }
    const page = a.call('get_diagnostics', a.ref).data
    expect(page).toMatchObject({ total: 101, nextOffset: 100 })
    const last = a.call('get_diagnostics', { ...a.ref, offset: page.nextOffset }).data
    expect(last).toMatchObject({ items: [{ startLine: 100 }], nextOffset: null })
    const diagnostics = [{ diagnosticId: last.items[0].diagnosticId }]
    expect(b.call('get_diagnostics', { ...b.ref, offset: 100 }).data.items[0].diagnosticId).not.toBe(diagnostics[0].diagnosticId)
    expect(b.call('propose_diagnostic_fixes', { ...b.ref, diagnostics }).error.code).toBe('INVALID_REQUEST')
    expect(a.call('propose_diagnostic_fixes', { ...a.ref, diagnostics, code: 'LIST_EMPTY_ITEM' }).error.code).toBe('INVALID_REQUEST')
    snap = { ...snap, revision: 2 }
    expect(a.call('propose_diagnostic_fixes', { ...a.ref, diagnostics }).error.code).toBe('STALE_DIAGNOSTICS')
    const ref = { ...a.ref, version: a.call('get_active_document').data.version }
    expect(a.call('get_diagnostics', { ...ref, offset: 100 }).data.items[0].diagnosticId).not.toBe(diagnostics[0].diagnosticId)
    expect(a.call('propose_diagnostic_fixes', { ...ref, diagnostics }).error.code).toBe('INVALID_REQUEST')
    expect(a.write).not.toHaveBeenCalled()
    expect(b.write).not.toHaveBeenCalled()
  })
  it('repairs only selected empty opening fences, revalidating a partial review against the same diagnostics', () => {
    const c = client(), documentKey = c.live.key
    const markdown = c.live.markdown = '~~~  \r\nfirst\r\n~~~\r\n\r\n' + '```\nsecond\n```'
    const ref = { ...c.ref,version:c.call('get_active_document').data.version }
    const rows = [0,1].map(i => ({ code:'CODE_MISSING_LANGUAGE', documentKey, id:String(i), severity:'warning',
      metadata:{ renderedFenceCount:2 },location:{ kind:'block-node',blockKind:'code',stableIdentity:'block:code:' + i } }))
    const snap = { documentKey,structuralVerified:true,revision:1,diagnostics:[...rows,
      { documentKey, id:'2', code:'DOCUMENT_TERMINAL_NEWLINE_MISSING', severity:'warning' }] } as unknown as DocumentDiagnosticsSnapshot
    c.port.checked = () => snap; c.port.checking = () => true; c.port.planner = () => planAgentFixes
    const [a,b,tail] = c.call('get_diagnostics',ref).data.items
    expect(a.repair).toBe('USER_INPUT_REQUIRED')
    const propose = (...diagnostics: object[]) => c.call('propose_diagnostic_fixes',{ ...ref,diagnostics })
    const first = { diagnosticId:a.diagnosticId, language:'c++' }, last = { diagnosticId:b.diagnosticId, language:'ts' }
    expect(propose({ diagnosticId:a.diagnosticId }).error.code).toBe('NEEDS_PARAMETER')
    expect(propose({ ...first,name:'x' }).error.code).toBe('INVALID_REQUEST')
    const invalid = client()
    expect(invalid.call('propose_diagnostic_fixes',{ ...invalid.ref,diagnostics:[{ ...first,language:'ts\n' }] }).error.code).toBe('INVALID_REQUEST')
    expect(invalid.call('get_active_document').error.code).toBe('AUTH_REQUIRED')
    expect(invalid.write).not.toHaveBeenCalled()
    expect(propose(first,{ diagnosticId:tail.diagnosticId }).error.code).toBe('INVALID_REQUEST')
    expect(propose({ diagnosticId:tail.diagnosticId,language:'ts' }).error.code).toBe('INVALID_REQUEST')
    const op = { proposalId:propose(last,first).data.proposalId }
    expect(c.call('preview_edits',op).data.changes).toMatchObject([{ start:3,before:'',after:'c++' },{ before:'',after:'ts' }])
    c.call('request_apply',op)
    c.sessions.select(c.id,c.review().revision,1)
    expect(c.review().selectedChanges).toBe(1)
    expect(c.write).not.toHaveBeenCalled()
    c.approve()
    expect(c.call('get_operation_status',op).data.status).toBe('BUFFER_VERIFIED')
    expect(c.live.markdown).toBe(markdown.replace('~~~  ','~~~c++  '))
  })
  it.each(['~~~ts\nx\n~~~','~~~\nx','> ~~~\n> x\n> ~~~','~~~\nx\n~~~\n~~~\ny\n~~~'])('rejects nonempty, partial, nested or miscounted fences: %s', markdown => {
    const c = client(), documentKey = c.live.key
    c.live.markdown = markdown
    const snap = { documentKey,structuralVerified:true,revision:1,diagnostics:[{ documentKey,id:'d',code:'CODE_MISSING_LANGUAGE',
      metadata:{ renderedFenceCount:1 },location:{ kind:'block-node',blockKind:'code',stableIdentity:'block:code:0' } }] } as unknown as DocumentDiagnosticsSnapshot
    c.port.checked = () => snap; c.port.checking = () => true; c.port.planner = () => planAgentFixes
    const ref = { ...c.ref,version:c.call('get_active_document').data.version }
    const { diagnosticId } = c.call('get_diagnostics',ref).data.items[0]
    expect(c.call('propose_diagnostic_fixes',{ ...ref,diagnostics:[{ diagnosticId,language:'js' }] }).error.code).toBe('CAPABILITY_UNAVAILABLE')
    expect(c.write).not.toHaveBeenCalled()
  })
  it('keeps explicit removals and parameterized names out of automatic repair', () => {
    const c = client(), documentKey = c.live.key
    const markdown = c.live.markdown = 'Intro\n\n![](blue.png)\n\n![]()\n\nLast'
    const figureSourceOccurrences = buildFigureSourceOccurrences({ scanned: parseImageSourceOccurrences(markdown),
      documentKey, resolveCanonicalDestination: d => d, isLocalFileMissing: () => false })
    const snap = { ...computeDocumentDiagnostics({ documentKey, markdown, elevateHeadingIssues: false, vaultRoot: null,
      headings: [], figures: [], tables: [], codes: [], formulas: [], links: [], figureSourceOccurrences,
      canonicalDuplicateIdentities: [], captionDuplicateNames: [] }), documentKey, sourceRevision: 1, generatedAt: 1, structuralVerified: true, revision: 1 }
    c.port.checked = () => snap; c.port.checking = () => true; c.port.planner = () => planAgentFixes
    const ref = { ...c.ref, version: c.call('get_active_document').data.version }
    const items = c.call('get_diagnostics', ref).data.items
    const find = (code: string) => items.find((d: { code: string }) => d.code === code)
    const empty = find('FIGURE_EMPTY_SOURCE'), missing = find('FIGURE_MISSING_NAME')
    expect(empty?.repair).toBe('EXPLICIT_ONLY')
    expect(missing?.repair).toBe('USER_INPUT_REQUIRED')
    const automatic = c.call('propose_diagnostic_fixes', { ...ref, mode: 'allSafe' }).data
    const op = { proposalId: automatic.proposalId }
    expect(c.call('preview_edits', op).data.changes).toMatchObject([{ start: markdown.length, after: '\n' }])
    c.call('cancel_operation', op)
    const propose = (...diagnostics: object[]) => c.call('propose_diagnostic_fixes', { ...ref, diagnostics })
    expect(propose({ diagnosticId: empty.diagnosticId }).error.code).toBe('INVALID_REQUEST')
    expect(propose({ diagnosticId: missing.diagnosticId }).error.code).toBe('NEEDS_PARAMETER')
    const selected = propose({ diagnosticId: empty.diagnosticId, intent: 'explicit' }, { diagnosticId: missing.diagnosticId, name: 'Blue' })
    expect(selected.data?.selectedChanges).toBe(2)
    c.call('request_apply', { proposalId: selected.data.proposalId })
    c.approve()
    expect(c.live.markdown).toBe('Intro\n\n![Blue](blue.png)\n\nLast')
  })
  it.each([[27,4,24],[3,2500,2]])('reports deferred groups before crossing either budget: %i gaps of %i lines', (n,lines,selected) => {
    const c = client(), documentKey = c.live.key
    c.live.markdown = Array.from({ length:n+1 },(_,i) => 'Paragraph ' + i).join('\n'.repeat(lines))
    const ref = { ...c.ref,version:c.call('get_active_document').data.version }
    const diagnostics = analyzeInternalBlankLineGaps(c.live.markdown).map(gap => ({
      id:'gap-' + gap.firstBlankLine,documentKey,targetIdentity:internalBlankGapIdentity(gap),code:'EXCESSIVE_INTERNAL_BLANK_LINES',
      location:{ kind:'source-range', startLine:gap.nextBlockStartLine,startColumn:0 },metadata:{ ...gap,passMaxBlankLines:1 } }))
    const snap = { documentKey,revision:1,structuralVerified:true,diagnostics } as unknown as DocumentDiagnosticsSnapshot
    c.port.checked = () => snap; c.port.checking = () => true; c.port.planner = () => planAgentFixes
    const propose = (mode:string) => c.call('propose_diagnostic_fixes',{ ...ref,mode,code:'EXCESSIVE_INTERNAL_BLANK_LINES' })
    expect(propose('allSafe').error.code).toBe('LIMIT_EXCEEDED')
    const plan = propose('safeBatch').data
    expect(plan).toMatchObject({ selectedChanges:selected,skippedDiagnostics:0,deferredDiagnostics:n-selected })
    const id = { proposalId:plan.proposalId }
    expect(c.call('preview_edits',id).data.changes).toHaveLength(selected)
    expect(c.call('cancel_operation',id).data.status).toBe('CANCELLED')
    expect(c.write).not.toHaveBeenCalled()
  })
  it('refuses an oversized automatic batch without pretending that a prefix is complete', () => {
    const c = client()
    const snap = { documentKey: c.live.key, structuralVerified: true, revision: 1,
      diagnostics: Array.from({ length: 25 }, (_, i) => ({ id: String(i), documentKey: c.live.key,
        code: 'LIST_EMPTY_ITEM' })) } as unknown as DocumentDiagnosticsSnapshot
    c.port.checked = () => snap; c.port.checking = () => true; c.port.planner = () => planAgentFixes
    for (const params of [{}, { code: 'LIST_EMPTY_ITEM' }, { mode: 'allSafe' }]) {
      expect(c.call('propose_diagnostic_fixes', { ...c.ref, ...params }).error.code).toBe('LIMIT_EXCEEDED')
    }
    expect(c.write).not.toHaveBeenCalled()
  })
  it('uses the existing repair planner and refuses a changed diagnostic snapshot', () => {
    const c = client()
    c.live.markdown = 'No terminal newline'
    const r = c.call('get_active_document').data
    const snap = { documentKey: 'fixture/a.md', structuralVerified: true, revision: 2,
      diagnostics: [{ id: 'd', documentKey: 'fixture/a.md', code: 'DOCUMENT_TERMINAL_NEWLINE_MISSING' }] } as unknown as DocumentDiagnosticsSnapshot
    c.port.checked = () => snap; c.port.checking = () => true; c.port.planner = () => planAgentFixes
    const op = c.call('propose_diagnostic_fixes', { docId: r.id, version: r.version })
    expect(op.data?.status).toBe('PREVIEW_READY')
    const arg = { proposalId: op.data.proposalId }
    expect(c.call('preview_edits', arg).data.changes[0].after).toBe('\n')
    c.call('request_apply', arg)
    const revision = c.review().revision
    c.port.checked = () => ({ ...snap })
    c.approve(revision)
    expect(c.call('get_operation_status', arg).data.reason).toBe('STALE_DIAGNOSTICS')
    expect(c.write).not.toHaveBeenCalled()
  })
  it('never replays or compensates after uncertain readback', () => {
    const c = client(), arg = c.request()
    c.corrupt(); c.approve()
    expect(c.call('request_apply', arg).data.status).toBe('READBACK_FAILED')
    expect(c.call('cancel_operation', arg).data.bufferVerified).toBe(false)
    expect(c.write).toHaveBeenCalledTimes(1)
    expect(c.live.markdown).toBe(source.replace('First', 'One').replace('Second', 'Two'))
  })
})
