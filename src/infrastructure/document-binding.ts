/**
 * Active-document binding.
 *
 * Typora keeps ONE global editor/File bundle per window. When several tabs are
 * open, `editor.getMarkdown()` can still describe the previously active tab
 * while `workspace.activeFile` already points at the new one. Reading the two
 * in the same transaction is how a diagnostics/numbering snapshot ends up
 * belonging to another document, and how a write can land in the wrong file.
 *
 * This module only ANSWERS the question "do the editor and the active file
 * agree?" — it never reads or writes document content.
 */

export interface DocumentBinding {
  /** Normalized path the editor buffer belongs to (null = host did not say). */
  editorPath: string | null
  /** Normalized path of the active tab/document (null = no active document). */
  activePath: string | null
  /** True only when BOTH sides exist and disagree. Missing side = single-file window, not a mismatch. */
  mismatch: boolean
}

export interface DocumentBindingSources {
  readEditorPath: () => string | null
  readActivePath: () => string | null
}

function normalizePath(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '') return null
  return trimmed.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function resolveDocumentBinding(sources: DocumentBindingSources): DocumentBinding {
  const editorPath = normalizePath(sources.readEditorPath())
  const activePath = normalizePath(sources.readActivePath())
  return {
    editorPath,
    activePath,
    mismatch: editorPath != null && activePath != null && editorPath !== activePath,
  }
}
