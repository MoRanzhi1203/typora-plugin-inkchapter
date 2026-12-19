// @vitest-environment jsdom
import { expect,it,vi } from 'vitest'
import { CapabilityRegistry } from '../core/capability-registry'
import type { DocumentDiagnosticsSnapshot } from '../document-utilities/diagnostics-types'
import { CheckView } from './check-view'
import { diagnosticPanel } from './diagnostic-actions'

it('filters document problems, pages mounted rows, and refuses to displace a fix preview',() => {
  const diagnostics = Array.from({ length:52 },(_,i) => ({ id:'h'+i,code:'HEADING_LEVEL_GAP',severity:'warning',message:'跳级 ' + i,
    location:{ kind:'source-range',startLine:i,startColumn:0 } }))
  const frame = { diagnostics:[...diagnostics,{ ...diagnostics[0],id:'other',code:'TABLE_MISSING_NAME' },
    { ...diagnostics[1],id:'private',domain:'runtime' }] } as unknown as DocumentDiagnosticsSnapshot
  const cancel = vi.fn(), action = { available:() => true,one:vi.fn(),all:vi.fn(),cancel }
  const view = new CheckView(() => frame,() => action,vi.fn(),new Map()), registry = new CapabilityRegistry()
  const controller = new AbortController()
  registry.bind({ id:'check',version:'1',required:{} },[diagnosticPanel(() => true,next => view.setDiagnosticPanel(next))],controller.signal)
  const invoke = (input: Record<string,unknown>) => registry.invoke('diagnostic.panel',1,registry.generation,input,() => true)
  try {
    expect(() => invoke({ open:false,type:'heading' })).toThrow('INVALID_REQUEST')
    expect(() => invoke({ open:true,sort:'arbitrary' })).toThrow('INVALID_REQUEST')
    const state = invoke({ open:true,type:'heading',severity:'warning',grouped:true })
    expect(state).toMatchObject({ open:true,total:52,rendered:50,sort:'document' })
    expect(document.querySelectorAll('[data-rule]')).toHaveLength(50)
    expect(document.body.textContent).not.toContain('一键修复')
    expect(document.body.textContent).toContain('恢复全部')
    expect(invoke({ open:true })).toMatchObject({ total:53,rendered:50 })
    const preview = document.createElement('div')
    view.preview(preview)
    expect(() => invoke({ open:false })).toThrow('CAPABILITY_UNAVAILABLE')
    expect(preview.isConnected).toBe(true); expect(cancel).not.toHaveBeenCalled()
    view.preview(null)
    expect(invoke({ open:false })).toMatchObject({ open:false,total:0,rendered:0 })
    controller.abort()
    expect(() => invoke({ open:true })).toThrow('CAPABILITY_UNAVAILABLE')
  } finally { view.dispose() }
})
