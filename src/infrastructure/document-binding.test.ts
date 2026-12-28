import { describe, expect, it } from 'vitest'
import { activeMarkdownEditor, DocumentTabState, resolveDocumentBinding } from './document-binding'

describe('DocumentTabState', () => {
  function makeTab(path: string) {
    const parent = { children: [] as object[] }
    const leaf = { viewType: 'core.markdown', state: { path }, containerEl: { isConnected: true }, parent,
      view: { isEditor: () => true } }
    parent.children.push(leaf)
    return leaf
  }

  it('restores preferences for an open tab after switching and starts fresh on reopen', () => {
    const sessions = new DocumentTabState(() => ({ search: '' }))
    const first = makeTab('C:/Notes/A.md')
    const second = makeTab('C:/Notes/B.md')
    const a = sessions.forActiveEditor(first, first.state.path)
    a.search = 'one'
    first.view.isEditor = () => false
    const b = sessions.forActiveEditor(second, second.state.path)
    expect(b.search).toBe('')
    b.search = 'two'
    second.view.isEditor = () => false
    first.view.isEditor = () => true
    expect(sessions.forActiveEditor(first, 'c:\\notes\\a.md')).toBe(a)
    first.parent.children = []
    expect(sessions.forActiveEditor(first, first.state.path)).not.toBe(a)
    const reopened = makeTab(first.state.path)
    expect(sessions.forActiveEditor(reopened, reopened.state.path).search).toBe('')
  })

  it('keeps same-path leaves independent and rejects a mismatched path', () => {
    const sessions = new DocumentTabState(() => ({ search: '' }))
    const first = makeTab('C:/Notes/A.md')
    const second = makeTab(first.state.path)
    const a = sessions.forActiveEditor(first, first.state.path)
    a.search = 'one'
    expect(sessions.forActiveEditor(second, second.state.path).search).toBe('')
    expect(sessions.forActiveEditor(first, 'C:/Notes/B.md').search).toBe('')
    expect(sessions.forActiveEditor(first, first.state.path)).toBe(a)
  })
})

describe('resolveDocumentBinding', () => {
  it('rejects a retained path after the editor became passive, detached or was replaced by the welcome page',()=>{
    const leaf={viewType:'core.markdown',state:{path:'C:\\Notes\\A.md'},containerEl:{isConnected:true},parent:{children:[] as unknown[]},view:{isEditor:()=>true}}
    leaf.parent.children.push(leaf)
    const active=()=>activeMarkdownEditor(leaf,'c:/notes/a.md')
    expect(active()).toBe(true)
    leaf.viewType='core.empty'
    expect(active()).toBe(false)
    leaf.viewType='core.markdown'
    leaf.view.isEditor=()=>false
    expect(active()).toBe(false)
    leaf.view.isEditor=()=>true
    leaf.parent.children=[]
    expect(active()).toBe(false)
  })
  it('treats separator and case differences as the same document', () => {
    const binding = resolveDocumentBinding({
      readEditorPath: () => 'C:\\Notes\\A.md',
      readActivePath: () => 'c:/notes/a.md',
    })
    expect(binding.mismatch).toBe(false)
    expect(binding.editorPath).toBe('c:/notes/a.md')
    expect(binding.activePath).toBe('c:/notes/a.md')
  })

  it('flags two different documents as a mismatch', () => {
    const binding = resolveDocumentBinding({
      readEditorPath: () => 'C:/Notes/A.md',
      readActivePath: () => 'C:/Notes/B.md',
    })
    expect(binding.mismatch).toBe(true)
  })

  it('accepts an editor-identified lone-file window without an active-tab path', () => {
    expect(resolveDocumentBinding({
      readEditorPath: () => 'C:/Notes/A.md',
      readActivePath: () => null,
    }).mismatch).toBe(false)
  })

  it('fails closed when the host reports an active path but cannot identify the editor buffer', () => {
    expect(resolveDocumentBinding({
      readEditorPath: () => null,
      readActivePath: () => 'C:/Notes/A.md',
    }).mismatch).toBe(true)
  })

  it('fails closed when neither side identifies a document', () => {
    const binding = resolveDocumentBinding({
      readEditorPath: () => '   ',
      readActivePath: () => '',
    })
    expect(binding).toEqual({ editorPath: null, activePath: null, mismatch: true })
  })
})
