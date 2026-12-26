import type { PackageHost } from './package-host'
import type { App } from '@typora-community-plugin/core'
import { generateDocumentKey } from '../infrastructure/document-key'
import { resolveDocumentBinding } from '../infrastructure/document-binding'
import { readEditorBoundFilePath, resolveActiveDocumentPath } from '../infrastructure/typora-document-path'

export function documentBinding(app: App) {
  return resolveDocumentBinding({ readEditorPath: readEditorBoundFilePath,
    readActivePath: () => resolveActiveDocumentPath(app.workspace.activeFile) })
}

// Typora 1.6.7 blurs the old language field during Editor.reset, when its CID
// can already belong to a table cell in the next document. Finish native undo
// registration while the outgoing editor still owns that CID.
export function finishFenceLanguageEdit(app: App) {
  const field = document.activeElement
  if (field instanceof HTMLElement && field.matches('#write pre.md-fences .ty-cm-lang-input') &&
      !(File as unknown as { _onInitParse?: boolean })._onInitParse && !documentBinding(app).mismatch) field.blur()
}

export function documentKeyReader(app: App, hasSavedScope?: (key: string) => boolean) {
  return () => {
    const active = resolveActiveDocumentPath(app.workspace.activeFile)
    const binding = resolveDocumentBinding({ readEditorPath: readEditorBoundFilePath, readActivePath: () => active })
    if (binding.mismatch || !binding.editorPath || !active) return null
    const vault = app.vault?.path ?? ''
    const normalized = generateDocumentKey(binding.editorPath, vault)
    if (!hasSavedScope) return normalized
    // Full-package settings preserve spelling. Older standalone builds used
    // the comparison key. Never merge ledgers or move ownership between them.
    const exact = generateDocumentKey(active, vault)
    return exact !== normalized && !hasSavedScope(exact) && hasSavedScope(normalized) ? normalized : exact
  }
}

export function headingDocumentKey({ app, settings }: PackageHost) {
  return documentKeyReader(app, id => {
    const saved = settings.get('numberingPersistence')
    return !!(settings.get('headingNumberingScopes')?.documentOverrides?.[id]
      || settings.get('levelRange')?.documentOverrides?.[id]
      || saved?.documentOverrides?.[id] || saved?.ownership?.[id])
  })
}
