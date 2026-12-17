import type { App } from '@typora-community-plugin/core'
import { generateDocumentKey } from '../infrastructure/document-key'
import { resolveDocumentBinding } from '../infrastructure/document-binding'
import { readEditorBoundFilePath, resolveActiveDocumentPath } from '../infrastructure/typora-document-path'

export function documentBinding(app: App) {
  return resolveDocumentBinding({ readEditorPath: readEditorBoundFilePath,
    readActivePath: () => resolveActiveDocumentPath(app.workspace.activeFile) })
}

export function documentKeyReader(app: App) {
  return () => {
    const binding = documentBinding(app)
    if (binding.mismatch || !binding.editorPath || !binding.activePath) return null
    return generateDocumentKey(binding.editorPath, app.vault?.path ?? '')
  }
}
