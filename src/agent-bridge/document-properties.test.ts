import { describe, expect, it } from 'vitest'
import { CapabilityRegistry } from '../core/capability-registry'
import { editProperties } from '../heading-numbering/document-properties'
import { documentPropertyActions } from '../modules/document-property-actions'
import { DocumentPropertiesSession } from '../modules/document-properties-session'
import type { SourceSession } from '../modules/source-session'
import { client } from './session-fixture'

const text = '---\r\ntitle: Synthetic\r\n---\r\n# A\r\n\r\n~~~md\r\n# literal\r\n~~~\r\n'
const input = {group:'heading',action:'set',values:{numberingStart:'h1'}}
function setup(allowed = true) {
  const actions = new CapabilityRegistry(), lifetime = new AbortController()
  const c = client('operate',{actions},false,false,allowed ? ['documentProperties'] : [],undefined,undefined,
    undefined,undefined,undefined,undefined,(a,b)=>session.allows(a,b))
  c.live.markdown = text
  const session:DocumentPropertiesSession = new DocumentPropertiesSession({
    lease:()=>({...c.live}),isCurrent:(l:typeof c.live)=>l.markdown === c.live.markdown && l.revision === c.live.revision,
  } as unknown as SourceSession)
  const effective = {heading:{enabled:false}}
  actions.bind({id:'source-safety',version:'1.0.0',required:{}},documentPropertyActions(session,()=>effective),lifetime.signal)
  const {id:docId,version} = c.call('get_active_document').data
  const {generation,items} = c.call('list_actions',{docId,version}).data
  const invoke = (input:object,capabilityId='document.properties') =>
    c.call('invoke_action',{docId,version,generation,capabilityId,schemaVersion:1,input})
  return {c,session,items,invoke,lifetime,effective}
}
describe('document property transactions',()=>{
  it('publishes a scoped read without granting edits',()=>{
    const {items,invoke} = setup(false)
    expect(items.map((i:{id:string})=>i.id)).toEqual(['document.properties-read'])
    const read = invoke({group:'heading'},'document.properties-read').data.result
    expect(JSON.parse(read.effective).enabled).toBe(false)
    expect(JSON.stringify(read)).not.toContain('Synthetic')
    expect(invoke(input).error.code).toBe('PERMISSION_DENIED')
  })
  it('uses the same exact YAML pair as local editing, preserving CRLF and fenced text',()=>{
    const {c,invoke,session} = setup()
    const result = invoke(input).data
    expect(result.status).toBe('PREVIEW_READY')
    const arg = {proposalId:result.proposalId}
    expect(c.call('preview_edits',arg).data.changes).toHaveLength(1)
    expect(c.call('request_apply',arg).data.status).toBe('AWAITING_APPROVAL')
    const next = editProperties(text,{heading:input.values})
    expect(session.allows(text,next)).toBe(false)
    c.approve()
    expect(c.call('get_operation_status',arg).data.status).toBe('BUFFER_VERIFIED')
    expect(c.live.markdown).toBe(next)
    expect(next.endsWith('# A\r\n\r\n~~~md\r\n# literal\r\n~~~\r\n')).toBe(true)
    expect(session.allows(text,next)).toBe(false)
  })
  it.each(['disk','module','source','settings','cancel'])('invalidates a stale freeze or cancellation on %s',reason=>{
    const {c,invoke,lifetime,effective} = setup()
    const arg = {proposalId:invoke({group:'heading',action:'freeze'}).data.proposalId}
    c.call('request_apply',arg)
    const {revision} = c.review()
    if (reason === 'disk') c.conflict()
    if (reason === 'module') lifetime.abort()
    if (reason === 'source') c.live.revision++
    if (reason === 'settings') effective.heading.enabled=true
    if (reason === 'cancel') c.call('cancel_operation',arg)
    c.approve(revision)
    expect(c.write).not.toHaveBeenCalled()
  })
  it('rejects resource policies, client patches, invalid settings and extra group fields',()=>{
    const {invoke,c} = setup()
    for (const extra of [{group:'images'},{patches:[]},{values:{numberingStart:'h8'}},{values:{prefix:'x'}},{values:{}},{action:'inherit'}])
      expect(invoke({...input,...extra}).error.code).toBe('INVALID_REQUEST')
    expect(invoke({group:'heading',action:'inherit'}).data.status).toBe('UNCHANGED')
    expect(c.write).not.toHaveBeenCalled()
  })
})
