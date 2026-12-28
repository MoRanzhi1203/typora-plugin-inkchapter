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
  /**
   * True when the editor buffer identity is unknown or conflicts with the
   * active document. The active path alone cannot prove which file owns the
   * global editor buffer, so missing editor identity fails closed.
   */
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

/** The host can keep both old paths after switching to the welcome page. */
export function activeMarkdownEditor(leaf:unknown,key:string):boolean {
  const node = leaf as {viewType?:string;parent?:{children?:unknown[]};containerEl?:{isConnected?:boolean};
    state?:{path?:string};view?:{isEditor?():boolean}}|null
  return node?.viewType==='core.markdown' && node.parent?.children?.includes(node)===true && node.containerEl?.isConnected===true &&
    node.view?.isEditor?.()===true && normalizePath(node.state?.path)===key
}

/** The workspace leaf survives activation changes and is replaced on reopen. */
export class DocumentTabState<T extends object> {
  private readonly entries = new WeakMap<object, { key: string; value: T }>()

  constructor(private readonly create: () => T) {}

  forActiveEditor(leaf: unknown, path: string): T {
    const key = normalizePath(path)
    if (!key || !activeMarkdownEditor(leaf, key)) return this.create()
    const tab = leaf as object
    const current = this.entries.get(tab)
    if (current?.key === key) return current.value
    const value = this.create()
    this.entries.set(tab, { key, value })
    return value
  }
}

export function resolveDocumentBinding(sources: DocumentBindingSources): DocumentBinding {
  const editorPath = normalizePath(sources.readEditorPath())
  const activePath = normalizePath(sources.readActivePath())
  return {
    editorPath,
    activePath,
    // File/bundle identity is authoritative for the global editor buffer.
    // A missing active path is valid in a single-file window when the editor
    // itself identifies the buffer. A missing editor path is never proof that
    // its contents belong to the active tab (or to any document).
    mismatch: editorPath == null || (activePath != null && editorPath !== activePath),
  }
}

/** A workspace switch notification can trail the actual buffer change. A
 * vault-relative key alone cannot distinguish two vaults with the same path. */
export function captureNumberingDocument(source: {
  getDocumentKey(): string | null
  getActiveFilePath?(): string | null
}): () => boolean {
  const key = source.getDocumentKey()
  const file = source.getActiveFilePath?.()
  return () => !!key && (!source.getActiveFilePath || !!file) &&
    source.getDocumentKey() === key && source.getActiveFilePath?.() === file
}
