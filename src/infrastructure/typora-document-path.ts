import { File } from 'typora'

/** Workspace and editor can disagree during tab switches. Read both independently. */
export function readEditorBoundFilePath(): string | null {
  try {
    const bundlePath = (File as unknown as { bundle?: { filePath?: string } }).bundle?.filePath
    if (typeof bundlePath === 'string' && bundlePath !== '') return bundlePath
    const filePath = (File as unknown as { filePath?: string }).filePath
    if (typeof filePath === 'string' && filePath !== '') return filePath
  } catch { /* host not ready */ }
  return null
}

export function resolveActiveDocumentPath(activeFile: string | null | undefined): string | null {
  return typeof activeFile === 'string' && activeFile !== '' ? activeFile : readEditorBoundFilePath()
}
