import * as path from 'path'

/** Deterministic Windows path semantics (drive letters, backslashes). */
const winpath = path.win32

/** "打开/新建但尚未保存" tab ids (empty Untitled or framework virtual ids). */
export function isUnsavedTabId(tabId: string | null | undefined): boolean {
  if (!tabId) return true
  if (tabId.startsWith('typ://')) return true
  return false
}

/**
 * A tab id is a REAL saved file path when it looks like an absolute path and is
 * not one of the framework's virtual ids.
 */
export function looksLikeSavedFilePath(tabId: string | null | undefined): boolean {
  if (!tabId) return false
  if (isUnsavedTabId(tabId)) return false
  return winpath.isAbsolute(tabId)
}

/**
 * Compute `target` relative to `root`, both as Windows paths.
 * Returns `null` when `target` is NOT inside `root` (never yields `../..`).
 */
export function computeRelativeInsideRoot(root: string, target: string): string | null {
  if (!root || !target) return null
  const rel = winpath.relative(root, target)
  if (rel === '') return null // target == root (a folder, not a document)
  if (rel === '..') return null
  if (rel.startsWith(`..${winpath.sep}`)) return null
  if (winpath.isAbsolute(rel)) return null
  return rel
}

/**
 * Sibling-prefix-safe containment (PATH-4). `C:\work\vault2\a.md` must NOT be
 * considered inside `C:\work\vault`.
 */
export function isPathInsideRoot(root: string, target: string): boolean {
  return computeRelativeInsideRoot(root, target) != null
}

/** Relative path copied to the clipboard always uses `/`. */
export function normalizeRelativeForClipboard(rel: string): string {
  return rel.replace(/\\/g, '/')
}
