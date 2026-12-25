// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  guardReloadRedo,
  captureReloadRollback,
  verifiedCopyLoader,
  invokeEditorRedo,
  invokeEditorUndo,
  mountPendingFencesSynchronously,
  readEditorUndoStackLength,
} from './typora-adapter'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('failed caption reload', () => {
  it.each(['own','unchanged','old redo','second edit','different stack','typing','no reverse','undo failed'])('checks the native history witness: %s', reason => {
    const reload = () => ({ tag:'reload', undo:[{ type:'reload' }], redo:[{ type:'reload' }] })
    const prior = reload(), redo = reload()
    const manager = { commandStack:[prior,redo], index:0, redo:vi.fn(), undo:vi.fn(() => {
      if (reason === 'undo failed') throw Error('host busy')
      manager.index--
    }) }
    const restore = captureReloadRollback({ undo:manager })!
    if (reason !== 'unchanged') manager.index++
    if (reason !== 'old redo') manager.commandStack[1] = reload()
    if (reason === 'different stack') manager.commandStack = manager.commandStack.slice()
    if (reason === 'second edit') { manager.commandStack.push(reload()); manager.index++ }
    if (reason === 'typing') manager.commandStack[1].tag = 'typing'
    if (reason === 'no reverse') manager.commandStack[1].undo = []
    expect(restore()).toBe(reason === 'own')
    expect(manager.undo).toHaveBeenCalledTimes(reason === 'own' || reason === 'undo failed' ? 1 : 0)
    expect(manager.commandStack[0]).toBe(prior)
  })
})

describe('verified copy loading',()=>{
  const host = () => ({isNode:true,isWin:true,editor:{library:{}},bundle:{filePath:'original.md'},isTextBundle:()=>false,
    isFileLoading:():unknown=>undefined,loadFile:vi.fn()})
  it.each([undefined,null,false])('supports idle states from the native switch target: %s',value=>{
    const file = host();file.isFileLoading=()=>value
    verifiedCopyLoader(file)!('new.md');expect(file.loadFile).toHaveBeenCalledExactlyOnceWith('new.md',true)
  })
  it.each([{isFileLoading:undefined},{isFileLoading:()=>true},{isFileLoading:()=>0},{_onInitParse:true},{editor:undefined},
    {editor:{library:{_onSwitchDocumentTarget:'pending'}}},{inSavingProcess:true},{_onFileSwitching:true},{isTextBundle:()=>true},
    {bundle:{filePath:'old.md',unsupported:true}},{bundle:{filePath:'old.md',originalPath:'elsewhere.md'}}])('blocks unsupported or unsettled hosts: %o',patch=>{
    const file = {...host(),...patch}
    expect(verifiedCopyLoader(file)).toBeUndefined();expect(file.loadFile).not.toHaveBeenCalled()
  })
})

function fakeEditor(addCodeBlock: (cid: string) => void) {
  return {
    writingArea: document.getElementById('write'),
    fences: { addCodeBlock },
  }
}

describe('mountPendingFencesSynchronously', () => {
  it('mounts a `mock-cm` fence in the SAME microtask it is inserted (no empty frame)', async () => {
    document.body.innerHTML = '<div id="write"></div>'
    const addCodeBlock = vi.fn((_cid: string) => {
      // Typora 的 addCodeBlock 会就地创建 CodeMirror；这里模拟同样的结果。
      const fence = document.querySelector('pre.md-fences.mock-cm')
      if (!fence) return
      fence.classList.remove('mock-cm')
      const cm = document.createElement('div')
      cm.className = 'CodeMirror'
      fence.appendChild(cm)
    })
    const stop = mountPendingFencesSynchronously(fakeEditor(addCodeBlock))

    const fence = document.createElement('pre')
    fence.className = 'md-fences mock-cm'
    fence.setAttribute('cid', 'n75')
    document.getElementById('write')!.appendChild(fence)

    // MutationObserver 回调是微任务：flush 后挂载必须已完成（同一帧，早于绘制）。
    for (let i = 0; i < 3; i++) await Promise.resolve()
    expect(addCodeBlock).toHaveBeenCalledWith('n75')
    expect(fence.querySelector('.CodeMirror')).toBeTruthy()
    stop()
  })

  it('never double-mounts a fence that already owns a CodeMirror', () => {
    document.body.innerHTML =
      '<div id="write"><pre class="md-fences mock-cm" cid="n1"><div class="CodeMirror"></div></pre></div>'
    const addCodeBlock = vi.fn()
    mountPendingFencesSynchronously(fakeEditor(addCodeBlock))()
    expect(addCodeBlock).not.toHaveBeenCalled()
  })

  it('falls back to Typora when the mount API is unavailable', () => {
    document.body.innerHTML = '<div id="write"><pre class="md-fences mock-cm" cid="n1"></pre></div>'
    const stop = mountPendingFencesSynchronously({ writingArea: document.getElementById('write') })
    expect(() => stop()).not.toThrow()
  })
})

describe('Typora undo/redo bridge', () => {
  it('calls the same undo/redo entries the editor menu uses', () => {
    const undo = vi.fn()
    const redo = vi.fn()
    const api = { undo: { undo, redo } }
    expect(invokeEditorUndo(api)).toEqual({ ok: true })
    expect(invokeEditorRedo(api)).toEqual({ ok: true })
    expect(undo).toHaveBeenCalledTimes(1)
    expect(redo).toHaveBeenCalledTimes(1)
  })

  it('reports an unavailable API instead of throwing', () => {
    expect(invokeEditorUndo(null)).toEqual({ ok: false, reason: 'UNDO_API_UNAVAILABLE' })
    expect(invokeEditorRedo({})).toEqual({ ok: false, reason: 'UNDO_API_UNAVAILABLE' })
  })

  it('captures a throwing API as a failure', () => {
    const api = { undo: { undo: () => { throw new Error('BOOM') } } }
    expect(invokeEditorUndo(api)).toEqual({ ok: false, reason: 'BOOM' })
  })

  it('reads the stack length from the instance, the nested manager or the snapshot', () => {
    expect(readEditorUndoStackLength({ undo: { commandStack: [1, 2, 3] } })).toBe(3)
    expect(readEditorUndoStackLength({ undo: { UndoManager: { commandStack: [1] } } })).toBe(1)
    expect(readEditorUndoStackLength({
      undo: { storeToJson: () => ({ commandStackJson: '[{"tag":"reload"},{}]' }) },
    })).toBe(2)
    expect(readEditorUndoStackLength({ undo: {} })).toBeNull()
    expect(readEditorUndoStackLength(null)).toBeNull()
  })
})

it.each(['ok','refused','new command','dispose','double'])('guards only the exact pending native redo: %s', async reason => {
  const ordinary = { tag:'typing' }, image = { tag:'reload' }, warn = vi.fn(), original = vi.fn(()=>42)
  const manager = { commandStack:[ordinary], index:0, undo:vi.fn(), redo:original }
  const guard = guardReloadRedo({undo:manager},warn)
  manager.index = -1
  expect(manager.redo()).toBe(42)
  manager.index = 0
  original.mockClear()
  let release!: (ok:boolean)=>void
  const check = vi.fn(()=>new Promise<boolean>(resolve=>{ release=resolve }))
  guard.commit(()=>{ manager.commandStack.push(image); manager.index++ },check)
  manager.index--
  manager.redo()
  if (reason === 'new command') manager.commandStack[1] = {tag:'reload'}
  if (reason === 'dispose') guard.dispose()
  if (reason === 'double') manager.redo()
  expect(original).not.toHaveBeenCalled()
  release(reason !== 'refused')
  await new Promise(resolve=>setTimeout(resolve,0))
  expect(check).toHaveBeenCalledTimes(1)
  expect(original).toHaveBeenCalledTimes(['ok','double'].includes(reason)?1:0)
  expect(warn).toHaveBeenCalledTimes(reason === 'refused'?1:0)
  guard.dispose()
  expect(manager.redo).toBe(original)
})
