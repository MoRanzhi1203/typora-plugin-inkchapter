import { duplicateLayout } from './document-properties-dialog'
import { layoutDefaults } from '../heading-numbering/layout-options'
import { expect, it, vi } from 'vitest'
import { DocumentPropertiesSession } from './document-properties-session'
import type { SourceSession } from './source-session'
import { commitSource } from '../infrastructure/document-source-transaction'
import type { SourceLease } from '../infrastructure/document-source-transaction'

const sample = () => {
  const body = '# A\r\n~~~yaml\r\ninkchapter: {}\r\n~~~\r\n$$\r\nx\r\n$$'
  const live = { key:'one',generation:1,revision:1,editor:{},renderer:'win',markdown:body }
  const write = vi.fn((text:string) => { live.markdown = text })
  const port = { read:()=>({...live}),authorized:()=>true,write,
    allowProperties:(a:string,b:string):boolean => session.allows(a,b) }
  const source = { get generation() { return live.generation },get revision(){ return live.revision },
    binding:()=>({editorPath:live.key,mismatch:!live.key}),lease:vi.fn(port.read), isCurrent:(before:SourceLease)=>before.markdown===live.markdown && before.key===live.key && before.revision===live.revision,
    commit:(next:string,action:'properties',lease:SourceLease)=>commitSource(lease,action,next,port),
    refreshAfterAgent:()=>live.revision++ }
  const session = new DocumentPropertiesSession(source as unknown as SourceSession)
  return { live,session,port,body,write,source }
}
it('rejects unplanned metadata edits including a changed body and expires the reviewed edit',()=>{
  const {session,body,live,port,write} = sample()
  const patch = {checks:{enabled:false}}
  const edit = session.capture()
  const next = edit.preview(patch)
  expect(next.endsWith(body)).toBe(true)
  expect(()=>commitSource(port.read(),'properties',next+'!',port)).toThrow('PROTECTED_SOURCE')
  expect(()=>commitSource(port.read(),'numbering',next,port)).toThrow('PROTECTED_SOURCE')
  expect(write).not.toHaveBeenCalled()
  edit.apply(patch)
  expect(write).toHaveBeenCalledExactlyOnceWith(next)
  expect(session.allows(body,next)).toBe(false)
  expect(session.current().checks?.enabled).toBe(false)
  const saved = session.current()
  live.markdown+='!';live.revision++
  expect(session.current()).toBe(saved)
  live.markdown=body; live.revision++
  expect(session.current()).toEqual({})
  expect(()=>edit.apply(patch)).toThrow()
})
it('does not reuse a snapshot across editors or generations',()=>{
  const a = sample(), b = sample()
  const edit = a.session.capture()
  a.live.key='two';a.live.generation++
  expect(()=>edit.apply({heading:{enabled:true}})).toThrow()
  b.session.capture().apply({heading:{enabled:true}})
  expect(a.session.current()).toEqual({})
  expect(a.write).not.toHaveBeenCalled()
})

it('checks Save As and transient binding even if generation and revision stay unchanged',()=>{
  const {session,source,live,body}=sample()
  live.markdown='---\ninkchapter: {version: 1, checks: {enabled: false}}\n---\n'+body
  for(let i=0;i<20;i++) expect(session.current().checks?.enabled).toBe(false)
  expect(source.lease).toHaveBeenCalledTimes(1)
  live.key=''
  expect(session.current()).toEqual({})
  live.key='copy';live.markdown=body
  expect(session.current()).toEqual({})
  expect(source.lease).toHaveBeenCalledTimes(2)
})

it('retires only entire equivalent records without exposing a previously masked export default',()=>{
  const record = JSON.stringify({version:2,size:14,indent:0})
  expect(duplicateLayout('typography',record,{size:14,indent:0})).toBe(true)
  for (const raw of ['{','null','[]','{"size":16}', '{"size":20,"size":14}', '{"version":3,"size":14}', '{"size":14,"note":"mine"}']) {
    expect(duplicateLayout('typography',raw,{size:14})).toBe(false)
  }
  expect(duplicateLayout('typography',record,{size:14})).toBe(false)
  expect(duplicateLayout('export','{"margin":25}',{margin:25})).toBe(false)
  expect(duplicateLayout('export','{"margin":25}',layoutDefaults)).toBe(true)
})
