export function generateDocumentKey(
  absolutePath: string,
  vaultRoot: string,
): string {
  // Normalize paths: remove trailing slashes, normalize separators
  const normVault = vaultRoot.replace(/\\/g, '/').replace(/\/+$/, '')
  const normPath = absolutePath.replace(/\\/g, '/')

  // If the file is inside the vault, extract relative path
  if (normPath.toLowerCase().startsWith(normVault.toLowerCase() + '/')) {
    let relative = normPath.slice(normVault.length + 1)
    // Collapse '.' and '..'
    const parts = relative.split('/')
    const resolved: string[] = []
    for (const part of parts) {
      if (part === '.' || part === '') continue
      if (part === '..') { resolved.pop(); continue }
      resolved.push(part)
    }
    return resolved.join('/')
  }

  // Not inside vault — use full path as fallback (unlikely in test setup)
  return normPath
}
