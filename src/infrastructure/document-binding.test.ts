import { describe, expect, it } from 'vitest'
import { resolveDocumentBinding } from './document-binding'

describe('resolveDocumentBinding', () => {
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
