import { FileCopyService } from '../file-transfer/file-copy-service'
import { collectOpenDocumentSnapshot } from '../infrastructure/workspace-documents'

/** Optional navigation module port. Use the same exclusive copy as the file-tree drop adapter. */
export function navigationFiles(workspace:unknown,copy = new FileCopyService()) {
  return { copy,open:()=>collectOpenDocumentSnapshot(workspace) }
}
export type NavigationFiles = ReturnType<typeof navigationFiles>
