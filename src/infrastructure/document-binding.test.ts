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

  it('does not flag a lone-file window where the host reports only one side', () => {
    expect(resolveDocumentBinding({
      readEditorPath: () => 'C:/Notes/A.md',
      readActivePath: () => null,
    }).mismatch).toBe(false)
    expect(resolveDocumentBinding({
      readEditorPath: () => null,
      readActivePath: () => 'C:/Notes/A.md',
    }).mismatch).toBe(false)
  })

  it('ignores blank values', () => {
    const binding = resolveDocumentBinding({
      readEditorPath: () => '   ',
      readActivePath: () => '',
    })
    expect(binding).toEqual({ editorPath: null, activePath: null, mismatch: false })
  })
})
